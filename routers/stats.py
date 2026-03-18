from fastapi import APIRouter
from datetime import date, timedelta

from database import get_db
from models import StatsResponse

router = APIRouter(prefix="/api", tags=["stats"])


@router.get("/stats", response_model=StatsResponse)
async def get_stats():
    db = await get_db()
    try:
        today = date.today()
        week_end = today + timedelta(days=7)
        week_ago = today - timedelta(days=7)

        total = await db.execute_fetchall(
            "SELECT COUNT(*) as c FROM tasks WHERE status NOT IN ('cancelled')"
        )

        by_status = await db.execute_fetchall(
            "SELECT status, COUNT(*) as c FROM tasks GROUP BY status"
        )
        by_context = await db.execute_fetchall(
            "SELECT context, COUNT(*) as c FROM tasks WHERE status NOT IN ('done', 'cancelled') GROUP BY context"
        )
        by_priority = await db.execute_fetchall(
            "SELECT priority, COUNT(*) as c FROM tasks WHERE status NOT IN ('done', 'cancelled') GROUP BY priority"
        )

        overdue = await db.execute_fetchall(
            "SELECT COUNT(*) as c FROM tasks WHERE due_date < ? AND status NOT IN ('done', 'cancelled')",
            (today.isoformat(),),
        )
        due_week = await db.execute_fetchall(
            "SELECT COUNT(*) as c FROM tasks WHERE due_date BETWEEN ? AND ? AND status NOT IN ('done', 'cancelled')",
            (today.isoformat(), week_end.isoformat()),
        )
        completed_week = await db.execute_fetchall(
            "SELECT COUNT(*) as c FROM tasks WHERE status = 'done' AND completed_at >= ?",
            (week_ago.isoformat(),),
        )
        inbox = await db.execute_fetchall(
            "SELECT COUNT(*) as c FROM inbox WHERE processing_status IN ('pending', 'manual_review')"
        )

        return StatsResponse(
            total_tasks=total[0]["c"],
            by_status={r["status"]: r["c"] for r in by_status},
            by_context={r["context"]: r["c"] for r in by_context},
            by_priority={r["priority"]: r["c"] for r in by_priority},
            overdue_count=overdue[0]["c"],
            due_this_week=due_week[0]["c"],
            completed_this_week=completed_week[0]["c"],
            inbox_pending=inbox[0]["c"],
        )
    finally:
        await db.close()
