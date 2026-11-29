# ============================================================
# projects_store.py
# Shared team workspace: projects, revisions, team members,
# comments, approval status and an activity log, stored in a
# SQLite file (Python's built-in sqlite3 — no extra install).
#
# IMPORTANT: there is no login yet. People pick their name from
# the team list, and anyone who can reach the server can read
# and change projects. Do not expose this server to the public
# internet until authentication is added.
# ============================================================

import json
import os
from contextlib import contextmanager
import sqlite3
import threading
import time
import uuid

DB_PATH = os.environ.get("ARCHITECH_DB", os.path.join(os.path.dirname(os.path.abspath(__file__)), "architech.db"))

# Approval workflow. Approved and issued revisions are locked.
STATUSES = ["Draft", "In review", "Approved", "Issued for construction"]
LOCKED_STATUSES = {"Approved", "Issued for construction"}
ALLOWED_MOVES = {
    "Draft": {"In review"},
    "In review": {"Draft", "Approved"},
    "Approved": {"Draft", "Issued for construction"},
    "Issued for construction": {"Draft"},
}
ROLES = ["Architect", "Structural engineer", "Quantity surveyor", "Site engineer",
         "Project manager", "Contractor", "Client", "Other"]
INFO_FIELDS = ["client", "site_address", "plot_no", "project_code", "architect", "engineer",
               "prepared_by", "checked_by", "approved_by", "drawing_no"]

MAX_TEXT = 2000
MAX_NAME = 120

_lock = threading.Lock()


def _now():
    return int(time.time())


def _connect():
    conn = sqlite3.connect(DB_PATH)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA foreign_keys = ON")
    return conn


@contextmanager
def _db():
    """One connection per operation: committed on success, always closed."""
    conn = _connect()
    try:
        yield conn
        conn.commit()
    except Exception:
        conn.rollback()
        raise
    finally:
        conn.close()


def init_db():
    with _db() as c:
        c.executescript("""
        CREATE TABLE IF NOT EXISTS projects (
            id TEXT PRIMARY KEY, name TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'Draft',
            info TEXT NOT NULL DEFAULT '{}', latest_rev INTEGER NOT NULL DEFAULT 0,
            created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
        );
        CREATE TABLE IF NOT EXISTS revisions (
            project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
            rev INTEGER NOT NULL, author TEXT NOT NULL, note TEXT NOT NULL,
            data TEXT NOT NULL, summary TEXT NOT NULL DEFAULT '{}', created_at INTEGER NOT NULL,
            PRIMARY KEY (project_id, rev)
        );
        CREATE TABLE IF NOT EXISTS members (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
            name TEXT NOT NULL, role TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS comments (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
            rev INTEGER NOT NULL, author TEXT NOT NULL, assignee TEXT NOT NULL DEFAULT '',
            text TEXT NOT NULL, x INTEGER, z INTEGER, floor INTEGER NOT NULL DEFAULT 0, status TEXT NOT NULL DEFAULT 'Open',
            created_at INTEGER NOT NULL, resolved_by TEXT, resolved_at INTEGER
        );
        CREATE TABLE IF NOT EXISTS activity (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
            at INTEGER NOT NULL, actor TEXT NOT NULL, action TEXT NOT NULL, detail TEXT NOT NULL DEFAULT ''
        );
        """)
        # Databases created before comments had a floor.
        cols = {r["name"] for r in c.execute("PRAGMA table_info(comments)")}
        if "floor" not in cols:
            c.execute("ALTER TABLE comments ADD COLUMN floor INTEGER NOT NULL DEFAULT 0")


class StoreError(Exception):
    """An error with an HTTP status the API should return."""
    def __init__(self, message, status=400, extra=None):
        super().__init__(message)
        self.status = status
        self.extra = extra or {}


def _text(value, field, required=True, limit=MAX_TEXT):
    if value is None or (isinstance(value, str) and not value.strip()):
        if required:
            raise StoreError(f"'{field}' is required.")
        return ""
    if not isinstance(value, str):
        raise StoreError(f"'{field}' must be text.")
    value = value.strip()
    if len(value) > limit:
        raise StoreError(f"'{field}' is too long (max {limit} characters).")
    return value


def _clean_info(info):
    if info is None:
        return {}
    if not isinstance(info, dict):
        raise StoreError("'info' must be an object.")
    return {k: _text(info.get(k), k, required=False, limit=300) for k in INFO_FIELDS if k in info}


def _log(c, project_id, actor, action, detail=""):
    c.execute("INSERT INTO activity (project_id, at, actor, action, detail) VALUES (?, ?, ?, ?, ?)",
              (project_id, _now(), actor, action, detail[:500]))


def _project_row(c, project_id):
    row = c.execute("SELECT * FROM projects WHERE id = ?", (project_id,)).fetchone()
    if not row:
        raise StoreError("Project not found.", 404)
    return row


def _project_dict(row, total=None):
    return {
        "id": row["id"], "name": row["name"], "status": row["status"],
        "locked": row["status"] in LOCKED_STATUSES,
        "info": json.loads(row["info"]), "latest_rev": row["latest_rev"],
        "created_at": row["created_at"], "updated_at": row["updated_at"],
        **({"summary": total} if total is not None else {}),
    }


# ── Projects ────────────────────────────────────────────────

def list_projects():
    with _db() as c:
        rows = c.execute("SELECT * FROM projects ORDER BY updated_at DESC").fetchall()
        out = []
        for r in rows:
            rev = c.execute("SELECT summary FROM revisions WHERE project_id = ? AND rev = ?",
                            (r["id"], r["latest_rev"])).fetchone()
            open_comments = c.execute("SELECT COUNT(*) FROM comments WHERE project_id = ? AND status = 'Open'",
                                      (r["id"],)).fetchone()[0]
            d = _project_dict(r, json.loads(rev["summary"]) if rev else {})
            d["open_comments"] = open_comments
            out.append(d)
        return out


def create_project(name, author, data, summary=None, info=None, members=None):
    name = _text(name, "name", limit=MAX_NAME)
    author = _text(author, "author", limit=MAX_NAME)
    if not isinstance(data, dict):
        raise StoreError("'data' must be the project model.")
    pid = uuid.uuid4().hex[:12]
    now = _now()
    with _lock, _db() as c:
        c.execute("INSERT INTO projects (id, name, status, info, latest_rev, created_at, updated_at) "
                  "VALUES (?, ?, 'Draft', ?, 1, ?, ?)", (pid, name, json.dumps(_clean_info(info)), now, now))
        c.execute("INSERT INTO revisions (project_id, rev, author, note, data, summary, created_at) "
                  "VALUES (?, 1, ?, ?, ?, ?, ?)",
                  (pid, author, "Project created", json.dumps(data), json.dumps(summary or {}), now))
        for m in members or [{"name": author, "role": "Architect"}]:
            c.execute("INSERT INTO members (project_id, name, role) VALUES (?, ?, ?)",
                      (pid, _text(m.get("name"), "member name", limit=MAX_NAME), _role(m.get("role"))))
        _log(c, pid, author, "created the project", name)
    return get_project(pid)


def get_project(project_id, rev=None):
    with _db() as c:
        p = _project_row(c, project_id)
        rev = rev or p["latest_rev"]
        r = c.execute("SELECT * FROM revisions WHERE project_id = ? AND rev = ?", (project_id, rev)).fetchone()
        if not r:
            raise StoreError("Revision not found.", 404)
        d = _project_dict(p)
        d["revision"] = {"rev": r["rev"], "author": r["author"], "note": r["note"],
                         "created_at": r["created_at"], "data": json.loads(r["data"]),
                         "summary": json.loads(r["summary"])}
        d["members"] = list_members(project_id, c)
        return d


def update_project(project_id, author, name=None, info=None):
    author = _text(author, "author", limit=MAX_NAME)
    with _lock, _db() as c:
        p = _project_row(c, project_id)
        changes = []
        if name is not None:
            name = _text(name, "name", limit=MAX_NAME)
            c.execute("UPDATE projects SET name = ? WHERE id = ?", (name, project_id))
            changes.append(f"name → {name}")
        if info is not None:
            merged = {**json.loads(p["info"]), **_clean_info(info)}
            c.execute("UPDATE projects SET info = ? WHERE id = ?", (json.dumps(merged), project_id))
            changes.append("project details")
        c.execute("UPDATE projects SET updated_at = ? WHERE id = ?", (_now(), project_id))
        _log(c, project_id, author, "updated", ", ".join(changes))
    return get_project(project_id)


def delete_project(project_id, author):
    _text(author, "author", limit=MAX_NAME)
    with _lock, _db() as c:
        p = _project_row(c, project_id)
        if p["status"] in LOCKED_STATUSES:
            raise StoreError("Approved projects cannot be deleted. Move it back to Draft first.", 423)
        c.execute("DELETE FROM projects WHERE id = ?", (project_id,))


# ── Revisions ───────────────────────────────────────────────

def save_revision(project_id, author, note, data, base_rev, summary=None):
    author = _text(author, "author", limit=MAX_NAME)
    note = _text(note, "note", limit=500)
    if not isinstance(data, dict):
        raise StoreError("'data' must be the project model.")
    if isinstance(base_rev, bool) or not isinstance(base_rev, int):
        raise StoreError("'base_rev' must be the revision number you started from.")
    with _lock, _db() as c:
        p = _project_row(c, project_id)
        if p["status"] in LOCKED_STATUSES:
            raise StoreError(f"This project is {p['status']} and locked. Move it back to Draft to make changes.", 423)
        if base_rev != p["latest_rev"]:
            latest = c.execute("SELECT author, note, created_at FROM revisions WHERE project_id = ? AND rev = ?",
                               (project_id, p["latest_rev"])).fetchone()
            raise StoreError(
                f"Someone saved a newer revision (Rev {p['latest_rev']} by {latest['author']}: \"{latest['note']}\") "
                f"after you opened Rev {base_rev}.", 409,
                {"latest_rev": p["latest_rev"], "latest_author": latest["author"], "latest_note": latest["note"]})
        rev = p["latest_rev"] + 1
        now = _now()
        c.execute("INSERT INTO revisions (project_id, rev, author, note, data, summary, created_at) "
                  "VALUES (?, ?, ?, ?, ?, ?, ?)",
                  (project_id, rev, author, note, json.dumps(data), json.dumps(summary or {}), now))
        c.execute("UPDATE projects SET latest_rev = ?, updated_at = ? WHERE id = ?", (rev, now, project_id))
        _log(c, project_id, author, f"saved Rev {rev}", note)
    return {"rev": rev, "created_at": now}


def list_revisions(project_id):
    with _db() as c:
        _project_row(c, project_id)
        rows = c.execute("SELECT rev, author, note, summary, created_at FROM revisions "
                         "WHERE project_id = ? ORDER BY rev DESC", (project_id,)).fetchall()
        return [{"rev": r["rev"], "author": r["author"], "note": r["note"],
                 "summary": json.loads(r["summary"]), "created_at": r["created_at"]} for r in rows]


def get_revision_data(project_id, rev):
    with _db() as c:
        r = c.execute("SELECT data FROM revisions WHERE project_id = ? AND rev = ?", (project_id, rev)).fetchone()
        if not r:
            raise StoreError(f"Revision {rev} not found.", 404)
        return json.loads(r["data"])


# ── Workflow ────────────────────────────────────────────────

def set_status(project_id, author, status, note=""):
    author = _text(author, "author", limit=MAX_NAME)
    note = _text(note, "note", required=False, limit=500)
    if status not in STATUSES:
        raise StoreError(f"Status must be one of: {', '.join(STATUSES)}.")
    with _lock, _db() as c:
        p = _project_row(c, project_id)
        if status not in ALLOWED_MOVES[p["status"]]:
            raise StoreError(f"Cannot move from {p['status']} to {status}.", 409)
        c.execute("UPDATE projects SET status = ?, updated_at = ? WHERE id = ?", (status, _now(), project_id))
        _log(c, project_id, author, f"moved Rev {p['latest_rev']} to {status}", note)
    return get_project(project_id)


# ── Team ────────────────────────────────────────────────────

def _role(role):
    if role not in ROLES:
        raise StoreError(f"Role must be one of: {', '.join(ROLES)}.")
    return role


def list_members(project_id, c=None):
    own = c is None
    c = c or _connect()
    try:
        rows = c.execute("SELECT id, name, role FROM members WHERE project_id = ? ORDER BY id", (project_id,)).fetchall()
        return [dict(r) for r in rows]
    finally:
        if own:
            c.close()


def add_member(project_id, author, name, role):
    author = _text(author, "author", limit=MAX_NAME)
    name = _text(name, "name", limit=MAX_NAME)
    role = _role(role)
    with _lock, _db() as c:
        _project_row(c, project_id)
        if c.execute("SELECT 1 FROM members WHERE project_id = ? AND lower(name) = lower(?)", (project_id, name)).fetchone():
            raise StoreError(f"{name} is already on the team.", 409)
        c.execute("INSERT INTO members (project_id, name, role) VALUES (?, ?, ?)", (project_id, name, role))
        _log(c, project_id, author, "added team member", f"{name} ({role})")
    return list_members(project_id)


def remove_member(project_id, author, member_id):
    author = _text(author, "author", limit=MAX_NAME)
    with _lock, _db() as c:
        _project_row(c, project_id)
        row = c.execute("SELECT name, role FROM members WHERE id = ? AND project_id = ?", (member_id, project_id)).fetchone()
        if not row:
            raise StoreError("Team member not found.", 404)
        if c.execute("SELECT COUNT(*) FROM members WHERE project_id = ?", (project_id,)).fetchone()[0] <= 1:
            raise StoreError("A project needs at least one team member.", 409)
        c.execute("DELETE FROM members WHERE id = ?", (member_id,))
        _log(c, project_id, author, "removed team member", f"{row['name']} ({row['role']})")
    return list_members(project_id)


# ── Comments (pinned on the plan) ───────────────────────────

def list_comments(project_id):
    with _db() as c:
        _project_row(c, project_id)
        rows = c.execute("SELECT * FROM comments WHERE project_id = ? ORDER BY id", (project_id,)).fetchall()
        return [dict(r) for r in rows]


def add_comment(project_id, author, text, rev, x=None, z=None, assignee="", floor=0):
    author = _text(author, "author", limit=MAX_NAME)
    text = _text(text, "text")
    assignee = _text(assignee, "assignee", required=False, limit=MAX_NAME)
    if isinstance(floor, bool) or not isinstance(floor, int) or not 0 <= floor <= 3:
        raise StoreError("'floor' must be 0 to 3.")
    for v, f in ((x, "x"), (z, "z")):
        if v is not None and (isinstance(v, bool) or not isinstance(v, int)):
            raise StoreError(f"'{f}' must be a whole number.")
    with _lock, _db() as c:
        p = _project_row(c, project_id)
        rev = rev if isinstance(rev, int) and not isinstance(rev, bool) else p["latest_rev"]
        cur = c.execute("INSERT INTO comments (project_id, rev, author, assignee, text, x, z, floor, status, created_at) "
                        "VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'Open', ?)", (project_id, rev, author, assignee, text, x, z, floor, _now()))
        _log(c, project_id, author, "commented" + (f" for {assignee}" if assignee else ""), text[:120])
        cid = cur.lastrowid
    return next(cm for cm in list_comments(project_id) if cm["id"] == cid)


def set_comment_status(project_id, comment_id, author, status):
    author = _text(author, "author", limit=MAX_NAME)
    if status not in ("Open", "Resolved"):
        raise StoreError("Comment status must be Open or Resolved.")
    with _lock, _db() as c:
        _project_row(c, project_id)
        row = c.execute("SELECT text FROM comments WHERE id = ? AND project_id = ?", (comment_id, project_id)).fetchone()
        if not row:
            raise StoreError("Comment not found.", 404)
        if status == "Resolved":
            c.execute("UPDATE comments SET status = 'Resolved', resolved_by = ?, resolved_at = ? WHERE id = ?",
                      (author, _now(), comment_id))
        else:
            c.execute("UPDATE comments SET status = 'Open', resolved_by = NULL, resolved_at = NULL WHERE id = ?",
                      (comment_id,))
        _log(c, project_id, author, "resolved a comment" if status == "Resolved" else "reopened a comment", row["text"][:120])
    return list_comments(project_id)


def list_activity(project_id, limit=100):
    with _db() as c:
        _project_row(c, project_id)
        rows = c.execute("SELECT at, actor, action, detail FROM activity WHERE project_id = ? "
                         "ORDER BY id DESC LIMIT ?", (project_id, limit)).fetchall()
        return [dict(r) for r in rows]
