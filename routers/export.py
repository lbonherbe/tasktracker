from fastapi import APIRouter
from datetime import date, timedelta

from database import get_db

router = APIRouter(prefix="/api/export", tags=["export"])


@router.get("/tasks")
async def export_tasks():
    """Export all active tasks as JSON (for Claude review)."""
    db = await get_db()
    try:
        rows = await db.execute_fetchall(
            """SELECT t.*, p.name as project_name
               FROM tasks t LEFT JOIN projects p ON t.project_id = p.id
               WHERE t.status NOT IN ('done', 'cancelled')
               ORDER BY t.context, p.name, t.priority"""
        )
        tasks = []
        for r in rows:
            tag_rows = await db.execute_fetchall(
                "SELECT tag FROM task_tags WHERE task_id = ?", (r["id"],)
            )
            tasks.append({
                "id": r["id"], "title": r["title"], "description": r["description"],
                "context": r["context"], "status": r["status"], "priority": r["priority"],
                "project": r["project_name"], "due_date": r["due_date"],
                "assigned_to": r["assigned_to"],
                "tags": [t["tag"] for t in tag_rows],
                "created_at": r["created_at"],
            })
        return {"tasks": tasks, "exported_at": date.today().isoformat()}
    finally:
        await db.close()


@router.get("/summary")
async def export_summary():
    """Generate a markdown summary for Claude review."""
    db = await get_db()
    try:
        today = date.today()
        week_end = today + timedelta(days=7)
        week_ago = today - timedelta(days=7)

        # Counts
        total = await db.execute_fetchall(
            "SELECT COUNT(*) as c FROM tasks WHERE status NOT IN ('done', 'cancelled')"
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
            "SELECT COUNT(*) as c FROM tasks WHERE completed_at >= ? AND status = 'done'",
            (week_ago.isoformat(),),
        )
        inbox_pending = await db.execute_fetchall(
            "SELECT COUNT(*) as c FROM inbox WHERE processing_status IN ('pending', 'manual_review')"
        )

        lines = [
            f"# TaskTracker Review — {today.isoformat()}",
            "",
            "## Summary",
            f"- Total active tasks: {total[0]['c']}",
            f"- Overdue: {overdue[0]['c']}",
            f"- Due this week: {due_week[0]['c']}",
            f"- Completed since last week: {completed_week[0]['c']}",
            f"- Inbox items pending: {inbox_pending[0]['c']}",
            "",
        ]

        # Overdue tasks
        overdue_rows = await db.execute_fetchall(
            """SELECT t.*, p.name as project_name FROM tasks t
               LEFT JOIN projects p ON t.project_id = p.id
               WHERE t.due_date < ? AND t.status NOT IN ('done', 'cancelled')
               ORDER BY t.due_date""",
            (today.isoformat(),),
        )
        if overdue_rows:
            lines.append("## Overdue Tasks (ACTION NEEDED)")
            lines.append("| ID | Title | Context | Priority | Due Date | Project |")
            lines.append("|----|-------|---------|----------|----------|---------|")
            for r in overdue_rows:
                lines.append(
                    f"| {r['id']} | {r['title']} | {r['context']} | {r['priority']} | {r['due_date']} | {r['project_name'] or '-'} |"
                )
            lines.append("")

        # Due this week
        due_rows = await db.execute_fetchall(
            """SELECT t.*, p.name as project_name FROM tasks t
               LEFT JOIN projects p ON t.project_id = p.id
               WHERE t.due_date BETWEEN ? AND ? AND t.status NOT IN ('done', 'cancelled')
               ORDER BY t.due_date""",
            (today.isoformat(), week_end.isoformat()),
        )
        if due_rows:
            lines.append("## Due This Week")
            lines.append("| ID | Title | Context | Priority | Due Date | Project |")
            lines.append("|----|-------|---------|----------|----------|---------|")
            for r in due_rows:
                lines.append(
                    f"| {r['id']} | {r['title']} | {r['context']} | {r['priority']} | {r['due_date']} | {r['project_name'] or '-'} |"
                )
            lines.append("")

        # Active tasks by project
        projects = await db.execute_fetchall(
            """SELECT DISTINCT p.id, p.name, p.context FROM projects p
               JOIN tasks t ON t.project_id = p.id
               WHERE t.status NOT IN ('done', 'cancelled') AND p.status = 'active'
               ORDER BY p.context, p.name"""
        )
        lines.append("## Active Tasks by Project")
        for proj in projects:
            lines.append(f"\n### {proj['name']} ({proj['context']})")
            proj_tasks = await db.execute_fetchall(
                """SELECT * FROM tasks WHERE project_id = ? AND status NOT IN ('done', 'cancelled')
                   ORDER BY priority, due_date""",
                (proj["id"],),
            )
            for t in proj_tasks:
                overdue_flag = ""
                if t["due_date"] and t["due_date"] < today.isoformat():
                    overdue_flag = " ⚠️ OVERDUE"
                due_str = f"due {t['due_date']}" if t["due_date"] else "no due date"
                lines.append(
                    f"- [ ] #{t['id']} {t['title']} — {t['priority'].upper()} — {due_str}{overdue_flag}"
                )

        # Unassigned tasks (no project)
        no_proj = await db.execute_fetchall(
            """SELECT * FROM tasks WHERE project_id IS NULL AND status NOT IN ('done', 'cancelled')
               ORDER BY context, priority"""
        )
        if no_proj:
            lines.append("\n### No Project")
            for t in no_proj:
                due_str = f"due {t['due_date']}" if t["due_date"] else "someday"
                lines.append(
                    f"- [ ] #{t['id']} {t['title']} — {t['priority']} — {t['context']} — {due_str}"
                )

        # Recently completed
        completed = await db.execute_fetchall(
            """SELECT t.*, p.name as project_name FROM tasks t
               LEFT JOIN projects p ON t.project_id = p.id
               WHERE t.status = 'done' AND t.completed_at >= ?
               ORDER BY t.completed_at DESC""",
            (week_ago.isoformat(),),
        )
        if completed:
            lines.append("\n## Recently Completed")
            for t in completed:
                done_date = t["completed_at"][:10] if t["completed_at"] else "?"
                lines.append(
                    f"- [x] #{t['id']} {t['title']} — {t['context']} — done {done_date}"
                )

        # Inbox
        inbox_items = await db.execute_fetchall(
            "SELECT * FROM inbox WHERE processing_status IN ('pending', 'manual_review') ORDER BY created_at"
        )
        if inbox_items:
            lines.append("\n## Inbox (Pending Manual Review)")
            for i, item in enumerate(inbox_items, 1):
                lines.append(f"{i}. \"{item['raw_message'][:100]}\" — status: {item['processing_status']}")

        return {"summary": "\n".join(lines)}
    finally:
        await db.close()


@router.get("/overdue")
async def export_overdue():
    db = await get_db()
    try:
        rows = await db.execute_fetchall(
            """SELECT t.*, p.name as project_name FROM tasks t
               LEFT JOIN projects p ON t.project_id = p.id
               WHERE t.due_date < date('now') AND t.status NOT IN ('done', 'cancelled')
               ORDER BY t.due_date"""
        )
        tasks = []
        for r in rows:
            tasks.append({
                "id": r["id"], "title": r["title"], "context": r["context"],
                "priority": r["priority"], "due_date": r["due_date"],
                "project": r["project_name"], "days_overdue": (date.today() - date.fromisoformat(r["due_date"])).days,
            })
        return {"overdue_tasks": tasks, "count": len(tasks)}
    finally:
        await db.close()


@router.get("/weekly")
async def export_weekly():
    db = await get_db()
    try:
        today = date.today()
        week_ago = today - timedelta(days=7)

        added = await db.execute_fetchall(
            "SELECT id, title, context, priority, due_date FROM tasks WHERE created_at >= ?",
            (week_ago.isoformat(),),
        )
        completed = await db.execute_fetchall(
            "SELECT id, title, context, completed_at FROM tasks WHERE status = 'done' AND completed_at >= ?",
            (week_ago.isoformat(),),
        )
        overdue = await db.execute_fetchall(
            """SELECT id, title, context, priority, due_date FROM tasks
               WHERE due_date < ? AND status NOT IN ('done', 'cancelled')""",
            (today.isoformat(),),
        )
        return {
            "period": f"{week_ago.isoformat()} to {today.isoformat()}",
            "added": [dict(r) for r in added],
            "completed": [dict(r) for r in completed],
            "still_overdue": [dict(r) for r in overdue],
        }
    finally:
        await db.close()
