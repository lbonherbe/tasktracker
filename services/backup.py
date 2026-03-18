import logging
import shutil
from datetime import datetime
from pathlib import Path

from config import DB_PATH, BACKUP_PATH, BACKUP_RETENTION_DAYS

logger = logging.getLogger(__name__)


def backup_db():
    """Copy the SQLite DB to the backup path with daily rotation."""
    try:
        backup_dir = Path(BACKUP_PATH)
        backup_dir.mkdir(parents=True, exist_ok=True)

        today = datetime.now().strftime("%Y%m%d")
        dest = backup_dir / f"tasktracker_{today}.db"
        shutil.copy2(DB_PATH, dest)
        logger.info(f"Backup created: {dest}")

        # Rotate old backups
        for f in backup_dir.glob("tasktracker_*.db"):
            try:
                date_str = f.stem.split("_")[1]
                file_date = datetime.strptime(date_str, "%Y%m%d")
                if (datetime.now() - file_date).days > BACKUP_RETENTION_DAYS:
                    f.unlink()
                    logger.info(f"Deleted old backup: {f}")
            except (ValueError, IndexError):
                continue

        return True
    except Exception as e:
        logger.error(f"Backup failed: {e}")
        return False
