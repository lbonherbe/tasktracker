import os
from pathlib import Path

# Database
DB_PATH = Path(os.getenv("TASKTRACKER_DB", "tasktracker.db"))

# LLM (any OpenAI-compatible API — llama-server, Ollama, vLLM, OpenAI, etc.)
LLM_URL = os.getenv("LLM_URL", "http://localhost:8090")
LLM_TIMEOUT = int(os.getenv("LLM_TIMEOUT", "120"))

# Telegram
TELEGRAM_BOT_TOKEN = os.getenv("TASKTRACKER_TELEGRAM_TOKEN", "")
TELEGRAM_ALLOWED_USERS = [
    int(uid.strip())
    for uid in os.getenv("TASKTRACKER_ALLOWED_USERS", "").split(",")
    if uid.strip()
]

# Web Dashboard
WEB_HOST = os.getenv("TASKTRACKER_HOST", "0.0.0.0")
WEB_PORT = int(os.getenv("TASKTRACKER_PORT", "8099"))

# Backup (optional — set to a valid path to enable nightly backups)
BACKUP_PATH = Path(os.getenv("TASKTRACKER_BACKUP_PATH", "./backups"))
BACKUP_RETENTION_DAYS = int(os.getenv("TASKTRACKER_BACKUP_RETENTION", "30"))
