"""API and migration tests. Run with: pytest -q

Each test gets a fresh SQLite file, so they are independent and need no running server,
Telegram bot or LLM.
"""
import asyncio
import importlib
import sqlite3
import sys
from datetime import date, timedelta
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))

# Schema as shipped in 1.x (schema version 4), used to check the upgrade path.
V4_SCHEMA = """
CREATE TABLE projects (
    id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, description TEXT,
    context TEXT NOT NULL CHECK(context IN ('pro', 'perso', 'family', 'community')),
    status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('active', 'on_hold', 'completed', 'archived')),
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP, updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP);
CREATE TABLE tasks (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    project_id INTEGER REFERENCES projects(id) ON DELETE SET NULL,
    parent_task_id INTEGER REFERENCES tasks(id) ON DELETE CASCADE,
    title TEXT NOT NULL, description TEXT,
    context TEXT NOT NULL CHECK(context IN ('pro', 'perso', 'family', 'community')),
    status TEXT NOT NULL DEFAULT 'backlog' CHECK(status IN ('backlog', 'todo', 'in_progress', 'blocked', 'done', 'cancelled')),
    priority TEXT NOT NULL DEFAULT 'medium' CHECK(priority IN ('critical', 'high', 'medium', 'low', 'someday')),
    due_date DATE, assigned_to TEXT,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP, updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    completed_at TIMESTAMP,
    recurrence TEXT CHECK(recurrence IN ('daily', 'weekly', 'monthly', 'yearly')));
CREATE TABLE task_tags (task_id INTEGER NOT NULL REFERENCES tasks(id) ON DELETE CASCADE, tag TEXT NOT NULL, PRIMARY KEY (task_id, tag));
CREATE TABLE notes (id INTEGER PRIMARY KEY AUTOINCREMENT, task_id INTEGER, project_id INTEGER, content TEXT NOT NULL,
    source TEXT DEFAULT 'telegram' CHECK(source IN ('telegram', 'web', 'import')), created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP);
CREATE TABLE inbox (id INTEGER PRIMARY KEY AUTOINCREMENT, raw_message TEXT NOT NULL, telegram_message_id INTEGER,
    parsed_json TEXT, processing_status TEXT DEFAULT 'pending', created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    processed_at TIMESTAMP, llm_raw_output TEXT);
CREATE TABLE telegram_log (id INTEGER PRIMARY KEY AUTOINCREMENT, direction TEXT NOT NULL CHECK(direction IN ('in', 'out')),
    user_id INTEGER, chat_id INTEGER, message_text TEXT NOT NULL, handler TEXT, created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP);
CREATE TABLE schema_version (version INTEGER PRIMARY KEY);
INSERT INTO schema_version (version) VALUES (4);
"""


def _load_app(monkeypatch, db_path, **env):
    """Import the app against a given DB file and environment, from scratch."""
    monkeypatch.setenv("TASKTRACKER_DB", str(db_path))
    monkeypatch.setenv("TASKTRACKER_TELEGRAM_TOKEN", "")
    for k, v in env.items():
        monkeypatch.setenv(k, v)
    for mod in [m for m in list(sys.modules) if m in ("config", "database", "main", "models")
                or m.startswith(("routers", "services"))]:
        del sys.modules[mod]
    return importlib.import_module("main")


@pytest.fixture
def client(tmp_path, monkeypatch):
    from fastapi.testclient import TestClient
    main = _load_app(monkeypatch, tmp_path / "t.db")
    with TestClient(main.app) as c:
        yield c


def _task(client, **kw):
    body = {"title": "t", "context": "perso", "status": "todo", **kw}
    r = client.post("/api/tasks", json=body)
    assert r.status_code == 201, r.text
    return r.json()


def test_fresh_install_is_current_schema(tmp_path, monkeypatch):
    main = _load_app(monkeypatch, tmp_path / "fresh.db")
    asyncio.run(main.init_db())
    con = sqlite3.connect(tmp_path / "fresh.db")
    assert con.execute("SELECT version FROM schema_version").fetchone()[0] == 6
    cols = {r[1] for r in con.execute("PRAGMA table_info(tasks)")}
    assert {"recurrence", "recurrence_interval"} <= cols
    assert not {"claimed_by", "vault_note_path"} & cols
    tables = {r[0] for r in con.execute("SELECT name FROM sqlite_master WHERE type='table'")}
    assert {"activity", "task_links"} <= tables


def test_upgrade_from_1x_keeps_data(tmp_path, monkeypatch):
    db = tmp_path / "old.db"
    con = sqlite3.connect(db)
    con.executescript(V4_SCHEMA)
    con.execute("INSERT INTO projects (name, context) VALUES ('Garden', 'community')")
    con.execute("INSERT INTO tasks (title, context, status, project_id, recurrence) "
                "VALUES ('Water plants', 'community', 'todo', 1, 'weekly')")
    con.execute("INSERT INTO task_tags VALUES (1, 'outdoor')")
    con.commit()
    con.close()

    main = _load_app(monkeypatch, db)
    asyncio.run(main.init_db())

    con = sqlite3.connect(db)
    assert con.execute("SELECT version FROM schema_version").fetchone()[0] == 6
    assert con.execute("SELECT title, context, recurrence FROM tasks").fetchall() == [
        ("Water plants", "community", "weekly")]
    assert con.execute("SELECT name FROM projects").fetchall() == [("Garden",)]
    assert con.execute("SELECT tag FROM task_tags").fetchall() == [("outdoor",)]
    con.execute("UPDATE projects SET status = 'sustainment'")  # new status accepted
    con.execute("UPDATE tasks SET recurrence_interval = 2")    # new column present
    con.commit()


def test_task_crud_and_activity(client):
    t = _task(client, title="Buy milk", tags=["Shopping"], priority="high")
    assert t["tags"] == ["shopping"]
    r = client.put(f"/api/tasks/{t['id']}?actor=tester", json={"status": "in_progress"})
    assert r.json()["status"] == "in_progress"
    acts = client.get(f"/api/activity?task_id={t['id']}").json()
    assert {a["action"] for a in acts} >= {"created", "updated"}
    assert any(a["actor"] == "tester" for a in acts)
    assert client.delete(f"/api/tasks/{t['id']}").status_code == 200
    assert client.get(f"/api/tasks/{t['id']}").json()["status"] == "cancelled"


def test_recurring_done_clones_with_interval(client):
    due = date(2026, 1, 31)
    t = _task(client, recurrence="monthly", recurrence_interval=1, due_date=due.isoformat(), tags=["bills"])
    r = client.post(f"/api/tasks/{t['id']}/done").json()
    nxt = client.get(f"/api/tasks/{r['next_task_id']}").json()
    assert nxt["due_date"] == "2026-02-28"  # day clamped to the end of the month
    assert nxt["tags"] == ["bills"] and nxt["status"] == "todo"
    # Completing again is a no-op, no second clone
    again = client.post(f"/api/tasks/{t['id']}/done").json()
    assert again["next_task_id"] is None


def test_blocker_done_unblocks_dependent(client):
    a = _task(client, title="Order parts")
    b = _task(client, title="Repair bike", status="blocked")
    assert client.post(f"/api/tasks/{a['id']}/links", json={"to_task_id": b["id"]}).status_code == 201
    r = client.post(f"/api/tasks/{a['id']}/done").json()
    assert r["unblocked_ids"] == [b["id"]]
    assert client.get(f"/api/tasks/{b['id']}").json()["status"] == "todo"


def test_parent_auto_close_only_when_tagged(client):
    p1 = _task(client, title="Plain parent")
    c1 = _task(client, parent_task_id=p1["id"])
    r = client.post(f"/api/tasks/{c1['id']}/done").json()
    assert r["parent_ready_id"] == p1["id"] and r["advanced_parent_id"] is None
    p2 = _task(client, title="Auto parent", tags=["auto-close"])
    c2 = _task(client, parent_task_id=p2["id"])
    r = client.post(f"/api/tasks/{c2['id']}/done").json()
    assert r["advanced_parent_id"] == p2["id"]
    assert client.get(f"/api/tasks/{p2['id']}").json()["status"] == "done"


def test_snooze_and_search(client):
    t = _task(client, title="Renew passport", due_date=date.today().isoformat())
    r = client.post(f"/api/tasks/{t['id']}/snooze", json={"days": 3})
    assert r.json()["due_date"] == (date.today() + timedelta(days=3)).isoformat()
    assert [x["id"] for x in client.get("/api/tasks?search=passport").json()] == [t["id"]]
    assert [x["id"] for x in client.get(f"/api/tasks?search=%23{t['id']}").json()] == [t["id"]]


def test_projects_and_exports(client):
    p = client.post("/api/projects", json={"name": "Garden", "context": "community"}).json()
    _task(client, title="Plant tulips", project_id=p["id"])
    assert len(client.get(f"/api/projects/{p['id']}/tasks").json()) == 1
    assert client.put(f"/api/projects/{p['id']}", json={"status": "sustainment"}).status_code == 200
    review = client.get("/api/export/review").json()
    assert review["markdown"].startswith("---") and review["filename"].endswith(".md")
    z = client.get("/api/export/markdown")
    assert z.status_code == 200 and z.content[:2] == b"PK"
    assert client.get("/api/stats").status_code == 200
    assert client.get("/api/stats/velocity").status_code == 200


def test_web_shell_is_served(client):
    assert "TaskTracker" in client.get("/").text
    assert client.get("/manifest.json").status_code == 200
    assert client.get("/service-worker.js").headers["service-worker-allowed"] == "/"


def test_auth_off_by_default(client):
    assert client.get("/api/tasks").status_code == 200


def test_auth_requires_token_when_on(tmp_path, monkeypatch):
    from fastapi.testclient import TestClient
    main = _load_app(monkeypatch, tmp_path / "a.db",
                     TASKTRACKER_REQUIRE_AUTH="true", TASKTRACKER_API_TOKEN="s3cret-token")
    with TestClient(main.app) as c:
        assert c.get("/api/tasks").status_code == 401
        assert c.get("/api/tasks", headers={"Authorization": "Bearer wrong"}).status_code == 401
        ok = c.get("/api/tasks", headers={"Authorization": "Bearer s3cret-token"})
        assert ok.status_code == 200
        assert c.get("/").status_code == 200  # the app shell stays public
