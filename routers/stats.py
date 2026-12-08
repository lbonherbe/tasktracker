from fastapi import APIRouter, Query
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


@router.get("/stats/velocity")
async def get_velocity(days: int = Query(default=90, ge=7, le=365)):
    """Daily completed/created counts for the last N days."""
    db = await get_db()
    try:
        start = (date.today() - timedelta(days=days)).isoformat()

        completed = await db.execute_fetchall(
            "SELECT DATE(completed_at) as d, COUNT(*) as c "
            "FROM tasks WHERE status = 'done' AND completed_at >= ? "
            "GROUP BY DATE(completed_at) ORDER BY d",
            (start,),
        )
        created = await db.execute_fetchall(
            "SELECT DATE(created_at) as d, COUNT(*) as c "
            "FROM tasks WHERE created_at >= ? "
            "GROUP BY DATE(created_at) ORDER BY d",
            (start,),
        )

        # Avg completion time (done tasks with both dates)
        avg_cycle = await db.execute_fetchall(
            "SELECT AVG(julianday(completed_at) - julianday(created_at)) as avg_days "
            "FROM tasks WHERE status = 'done' AND completed_at IS NOT NULL AND created_at IS NOT NULL "
            "AND completed_at >= ?",
            (start,),
        )

        # Streak: consecutive days with at least 1 completion
        streak = 0
        d = date.today()
        completed_set = {r["d"] for r in completed}
        while d.isoformat() in completed_set or (d == date.today()):
            if d.isoformat() in completed_set:
                streak += 1
            elif d != date.today():
                break
            d -= timedelta(days=1)

        # By context velocity (last 30 days)
        ctx_vel = await db.execute_fetchall(
            "SELECT context, COUNT(*) as c FROM tasks "
            "WHERE status = 'done' AND completed_at >= ? GROUP BY context",
            ((date.today() - timedelta(days=30)).isoformat(),),
        )

        # Backlog growth (open tasks over time - snapshot approach via created/completed)
        return {
            "completed": [{"date": r["d"], "count": r["c"]} for r in completed],
            "created": [{"date": r["d"], "count": r["c"]} for r in created],
            "avg_cycle_days": round(avg_cycle[0]["avg_days"] or 0, 1),
            "current_streak": streak,
            "by_context_30d": {r["context"]: r["c"] for r in ctx_vel},
        }
    finally:
        await db.close()
