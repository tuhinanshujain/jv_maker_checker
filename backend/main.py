"""JV Maker-Checker API (FastAPI + Supabase).

Documents live in batches. Each batch has its own approved preparers and
reviewers, and a document is checked against the names of its batch.
"""
from __future__ import annotations

import csv
import hmac
import io
import os
import re
import threading
from collections import defaultdict
from pathlib import Path
from typing import List, Optional

from dotenv import load_dotenv
from fastapi import FastAPI, File, Form, HTTPException, Request, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, JSONResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel
from supabase import create_client

from jv_parser import parse_jv
from matching import evaluate

load_dotenv(Path(__file__).parent / ".env")


class _ThreadLocalDB:
    """One Supabase client per worker thread: the underlying HTTP/2 connection
    isn't safe to share across FastAPI's threadpool when requests run in parallel."""

    _local = threading.local()

    def table(self, name):
        client = getattr(self._local, "client", None)
        if client is None:
            client = self._local.client = create_client(os.environ["SUPABASE_URL"], os.environ["SUPABASE_KEY"])
        return client.table(name)


db = _ThreadLocalDB()

app = FastAPI(title="JV Maker-Checker")
app.add_middleware(CORSMiddleware, allow_origins=["http://localhost:5173"], allow_methods=["*"], allow_headers=["*"])

ROLES = ("preparer", "reviewer")
APP_PASSWORD = os.environ.get("APP_PASSWORD", "")


@app.middleware("http")
async def require_password(request: Request, call_next):
    """If APP_PASSWORD is set (it should be on the live site), every API call
    must send it in the X-App-Password header."""
    if APP_PASSWORD and request.url.path.startswith("/api/"):
        given = request.headers.get("x-app-password", "")
        if not hmac.compare_digest(given.encode(), APP_PASSWORD.encode()):
            return JSONResponse({"detail": "Password required."}, status_code=401)
    return await call_next(request)


@app.get("/api/session")
def session():
    return {"ok": True, "password_required": bool(APP_PASSWORD)}


def _all_batches() -> list[dict]:
    return db.table("batches").select("*").order("created_at").execute().data


def _people_by_batch(batch_ids=None) -> dict:
    q = db.table("batch_people").select("*").order("name")
    if batch_ids is not None:
        if not batch_ids:
            return {}
        q = q.in_("batch_id", list(batch_ids))
    grouped = defaultdict(list)
    for p in q.execute().data:
        grouped[p["batch_id"]].append(p)
    return grouped


# ---------- Batches ----------

class BatchIn(BaseModel):
    name: str
    description: Optional[str] = None
    copy_names_from: Optional[int] = None


class BatchPatch(BaseModel):
    name: Optional[str] = None
    description: Optional[str] = None


@app.get("/api/batches")
def list_batches():
    batches = _all_batches()
    people = _people_by_batch()
    docs = db.table("jv_documents").select("batch_id").execute().data
    doc_counts = defaultdict(int)
    for d in docs:
        doc_counts[d["batch_id"]] += 1
    for b in batches:
        ppl = people.get(b["id"], [])
        b["preparer_count"] = sum(p["role"] == "preparer" for p in ppl)
        b["reviewer_count"] = sum(p["role"] == "reviewer" for p in ppl)
        b["document_count"] = doc_counts.get(b["id"], 0)
    return {"batches": batches, "unassigned_count": doc_counts.get(None, 0), "total_count": len(docs)}


@app.post("/api/batches")
def create_batch(body: BatchIn):
    name = body.name.strip()
    if not name:
        raise HTTPException(400, "Batch name is required.")
    if db.table("batches").select("id").eq("name", name).execute().data:
        raise HTTPException(400, f"A batch called '{name}' already exists.")
    batch = db.table("batches").insert({"name": name, "description": (body.description or "").strip() or None}).execute().data[0]
    if body.copy_names_from:
        src = _people_by_batch([body.copy_names_from]).get(body.copy_names_from, [])
        _save_people(batch["id"], src)
    return batch


@app.patch("/api/batches/{batch_id}")
def update_batch(batch_id: int, body: BatchPatch):
    changes = {}
    if body.name is not None:
        if not body.name.strip():
            raise HTTPException(400, "Batch name can't be empty.")
        changes["name"] = body.name.strip()
    if body.description is not None:
        changes["description"] = body.description.strip() or None
    if changes:
        try:
            db.table("batches").update(changes).eq("id", batch_id).execute()
        except Exception:
            raise HTTPException(400, "Another batch already has that name.")
    return {"ok": True}


@app.delete("/api/batches/{batch_id}")
def delete_batch(batch_id: int, delete_documents: bool = False):
    if delete_documents:
        db.table("jv_documents").delete().eq("batch_id", batch_id).execute()
    db.table("batches").delete().eq("id", batch_id).execute()  # names cascade; documents become unassigned
    return {"ok": True}


# ---------- Approved names in a batch ----------

class PersonIn(BaseModel):
    role: str
    name: str
    designation: Optional[str] = None


class PeopleIn(BaseModel):
    people: List[PersonIn]


def _save_people(batch_id: int, people) -> int:
    rows, seen = [], set()
    for p in people:
        p = p if isinstance(p, dict) else p.model_dump()
        role = (p.get("role") or "").strip().lower()
        name = re.sub(r"\s+", " ", (p.get("name") or "")).strip()
        if role not in ROLES or not name or (role, name.lower()) in seen:
            continue
        seen.add((role, name.lower()))
        rows.append({"batch_id": batch_id, "role": role, "name": name,
                     "designation": (p.get("designation") or "").strip() or None})
    if rows:
        db.table("batch_people").upsert(rows, on_conflict="batch_id,role,name").execute()
    return len(rows)


@app.get("/api/batches/{batch_id}/people")
def list_people(batch_id: int):
    return _people_by_batch([batch_id]).get(batch_id, [])


@app.post("/api/batches/{batch_id}/people")
def add_people(batch_id: int, body: PeopleIn):
    added = _save_people(batch_id, body.people)
    if not added:
        raise HTTPException(400, "Enter a name and choose preparer or reviewer.")
    return {"ok": True, "added": added}


@app.delete("/api/people/{person_id}")
def delete_person(person_id: int):
    db.table("batch_people").delete().eq("id", person_id).execute()
    return {"ok": True}


def _role_of(value) -> Optional[str]:
    v = str(value or "").lower()
    if any(w in v for w in ("prepar", "maker")):
        return "preparer"
    if any(w in v for w in ("review", "checker", "approv")):
        return "reviewer"
    return None


@app.post("/api/batches/{batch_id}/people/import")
async def import_people(batch_id: int, file: UploadFile = File(...)):
    """CSV / Excel with either
    - columns Name, Role (Preparer/Reviewer), Designation (optional), or
    - a Preparer column and a Reviewer column, one name per cell."""
    data = await file.read()
    fname = (file.filename or "").lower()
    if fname.endswith((".xlsx", ".xlsm")):
        from openpyxl import load_workbook
        ws = load_workbook(io.BytesIO(data), read_only=True, data_only=True).active
        table = [["" if c is None else str(c).strip() for c in r] for r in ws.iter_rows(values_only=True)]
    elif fname.endswith(".csv"):
        table = [[c.strip() for c in r] for r in csv.reader(io.StringIO(data.decode("utf-8-sig")))]
    else:
        raise HTTPException(400, "Upload a .csv or .xlsx file.")
    table = [r for r in table if any(r)]
    if len(table) < 2:
        raise HTTPException(400, "The file needs a header row and at least one name.")
    head = [h.lower() for h in table[0]]
    col = lambda *words: next((i for i, h in enumerate(head) if any(w in h for w in words)), None)
    people = []
    name_i, role_i, desig_i = col("name"), col("role", "type"), col("designation", "title", "position")
    if name_i is not None and role_i is not None:
        for r in table[1:]:
            cell = lambda i: r[i] if i is not None and i < len(r) else ""
            people.append({"name": cell(name_i), "role": _role_of(cell(role_i)), "designation": cell(desig_i)})
    else:
        prep_i, rev_i = col("prepar", "maker"), col("review", "checker", "approv")
        if prep_i is None and rev_i is None:
            raise HTTPException(400, "Couldn't find 'Name' + 'Role' columns, or 'Preparer' / 'Reviewer' columns, in the first row.")
        for r in table[1:]:
            if prep_i is not None and prep_i < len(r):
                people.append({"name": r[prep_i], "role": "preparer"})
            if rev_i is not None and rev_i < len(r):
                people.append({"name": r[rev_i], "role": "reviewer"})
    return {"ok": True, "imported": _save_people(batch_id, people)}


class TextIn(BaseModel):
    text: str


NAME_WITH_TITLE = re.compile(r"([A-Z][A-Za-z.'-]+(?:\s+[A-Z][A-Za-z.'-]+)+)\s*\(([^)]+)\)")


@app.post("/api/parse-names")
def parse_names(body: TextIn):
    """Pull names out of pasted text, e.g. an audit note like
    'prepared by A B (Analyst), C D (Manager) ... reviewed by E F (Controller)'.
    Names before the word 'review' are treated as preparers, after it as reviewers."""
    text = body.text.strip()
    review_at = re.search(r"review|checked by|approved by", text, re.I)
    split = review_at.start() if review_at else len(text)
    found = []
    for m in NAME_WITH_TITLE.finditer(text):
        found.append({"name": m.group(1).strip(), "designation": m.group(2).strip(),
                      "role": "reviewer" if m.start() > split else "preparer"})
    if not found:  # plain list: one name per line, optionally "Name - Role"
        for line in text.splitlines():
            line = line.strip(" ,;\t-•*")
            if not line:
                continue
            parts = re.split(r"\s*[-–,|:]\s*", line, maxsplit=1)
            role = _role_of(parts[1]) if len(parts) > 1 else None
            found.append({"name": parts[0], "designation": parts[1] if len(parts) > 1 and not role else "",
                          "role": role or "preparer"})
    return found


# ---------- Documents ----------

@app.get("/api/documents")
def list_documents(batch: str = "all"):
    """batch = 'all' | 'none' (unassigned) | <batch id>"""
    q = db.table("jv_documents").select("*").order("uploaded_at", desc=True)
    if batch == "none":
        q = q.is_("batch_id", "null")
    elif batch != "all":
        q = q.eq("batch_id", int(batch))
    docs = q.execute().data
    batches = {b["id"]: b for b in _all_batches()}
    people = _people_by_batch({d["batch_id"] for d in docs if d["batch_id"]})
    out = []
    for d in docs:
        b = batches.get(d["batch_id"])
        out.append({**d, "batch_name": b and b["name"], **evaluate(d, b, people.get(d["batch_id"], []))})
    return out


@app.post("/api/documents")
async def upload_documents(files: List[UploadFile] = File(...), batch_id: Optional[int] = Form(None)):
    results = []
    for f in files:
        data = await f.read()
        if not data[:5].startswith(b"%PDF"):
            results.append({"file_name": f.filename, "error": "Not a PDF file."})
            continue
        try:
            row = parse_jv(data, f.filename)
        except Exception as e:  # corrupt / encrypted PDFs
            results.append({"file_name": f.filename, "error": f"Could not read PDF: {e}"})
            continue
        dup = db.table("jv_documents").select("id,file_name").eq("file_hash", row["file_hash"]).execute().data
        if dup:
            results.append({"file_name": f.filename, "error": f"Already uploaded (as '{dup[0]['file_name']}')."})
            continue
        row["batch_id"] = batch_id
        try:
            saved = db.table("jv_documents").insert(row).execute().data[0]
        except Exception as e:
            # Two copies of the same PDF uploaded in parallel: the unique hash wins once.
            if "duplicate key" in str(e) or "23505" in str(e):
                results.append({"file_name": f.filename, "error": "Already uploaded (same file in this upload)."})
                continue
            raise
        results.append({"file_name": f.filename, "id": saved["id"]})
    return results


class IdList(BaseModel):
    ids: List[int]


class MoveIn(BaseModel):
    ids: List[int]
    batch_id: Optional[int] = None  # None = unassign


@app.post("/api/documents/move")
def move_documents(body: MoveIn):
    if body.ids:
        db.table("jv_documents").update({"batch_id": body.batch_id}).in_("id", body.ids).execute()
    return {"ok": True, "moved": len(body.ids)}


@app.delete("/api/documents/{doc_id}")
def delete_document(doc_id: int):
    db.table("jv_documents").delete().eq("id", doc_id).execute()
    return {"ok": True}


@app.post("/api/documents/delete")
def delete_documents(body: IdList):
    if body.ids:
        db.table("jv_documents").delete().in_("id", body.ids).execute()
    return {"ok": True, "deleted": len(body.ids)}


# ---------- Serve the built React app (production mode) ----------

DIST = Path(__file__).parent.parent / "frontend" / "dist"
if DIST.exists():
    app.mount("/assets", StaticFiles(directory=DIST / "assets"), name="assets")

    @app.get("/{path:path}")
    def spa(path: str):
        file = (DIST / path).resolve()
        if path and file.is_file() and DIST.resolve() in file.parents:
            return FileResponse(file)  # e.g. favicon.svg
        return FileResponse(DIST / "index.html")
