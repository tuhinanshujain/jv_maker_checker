"""Extract preparer / reviewer details from a JV PDF.

The JVs are signed off with PDF stamp annotations (e.g. Adobe "Prepared" /
"Reviewed" / "Approved" stamps). Each stamp records who placed it (the /T
author field), when (/CreationDate), and usually shows a display name such as
"By Bhagyashree Vishwasrao at 8:01 pm, Aug 04, 2025" in its appearance.
"""
from __future__ import annotations

import hashlib
import io
import re
from datetime import datetime, timedelta, timezone
from typing import Optional

import pdfplumber
from pypdf import PdfReader

PREPARED_WORDS = ("prepar", "maker")
REVIEWED_WORDS = ("review", "approv", "checker", "verif")


def _parse_pdf_date(value) -> Optional[str]:
    """PDF dates look like D:20250804171653+05'30'. Return ISO 8601."""
    if not value:
        return None
    m = re.match(r"D:(\d{14})([+-Z])?(\d{2})?'?(\d{2})?", str(value))
    if not m:
        return None
    dt = datetime.strptime(m.group(1), "%Y%m%d%H%M%S")
    sign, hh, mm = m.group(2), m.group(3), m.group(4)
    if sign in ("+", "-") and hh:
        offset = timedelta(hours=int(hh), minutes=int(mm or 0))
        dt = dt.replace(tzinfo=timezone(offset if sign == "+" else -offset))
    else:
        dt = dt.replace(tzinfo=timezone.utc)
    return dt.isoformat()


def _appearance_text(annot) -> str:
    """Collect the text drawn inside a stamp's appearance stream."""
    ap = annot.get("/AP")
    if not ap:
        return ""
    normal = ap.get_object().get("/N")
    if normal is None:
        return ""
    parts: list[str] = []

    def walk(xobj, depth=0):
        if depth > 5:
            return
        try:
            data = xobj.get_data()
        except Exception:
            return
        for tj, tj_array in re.findall(rb"\((.*?)(?<!\\)\)\s*Tj|\[(.*?)\]\s*TJ", data, re.S):
            raw = tj or b"".join(re.findall(rb"\((.*?)(?<!\\)\)", tj_array))
            parts.append(raw.decode("latin-1").strip())
        res = xobj.get("/Resources")
        if res:
            xobjects = res.get_object().get("/XObject")
            if xobjects:
                for child in xobjects.get_object().values():
                    walk(child.get_object(), depth + 1)

    walk(normal.get_object())
    return " ".join(p for p in parts if p)


def _display_name(ap_text: str) -> Optional[str]:
    """'By Bhagyashree Vishwasrao at 8:01 pm' -> 'Bhagyashree Vishwasrao'."""
    m = re.search(r"\bBy\s+(.+?)\s+at\b", ap_text)
    if m and m.group(1).strip():
        return re.sub(r"\s+", " ", m.group(1)).strip()
    return None


def _classify(subject: str, name: str, ap_text: str) -> Optional[str]:
    label = f"{subject} {name}".lower()
    if any(w in label for w in PREPARED_WORDS):
        return "prepared"
    if any(w in label for w in REVIEWED_WORDS):
        return "reviewed"
    # Fall back to the visible wording of the stamp itself.
    head = ap_text.lower()[:40]
    if "prepared" in head:
        return "prepared"
    if "reviewed" in head or "approved" in head:
        return "reviewed"
    return None


def _jv_header(first_page_text: str) -> dict:
    out = {}
    m = re.search(r"REFERENCE\s*:\s*(\S+)", first_page_text)
    if m:
        out["jv_reference"] = m.group(1)
    m = re.search(r"DESCRIPTION\s*\.\s*:\s*(.+?)\s{2,}|DESCRIPTION\s*\.\s*:\s*(.+?)\s+LAST USER", first_page_text)
    if m:
        out["jv_description"] = (m.group(1) or m.group(2)).strip()
    m = re.search(r"JOURNAL DATE\s*:\s*(\S+)", first_page_text)
    if m:
        out["journal_date"] = m.group(1)
    return out


def parse_jv(pdf_bytes: bytes, file_name: str) -> dict:
    reader = PdfReader(io.BytesIO(pdf_bytes))
    stamps = []
    for page_no, page in enumerate(reader.pages, start=1):
        for ref in page.get("/Annots") or []:
            annot = ref.get_object()
            if annot.get("/Subtype") != "/Stamp":
                continue
            subject = str(annot.get("/Subj") or "")
            stamp_name = str(annot.get("/Name") or "")
            ap_text = _appearance_text(annot)
            kind = _classify(subject, stamp_name, ap_text)
            if not kind:
                continue
            stamps.append({
                "kind": kind,
                "page": page_no,
                "author": str(annot.get("/T") or "").strip() or None,
                "display_name": _display_name(ap_text),
                "stamp": subject.lstrip("#").strip() or stamp_name.lstrip("/#"),
                "at": _parse_pdf_date(annot.get("/CreationDate") or annot.get("/M")),
            })

    def pick(kind):
        # The sign-off for the JV itself sits on the earliest page; stamps on
        # later pages usually belong to attached supporting documents.
        found = [s for s in stamps if s["kind"] == kind]
        return min(found, key=lambda s: (s["page"], s["at"] or "")) if found else None

    prepared, reviewed = pick("prepared"), pick("reviewed")
    extra = [s for s in stamps if s is not prepared and s is not reviewed]

    header = {}
    try:
        with pdfplumber.open(io.BytesIO(pdf_bytes)) as pdf:
            header = _jv_header(pdf.pages[0].extract_text() or "")
    except Exception:
        pass

    return {
        "file_name": file_name,
        "file_hash": hashlib.sha256(pdf_bytes).hexdigest(),
        "page_count": len(reader.pages),
        **header,
        "preparer_name": prepared and prepared["author"],
        "preparer_display": prepared and prepared["display_name"],
        "prepared_at": prepared and prepared["at"],
        "reviewer_name": reviewed and reviewed["author"],
        "reviewer_display": reviewed and reviewed["display_name"],
        "reviewer_stamp": reviewed and reviewed["stamp"],
        "reviewed_at": reviewed and reviewed["at"],
        "extra_stamps": extra,
    }
