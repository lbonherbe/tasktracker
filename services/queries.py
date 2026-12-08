"""Natural-language task queries — translates a TaskQuery from the LLM into SQL,
runs it, and formats results for Telegram."""

import logging
from datetime import date, timedelta
from difflib import SequenceMatcher

from models import TaskQuery, DueFilter, StatusFilter, Context, Priority

logger = logging.getLogger(__name__)


CONTEXT_EMOJI = {
    "pro": "💼",
    "perso": "🟢",
    "family": "🍊",
    "community": "🎓",
}

PRIORITY_RANK = {"critical": 0, "high": 1, "medium": 2, "low": 3, "someday": 4}


def _build_sql(q: TaskQuery, today: date) -> tuple[str, list]:
    """Build a parameterized SQL query from a TaskQuery. Returns (sql, params)."""
    where = []
    params: list = []

    # Status filter (defaults to "open" — anything not done/cancelled)
    if q.status == StatusFilter.open:
        where.append("t.status NOT IN ('done', 'cancelled')")
    elif q.status == StatusFilter.done:
        where.append("t.status = 'done'")
    # status="all" means no filter

    # Context
    if q.context:
        where.append("t.context = ?")
        params.append(q.context.value)

    # Priority
    if q.priority:
        where.append("t.priority = ?")
        params.append(q.priority.value)

    # Due date
    if q.due == DueFilter.today:
        where.append("date(t.due_date) <= ?")
        params.append(today.isoformat())
    elif q.due == DueFilter.tomorrow:
        tomorrow = (today + timedelta(days=1)).isoformat()
        where.append("date(t.due_date) = ?")
        params.append(tomorrow)
    elif q.due == DueFilter.this_week:
        end_of_week = today + timedelta(days=(6 - today.weekday()))
        where.append("date(t.due_date) BETWEEN ? AND ?")
        params.extend([today.isoformat(), end_of_week.isoformat()])
    elif q.due == DueFilter.overdue:
        where.append("date(t.due_date) < ?")
        params.append(today.isoformat())
    elif q.due == DueFilter.specific_date and q.due_date:
        where.append("date(t.due_date) = ?")
        params.append(q.due_date.isoformat())

    # Search across title and assigned_to
    if q.search:
        where.append("(t.title LIKE ? OR t.assigned_to LIKE ?)")
        like = f"%{q.search}%"
        params.extend([like, like])

    where_clause = " AND ".join(where) if where else "1=1"

    sql = f"""
        SELECT t.id, t.title, t.context, t.status, t.priority,
               t.due_date, t.assigned_to, p.name AS project_name
        FROM tasks t
        LEFT JOIN projects p ON p.id = t.project_id
        WHERE {where_clause}
        ORDER BY
            CASE WHEN t.due_date IS NULL THEN 1 ELSE 0 END,
            t.due_date ASC,
            CASE t.priority
                WHEN 'critical' THEN 0
                WHEN 'high' THEN 1
                WHEN 'medium' THEN 2
                WHEN 'low' THEN 3
                WHEN 'someday' THEN 4
                ELSE 5 END
        LIMIT ?
    """
    params.append(q.limit)
    return sql, params


def _project_filter(rows: list[dict], project_name: str) -> list[dict]:
    """Filter rows where project_name fuzzy-matches the requested project."""
    if not project_name:
        return rows
    target = project_name.lower().strip()
    keep = []
    for r in rows:
        name = (r.get("project_name") or "").lower()
        if not name:
            continue
        if target in name or name in target or SequenceMatcher(None, target, name).ratio() >= 0.7:
            keep.append(r)
    return keep


async def execute_query(q: TaskQuery, db) -> list[dict]:
    """Run a TaskQuery against the database and return matching task rows."""
    today = date.today()
    sql, params = _build_sql(q, today)
    rows = await db.execute_fetchall(sql, params)
    out = [dict(r) for r in rows]
    if q.project:
        out = _project_filter(out, q.project)
    return out


def _due_label(due_date: str | None, today: date) -> str:
    """Return a short label for due_date relative to today."""
    if not due_date:
        return ""
    try:
        d = date.fromisoformat(due_date[:10])
    except ValueError:
        return f" — {due_date}"
    delta = (d - today).days
    if delta < 0:
        return f" — overdue {-delta}d"
    if delta == 0:
        return " — today"
    if delta == 1:
        return " — tomorrow"
    if delta < 7:
        return f" — in {delta}d"
    return f" — {due_date}"


def _format_filter_summary(q: TaskQuery) -> str:
    """Short human description of the active filters."""
    parts = []
    if q.due == DueFilter.today:
        parts.append("due today (or earlier)")
    elif q.due == DueFilter.tomorrow:
        parts.append("due tomorrow")
    elif q.due == DueFilter.this_week:
        parts.append("due this week")
    elif q.due == DueFilter.overdue:
        parts.append("overdue")
    elif q.due == DueFilter.specific_date and q.due_date:
        parts.append(f"due {q.due_date.isoformat()}")
    if q.context:
        parts.append(f"{q.context.value}")
    if q.priority:
        parts.append(f"{q.priority.value} priority")
    if q.project:
        parts.append(f"project={q.project}")
    if q.search:
        parts.append(f"matching '{q.search}'")
    if q.status == StatusFilter.done:
        parts.append("done")
    return ", ".join(parts) if parts else "open tasks"


def format_query_results(rows: list[dict], q: TaskQuery) -> str:
    """Render task rows as a Telegram-friendly Markdown string."""
    today = date.today()
    summary = _format_filter_summary(q)

    if not rows:
        return f"🔍 No tasks {summary}."

    header = f"🔍 *{summary.capitalize()}* ({len(rows)} task{'s' if len(rows) != 1 else ''})"
    lines = [header, ""]
    for r in rows:
        emoji = CONTEXT_EMOJI.get(r.get("context", ""), "•")
        due = _due_label(r.get("due_date"), today)
        prio = r.get("priority", "")
        prio_tag = f" [{prio}]" if prio in ("critical", "high") else ""
        proj = f" ({r.get('project_name')})" if r.get("project_name") else ""
        title = r.get("title", "")
        if len(title) > 70:
            title = title[:67] + "..."
        lines.append(f"{emoji} {title}{prio_tag}{proj}{due} (#{r.get('id')})")
    return "\n".join(lines)
