# Ajaia Docs

A focused, local-first demo of a shared document workspace. It supports rich text editing, autosave, Markdown/text import, and a seeded sharing flow.

## Run locally

Requirements: Python 3.10 or newer. The app uses only Python's standard library; no package install is needed.

```powershell
python server.py
```

Open <http://127.0.0.1:8000>. SQLite data is created at `data/ajaia_docs.sqlite3` on first run. To use another database file, set `DOCS_DB` before starting the server:

```powershell
$env:DOCS_DB = "./data/review.sqlite3"
python server.py
```

To run the automated tests:

```powershell
python -m unittest discover -s tests -v
```

## Demo accounts

Use the account selector in the lower left to switch identities and inspect the shared-document flow.

| Name | Email | Role in demo |
| --- | --- | --- |
| Deepak Singh | deepak@example.test | Seeded owner of the welcome document |
| Maya Chen | maya@example.test | Can be invited to a document |
| Alex Rivera | alex@example.test | Can be invited to a document |

The account switcher is intentionally mocked. It is not authentication: this app is a local review demo and should not be exposed publicly with real or sensitive documents.

## What works

- Create, rename, edit, save, and reopen documents.
- Bold, italic, underline, paragraph/heading styles, selectable 8–48 px text size, and ordered or unordered lists.
- Import `.txt` or `.md` files as a new document (maximum 500 KB). Markdown headings and lists are converted; other Markdown syntax is shown as plain text.
- Share a document with another seeded account, see owned/shared documents, and remove access.
- Persist content and sharing records in SQLite across reloads.
- Sync an open shared document about once per second. Stale saves are revision-checked; non-overlapping edits merge, while overlapping edits stay on screen and are reported as a conflict.
- The server strips event attributes and unsupported tags from saved rich text. Its content vocabulary is intentionally small.

## Known limits

- The demo account is selected by a request header and can be impersonated. Use proper authentication and session-bound authorization before deployment to real users.
- Shared users can edit; roles, comments, live cursor presence, rich concurrent merge, version history, and export are out of scope. Same-text conflicts are detected and held locally.
- File import supports text and Markdown only; `.docx` is not supported.
- Deployment, shared hosted database, Google Drive packaging, and walkthrough video require an external destination/account and are not part of the local app.

See [ARCHITECTURE.md](ARCHITECTURE.md), [AI_WORKFLOW.md](AI_WORKFLOW.md), and [SUBMISSION.md](SUBMISSION.md) for implementation choices and delivery status.
