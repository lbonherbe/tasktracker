from fastapi import APIRouter, HTTPException, Query, Request
from typing import Optional
from datetime import date, datetime, timedelta
import calendar

from database import get_db
from models import (
    TaskCreate, TaskUpdate, TaskResponse, TaskSnooze,
    TaskStatus, Context, Priority, Recurrence,
    TaskLinkCreate, TaskLinkResponse,
)
from services.activity import log_activity, log_field_changes


def _actor(request: Request) -> str:
    return getattr(request.state, "actor", "system")


# A parent only closes itself when its last open subtask is done if it carries
# this tag. Untagged parents (umbrellas with their own ongoing work) stay open.
AUTO_CLOSE_TAG = "auto-close"


async def _maybe_advance_parent(db, child_id, actor):
    """When the last open subtask is completed, auto-complete the parent task if it
    opted in with the auto-close tag. Otherwise leave it open and log a
    'subtasks_done' nudge on it.
    Returns (advanced_parent_id, ready_parent_id), at most one set. Best-effort."""
    child = await db.execute_fetchall(
        "SELECT parent_task_id FROM tasks WHERE id = ?", (child_id,)
    )
    if not child or not child[0]["parent_task_id"]:
        return None, None
    pid = child[0]["parent_task_id"]
    parent = await db.execute_fetchall("SELECT id, status FROM tasks WHERE id = ?", (pid,))
    if not parent or parent[0]["status"] in ("done", "cancelled"):
        return None, None
    kids = await db.execute_fetchall(
        "SELECT status FROM tasks WHERE parent_task_id = ? AND status != 'cancelled'", (pid,)
    )
    if not kids or not all(k["status"] == "done" for k in kids):
        return None, None
    opted_in = await db.execute_fetchall(
        "SELECT 1 FROM task_tags WHERE task_id = ? AND tag = ?", (pid, AUTO_CLOSE_TAG)
    )
    if not opted_in:
        await log_activity(db, pid, actor, "subtasks_done")
        return None, pid
    now = datetime.now().isoformat()
    await db.execute(
        "UPDATE tasks SET status = 'done', completed_at = ?, updated_at = ? WHERE id = ?",
        (now, now, pid),
    )
    await log_activity(db, pid, actor, "auto_completed",
                       field="status", old=parent[0]["status"], new="done")
    return pid, None


async def _maybe_unblock_dependents(db, completed_id, actor):
    """When a task completes, unblock any 'blocked' task whose blockers are all done.
    Returns the list of unblocked task ids. Best-effort."""
    blocked = await db.execute_fetchall(
        "SELECT to_task_id FROM task_links WHERE from_task_id = ? AND link_type = 'blocks'",
        (completed_id,),
    )
    unblocked = []
    for r in blocked:
        bid = r["to_task_id"]
        bt = await db.execute_fetchall("SELECT status FROM tasks WHERE id = ?", (bid,))
        if not bt or bt[0]["status"] != "blocked":
            continue
        blockers = await db.execute_fetchall(
            "SELECT t.status FROM task_links l JOIN tasks t ON t.id = l.from_task_id "
            "WHERE l.to_task_id = ? AND l.link_type = 'blocks'",
            (bid,),
        )
        if blockers and all(b["status"] in ("done", "cancelled") for b in blockers):
            await db.execute(
                "UPDATE tasks SET status = 'todo', updated_at = ? WHERE id = ?",
                (datetime.now().isoformat(), bid),
            )
            await log_activity(db, bid, actor, "auto_unblocked",
                               field="status", old="blocked", new="todo")
            unblocked.append(bid)
    return unblocked

router = APIRouter(prefix="/api/tasks", tags=["tasks"])


async def _row_to_task(row, db) -> TaskResponse:
    """Convert a DB row to TaskResponse, including tags and project name."""
    task_id = row["id"]
    tag_rows = await db.execute_fetchall(
        "SELECT tag FROM task_tags WHERE task_id = ?", (task_id,)
    )
    tags = [r["tag"] for r in tag_rows]

    project_name = None
    if row["project_id"]:
        p = await db.execute_fetchall(
            "SELECT name FROM projects WHERE id = ?", (row["project_id"],)
        )
        if p:
            project_name = p[0]["name"]

    keys = row.keys()
    return TaskResponse(
        id=row["id"],
        title=row["title"],
        description=row["description"],
        context=row["context"],
        status=row["status"],
        priority=row["priority"],
        project_id=row["project_id"],
        project_name=project_name,
        parent_task_id=row["parent_task_id"],
        due_date=row["due_date"],
        assigned_to=row["assigned_to"],
        tags=tags,
        recurrence=row["recurrence"],
        recurrence_interval=row["recurrence_interval"] if "recurrence_interval" in keys else None,
        created_at=row["created_at"],
        updated_at=row["updated_at"],
        completed_at=row["completed_at"],
    )


@router.get("", response_model=list[TaskResponse])
async def list_tasks(
    context: Optional[Context] = None,
    status: Optional[TaskStatus] = None,
    priority: Optional[Priority] = None,
    project_id: Optional[int] = None,
    assigned_to: Optional[str] = None,
    tag: Optional[str] = None,
    overdue: Optional[bool] = None,
    due_before: Optional[date] = None,
    completed_after: Optional[date] = None,
    due_after: Optional[date] = None,
    active_only: Optional[bool] = None,
    search: Optional[str] = None,
    limit: int = Query(default=100, le=10000),
    offset: int = Query(default=0, ge=0),
):
    db = await get_db()
    try:
        conditions = []
        params = []

        if context:
            conditions.append("t.context = ?")
            params.append(context.value)
        if status:
            conditions.append("t.status = ?")
            params.append(status.value)
        if priority:
            conditions.append("t.priority = ?")
            params.append(priority.value)
        if project_id is not None:
            conditions.append("t.project_id = ?")
            params.append(project_id)
        if assigned_to:
            conditions.append("t.assigned_to = ?")
            params.append(assigned_to)
        if overdue:
            conditions.append("t.due_date < date('now') AND t.status NOT IN ('done', 'cancelled')")
        if due_before:
            conditions.append("t.due_date <= ?")
            params.append(due_before.isoformat())
        if completed_after:
            conditions.append("t.status = 'done' AND t.completed_at >= ?")
            params.append(completed_after.isoformat())
        if due_after:
            conditions.append("t.due_date >= ?")
            params.append(due_after.isoformat())
        if active_only:
            conditions.append("t.status NOT IN ('done', 'cancelled')")
        if search:
            s = search.strip()
            # "#123" → exact ID match; pure digits → ID or title/desc
            if s.startswith("#") and s[1:].isdigit():
                conditions.append("t.id = ?")
                params.append(int(s[1:]))
            elif s.isdigit():
                conditions.append("(t.id = ? OR t.title LIKE ? OR t.description LIKE ?)")
                params.extend([int(s), f"%{s}%", f"%{s}%"])
            else:
                conditions.append("(t.title LIKE ? OR t.description LIKE ?)")
                params.extend([f"%{s}%", f"%{s}%"])
        if tag:
            conditions.append("t.id IN (SELECT task_id FROM task_tags WHERE tag = ?)")
            params.append(tag)

        where = " AND ".join(conditions) if conditions else "1=1"
        query = f"""
            SELECT t.* FROM tasks t
            WHERE {where}
            ORDER BY
                CASE t.status
                    WHEN 'in_progress' THEN 0
                    WHEN 'todo' THEN 1
                    WHEN 'blocked' THEN 2
                    WHEN 'backlog' THEN 3
                    WHEN 'done' THEN 4
                    WHEN 'cancelled' THEN 5
                    ELSE 6
                END,
                CASE t.priority
                    WHEN 'critical' THEN 0
                    WHEN 'high' THEN 1
                    WHEN 'medium' THEN 2
                    WHEN 'low' THEN 3
                    WHEN 'someday' THEN 4
                END,
                t.due_date ASC NULLS LAST,
                t.created_at DESC
            LIMIT ? OFFSET ?
        """
        params.extend([limit, offset])
        rows = await db.execute_fetchall(query, params)
        return [await _row_to_task(r, db) for r in rows]
    finally:
        await db.close()


@router.post("", response_model=TaskResponse, status_code=201)
async def create_task(task: TaskCreate, request: Request):
    db = await get_db()
    try:
        cursor = await db.execute(
            """INSERT INTO tasks (title, description, context, status, priority,
               project_id, parent_task_id, due_date, assigned_to, recurrence, recurrence_interval)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)""",
            (
                task.title, task.description, task.context.value, task.status.value,
                task.priority.value, task.project_id, task.parent_task_id,
                task.due_date.isoformat() if task.due_date else None,
                task.assigned_to,
                task.recurrence.value if task.recurrence else None,
                task.recurrence_interval,
            ),
        )
        task_id = cursor.lastrowid
        for tag in task.tags:
            await db.execute(
                "INSERT INTO task_tags (task_id, tag) VALUES (?, ?)",
                (task_id, tag.strip().lower()),
            )
        await log_activity(db, task_id, _actor(request), "created", new=task.title)
        await db.commit()

        row = await db.execute_fetchall("SELECT * FROM tasks WHERE id = ?", (task_id,))
        return await _row_to_task(row[0], db)
    finally:
        await db.close()


@router.get("/{task_id}", response_model=TaskResponse)
async def get_task(task_id: int):
    db = await get_db()
    try:
        rows = await db.execute_fetchall("SELECT * FROM tasks WHERE id = ?", (task_id,))
        if not rows:
            raise HTTPException(status_code=404, detail="Task not found")
        return await _row_to_task(rows[0], db)
    finally:
        await db.close()


ALLOWED_UPDATE_FIELDS = {
    "title", "description", "context", "status", "priority",
    "due_date", "project_id", "recurrence", "recurrence_interval",
    "assigned_to", "parent_task_id",
}


@router.put("/{task_id}", response_model=TaskResponse)
async def update_task(task_id: int, update: TaskUpdate, request: Request):
    db = await get_db()
    try:
        rows = await db.execute_fetchall("SELECT * FROM tasks WHERE id = ?", (task_id,))
        if not rows:
            raise HTTPException(status_code=404, detail="Task not found")

        fields = []
        params = []
        data = update.model_dump(exclude_unset=True)

        tags_changed = False
        if "tags" in data:
            tags = data.pop("tags")
            await db.execute("DELETE FROM task_tags WHERE task_id = ?", (task_id,))
            for tag in tags:
                await db.execute(
                    "INSERT INTO task_tags (task_id, tag) VALUES (?, ?)",
                    (task_id, tag.strip().lower()),
                )
            tags_changed = True

        for key, value in data.items():
            if key not in ALLOWED_UPDATE_FIELDS:
                continue
            if key == "due_date" and value is not None:
                value = value.isoformat()
            elif hasattr(value, "value"):
                value = value.value
            fields.append(f"{key} = ?")
            params.append(value)

        # Only a real transition into done is a completion. The web edit modal
        # re-sends the current status on every save, so editing an already-done
        # task must not re-stamp completed_at or re-run the parent/unblock hooks.
        becomes_done = update.status == TaskStatus.done and rows[0]["status"] != "done"
        if becomes_done:
            fields.append("completed_at = ?")
            params.append(datetime.now().isoformat())
        elif "status" in data and update.status not in (None, TaskStatus.done):
            # completed_at only means something while the task is done
            fields.append("completed_at = NULL")

        actor = _actor(request)
        if fields:
            fields.append("updated_at = ?")
            params.append(datetime.now().isoformat())
            params.append(task_id)
            await db.execute(
                f"UPDATE tasks SET {', '.join(fields)} WHERE id = ?", params
            )
            await log_field_changes(db, task_id, actor, rows[0], data, ALLOWED_UPDATE_FIELDS)
            if becomes_done:
                await _maybe_advance_parent(db, task_id, actor)
                await _maybe_unblock_dependents(db, task_id, actor)
            if tags_changed:
                await log_activity(db, task_id, actor, "updated", field="tags")
            await db.commit()
        elif tags_changed:
            # Tags-only update: no scalar task columns changed, but the tag rows
            # were modified above. Bump updated_at and commit so the change
            # actually persists (otherwise it is discarded on db.close()).
            await db.execute(
                "UPDATE tasks SET updated_at = ? WHERE id = ?",
                (datetime.now().isoformat(), task_id),
            )
            await log_activity(db, task_id, actor, "updated", field="tags")
            await db.commit()

        row = await db.execute_fetchall("SELECT * FROM tasks WHERE id = ?", (task_id,))
        return await _row_to_task(row[0], db)
    finally:
        await db.close()


@router.delete("/{task_id}")
async def delete_task(task_id: int, request: Request):
    """Soft delete — sets status to cancelled."""
    db = await get_db()
    try:
        rows = await db.execute_fetchall("SELECT * FROM tasks WHERE id = ?", (task_id,))
        if not rows:
            raise HTTPException(status_code=404, detail="Task not found")
        await db.execute(
            "UPDATE tasks SET status = 'cancelled', completed_at = NULL, updated_at = ? WHERE id = ?",
            (datetime.now().isoformat(), task_id),
        )
        await log_activity(db, task_id, _actor(request), "cancelled",
                           field="status", old=rows[0]["status"], new="cancelled")
        await db.commit()
        return {"detail": "Task cancelled"}
    finally:
        await db.close()


def _next_due_date(current_due: date | None, recurrence: str, interval: int | None = 1) -> date:
    """Calculate the next due date. interval multiplies the base unit (e.g. weekly+6 = every 6 weeks)."""
    n = max(1, interval or 1)
    base = current_due or date.today()
    if recurrence == "daily":
        return base + timedelta(days=n)
    elif recurrence == "weekly":
        return base + timedelta(weeks=n)
    elif recurrence == "monthly":
        # Add n months, clamp day to last day of target month
        total = base.month - 1 + n
        year = base.year + total // 12
        month = total % 12 + 1
        max_day = calendar.monthrange(year, month)[1]
        return date(year, month, min(base.day, max_day))
    elif recurrence == "yearly":
        try:
            return base.replace(year=base.year + n)
        except ValueError:
            # Feb 29 → Feb 28
            return base.replace(year=base.year + n, day=28)
    return base + timedelta(days=n)


@router.post("/{task_id}/done")
async def mark_done(task_id: int, request: Request):
    db = await get_db()
    try:
        rows = await db.execute_fetchall("SELECT * FROM tasks WHERE id = ?", (task_id,))
        if not rows:
            raise HTTPException(status_code=404, detail="Task not found")

        task = rows[0]
        if task["status"] == "done":
            # Already done: no-op. Re-running the side effects would re-stamp
            # completed_at, clone a recurring task twice and re-close a parent
            # that was reopened by hand.
            return {"task": await _row_to_task(task, db), "next_task_id": None,
                    "advanced_parent_id": None, "parent_ready_id": None, "unblocked_ids": []}

        actor = _actor(request)
        now = datetime.now().isoformat()
        await db.execute(
            "UPDATE tasks SET status = 'done', completed_at = ?, updated_at = ? WHERE id = ?",
            (now, now, task_id),
        )
        await log_activity(db, task_id, actor, "completed",
                           field="status", old=task["status"], new="done")

        new_task_id = None
        if task["recurrence"]:
            # Clone task with next due date (tags and assignee carry over).
            current_due = date.fromisoformat(task["due_date"]) if task["due_date"] else None
            keys = task.keys()
            interval = task["recurrence_interval"] if "recurrence_interval" in keys else None
            next_due = _next_due_date(current_due, task["recurrence"], interval)

            cursor = await db.execute(
                """INSERT INTO tasks (title, description, context, status, priority,
                   project_id, parent_task_id, due_date, assigned_to, recurrence, recurrence_interval)
                   VALUES (?, ?, ?, 'todo', ?, ?, ?, ?, ?, ?, ?)""",
                (
                    task["title"], task["description"], task["context"],
                    task["priority"], task["project_id"], task["parent_task_id"],
                    next_due.isoformat(), task["assigned_to"], task["recurrence"], interval,
                ),
            )
            new_task_id = cursor.lastrowid

            # Copy tags
            tag_rows = await db.execute_fetchall(
                "SELECT tag FROM task_tags WHERE task_id = ?", (task_id,)
            )
            for tr in tag_rows:
                await db.execute(
                    "INSERT INTO task_tags (task_id, tag) VALUES (?, ?)",
                    (new_task_id, tr["tag"]),
                )
            await log_activity(db, new_task_id, actor, "created", new=task["title"])
            await log_activity(db, task_id, actor, "recurring_cloned", new=new_task_id)

        # After the clone, so a recurring subtask's next occurrence counts as an
        # open child and keeps its parent open.
        advanced_parent_id, parent_ready_id = await _maybe_advance_parent(db, task_id, actor)
        unblocked_ids = await _maybe_unblock_dependents(db, task_id, actor)

        await db.commit()
        row = await db.execute_fetchall("SELECT * FROM tasks WHERE id = ?", (task_id,))
        result = await _row_to_task(row[0], db)
        return {"task": result, "next_task_id": new_task_id,
                "advanced_parent_id": advanced_parent_id, "parent_ready_id": parent_ready_id,
                "unblocked_ids": unblocked_ids}
    finally:
        await db.close()


@router.post("/{task_id}/snooze", response_model=TaskResponse)
async def snooze_task(task_id: int, snooze: TaskSnooze, request: Request):
    db = await get_db()
    try:
        rows = await db.execute_fetchall("SELECT * FROM tasks WHERE id = ?", (task_id,))
        if not rows:
            raise HTTPException(status_code=404, detail="Task not found")

        current_due = rows[0]["due_date"]
        base = date.fromisoformat(current_due) if current_due else date.today()
        new_due = base + timedelta(days=snooze.days)

        await db.execute(
            "UPDATE tasks SET due_date = ?, updated_at = ? WHERE id = ?",
            (new_due.isoformat(), datetime.now().isoformat(), task_id),
        )
        await log_activity(db, task_id, _actor(request), "snoozed",
                           field="due_date", old=current_due, new=new_due.isoformat())
        await db.commit()
        row = await db.execute_fetchall("SELECT * FROM tasks WHERE id = ?", (task_id,))
        return await _row_to_task(row[0], db)
    finally:
        await db.close()


# --- Task links / dependencies ---

@router.get("/{task_id}/links", response_model=list[TaskLinkResponse])
async def list_links(task_id: int):
    db = await get_db()
    try:
        out = await db.execute_fetchall(
            "SELECT l.id, l.link_type, l.created_at, l.to_task_id AS other, t.title, t.status "
            "FROM task_links l JOIN tasks t ON t.id = l.to_task_id WHERE l.from_task_id = ?",
            (task_id,),
        )
        inc = await db.execute_fetchall(
            "SELECT l.id, l.link_type, l.created_at, l.from_task_id AS other, t.title, t.status "
            "FROM task_links l JOIN tasks t ON t.id = l.from_task_id WHERE l.to_task_id = ?",
            (task_id,),
        )
        res = []
        for r in out:
            res.append(TaskLinkResponse(id=r["id"], link_type=r["link_type"], direction="outgoing",
                                        other_task_id=r["other"], other_title=r["title"],
                                        other_status=r["status"], created_at=r["created_at"]))
        for r in inc:
            res.append(TaskLinkResponse(id=r["id"], link_type=r["link_type"], direction="incoming",
                                        other_task_id=r["other"], other_title=r["title"],
                                        other_status=r["status"], created_at=r["created_at"]))
        return res
    finally:
        await db.close()


@router.post("/{task_id}/links", response_model=TaskLinkResponse, status_code=201)
async def add_link(task_id: int, link: TaskLinkCreate, request: Request):
    db = await get_db()
    try:
        if link.to_task_id == task_id:
            raise HTTPException(status_code=400, detail="Cannot link a task to itself")
        for tid in (task_id, link.to_task_id):
            r = await db.execute_fetchall("SELECT id FROM tasks WHERE id = ?", (tid,))
            if not r:
                raise HTTPException(status_code=404, detail=f"Task {tid} not found")
        lt = link.link_type.value
        try:
            cursor = await db.execute(
                "INSERT INTO task_links (from_task_id, to_task_id, link_type) VALUES (?, ?, ?)",
                (task_id, link.to_task_id, lt),
            )
        except Exception:
            raise HTTPException(status_code=409, detail="That link already exists")
        link_id = cursor.lastrowid
        await log_activity(db, task_id, _actor(request), "linked", field=lt, new=link.to_task_id)
        await db.commit()
        other = await db.execute_fetchall(
            "SELECT title, status FROM tasks WHERE id = ?", (link.to_task_id,)
        )
        return TaskLinkResponse(
            id=link_id, link_type=lt, direction="outgoing",
            other_task_id=link.to_task_id, other_title=other[0]["title"],
            other_status=other[0]["status"], created_at=datetime.now(),
        )
    finally:
        await db.close()


@router.delete("/{task_id}/links/{link_id}")
async def delete_link(task_id: int, link_id: int, request: Request):
    db = await get_db()
    try:
        await db.execute(
            "DELETE FROM task_links WHERE id = ? AND (from_task_id = ? OR to_task_id = ?)",
            (link_id, task_id, task_id),
        )
        await db.commit()
        return {"detail": "Link removed"}
    finally:
        await db.close()
