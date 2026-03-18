from fastapi import APIRouter, HTTPException, Query
from typing import Optional
from datetime import date, datetime, timedelta
import calendar

from database import get_db
from models import (
    TaskCreate, TaskUpdate, TaskResponse, TaskSnooze,
    TaskStatus, Context, Priority, Recurrence,
)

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
    search: Optional[str] = None,
    limit: int = Query(default=100, le=500),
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
        if search:
            conditions.append("(t.title LIKE ? OR t.description LIKE ?)")
            params.extend([f"%{search}%", f"%{search}%"])
        if tag:
            conditions.append("t.id IN (SELECT task_id FROM task_tags WHERE tag = ?)")
            params.append(tag)

        where = " AND ".join(conditions) if conditions else "1=1"
        query = f"""
            SELECT t.* FROM tasks t
            WHERE {where}
            ORDER BY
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
async def create_task(task: TaskCreate):
    db = await get_db()
    try:
        cursor = await db.execute(
            """INSERT INTO tasks (title, description, context, status, priority,
               project_id, parent_task_id, due_date, assigned_to, recurrence)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)""",
            (
                task.title, task.description, task.context.value, task.status.value,
                task.priority.value, task.project_id, task.parent_task_id,
                task.due_date.isoformat() if task.due_date else None,
                task.assigned_to,
                task.recurrence.value if task.recurrence else None,
            ),
        )
        task_id = cursor.lastrowid
        for tag in task.tags:
            await db.execute(
                "INSERT INTO task_tags (task_id, tag) VALUES (?, ?)",
                (task_id, tag.strip().lower()),
            )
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
    "due_date", "project_id", "recurrence", "assigned_to", "parent_task_id",
}


@router.put("/{task_id}", response_model=TaskResponse)
async def update_task(task_id: int, update: TaskUpdate):
    db = await get_db()
    try:
        rows = await db.execute_fetchall("SELECT * FROM tasks WHERE id = ?", (task_id,))
        if not rows:
            raise HTTPException(status_code=404, detail="Task not found")

        fields = []
        params = []
        data = update.model_dump(exclude_unset=True)

        if "tags" in data:
            tags = data.pop("tags")
            await db.execute("DELETE FROM task_tags WHERE task_id = ?", (task_id,))
            for tag in tags:
                await db.execute(
                    "INSERT INTO task_tags (task_id, tag) VALUES (?, ?)",
                    (task_id, tag.strip().lower()),
                )

        for key, value in data.items():
            if key not in ALLOWED_UPDATE_FIELDS:
                continue
            if key == "due_date" and value is not None:
                value = value.isoformat()
            elif hasattr(value, "value"):
                value = value.value
            fields.append(f"{key} = ?")
            params.append(value)

        if update.status == TaskStatus.done:
            fields.append("completed_at = ?")
            params.append(datetime.now().isoformat())

        if fields:
            fields.append("updated_at = ?")
            params.append(datetime.now().isoformat())
            params.append(task_id)
            await db.execute(
                f"UPDATE tasks SET {', '.join(fields)} WHERE id = ?", params
            )
            await db.commit()

        row = await db.execute_fetchall("SELECT * FROM tasks WHERE id = ?", (task_id,))
        return await _row_to_task(row[0], db)
    finally:
        await db.close()


@router.delete("/{task_id}")
async def delete_task(task_id: int):
    """Soft delete — sets status to cancelled."""
    db = await get_db()
    try:
        rows = await db.execute_fetchall("SELECT * FROM tasks WHERE id = ?", (task_id,))
        if not rows:
            raise HTTPException(status_code=404, detail="Task not found")
        await db.execute(
            "UPDATE tasks SET status = 'cancelled', updated_at = ? WHERE id = ?",
            (datetime.now().isoformat(), task_id),
        )
        await db.commit()
        return {"detail": "Task cancelled"}
    finally:
        await db.close()


def _next_due_date(current_due: date | None, recurrence: str) -> date:
    """Calculate the next due date based on recurrence type."""
    base = current_due or date.today()
    if recurrence == "daily":
        return base + timedelta(days=1)
    elif recurrence == "weekly":
        return base + timedelta(weeks=1)
    elif recurrence == "monthly":
        # Add one month, clamp day to last day of target month
        month = base.month % 12 + 1
        year = base.year + (1 if base.month == 12 else 0)
        max_day = calendar.monthrange(year, month)[1]
        return date(year, month, min(base.day, max_day))
    elif recurrence == "yearly":
        try:
            return base.replace(year=base.year + 1)
        except ValueError:
            # Feb 29 → Feb 28
            return base.replace(year=base.year + 1, day=28)
    return base + timedelta(days=1)


@router.post("/{task_id}/done")
async def mark_done(task_id: int):
    db = await get_db()
    try:
        rows = await db.execute_fetchall("SELECT * FROM tasks WHERE id = ?", (task_id,))
        if not rows:
            raise HTTPException(status_code=404, detail="Task not found")

        task = rows[0]
        now = datetime.now().isoformat()
        await db.execute(
            "UPDATE tasks SET status = 'done', completed_at = ?, updated_at = ? WHERE id = ?",
            (now, now, task_id),
        )

        new_task_id = None
        if task["recurrence"]:
            # Clone task with next due date
            current_due = date.fromisoformat(task["due_date"]) if task["due_date"] else None
            next_due = _next_due_date(current_due, task["recurrence"])

            cursor = await db.execute(
                """INSERT INTO tasks (title, description, context, status, priority,
                   project_id, parent_task_id, due_date, assigned_to, recurrence)
                   VALUES (?, ?, ?, 'todo', ?, ?, ?, ?, ?, ?)""",
                (
                    task["title"], task["description"], task["context"],
                    task["priority"], task["project_id"], task["parent_task_id"],
                    next_due.isoformat(), task["assigned_to"], task["recurrence"],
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

        await db.commit()
        row = await db.execute_fetchall("SELECT * FROM tasks WHERE id = ?", (task_id,))
        result = await _row_to_task(row[0], db)
        return {"task": result, "next_task_id": new_task_id}
    finally:
        await db.close()


@router.post("/{task_id}/snooze", response_model=TaskResponse)
async def snooze_task(task_id: int, snooze: TaskSnooze):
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
        await db.commit()
        row = await db.execute_fetchall("SELECT * FROM tasks WHERE id = ?", (task_id,))
        return await _row_to_task(row[0], db)
    finally:
        await db.close()
