"""Compare a JV's preparer/reviewer against the approved names for its batch."""
from __future__ import annotations

import re
from typing import Iterable, Optional


def _tokens(name: Optional[str]) -> list[str]:
    return [t for t in re.split(r"[^a-z]+", (name or "").lower()) if t]


def same_person(a: Optional[str], b: Optional[str]) -> bool:
    """Loose name match that copes with how stamps record names:
    'omkar.bhagat' == 'Omkar Bhagat', 'B.Vishwasrao' == 'Bhagyashree Vishwasrao'.
    """
    ta, tb = _tokens(a), _tokens(b)
    if not ta or not tb:
        return False
    if ta == tb or sorted(ta) == sorted(tb):
        return True
    # Same surname and the first names agree (or one is just an initial).
    if ta[-1] == tb[-1]:
        fa, fb = ta[0], tb[0]
        if fa == fb or (len(fa) == 1 and fb.startswith(fa)) or (len(fb) == 1 and fa.startswith(fb)):
            return True
    return False


def _find(names: Iterable[Optional[str]], people: list[dict]) -> Optional[dict]:
    for person in people:
        if any(same_person(n, person["name"]) for n in names if n):
            return person
    return None


def _label(name, display):
    return display or name or "—"


def evaluate(doc: dict, batch: Optional[dict], people: list[dict]) -> dict:
    """people: the approved names (role 'preparer' / 'reviewer') of the document's batch.

    Returns status 'Matched' | 'Not Matched' | 'Incomplete' plus issues and warnings.
    """
    issues, warnings = [], []
    prep = [doc.get("preparer_name"), doc.get("preparer_display")]
    rev = [doc.get("reviewer_name"), doc.get("reviewer_display")]
    prep_label = _label(doc.get("preparer_name"), doc.get("preparer_display"))
    rev_label = _label(doc.get("reviewer_name"), doc.get("reviewer_display"))
    result = {"status": "Incomplete", "issues": issues, "warnings": warnings,
              "matched_preparer": None, "matched_reviewer": None}

    if not any(prep):
        issues.append("No 'Prepared' stamp found in the document.")
    if not any(rev):
        issues.append("No 'Reviewed' / 'Approved' stamp found in the document.")
    if batch is None:
        issues.append("Not assigned to a batch, so there are no approved names to check against.")
    if issues:
        return result

    preparers = [p for p in people if p["role"] == "preparer"]
    reviewers = [p for p in people if p["role"] == "reviewer"]
    batch_name = batch["name"]

    if any(same_person(p, r) for p in prep if p for r in rev if r):
        issues.append(f"Preparer and reviewer are the same person ({prep_label}).")

    pa, ra = doc.get("prepared_at"), doc.get("reviewed_at")
    if pa and ra and ra < pa:
        warnings.append("Reviewed stamp is time-stamped before the Prepared stamp.")

    mp, mr = _find(prep, preparers), _find(rev, reviewers)
    if not mp:
        hint = " (listed as a reviewer only)" if _find(prep, reviewers) else ""
        issues.append(f"Preparer '{prep_label}' is not an approved preparer in '{batch_name}'{hint}.")
    if not mr:
        hint = " (listed as a preparer only)" if _find(rev, preparers) else ""
        issues.append(f"Reviewer '{rev_label}' is not an approved reviewer in '{batch_name}'{hint}.")

    result.update(
        status="Not Matched" if issues else "Matched",
        matched_preparer=mp and mp["name"],
        matched_reviewer=mr and mr["name"],
    )
    return result
