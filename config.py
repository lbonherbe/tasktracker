import os
from pathlib import Path

# Database
DB_PATH = Path(os.getenv("TASKTRACKER_DB", "tasktracker.db"))

# LLM (llama-server with OpenAI-compatible API)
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

# Backup
BACKUP_PATH = Path(os.getenv("TASKTRACKER_BACKUP_PATH", "./backups"))
BACKUP_RETENTION_DAYS = int(os.getenv("TASKTRACKER_BACKUP_RETENTION", "30"))


def _envbool(name: str, default: bool = False) -> bool:
    return os.getenv(name, str(default)).strip().lower() in ("1", "true", "yes", "on")


# --- API auth (see docs/REMOTE-ACCESS.md) ---
# Bearer token for device + curl access. Empty = no token configured.
API_TOKEN = os.getenv("TASKTRACKER_API_TOKEN", "")
# Master switch. Off by default, so a fresh install on a trusted network just works.
REQUIRE_AUTH = _envbool("TASKTRACKER_REQUIRE_AUTH", False)
# When require-auth is on, optionally allow unauthenticated requests from your local subnet.
# Default off: safer, and unambiguous behind the fronting proxy / cloudflared origin.
TRUST_LAN = _envbool("TASKTRACKER_TRUST_LAN", False)
LAN_CIDR = os.getenv("TASKTRACKER_LAN_CIDR", "192.168.1.0/24")
# Peer IP whose X-Forwarded-For we trust (the local reverse proxy in front of :8099). Empty = use direct peer.
TRUSTED_PROXY = os.getenv("TASKTRACKER_TRUSTED_PROXY", "")

# Cloudflare Access (remote path via the tunnel). Empty team domain disables CF verification.
CF_ACCESS_TEAM_DOMAIN = os.getenv("CF_ACCESS_TEAM_DOMAIN", "")  # e.g. myteam.cloudflareaccess.com
CF_ACCESS_AUD = os.getenv("CF_ACCESS_AUD", "")
