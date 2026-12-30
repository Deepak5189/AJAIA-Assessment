import tempfile
import unittest
from pathlib import Path

import server


class DocumentAccessTests(unittest.TestCase):
    def setUp(self):
        self.temp_dir = tempfile.TemporaryDirectory()
        self.old_db_path = server.DB_PATH
        server.DB_PATH = Path(self.temp_dir.name) / "test.sqlite3"
        server.init_db()
        self.doc_id = "private-note"
        with server.connect() as db:
            db.execute("INSERT INTO documents(id,title,content,owner_id) VALUES(?,?,?,?)",
                       (self.doc_id, "Private note", "<p>Draft</p>", "deepak"))

    def tearDown(self):
        server.DB_PATH = self.old_db_path
        self.temp_dir.cleanup()

    def test_share_grants_access_and_persists(self):
        with server.connect() as db:
            self.assertFalse(server.can_read(db, self.doc_id, "maya"))
            db.execute("INSERT INTO shares(document_id,user_id) VALUES(?,?)", (self.doc_id, "maya"))
        with server.connect() as db:
            self.assertTrue(server.can_read(db, self.doc_id, "maya"))
            row = db.execute("SELECT title,content FROM documents WHERE id=?", (self.doc_id,)).fetchone()
            self.assertEqual((row["title"], row["content"]), ("Private note", "<p>Draft</p>"))

    def test_share_removal_revokes_access(self):
        with server.connect() as db:
            db.execute("INSERT INTO shares(document_id,user_id) VALUES(?,?)", (self.doc_id, "alex"))
            self.assertTrue(server.can_read(db, self.doc_id, "alex"))
            db.execute("DELETE FROM shares WHERE document_id=? AND user_id=?", (self.doc_id, "alex"))
        with server.connect() as db:
            self.assertFalse(server.can_read(db, self.doc_id, "alex"))

    def test_revision_guard_rejects_a_stale_save(self):
        with server.connect() as db:
            first = db.execute("UPDATE documents SET content=?,revision=revision+1 WHERE id=? AND revision=?",
                               ("<p>First edit</p>", self.doc_id, 1))
            stale = db.execute("UPDATE documents SET content=?,revision=revision+1 WHERE id=? AND revision=?",
                               ("<p>Stale edit</p>", self.doc_id, 1))
            self.assertEqual(first.rowcount, 1)
            self.assertEqual(stale.rowcount, 0)
        with server.connect() as db:
            row = db.execute("SELECT content,revision FROM documents WHERE id=?", (self.doc_id,)).fetchone()
            self.assertEqual((row["content"], row["revision"]), ("<p>First edit</p>", 2))

    def test_sanitizer_keeps_formatting_and_removes_active_content(self):
        cleaned = server.sanitize_html('<h2 onclick="alert(1)">Plan</h2><script>alert(2)</script><p><u>Next</u><img src=x onerror="alert(3)"></p>')
        self.assertEqual(cleaned, "<h2>Plan</h2><p><u>Next</u></p>")
        self.assertNotIn("script", cleaned)
        self.assertNotIn("onclick", cleaned)

    def test_sanitizer_preserves_only_supported_font_sizes(self):
        cleaned = server.sanitize_html('<span style="font-size: 18px; color: red">Selected</span><span style="font-size: 90px">Too big</span>')
        self.assertEqual(cleaned, '<span style="font-size: 18px;">Selected</span>Too big')


if __name__ == "__main__":
    unittest.main()
