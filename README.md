# Automated Control Testing

Upload JV PDFs. The tool reads each PDF's **Prepared** stamp and its **Reviewed** or **Approved** stamp, and checks those names against the approved preparers and reviewers for the document's **batch**.

## Batches

- **Approved names:** each batch has its own list of approved preparers (makers) and reviewers (checkers). A designation is optional.
- **The check:** a document matches when its preparer is an approved preparer in its batch, its reviewer is an approved reviewer, and the two are different people.
- **Adding documents:** when you upload, you choose which batch the files go into. To change it later, use the Batch dropdown on a document's row, or tick several documents and choose "Move to batch…". The list also offers "+ New batch…" for a set of documents that needs different names.
- **Adding names:** type them in one at a time, import a CSV or Excel file, or paste text. For pasted text, names written as `Name (Designation)` are picked up, and names after the word "reviewed" become reviewers.
  - The CSV or Excel file needs either `Name`, `Role` and `Designation` columns, or a `Preparer` column and a `Reviewer` column.
- **Deleting a batch:** this removes the batch's names. Its documents move to "Unassigned"; they aren't deleted.

## Bulk upload

- **What you can add:** drop or choose any mix of PDFs, folders (subfolders included) and ZIP files. PDFs inside ZIPs are extracted in the browser, and files that aren't PDFs are skipped.
- **Speed:** files upload 4 at a time.
- **Progress:** a progress list shows each file as Added, Already in tool (same PDF uploaded before) or Failed. Use "Retry failed" to try the failures again.
- **Leaving the page section:** you can switch batches while an upload runs; it keeps going.

## Results

- **Matched:** the preparer and reviewer are both approved in the batch.
- **Not matched:** the reason is shown. Either a name isn't approved in the batch, or one person both prepared and reviewed the JV.
- **Incomplete:** a stamp is missing, or the document isn't in a batch.
- **Warning:** the Reviewed stamp is time-stamped earlier than the Prepared stamp.

Name matching is loose. For example, `omkar.bhagat` matches "Omkar Bhagat", and `B.Vishwasrao` matches "Bhagyashree Vishwasrao".

## Supporting documents report

The second tab checks whether each JV's transactions have supporting documents.

- **Reading the JV:** the tool reads the entry lines from both layouts (Infinium "Proof Input Journals" and the SAP "Upload General Journal Entry" template). Lines in the same journal with the same narration are summarised as one transaction.
- **Which transactions need support:** expense or income entries, accruals and provisions, and bank, payable or receivable entries. Tax and reclass entries are marked "Not required". The rules are in `backend/support_check.py` (`REQUIRED_CATEGORIES`).
- **The check:** every page that isn't a JV page counts as a supporting page. The tool looks for each transaction's amounts (each line, and the debit and credit totals, of 100 or more) in those pages' text and in the reviewer's typed notes on the PDF. Where it finds them, it shows the page numbers.
- **Results:**
  - **Available:** amounts were found on a supporting page.
  - **Not available:** support is needed and nothing was found.
  - **Needs review:** nothing was found, but the JV has scanned pages the tool can't read.
  - **Not required:** this kind of transaction doesn't need support.
- **Your review:** you can change any result, one row at a time or for several selected rows, and add a note. Your changes are kept even when the automatic result differs, and the CSV export includes both.

## Run locally

```bash
./start.sh
```

Then open http://localhost:8000. Supabase settings go in `backend/.env` (see `backend/.env.example`).

## Deploy (Vercel)

The repo deploys as a Vercel project with two services (see `vercel.json`):

- **`backend`**: the FastAPI app in `backend/` (`main:app`), on Python 3.12. It's public at `/api/*` and receives the full path, for example `/api/documents`.
- **`frontend`**: the Vite build of `frontend/`. It serves every other path.

The browser calls `/api/...` on the same domain, so no service bindings are needed. Set these environment variables in the Vercel project: `SUPABASE_URL`, `SUPABASE_KEY` and `APP_PASSWORD`.

## Layout

- `backend/`: the FastAPI app (Python dependencies are in `backend/requirements.txt`). `jv_parser.py` reads the stamps, `matching.py` does the check, and `main.py` is the API.
- `frontend/`: the React app, built with Vite.
- **Database:** Supabase, with tables `batches`, `batch_people`, `jv_documents` and `jv_transactions`.
