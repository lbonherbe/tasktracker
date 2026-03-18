import aiosqlite
from pathlib import Path
from config import DB_PATH

SCHEMA_VERSION = 4

SCHEMA_SQL = """
CREATE TABLE IF NOT EXISTS projects (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    description TEXT,
    context TEXT NOT NULL CHECK(context IN ('pro', 'perso', 'family', 'community')),
    status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('active', 'on_hold', 'completed', 'archived')),
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS tasks (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    project_id INTEGER REFERENCES projects(id) ON DELETE SET NULL,
    parent_task_id INTEGER REFERENCES tasks(id) ON DELETE CASCADE,
    title TEXT NOT NULL,
    description TEXT,
    context TEXT NOT NULL CHECK(context IN ('pro', 'perso', 'family', 'community')),
    status TEXT NOT NULL DEFAULT 'backlog' CHECK(status IN ('backlog', 'todo', 'in_progress', 'blocked', 'done', 'cancelled')),
    priority TEXT NOT NULL DEFAULT 'medium' CHECK(priority IN ('critical', 'high', 'medium', 'low', 'someday')),
    due_date DATE,
    assigned_to TEXT,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    completed_at TIMESTAMP
);

CREATE TABLE IF NOT EXISTS task_tags (
    task_id INTEGER NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
    tag TEXT NOT NULL,
    PRIMARY KEY (task_id, tag)
);

CREATE TABLE IF NOT EXISTS notes (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    task_id INTEGER REFERENCES tasks(id) ON DELETE CASCADE,
    project_id INTEGER REFERENCES projects(id) ON DELETE CASCADE,
    content TEXT NOT NULL,
    source TEXT DEFAULT 'telegram' CHECK(source IN ('telegram', 'web', 'import')),
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS inbox (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    raw_message TEXT NOT NULL,
    telegram_message_id INTEGER,
    parsed_json TEXT,
    processing_status TEXT DEFAULT 'pending' CHECK(processing_status IN ('pending', 'processed', 'failed', 'manual_review')),
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    processed_at TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_tasks_status ON tasks(status);
CREATE INDEX IF NOT EXISTS idx_tasks_context ON tasks(context);
CREATE INDEX IF NOT EXISTS idx_tasks_priority ON tasks(priority);
CREATE INDEX IF NOT EXISTS idx_tasks_due_date ON tasks(due_date);
CREATE INDEX IF NOT EXISTS idx_tasks_project ON tasks(project_id);
CREATE INDEX IF NOT EXISTS idx_inbox_status ON inbox(processing_status);
CREATE INDEX IF NOT EXISTS idx_task_tags_tag ON task_tags(tag);
CREATE INDEX IF NOT EXISTS idx_notes_task ON notes(task_id);
CREATE INDEX IF NOT EXISTS idx_notes_project ON notes(project_id);

CREATE TABLE IF NOT EXISTS telegram_log (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    direction TEXT NOT NULL CHECK(direction IN ('in', 'out')),
    user_id INTEGER,
    chat_id INTEGER,
    message_text TEXT NOT NULL,
    handler TEXT,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_telegram_log_created ON telegram_log(created_at);
CREATE INDEX IF NOT EXISTS idx_telegram_log_direction ON telegram_log(direction);

CREATE TABLE IF NOT EXISTS schema_version (
    version INTEGER PRIMARY KEY
);
"""


async def get_db() -> aiosqlite.Connection:
    db = await aiosqlite.connect(DB_PATH)
    db.row_factory = aiosqlite.Row
    await db.execute("PRAGMA journal_mode=WAL")
    await db.execute("PRAGMA foreign_keys=ON")
    return db


async def init_db():
    db = await get_db()
    try:
        await db.executescript(SCHEMA_SQL)
        # Track schema version
        row = await db.execute_fetchall("SELECT version FROM schema_version")
        if not row:
            await db.execute(
                "INSERT INTO schema_version (version) VALUES (?)", (SCHEMA_VERSION,)
            )

        # Migrations
        current = row[0]["version"] if row else 0
        if current < 2:
            try:
                await db.execute(
                    "ALTER TABLE tasks ADD COLUMN recurrence TEXT CHECK(recurrence IN ('daily', 'weekly', 'monthly', 'yearly'))"
                )
            except Exception:
                pass  # Column already exists
            await db.execute(
                "UPDATE schema_version SET version = ?", (2,)
            )
            current = 2

        if current < 3:
            try:
                await db.execute(
                    "ALTER TABLE inbox ADD COLUMN llm_raw_output TEXT"
                )
            except Exception:
                pass  # Column already exists
            await db.execute(
                "UPDATE schema_version SET version = ?", (3,)
            )
            current = 3

        if current < 4:
            # Add 'community' to context CHECK constraints — requires table recreation
            # Projects table
            await db.execute("""
                CREATE TABLE IF NOT EXISTS projects_new (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    name TEXT NOT NULL,
                    description TEXT,
                    context TEXT NOT NULL CHECK(context IN ('pro', 'perso', 'family', 'community')),
                    status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('active', 'on_hold', 'completed', 'archived')),
                    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
                    updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
                )
            """)
            await db.execute("INSERT INTO projects_new SELECT * FROM projects")
            await db.execute("DROP TABLE projects")
            await db.execute("ALTER TABLE projects_new RENAME TO projects")

            # Tasks table
            await db.execute("""
                CREATE TABLE IF NOT EXISTS tasks_new (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    project_id INTEGER REFERENCES projects(id) ON DELETE SET NULL,
                    parent_task_id INTEGER REFERENCES tasks_new(id) ON DELETE CASCADE,
                    title TEXT NOT NULL,
                    description TEXT,
                    context TEXT NOT NULL CHECK(context IN ('pro', 'perso', 'family', 'community')),
                    status TEXT NOT NULL DEFAULT 'backlog' CHECK(status IN ('backlog', 'todo', 'in_progress', 'blocked', 'done', 'cancelled')),
                    priority TEXT NOT NULL DEFAULT 'medium' CHECK(priority IN ('critical', 'high', 'medium', 'low', 'someday')),
                    due_date DATE,
                    assigned_to TEXT,
                    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
                    updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
                    completed_at TIMESTAMP,
                    recurrence TEXT CHECK(recurrence IN ('daily', 'weekly', 'monthly', 'yearly'))
                )
            """)
            await db.execute("INSERT INTO tasks_new SELECT * FROM tasks")
            await db.execute("DROP TABLE tasks")
            await db.execute("ALTER TABLE tasks_new RENAME TO tasks")

            # Recreate indexes
            await db.execute("CREATE INDEX IF NOT EXISTS idx_tasks_status ON tasks(status)")
            await db.execute("CREATE INDEX IF NOT EXISTS idx_tasks_context ON tasks(context)")
            await db.execute("CREATE INDEX IF NOT EXISTS idx_tasks_priority ON tasks(priority)")
            await db.execute("CREATE INDEX IF NOT EXISTS idx_tasks_due_date ON tasks(due_date)")
            await db.execute("CREATE INDEX IF NOT EXISTS idx_tasks_project ON tasks(project_id)")

            await db.execute(
                "UPDATE schema_version SET version = ?", (SCHEMA_VERSION,)
            )

        await db.commit()
    finally:
        await db.close()
