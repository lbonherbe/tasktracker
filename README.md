# TaskTracker

A self-hosted task manager with a **Telegram bot**, **local LLM parsing**, a **kanban web app** you can install on your phone, and an **MCP server** so AI assistants can work with your tasks. One Docker container, one SQLite file.

Send a message to your Telegram bot in any language and a local LLM turns it into a structured task with context, priority, due date and project. Ask it "what's due this week?" and it answers. No cloud AI API needed.

![TaskTracker board](docs/screenshot.png)

## Features

- **Natural language capture** via Telegram, multilingual (EN, FR, HU and more)
- **Natural language questions** via Telegram: "what's overdue?", "qu'est-ce que j'ai demain ?"
- **Local LLM parsing** with any OpenAI-compatible API (llama-server, Ollama, vLLM)
- **Kanban board** with drag and drop, plus list, calendar, projects and dashboard views
- **Made for phones too**: the board shows one column at a time with a switcher (swipe between them), the list turns into compact rows, dialogs open as bottom sheets
- **Installable web app (PWA) that works offline**: changes made without a connection are queued and synced when you are back online; the sync status says what is waiting, when it last synced, and lists any change the server refused
- **Keyboard first**: arrow keys move between cards, Enter opens, `x` completes, `n` creates, `/` searches, Cmd+Z undoes; every control has a visible focus ring
- **Backlog review mode**: walk through stale tasks one by one with single-key decisions (keep, someday, snooze, done, dismiss)
- **Subtasks and dependencies**: a task can block another; finishing the blocker moves the blocked task back to To Do. A parent tagged `auto-close` closes itself when its last subtask is done
- **Recurring tasks** with intervals (every 2 weeks, every 6 months), cloned with the next due date when completed
- **Activity log**: who changed what and when (web, Telegram, MCP, scripts)
- **Smart inbox**: low-confidence parses wait for your review
- **Quick-add syntax** and **search filters** (`is:overdue`, `priority:high`, `tag:`, `project:`, `#123`)
- **MCP server**: let Claude or any MCP client list, create, update and complete tasks
- **Optional authentication**: bearer token and Cloudflare Access, off by default
- **Exports**: JSON, Markdown summary, weekly review note, and a zip of one Markdown file per task and project (Obsidian-friendly)
- **Nightly SQLite backups** with retention
- **No build step, no cloud services**: Python + vanilla JS + SQLite

## Quick start

```bash
# 1. Clone the repo
git clone https://github.com/lbonherbe/tasktracker.git
cd tasktracker

# 2. Configure
cp .env.example .env
# Edit .env with your Telegram bot token and LLM URL (both optional)

# 3. Run
docker compose up -d

# 4. Open the web app
open http://localhost:8099
```

The database is created on first start. Without a Telegram token the bot is simply disabled; without an LLM, tasks created in the web app still work and Telegram messages land in the inbox.

## Upgrading from 1.x

Pull and restart. The database migrates itself on startup (schema 4 to 6: recurrence intervals and the `sustainment` project status; the activity log and task links tables are created if missing). Take a copy of your `.db` file first if you want a way back.

## Architecture

```
  Telegram ──┐
             │      ┌──────────────┐      ┌──────────┐
  Web app ───┼────▶ │   FastAPI    │ ───▶ │  SQLite  │
  (PWA)      │      │   backend    │      └──────────┘
  MCP ───────┘      └──────┬───────┘
                           │
                    ┌──────▼───────┐
                    │  Local LLM   │
                    │ (OpenAI API) │
                    └──────────────┘
```

**Stack:** Python 3.12, FastAPI, SQLite (WAL), python-telegram-bot, vanilla JS frontend.

## Configuration

All configuration is through environment variables (see `.env.example`):

| Variable | Description | Default |
|----------|-------------|---------|
| `TASKTRACKER_TELEGRAM_TOKEN` | Telegram bot token from @BotFather | (bot disabled) |
| `TASKTRACKER_ALLOWED_USERS` | Comma-separated Telegram user IDs | (empty = anyone) |
| `LLM_URL` | OpenAI-compatible API base URL | `http://localhost:8090` |
| `LLM_TIMEOUT` | LLM request timeout in seconds | `120` |
| `TASKTRACKER_DB` | SQLite database path | `tasktracker.db` |
| `TASKTRACKER_HOST` | Bind address | `0.0.0.0` |
| `TASKTRACKER_PORT` | Port | `8099` |
| `TASKTRACKER_BACKUP_PATH` | Backup directory | `./backups` |
| `TASKTRACKER_BACKUP_RETENTION` | Days of backups to keep | `30` |
| `TASKTRACKER_REQUIRE_AUTH` | Require a token or Cloudflare Access on `/api` | `false` |
| `TASKTRACKER_API_TOKEN` | Bearer token for the API | (none) |
| `TASKTRACKER_TRUST_LAN` | Allow your local subnet without a token | `false` |
| `TASKTRACKER_LAN_CIDR` | What counts as your local subnet | `192.168.1.0/24` |
| `TASKTRACKER_TRUSTED_PROXY` | Reverse proxy IP whose `X-Forwarded-For` is trusted | (none) |
| `CF_ACCESS_TEAM_DOMAIN` | Cloudflare Access team domain, to verify Access JWTs | (off) |
| `CF_ACCESS_AUD` | Cloudflare Access application AUD tag | (off) |

### Setting up the Telegram bot

1. Message [@BotFather](https://t.me/BotFather) on Telegram
2. Create a new bot with `/newbot`
3. Copy the token to your `.env` file
4. Get your user ID by messaging [@userinfobot](https://t.me/userinfobot)
5. Add your user ID to `TASKTRACKER_ALLOWED_USERS`

### Setting up the LLM

TaskTracker works with any OpenAI-compatible chat completions API.

**llama-server (llama.cpp):**
```bash
llama-server -m model.gguf --host 0.0.0.0 --port 8090
```

**Ollama:**
```bash
ollama serve
# then set LLM_URL=http://host.docker.internal:11434
```

A small instruction model (around 4B parameters) is enough for task parsing.

## Using it

### Telegram

| Command | Description |
|---------|-------------|
| `/start`, `/help` | Show help |
| `/add <title>` | Quick add a task (prefix with `pro`, `family` or `community` to set the context) |
| `/list` | Today's tasks |
| `/list <context>` | Tasks by context |
| `/list overdue` | Overdue tasks |
| `/done <id>` | Mark a task done |
| `/status` | Summary stats |
| `/inbox` | Pending inbox items |
| `/search <query>` | Search tasks |
| `/log` | Recent conversation log |

Or just **send any message**: the LLM decides whether it is a new task, a note or a question about your tasks.

### Web app

Views: Dashboard, Board, List, Calendar, Projects, Backlog Review, Inbox, Telegram feed and Export. Press `?` for the keyboard shortcuts.

Complete a task with the round check on its card or row; the toast offers Reopen. The `⋯` menu on a card moves it to another column (no dragging needed), snoozes it or cancels it. Due dates read as "Tomorrow", "Fri" or "2 days late" within a week, and as "Dec 18" further out. Active filters show as removable chips above the list, and search operators that are not understood are reported instead of silently ignored.

Quick add understands `Buy milk @perso !high tomorrow #shopping +garden` (context, priority, date, tag, project). The search box understands `#123`, `is:overdue`, `priority:high`, `tag:meeting` and `project:garden`.

On a phone, open the web app and use "Add to Home Screen" to install it. It keeps a local copy of your tasks, so it opens and accepts changes without a connection and syncs them when it can reach the server again.

### MCP server (Claude and other AI assistants)

`mcp_server.py` exposes TaskTracker as MCP tools: list, get, create, update, complete, snooze and delete tasks, projects, inbox, notes, stats, the weekly review and a connection check. It runs on the machine where your MCP client runs and talks to the API over HTTP.

```bash
uv run --no-project --with 'mcp<2' --with httpx /path/to/tasktracker/mcp_server.py
```

Example for Claude Code:

```bash
claude mcp add tasktracker \
  -e TASKTRACKER_URL=http://your-server:8099 \
  -- uv run --no-project --with 'mcp<2' --with httpx /path/to/tasktracker/mcp_server.py
```

| Variable | Description |
|----------|-------------|
| `TASKTRACKER_URL` | Base URL on your network (default `http://localhost:8099`) |
| `TASKTRACKER_REMOTE_URL` | Optional fallback when the local URL is unreachable, e.g. a Cloudflare Tunnel hostname |
| `TASKTRACKER_API_TOKEN` | Bearer token, if the server requires auth |
| `CF_ACCESS_CLIENT_ID`, `CF_ACCESS_CLIENT_SECRET` | Cloudflare Access service token, for the remote URL |
| `TASKTRACKER_ACTOR` | Name shown in the activity log (default `mcp`) |

Changes made through MCP show up in the activity log under that actor name.

### Remote access

To reach TaskTracker away from home without opening a port, put it behind a Cloudflare Tunnel protected by Cloudflare Access, and turn on token auth. Step by step guide: [docs/REMOTE-ACCESS.md](docs/REMOTE-ACCESS.md).

## API

Interactive docs at `http://localhost:8099/docs` (OpenAPI). Pass `?actor=<name>` or an `X-Actor` header on writes to label them in the activity log.

### Tasks
```
GET    /api/tasks                       # List (context, status, priority, project_id, tag, assigned_to,
                                        #   overdue, due_before, due_after, completed_after, active_only,
                                        #   search, limit, offset)
POST   /api/tasks                       # Create
GET    /api/tasks/{id}                  # Get
PUT    /api/tasks/{id}                  # Partial update
DELETE /api/tasks/{id}                  # Soft delete (status becomes cancelled)
POST   /api/tasks/{id}/done             # Mark done (clones recurring tasks, unblocks dependents)
POST   /api/tasks/{id}/snooze           # Push the due date by {"days": N}
GET    /api/tasks/{id}/links            # Dependencies and related tasks
POST   /api/tasks/{id}/links            # Add a link: {"to_task_id": 2, "link_type": "blocks|related|duplicate"}
DELETE /api/tasks/{id}/links/{link_id}  # Remove a link
```

### Projects
```
GET    /api/projects              # List (context, status)
POST   /api/projects              # Create
PUT    /api/projects/{id}         # Update
GET    /api/projects/{id}/tasks   # Tasks of a project
```

### Inbox
```
GET    /api/inbox                    # List (status)
POST   /api/inbox/{id}/approve       # Approve the LLM-parsed task
POST   /api/inbox/{id}/edit          # Edit and approve
POST   /api/inbox/{id}/dismiss       # Dismiss
POST   /api/inbox/reprocess          # Re-run failed items through the LLM
```

### Other
```
GET    /api/stats                # Dashboard stats
GET    /api/stats/velocity       # Created vs completed per day (?days=90)
GET    /api/activity             # Activity log (filter by task_id or actor)
GET    /api/notes                # Notes
POST   /api/notes                # Create a note
DELETE /api/notes/{id}           # Delete a note
GET    /api/export/tasks         # Active tasks as JSON
GET    /api/export/summary       # Markdown summary for an AI review
GET    /api/export/overdue       # Overdue tasks
GET    /api/export/weekly        # Weekly statistics
GET    /api/export/review        # Weekly review note in Markdown
GET    /api/export/markdown      # Zip: one Markdown file per task and project
GET    /api/telegram-log         # Recent Telegram conversation log
```

## Data model

### Contexts
Contexts are life areas: `pro`, `perso`, `family`, `community`. To change them, edit the `Context` enum in `models.py`, the CHECK constraints in `database.py`, the LLM prompt in `services/llm.py` and the options in `static/index.html`.

### Statuses
`backlog`, `todo`, `in_progress`, `blocked`, `done`, `cancelled`

### Priorities
`critical` > `high` > `medium` > `low` > `someday`

### Project statuses
`active`, `on_hold`, `sustainment` (ongoing upkeep, no end date), `completed`, `archived`

## Development

```bash
pip install -r requirements.txt
python main.py
```

The app runs with hot reload. The SQLite database is created on first start. `constraints.txt` pins every transitive dependency to a tested version.

## Built with

- **Backend:** [FastAPI](https://fastapi.tiangolo.com/) + [aiosqlite](https://github.com/omnilib/aiosqlite)
- **Bot:** [python-telegram-bot](https://python-telegram-bot.org/)
- **LLM:** any OpenAI-compatible API
- **MCP:** [MCP Python SDK](https://github.com/modelcontextprotocol/python-sdk)
- **Frontend:** vanilla JS + CSS, service worker + IndexedDB for offline use
- **Database:** SQLite in WAL mode
- **Deploy:** Docker Compose, optional Cloudflare Tunnel

## License

MIT
