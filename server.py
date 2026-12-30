"""A small, dependency-free collaborative document demo."""
from __future__ import annotations

import json
import os
import re
import sqlite3
from html import escape
from html.parser import HTMLParser
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import urlparse

ROOT = Path(__file__).resolve().parent
DB_PATH = Path(os.environ.get("DOCS_DB", ROOT / "data" / "ajaia_docs.sqlite3"))
MAX_BODY = 1_000_000
ALLOWED_TAGS = {"p", "br", "strong", "b", "em", "i", "u", "h1", "h2", "h3", "ul", "ol", "li", "blockquote", "span"}
VOID_TAGS = {"br"}
DROP_TAGS = {"script", "style", "iframe", "object", "svg", "math"}


class RichTextSanitizer(HTMLParser):
    """Keep a tiny formatting vocabulary, strip attributes, and drop active content."""
    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.output: list[str] = []
        self.drop_depth = 0
        self.stack: list[str] = []

    def handle_starttag(self, tag, attrs):
        tag = tag.lower()
        if tag in DROP_TAGS:
            self.drop_depth += 1
        elif self.drop_depth == 0 and tag == "span":
            style = next((value for name, value in attrs if name.lower() == "style"), "")
            declarations = [item.partition(":") for item in style.split(";") if ":" in item]
            size_value = next((value.strip() for name, _, value in declarations if name.strip().lower() == "font-size"), "")
            match = re.fullmatch(r"(\d{1,2})px", size_value, re.IGNORECASE)
            if match and 8 <= int(match.group(1)) <= 48:
                self.output.append(f'<span style="font-size: {int(match.group(1))}px;">')
                self.stack.append(tag)
        elif self.drop_depth == 0 and tag in ALLOWED_TAGS:
            self.output.append(f"<{tag}>")
            if tag not in VOID_TAGS:
                self.stack.append(tag)

    def handle_startendtag(self, tag, attrs):
        self.handle_starttag(tag, attrs)
        if tag.lower() in ALLOWED_TAGS and tag.lower() not in VOID_TAGS:
            self.handle_endtag(tag)

    def handle_endtag(self, tag):
        tag = tag.lower()
        if tag in DROP_TAGS and self.drop_depth:
            self.drop_depth -= 1
        elif self.drop_depth == 0 and tag in self.stack:
            while self.stack:
                current = self.stack.pop()
                self.output.append(f"</{current}>")
                if current == tag:
                    break

    def handle_data(self, data):
        if self.drop_depth == 0:
            self.output.append(escape(data, quote=False))

    def handle_entityref(self, name):
        if self.drop_depth == 0:
            self.output.append(f"&{name};")

    def handle_charref(self, name):
        if self.drop_depth == 0:
            self.output.append(f"&#{name};")

    def finish(self):
        while self.stack:
            self.output.append(f"</{self.stack.pop()}>")
        return "".join(self.output)


def sanitize_html(value: str) -> str:
    parser = RichTextSanitizer()
    parser.feed(value)
    parser.close()
    return parser.finish()


class ClosingConnection(sqlite3.Connection):
    """Commit or roll back through the standard context manager, then release the file."""
    def __exit__(self, exc_type, exc, traceback):
        try:
            return super().__exit__(exc_type, exc, traceback)
        finally:
            self.close()


def connect():
    DB_PATH.parent.mkdir(parents=True, exist_ok=True)
    db = sqlite3.connect(DB_PATH, factory=ClosingConnection)
    db.row_factory = sqlite3.Row
    db.execute("PRAGMA foreign_keys = ON")
    return db


def init_db():
    with connect() as db:
        db.executescript("""
            CREATE TABLE IF NOT EXISTS users (
                id TEXT PRIMARY KEY, name TEXT NOT NULL, email TEXT UNIQUE NOT NULL
            );
            CREATE TABLE IF NOT EXISTS documents (
                id TEXT PRIMARY KEY, title TEXT NOT NULL, content TEXT NOT NULL DEFAULT '',
                owner_id TEXT NOT NULL REFERENCES users(id), updated_at TEXT NOT NULL DEFAULT (datetime('now')),
                revision INTEGER NOT NULL DEFAULT 1
            );
            CREATE TABLE IF NOT EXISTS shares (
                document_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
                user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
                PRIMARY KEY(document_id, user_id)
            );
        """)
        columns = {row["name"] for row in db.execute("PRAGMA table_info(documents)")}
        if "revision" not in columns:
            db.execute("ALTER TABLE documents ADD COLUMN revision INTEGER NOT NULL DEFAULT 1")
        db.executemany("INSERT OR IGNORE INTO users(id,name,email) VALUES(?,?,?)", [
            ("deepak", "Deepak Singh", "deepak@example.test"),
            ("maya", "Maya Chen", "maya@example.test"),
            ("alex", "Alex Rivera", "alex@example.test"),
        ])
        if db.execute("SELECT COUNT(*) FROM documents").fetchone()[0] == 0:
            db.execute("INSERT INTO documents(id,title,content,owner_id) VALUES(?,?,?,?)", (
                "welcome-note", "Welcome to Ajaia Docs",
                "<h1>A calmer place for shared work</h1><p>This lightweight workspace keeps your drafts close and makes sharing simple.</p><ul><li>Create a note from the sidebar</li><li>Invite Maya or Alex from Share</li><li>Import a Markdown or text file</li></ul><p><strong>Your changes save automatically.</strong></p>", "deepak"))


def user_row(db, user_id):
    return db.execute("SELECT id,name,email FROM users WHERE id=?", (user_id,)).fetchone()


def can_read(db, doc_id, user_id):
    return db.execute("SELECT 1 FROM documents WHERE id=? AND (owner_id=? OR EXISTS(SELECT 1 FROM shares WHERE document_id=? AND user_id=?))", (doc_id, user_id, doc_id, user_id)).fetchone() is not None


def doc_json(db, row, current_user):
    owner = user_row(db, row["owner_id"])
    shares = db.execute("SELECT u.id,u.name,u.email FROM shares s JOIN users u ON u.id=s.user_id WHERE s.document_id=? ORDER BY u.name", (row["id"],)).fetchall()
    return {"id": row["id"], "title": row["title"], "content": row["content"], "revision": row["revision"], "owner": dict(owner), "sharedWith": [dict(x) for x in shares], "updatedAt": row["updated_at"], "access": "owned" if row["owner_id"] == current_user else "shared", "canEdit": True}


class Handler(SimpleHTTPRequestHandler):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=str(ROOT / "static"), **kwargs)

    def log_message(self, fmt, *args):
        if os.environ.get("DOCS_LOG", "") == "1":
            super().log_message(fmt, *args)

    def end_headers(self):
        self.send_header("Cache-Control", "no-store")
        super().end_headers()

    def json_response(self, data, status=200):
        body = json.dumps(data, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def body_json(self):
        try:
            length = int(self.headers.get("Content-Length", "0"))
        except ValueError:
            raise ValueError("Request has an invalid content length.")
        if length < 0 or length > MAX_BODY:
            raise ValueError("Request must be between 0 bytes and 1 MB.")
        try:
            payload = json.loads(self.rfile.read(length) or b"{}")
        except (json.JSONDecodeError, UnicodeDecodeError):
            raise ValueError("Request body must be valid JSON.")
        if not isinstance(payload, dict):
            raise ValueError("Request body must be a JSON object.")
        return payload

    def current_user(self, db):
        user_id = self.headers.get("X-Demo-User", "deepak")
        user = user_row(db, user_id)
        if not user:
            raise ValueError("Choose a valid demo account.")
        return user_id

    def do_GET(self):
        path = urlparse(self.path).path
        if path.startswith("/api/"):
            with connect() as db:
                try:
                    current = self.current_user(db)
                except ValueError as exc:
                    return self.json_response({"error": str(exc)}, 400)
                if path == "/api/users":
                    return self.json_response([dict(u) for u in db.execute("SELECT id,name,email FROM users ORDER BY name")])
                if path == "/api/documents":
                    rows = db.execute("SELECT d.* FROM documents d WHERE d.owner_id=? OR EXISTS(SELECT 1 FROM shares s WHERE s.document_id=d.id AND s.user_id=?) ORDER BY d.updated_at DESC, d.title COLLATE NOCASE", (current, current)).fetchall()
                    return self.json_response([doc_json(db, row, current) for row in rows])
                match = re.fullmatch(r"/api/documents/([\w-]+)", path)
                if match:
                    row = db.execute("SELECT * FROM documents WHERE id=?", (match.group(1),)).fetchone()
                    if not row or not can_read(db, row["id"], current):
                        return self.json_response({"error": "Document not found or not shared with this account."}, 404)
                    return self.json_response(doc_json(db, row, current))
                return self.json_response({"error": "Not found."}, 404)
        return super().do_GET()

    def do_POST(self):
        path = urlparse(self.path).path
        if not path.startswith("/api/"):
            return self.json_response({"error": "Not found."}, 404)
        try:
            payload = self.body_json()
            with connect() as db:
                current = self.current_user(db)
                if path == "/api/documents":
                    title = str(payload.get("title", "Untitled document")).strip()[:120] or "Untitled document"
                    content = sanitize_html(str(payload.get("content", "")))[:500_000]
                    import uuid
                    doc_id = uuid.uuid4().hex[:12]
                    db.execute("INSERT INTO documents(id,title,content,owner_id) VALUES(?,?,?,?)", (doc_id, title, content, current))
                    return self.json_response(doc_json(db, db.execute("SELECT * FROM documents WHERE id=?", (doc_id,)).fetchone(), current), 201)
                match = re.fullmatch(r"/api/documents/([\w-]+)/share", path)
                if match:
                    doc_id = match.group(1)
                    doc = db.execute("SELECT * FROM documents WHERE id=? AND owner_id=?", (doc_id, current)).fetchone()
                    if not doc:
                        return self.json_response({"error": "Only the owner can manage sharing."}, 403)
                    target = str(payload.get("userId", ""))
                    if target == current or not user_row(db, target):
                        return self.json_response({"error": "Choose another valid demo user."}, 400)
                    db.execute("INSERT OR IGNORE INTO shares(document_id,user_id) VALUES(?,?)", (doc_id, target))
                    return self.json_response(doc_json(db, db.execute("SELECT * FROM documents WHERE id=?", (doc_id,)).fetchone(), current))
                return self.json_response({"error": "Not found."}, 404)
        except ValueError as exc:
            return self.json_response({"error": str(exc)}, 400)
        except sqlite3.Error:
            return self.json_response({"error": "The document could not be saved. Please try again."}, 500)

    def do_PUT(self):
        match = re.fullmatch(r"/api/documents/([\w-]+)", urlparse(self.path).path)
        if not match:
            return self.json_response({"error": "Not found."}, 404)
        try:
            payload = self.body_json()
            with connect() as db:
                current = self.current_user(db)
                doc_id = match.group(1)
                if not can_read(db, doc_id, current):
                    return self.json_response({"error": "Document not found or not shared with this account."}, 404)
                db.execute("BEGIN IMMEDIATE")
                row = db.execute("SELECT * FROM documents WHERE id=?", (doc_id,)).fetchone()
                expected_revision = payload.get("revision", row["revision"])
                if not isinstance(expected_revision, int) or expected_revision != row["revision"]:
                    return self.json_response({"error": "This document changed in another tab.", "current": doc_json(db, row, current)}, 409)
                title = str(payload.get("title", "Untitled document")).strip()[:120] or "Untitled document"
                content = sanitize_html(str(payload.get("content", "")))[:500_000]
                cursor = db.execute("UPDATE documents SET title=?,content=?,updated_at=datetime('now'),revision=revision+1 WHERE id=? AND revision=?", (title, content, doc_id, expected_revision))
                if cursor.rowcount != 1:
                    row = db.execute("SELECT * FROM documents WHERE id=?", (doc_id,)).fetchone()
                    return self.json_response({"error": "This document changed in another tab.", "current": doc_json(db, row, current)}, 409)
                row = db.execute("SELECT * FROM documents WHERE id=?", (doc_id,)).fetchone()
                return self.json_response(doc_json(db, row, current))
        except ValueError as exc:
            return self.json_response({"error": str(exc)}, 400)
        except sqlite3.Error:
            return self.json_response({"error": "The document could not be saved. Please try again."}, 500)

    def do_DELETE(self):
        match = re.fullmatch(r"/api/documents/([\w-]+)/share/([\w-]+)", urlparse(self.path).path)
        if not match:
            return self.json_response({"error": "Not found."}, 404)
        try:
            with connect() as db:
                current = self.current_user(db)
                doc_id, target = match.groups()
                if not db.execute("SELECT 1 FROM documents WHERE id=? AND owner_id=?", (doc_id, current)).fetchone():
                    return self.json_response({"error": "Only the owner can manage sharing."}, 403)
                db.execute("DELETE FROM shares WHERE document_id=? AND user_id=?", (doc_id, target))
                return self.json_response({"ok": True})
        except ValueError as exc:
            return self.json_response({"error": str(exc)}, 400)
        except sqlite3.Error:
            return self.json_response({"error": "Access could not be updated. Please try again."}, 500)

    def do_OPTIONS(self):
        return self.json_response({"error": "Not found."}, 404)


def main():
    init_db()
    host = os.environ.get("HOST", "127.0.0.1")
    port = int(os.environ.get("PORT", "8000"))
    server = ThreadingHTTPServer((host, port), Handler)
    print(f"Ajaia Docs is running at http://{host}:{port}")
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("\nStopping Ajaia Docs.")
    finally:
        server.server_close()


if __name__ == "__main__":
    main()
