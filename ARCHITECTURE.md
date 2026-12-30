# Architecture and priorities

## Product slice

The chosen slice is one clear loop: create or import a note, edit it with familiar formatting, see it save, and invite a seeded teammate who can reopen it from their shared list. The UI makes ownership and sharing visible without adding an onboarding system.

## Structure

- `server.py` serves static files and a small JSON API using Python's standard `http.server` and `sqlite3` modules.
- `static/index.html`, `static/styles.css`, and `static/app.js` implement the responsive workspace and contenteditable editor.
- SQLite stores users, documents, and document-user shares. A document revision protects concurrent writes; foreign keys and parameterized queries protect relational integrity and avoid SQL interpolation.
- Each read and write checks whether the current demo identity owns the document or has a share record. Only owners can grant or revoke access.
- Saved editor HTML passes through an allowlist sanitizer that keeps paragraph, heading, list, emphasis, underline, quote, and bounded font-size spans while dropping other attributes and active content.

## Tradeoffs

Python's standard library keeps setup predictable and avoids an external service or paid dependency. SQLite is enough for a single-process demonstration and makes persistence easy to inspect. The request-header identity is a deliberate mock-auth shortcut allowed by the prompt; it must be replaced with real authentication and session-bound identity before any public deployment. Open documents poll once per second. Revision checks prevent silent stale writes, and non-overlapping edits merge by document block; edits to the same text are surfaced as a conflict. This is not character-level operational transform or CRDT collaboration, so cursors do not move live between users. The editor uses browser `contenteditable` and `execCommand` to cover the requested basics with little machinery.

## PS

1. This project uses demo account right now. The current user can be switched using profile provided at the bottom of sidebar.
2. Added character-level operational transform or CRDT collaboration, tested the concurrent edits and cursor presence.
3. The `.docx` import or Markdown export are not Reliable.
4. Deploy with HTTPS and a persistent managed database after choosing an authorized hosting destination; add a short recorded walkthrough.
