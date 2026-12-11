"""Supporting-document check for JV PDFs.

1. Read the JV entry lines (Infinium "Proof Input Journals" and the SAP
   "Upload General Journal Entry" template).
2. Summarise them into transactions: lines with the same journal + narration.
3. Decide whether each transaction needs support, from its accounts and wording.
4. Look for each transaction's amounts on the supporting pages (every page that
   isn't a JV page) and in the reviewer's typed notes on the PDF.
"""
from __future__ import annotations

import io
import re
from collections import OrderedDict, defaultdict
from typing import Optional


AMOUNT_WORD = re.compile(r"^-?[\d,]*\d\.\d{2}-?$")
NUMBER_IN_TEXT = re.compile(r"(?<![\d.,])(\d{1,3}(?:,\d{2,3})+(?:\.\d+)?|\d+(?:\.\d+)?)(?![\d])")
TICKMARK = re.compile(r"^[\d/\s]+$")  # reviewer reference marks like "5/" or "7/8/"
MIN_MATCH_AMOUNT = 100  # smaller amounts match unrelated numbers too easily

# Which kinds of transaction must carry a supporting document (chosen by the user).
REQUIRED_CATEGORIES = {"expense", "accrual", "bank"}

CATEGORY_LABELS = {
    "expense": "Expense / income",
    "accrual": "Accrual / provision",
    "bank": "Bank, payables & receivables",
    "tax_reclass": "Tax / reclass",
    "other": "Other",
}

_ACCRUAL = re.compile(r"accru|acrl|provision|prepaid|amort", re.I)
_BANK = re.compile(r"\bbank\b|eefc|a/p|a/r|payable|receivable|vendor|advance|clearing|creditor|debtor", re.I)
_TAX_RECLASS = re.compile(r"gst|tds|cgst|sgst|igst|wh ?tax|withholding|reclass|recalss|rcls|duplicate|input credit|output", re.I)
_PL_WORDS = re.compile(r"expense|exp\b|revenue|income|depreciation|services|fees|travel|rent|salary|salaries|"
                       r"wages|insurance|repairs|consulting|subscription|telephone|broadband|freight|commission", re.I)


def _num(text: str) -> Optional[float]:
    try:
        return round(float(text.replace(",", "").rstrip("-")), 2)
    except ValueError:
        return None


def _rows(words, tol=3):
    rows = []
    for w in sorted(words, key=lambda w: (round(w["top"]), w["x0"])):
        if rows and abs(rows[-1][0] - w["top"]) <= tol:
            rows[-1][1].append(w)
        else:
            rows.append([w["top"], [w]])
    return [(top, sorted(ws, key=lambda w: w["x0"])) for top, ws in rows]


def page_kind(text: str) -> str:
    if "P R O O F" in text or "PROOF INPUT" in text:
        return "infinium"
    if "Upload General Journal Entry" in text or "WRSOL" in text:
        return "sap"
    return "support"


def _is_pl_account(account: str) -> bool:
    """Infinium accounts end in a 3-digit natural account for P&L (e.g. ...-9900-255)
    and a 6-digit one for the balance sheet (...-9900-034021). SAP GLs starting 4-9
    are P&L (e.g. 627000), 1-3 are balance sheet (203000)."""
    if account.startswith("811-"):
        parts = account.split("-")
        return len(parts) >= 5 and len(parts[4]) == 3
    return bool(re.match(r"^[4-9]\d{5}$", account))


def parse_infinium(page) -> list[dict]:
    words = page.extract_words()
    debit = next((w for w in words if w["text"] == "DEBIT"), None)
    credit = next((w for w in words if w["text"] == "CREDIT"), None)
    if not debit or not credit:
        return []
    split_x = (debit["x1"] + credit["x0"]) / 2 + 20
    text = page.extract_text() or ""
    m = re.search(r"JOURNAL\s*\.\s*\.\s*:\s*(\d+)\s+DESCRIPTION\s*\.\s*:\s*(.+?)\s+REFERENCE", text)
    journal, journal_desc = (m.group(1), m.group(2).strip()) if m else ("", "")
    rows, out = _rows(words), []
    for i, (top, ws) in enumerate(rows):
        if len(ws) < 3 or not re.fullmatch(r"\d{6}", ws[0]["text"]) or not ws[1]["text"].startswith("8"):
            continue
        amounts = [w for w in ws if AMOUNT_WORD.match(w["text"])]
        if not amounts:
            continue
        amt = amounts[-1]
        account, rest = ws[1]["text"], ws[2:]
        # Sub-account suffix printed apart from the account, e.g. "811-99-900-9900-113  -06".
        while rest and re.fullmatch(r"-?\d{1,2}", rest[0]["text"]):
            account += rest[0]["text"] if rest[0]["text"].startswith("-") else "-" + rest[0]["text"]
            rest = rest[1:]
        narration = " ".join(w["text"] for w in rest if w is not amt and not AMOUNT_WORD.match(w["text"]))
        account_name = ""
        if i + 1 < len(rows) and not re.fullmatch(r"\d{6}", rows[i + 1][1][0]["text"]):
            account_name = " ".join(w["text"] for w in rows[i + 1][1] if not AMOUNT_WORD.match(w["text"]))
        out.append({
            "seq": ws[0]["text"], "account": account, "account_name": account_name,
            "narration": narration.strip(), "amount": _num(amt["text"]),
            "side": "Dr" if amt["x0"] < split_x else "Cr",
            "journal": journal, "journal_desc": journal_desc, "page": page.page_number,
        })
    return out


def parse_sap(page) -> list[dict]:
    words = page.extract_words()
    debit = next((w for w in words if w["text"] == "WRSOL"), None)
    credit = next((w for w in words if w["text"] == "WRHAB"), None)
    if not debit or not credit:
        return []
    split_x = (debit["x1"] + credit["x0"]) / 2
    text = page.extract_text() or ""
    m = re.search(r"\n\d{4} [A-Z]{2} \S+ \S+ \d+ (\S+) (.+?) [A-Z]{3}\b", text)
    journal, journal_desc = (m.group(1), m.group(2).strip()) if m else ("", "")
    out = []
    for top, ws in _rows(words):
        if len(ws) < 3 or ws[0]["text"] != "1010":
            continue
        m = re.match(r"^(\d{6})(.*)$", ws[1]["text"])
        amounts = [w for w in ws if AMOUNT_WORD.match(w["text"])]
        if not m or not amounts:
            continue
        amt = amounts[0]
        narration = " ".join([m.group(2)] + [w["text"] for w in ws[2:]
                                             if w["x0"] < amt["x0"] and not TICKMARK.match(w["text"])]).strip()
        out.append({
            "seq": "", "account": m.group(1), "account_name": "", "narration": narration,
            "amount": _num(amt["text"]), "side": "Dr" if amt["x0"] < split_x else "Cr",
            "journal": journal, "journal_desc": journal_desc, "page": page.page_number,
        })
    return out


def categorise(lines: list[dict]) -> str:
    """Pick the category that decides whether support is needed (required ones win)."""
    found = set()
    for l in lines:
        label = f"{l['account_name']} {l['narration']}"
        if _ACCRUAL.search(label):
            found.add("accrual")
        if _BANK.search(l["account_name"]) or re.search(r"\bbank\b", l["narration"], re.I):
            found.add("bank")
        if _is_pl_account(l["account"]) or _PL_WORDS.search(l["account_name"]):
            found.add("expense")
        if _TAX_RECLASS.search(label):
            found.add("tax_reclass")
    for cat in ("expense", "accrual", "bank", "tax_reclass"):
        if cat in found:
            return cat
    return "other"


def _support_numbers(pdf_bytes: bytes, support_pages: dict) -> dict:
    from pypdf import PdfReader
    """value -> set of page numbers where that number appears as evidence."""
    texts = list(support_pages.items())
    reader = PdfReader(io.BytesIO(pdf_bytes))
    for i, page in enumerate(reader.pages, start=1):
        for ref in page.get("/Annots") or []:
            a = ref.get_object()
            note = str(a.get("/Contents") or "").strip()
            if a.get("/Subtype") == "/FreeText" and note and not TICKMARK.match(note):
                texts.append((i, note))
    found = defaultdict(set)
    for page_no, text in texts:
        for m in NUMBER_IN_TEXT.finditer(text):
            v = _num(m.group(1))
            if v is not None and v >= MIN_MATCH_AMOUNT:
                found[v].add(page_no)
    return found


def analyse(pdf_bytes: bytes) -> dict:
    import pdfplumber
    lines, support_pages, unreadable = [], {}, []
    with pdfplumber.open(io.BytesIO(pdf_bytes)) as pdf:
        for page in pdf.pages:
            text = page.extract_text() or ""
            kind = page_kind(text)
            if kind == "infinium":
                lines += parse_infinium(page)
            elif kind == "sap":
                lines += parse_sap(page)
            else:
                support_pages[page.page_number] = text
                if len(text.strip()) < 30:
                    unreadable.append(page.page_number)

    evidence = _support_numbers(pdf_bytes, support_pages) if (support_pages or lines) else {}

    groups: "OrderedDict[tuple, list]" = OrderedDict()
    for l in lines:
        groups.setdefault((l["journal"], l["narration"].lower()), []).append(l)

    transactions = []
    for (journal, _), ls in groups.items():
        debit = round(sum(l["amount"] for l in ls if l["side"] == "Dr"), 2)
        credit = round(sum(l["amount"] for l in ls if l["side"] == "Cr"), 2)
        candidates = {l["amount"] for l in ls} | {debit, credit}
        candidates = {a for a in candidates if a and a >= MIN_MATCH_AMOUNT}
        pages, matched = set(), set()
        for a in candidates:
            hit = evidence.get(a) or (evidence.get(float(round(a))) if a != round(a) else None)
            if hit:
                pages |= hit
                matched.add(a)
        category = categorise(ls)
        required = category in REQUIRED_CATEGORIES
        if not required:
            auto = "not_required"
        elif pages:
            auto = "available"
        elif unreadable:
            auto = "needs_review"  # support may be on a scanned page we can't read
        else:
            auto = "not_available"
        transactions.append({
            "journal": journal,
            "journal_desc": ls[0]["journal_desc"],
            "narration": ls[0]["narration"] or "(no narration)",
            "line_count": len(ls),
            "debit_total": debit,
            "credit_total": credit,
            "lines": [{k: l[k] for k in ("seq", "account", "account_name", "amount", "side", "page")} for l in ls],
            "category": category,
            "support_required": required,
            "auto_status": auto,
            "evidence_pages": sorted(pages),
            "evidence_amounts": sorted(matched),
        })

    return {
        "transactions": transactions,
        "support_pages": sorted(support_pages),
        "unreadable_pages": unreadable,
    }
