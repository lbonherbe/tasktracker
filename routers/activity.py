from fastapi import APIRouter, Query
from typing import Optional

from database import get_db
from models import ActivityResponse

router = APIRouter(prefix="/api/activity", tags=["activity"])


@router.get("", response_model=list[ActivityResponse])
async def list_activity(
    task_id: Optional[int] = None,
    actor: Optional[str] = None,
    limit: int = Query(default=50, le=500),
):
    """Recent activity feed. Pass task_id for a single task's history, or actor to filter."""
    db = await get_db()
    try:
        conds, params = [], []
        if task_id is not None:
            conds.append("a.task_id = ?")
            params.append(task_id)
        if actor:
            conds.append("a.actor = ?")
            params.append(actor)
        where = " AND ".join(conds) if conds else "1=1"
        rows = await db.execute_fetchall(
            f"""
            SELECT a.*, t.title AS task_title
            FROM activity a
            LEFT JOIN tasks t ON t.id = a.task_id
            WHERE {where}
            ORDER BY a.id DESC
            LIMIT ?
            """,
            (*params, limit),
        )
        return [
            ActivityResponse(
                id=r["id"],
                task_id=r["task_id"],
                task_title=r["task_title"],
                actor=r["actor"],
                action=r["action"],
                field=r["field"],
                old_value=r["old_value"],
                new_value=r["new_value"],
                created_at=r["created_at"],
            )
            for r in rows
        ]
    finally:
        await db.close()
