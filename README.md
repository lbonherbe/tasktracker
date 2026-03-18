# TaskTracker

A self-hosted task management system with a **Telegram bot**, **local LLM parsing**, and a **kanban web dashboard** — all running in a single Docker container.

Send a message to your Telegram bot in any language, and a local LLM parses it into a structured task with context, priority, due date, and project assignment. No cloud AI APIs needed.

## Features

- **Natural language task creation** via Telegram — multilingual (EN, FR, HU, and more)
- **Local LLM parsing** — works with any OpenAI-compatible API (llama-server, Ollama, vLLM)
- **Kanban web dashboard** — drag-and-drop board with light/dark theme
- **Projects** — group tasks into projects with progress tracking
- **Recurring tasks** — daily, weekly, monthly, yearly with automatic cloning
- **Smart inbox** — low-confidence parses go to manual review
- **Context system** — organize tasks by life area (work, personal, family, etc.)
- **Full REST API** — integrate with anything
- **Nightly backups** — automatic SQLite backup with retention
- **Zero external dependencies** — SQLite database, no cloud services required

## Quick Start

```bash
# 1. Clone the repo
git clone https://github.com/yourusername/tasktracker.git
cd tasktracker

# 2. Configure
cp .env.example .env
# Edit .env with your Telegram bot token and LLM URL

# 3. Run
docker compose up -d

# 4. Open the dashboard
open http://localhost:8099
```

## Architecture

```
┌──────────────┐     ┌──────────────┐     ┌──────────────┐
│  Telegram    │────▶│   FastAPI     │────▶│   SQLite     │
│  Bot         │     │   Backend     │     │   Database   │
└──────────────┘     └──────┬───────┘     └──────────────┘
                            │
                     ┌──────▼───────┐
                     │  Local LLM   │
                     │  (llama-srv) │
                     └──────────────┘
                            │
                     ┌──────▼───────┐
                     │  Web Dashboard│
                     │  (Kanban)    │
                     └──────────────┘
```

**Stack:** Python 3.12 + FastAPI + SQLite + python-telegram-bot + vanilla JS frontend

## Configuration

All configuration is via environment variables (see `.env.example`):

| Variable | Description | Default |
|----------|-------------|---------|
| `TASKTRACKER_TELEGRAM_TOKEN` | Telegram bot token from @BotFather | (required for bot) |
| `TASKTRACKER_ALLOWED_USERS` | Comma-separated Telegram user IDs | (empty = allow all) |
| `LLM_URL` | OpenAI-compatible API URL | `http://localhost:8090` |
| `LLM_TIMEOUT` | LLM request timeout in seconds | `120` |
| `TASKTRACKER_DB` | SQLite database path | `tasktracker.db` |
| `TASKTRACKER_HOST` | Web server bind address | `0.0.0.0` |
| `TASKTRACKER_PORT` | Web server port | `8099` |
| `TASKTRACKER_BACKUP_PATH` | Backup directory path | `./backups` |
| `TASKTRACKER_BACKUP_RETENTION` | Days to keep backups | `30` |

### Setting up the Telegram Bot

1. Message [@BotFather](https://t.me/BotFather) on Telegram
2. Create a new bot with `/newbot`
3. Copy the token to your `.env` file
4. Get your user ID by messaging [@userinfobot](https://t.me/userinfobot)
5. Add your user ID to `TASKTRACKER_ALLOWED_USERS`

### Setting up the LLM

TaskTracker works with any OpenAI-compatible chat completions API. Recommended options:

**llama-server (llama.cpp):**
```bash
llama-server -m model.gguf --host 0.0.0.0 --port 8090
```

**Ollama:**
```bash
ollama serve
# Set LLM_URL=http://host.docker.internal:11434/v1
```

A small model (4B parameters) works well for task parsing. Tested with Qwen3.5-4B.

## Telegram Bot Commands

| Command | Description |
|---------|-------------|
| `/start` | Show help |
| `/add <title>` | Quick add a task |
| `/list` | This week's tasks |
| `/list <context>` | Tasks by context |
| `/list overdue` | Overdue tasks |
| `/done <id>` | Mark task done |
| `/status` | Summary stats |
| `/inbox` | Pending inbox items |
| `/search <query>` | Search tasks |
| `/log` | Recent conversation log |

Or just **send any message** and the LLM will parse it into a task automatically.

## API Reference

Full REST API at `http://localhost:8099/docs` (auto-generated OpenAPI).

### Tasks
```
GET    /api/tasks              # List (filter by context, status, priority, project, tag, overdue)
POST   /api/tasks              # Create
GET    /api/tasks/{id}         # Get
PUT    /api/tasks/{id}         # Update
DELETE /api/tasks/{id}         # Soft delete (sets status to cancelled)
POST   /api/tasks/{id}/done    # Mark done (handles recurring tasks)
POST   /api/tasks/{id}/snooze  # Snooze by N days
```

### Projects
```
GET    /api/projects              # List
POST   /api/projects              # Create
PUT    /api/projects/{id}         # Update
GET    /api/projects/{id}/tasks   # Get project tasks
```

### Inbox
```
GET    /api/inbox                    # List pending items
POST   /api/inbox/{id}/approve       # Approve LLM-parsed task
POST   /api/inbox/{id}/edit          # Edit and approve
POST   /api/inbox/{id}/dismiss       # Dismiss
POST   /api/inbox/reprocess          # Re-process failed items through LLM
```

### Other
```
GET    /api/stats                # Dashboard stats
GET    /api/notes                # List notes
POST   /api/notes                # Create note
GET    /api/export/tasks         # Export active tasks as JSON
GET    /api/export/summary       # Markdown summary for AI review
GET    /api/export/overdue       # Overdue tasks
GET    /api/export/weekly        # Weekly statistics
GET    /api/telegram-log         # Recent Telegram conversation log
```

## Data Model

### Contexts
Contexts represent life areas. Default set: `pro`, `perso`, `family`. Customize them in `models.py` and `database.py`.

### Task Statuses
`backlog` → `todo` → `in_progress` → `blocked` → `done` / `cancelled`

### Priorities
`critical` > `high` > `medium` > `low` > `someday`

### Recurring Tasks
When a recurring task is marked done, a new task is automatically created with the next due date.

## Web Dashboard

The dashboard includes:
- **Kanban board** — drag-and-drop cards between status columns
- **Project view** — grouped by active/on hold/completed with drill-down kanban
- **List view** — filterable table
- **Stats dashboard** — task counts by status, context, priority
- **Inbox** — review and approve LLM-parsed tasks
- **Light/dark theme** — toggle in sidebar, persisted in localStorage

## Development

```bash
# Run locally without Docker
pip install -r requirements.txt
python main.py
```

The app runs with hot-reload in development mode. SQLite database is created automatically on first start.

## Built With

- **Backend:** [FastAPI](https://fastapi.tiangolo.com/) + [aiosqlite](https://github.com/omnilib/aiosqlite)
- **Bot:** [python-telegram-bot](https://python-telegram-bot.org/)
- **LLM:** Any OpenAI-compatible API
- **Frontend:** Vanilla JS + CSS (no build step)
- **Database:** SQLite with WAL mode
- **Deploy:** Docker Compose

## License

MIT
