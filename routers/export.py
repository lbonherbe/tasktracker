from fastapi import APIRouter
from fastapi.responses import Response
from datetime import date, datetime, timedelta
import io
import re
import zipfile

from database import get_db

router = APIRouter(prefix="/api/export", tags=["export"])


def _yaml_str(s) -> str:
    if s is None:
        return '""'
    return '"' + str(s).replace("\\", "\\\\").replace('"', '\\"') + '"'


def _slug(s: str) -> str:
    s = re.sub(r"[^a-zA-Z0-9]+", "-", (s or "").lower()).strip("-")
    return s[:50] or "task"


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


@router.get("/review")
async def generate_weekly_review():
    """Generate a weekly review note in Markdown (with YAML frontmatter, ready for an
    Obsidian vault or any notes folder) and return it with a short summary."""
    db = await get_db()
    try:
        today = date.today()
        week_ago = today - timedelta(days=7)
        week_end = today + timedelta(days=7)
        date_str = today.isoformat()

        # Gather all data
        total = await db.execute_fetchall(
            "SELECT COUNT(*) as c FROM tasks WHERE status NOT IN ('done', 'cancelled')"
        )
        overdue_count = await db.execute_fetchall(
            "SELECT COUNT(*) as c FROM tasks WHERE due_date < ? AND status NOT IN ('done', 'cancelled')",
            (date_str,),
        )
        completed_week = await db.execute_fetchall(
            "SELECT COUNT(*) as c FROM tasks WHERE status = 'done' AND completed_at >= ?",
            (week_ago.isoformat(),),
        )
        added_week = await db.execute_fetchall(
            "SELECT COUNT(*) as c FROM tasks WHERE created_at >= ?",
            (week_ago.isoformat(),),
        )

        # Overdue tasks
        overdue_rows = await db.execute_fetchall(
            """SELECT t.id, t.title, t.context, t.priority, t.due_date, p.name as project_name
               FROM tasks t LEFT JOIN projects p ON t.project_id = p.id
               WHERE t.due_date < ? AND t.status NOT IN ('done', 'cancelled')
               ORDER BY t.due_date""",
            (date_str,),
        )

        # Due this week
        due_rows = await db.execute_fetchall(
            """SELECT t.id, t.title, t.context, t.priority, t.due_date, p.name as project_name
               FROM tasks t LEFT JOIN projects p ON t.project_id = p.id
               WHERE t.due_date BETWEEN ? AND ? AND t.status NOT IN ('done', 'cancelled')
               ORDER BY t.due_date""",
            (date_str, week_end.isoformat()),
        )

        # Completed this week
        completed_rows = await db.execute_fetchall(
            """SELECT t.id, t.title, t.context, t.completed_at, p.name as project_name
               FROM tasks t LEFT JOIN projects p ON t.project_id = p.id
               WHERE t.status = 'done' AND t.completed_at >= ?
               ORDER BY t.completed_at DESC""",
            (week_ago.isoformat(),),
        )

        # Build markdown
        lines = [
            f"# Weekly Review — {date_str}",
            "",
            "## Summary",
            f"- **Active tasks**: {total[0]['c']}",
            f"- **Overdue**: {overdue_count[0]['c']}",
            f"- **Completed this week**: {completed_week[0]['c']}",
            f"- **Added this week**: {added_week[0]['c']}",
            "",
        ]

        if overdue_rows:
            lines.append("## Overdue Tasks")
            for r in overdue_rows:
                days = (today - date.fromisoformat(r["due_date"])).days
                proj = f" → {r['project_name']}" if r["project_name"] else ""
                lines.append(f"- [ ] #{r['id']} {r['title']} ({r['context']}{proj}) — **{days}d overdue** — {r['priority']}")
            lines.append("")

        if due_rows:
            lines.append("## Due This Week")
            for r in due_rows:
                proj = f" → {r['project_name']}" if r["project_name"] else ""
                lines.append(f"- [ ] #{r['id']} {r['title']} ({r['context']}{proj}) — due {r['due_date']} — {r['priority']}")
            lines.append("")

        if completed_rows:
            lines.append("## Completed This Week")
            for r in completed_rows:
                done_date = r["completed_at"][:10] if r["completed_at"] else "?"
                proj = f" → {r['project_name']}" if r["project_name"] else ""
                lines.append(f"- [x] #{r['id']} {r['title']} ({r['context']}{proj}) — done {done_date}")
            lines.append("")

        lines.append("## Reflection")
        lines.append("")
        lines.append("*What went well this week?*")
        lines.append("")
        lines.append("*What needs improvement?*")
        lines.append("")
        lines.append("*Top 3 priorities for next week:*")
        lines.append("1. ")
        lines.append("2. ")
        lines.append("3. ")

        body = "\n".join(lines)

        # Build frontmatter
        filename = f"{date_str}-weekly-review.md"
        content = f"""---
title: "Weekly Review — {date_str}"
type: review
date: {date_str}
source: tasktracker
relevance: high
area: "[[Personal]]"
tags:
  - weekly-review
  - tasktracker
  - auto-generated
---

{body}
"""

        return {
            "status": "ok",
            "filename": filename,
            "markdown": content,
            "summary": {
                "active": total[0]["c"],
                "overdue": overdue_count[0]["c"],
                "completed_this_week": completed_week[0]["c"],
                "added_this_week": added_week[0]["c"],
            },
            "preview": body[:500],
        }
    finally:
        await db.close()


@router.get("/markdown")
async def export_markdown(include_done: bool = True, include_cancelled: bool = False):
    """Portable export: a zip of one Markdown file per task and project, each with
    YAML frontmatter. Drop the contents into any Obsidian vault, or grep/git them."""
    db = await get_db()
    try:
        projects = await db.execute_fetchall("SELECT * FROM projects")
        proj_name = {p["id"]: p["name"] for p in projects}

        conds = []
        if not include_cancelled:
            conds.append("status != 'cancelled'")
        if not include_done:
            conds.append("status != 'done'")
        where = (" WHERE " + " AND ".join(conds)) if conds else ""
        tasks = await db.execute_fetchall(f"SELECT * FROM tasks{where}")

        tags_by = {}
        for r in await db.execute_fetchall("SELECT task_id, tag FROM task_tags"):
            tags_by.setdefault(r["task_id"], []).append(r["tag"])
        notes_by = {}
        for r in await db.execute_fetchall(
            "SELECT task_id, content, source, created_at FROM notes WHERE task_id IS NOT NULL ORDER BY created_at"
        ):
            notes_by.setdefault(r["task_id"], []).append(r)

        buf = io.BytesIO()
        with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as z:
            for p in projects:
                fm = [
                    "---",
                    f"type: project",
                    f"id: {p['id']}",
                    f"name: {_yaml_str(p['name'])}",
                    f"context: {p['context']}",
                    f"status: {p['status']}",
                    "---",
                    "",
                    f"# {p['name']}",
                    "",
                    p["description"] or "",
                    "",
                ]
                z.writestr(f"Projects/{p['id']}-{_slug(p['name'])}.md", "\n".join(fm) + "\n")

            for t in tasks:
                tid = t["id"]
                tags = tags_by.get(tid, [])
                fm = [
                    "---",
                    f"type: task",
                    f"id: {tid}",
                    f"title: {_yaml_str(t['title'])}",
                    f"context: {t['context']}",
                    f"status: {t['status']}",
                    f"priority: {t['priority']}",
                    (f"project: {_yaml_str(proj_name.get(t['project_id']))}" if t["project_id"] else "project: null"),
                    f"due_date: {t['due_date'] or 'null'}",
                    f"tags: [{', '.join(tags)}]",
                    f"created: {t['created_at']}",
                    f"updated: {t['updated_at']}",
                    "---",
                    "",
                    f"# {t['title']}",
                    "",
                ]
                body = []
                if t["description"]:
                    body += [t["description"], ""]
                tnotes = notes_by.get(tid, [])
                if tnotes:
                    body.append("## Notes")
                    for n in tnotes:
                        body.append(f"- {n['content']}  _({n['source']}, {n['created_at']})_")
                    body.append("")
                z.writestr(f"Tasks/{tid}-{_slug(t['title'])}.md", "\n".join(fm + body) + "\n")

        stamp = date.today().isoformat()
        return Response(
            content=buf.getvalue(),
            media_type="application/zip",
            headers={"Content-Disposition": f'attachment; filename="tasktracker-vault-{stamp}.zip"'},
        )
    finally:
        await db.close()
