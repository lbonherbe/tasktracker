from fastapi import APIRouter
from database import get_db

router = APIRouter(prefix="/api/telegram-log", tags=["telegram_log"])


@router.get("")
async def get_log(limit: int = 50):
    """Get recent Telegram conversation log entries."""
    db = await get_db()
    try:
        rows = await db.execute_fetchall(
            "SELECT * FROM telegram_log ORDER BY created_at DESC LIMIT ?",
            (min(limit, 200),),
        )
        return [dict(r) for r in rows]
    finally:
        await db.close()
