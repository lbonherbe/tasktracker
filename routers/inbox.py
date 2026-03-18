import json
import logging
from fastapi import APIRouter, HTTPException
from datetime import datetime

from database import get_db
from models import InboxResponse, InboxEdit, InboxStatus
from services.llm import parse_message

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/api/inbox", tags=["inbox"])


@router.get("", response_model=list[InboxResponse])
async def list_inbox(status: InboxStatus | None = None):
    db = await get_db()
    try:
        if status:
            rows = await db.execute_fetchall(
                "SELECT * FROM inbox WHERE processing_status = ? ORDER BY created_at DESC",
                (status.value,),
            )
        else:
            rows = await db.execute_fetchall(
                """SELECT * FROM inbox
                   WHERE processing_status IN ('pending', 'manual_review', 'failed')
                   ORDER BY created_at DESC""",
            )
        return [InboxResponse(**dict(r)) for r in rows]
    finally:
        await db.close()


@router.post("/{inbox_id}/approve")
async def approve_inbox(inbox_id: int):
    """Approve the LLM-parsed task and create it."""
    db = await get_db()
    try:
        rows = await db.execute_fetchall("SELECT * FROM inbox WHERE id = ?", (inbox_id,))
        if not rows:
            raise HTTPException(status_code=404, detail="Inbox item not found")

        item = rows[0]
        if not item["parsed_json"]:
            raise HTTPException(status_code=400, detail="No parsed data to approve")

        parsed = json.loads(item["parsed_json"])
        now = datetime.now().isoformat()

        # Find or skip project
        project_id = None
        if parsed.get("project_name"):
            proj_rows = await db.execute_fetchall(
                "SELECT id FROM projects WHERE name = ?", (parsed["project_name"],)
            )
            if proj_rows:
                project_id = proj_rows[0]["id"]

        cursor = await db.execute(
            """INSERT INTO tasks (title, description, context, priority,
               project_id, due_date, assigned_to)
               VALUES (?, ?, ?, ?, ?, ?, ?)""",
            (
                parsed.get("title", item["raw_message"][:100]),
                parsed.get("description"),
                parsed.get("context", "perso"),
                parsed.get("priority", "medium"),
                project_id,
                parsed.get("due_date"),
                parsed.get("assigned_to"),
            ),
        )
        task_id = cursor.lastrowid

        for tag in parsed.get("tags", []):
            await db.execute(
                "INSERT OR IGNORE INTO task_tags (task_id, tag) VALUES (?, ?)",
                (task_id, tag.strip().lower()),
            )

        await db.execute(
            "UPDATE inbox SET processing_status = 'processed', processed_at = ? WHERE id = ?",
            (now, inbox_id),
        )
        await db.commit()
        return {"detail": "Task created", "task_id": task_id}
    finally:
        await db.close()


@router.post("/{inbox_id}/edit")
async def edit_and_approve(inbox_id: int, edit: InboxEdit):
    """Edit the parsed data and create the task."""
    db = await get_db()
    try:
        rows = await db.execute_fetchall("SELECT * FROM inbox WHERE id = ?", (inbox_id,))
        if not rows:
            raise HTTPException(status_code=404, detail="Inbox item not found")

        now = datetime.now().isoformat()
        cursor = await db.execute(
            """INSERT INTO tasks (title, context, priority, project_id, due_date, assigned_to)
               VALUES (?, ?, ?, ?, ?, ?)""",
            (
                edit.title, edit.context.value, edit.priority.value,
                edit.project_id,
                edit.due_date.isoformat() if edit.due_date else None,
                edit.assigned_to,
            ),
        )
        task_id = cursor.lastrowid

        for tag in edit.tags:
            await db.execute(
                "INSERT OR IGNORE INTO task_tags (task_id, tag) VALUES (?, ?)",
                (task_id, tag.strip().lower()),
            )

        await db.execute(
            "UPDATE inbox SET processing_status = 'processed', processed_at = ? WHERE id = ?",
            (now, inbox_id),
        )
        await db.commit()
        return {"detail": "Task created from edited inbox item", "task_id": task_id}
    finally:
        await db.close()


@router.post("/{inbox_id}/dismiss")
async def dismiss_inbox(inbox_id: int):
    db = await get_db()
    try:
        rows = await db.execute_fetchall("SELECT * FROM inbox WHERE id = ?", (inbox_id,))
        if not rows:
            raise HTTPException(status_code=404, detail="Inbox item not found")
        await db.execute(
            "UPDATE inbox SET processing_status = 'processed', processed_at = ? WHERE id = ?",
            (datetime.now().isoformat(), inbox_id),
        )
        await db.commit()
        return {"detail": "Inbox item dismissed"}
    finally:
        await db.close()


@router.post("/reprocess")
async def reprocess_failed():
    """Re-process failed/pending inbox items through the LLM."""
    db = await get_db()
    try:
        rows = await db.execute_fetchall(
            "SELECT * FROM inbox WHERE processing_status IN ('failed', 'pending') ORDER BY created_at"
        )
        if not rows:
            return {"detail": "No items to reprocess", "processed": 0}

        processed = 0
        for item in rows:
            result, llm_raw = await parse_message(item["raw_message"], db)
            now = datetime.now().isoformat()
            if result:
                await db.execute(
                    "UPDATE inbox SET parsed_json = ?, llm_raw_output = ?, processing_status = ?, processed_at = ? WHERE id = ?",
                    (
                        json.dumps(result.model_dump(), default=str),
                        llm_raw,
                        "manual_review" if result.confidence < 0.7 else "processed",
                        now,
                        item["id"],
                    ),
                )
                if result.confidence >= 0.7 and result.intent == "new_task":
                    project_id = None
                    if result.project_name:
                        proj = await db.execute_fetchall(
                            "SELECT id FROM projects WHERE name = ?", (result.project_name,)
                        )
                        if proj:
                            project_id = proj[0]["id"]
                    cursor = await db.execute(
                        """INSERT INTO tasks (title, description, context, priority, project_id, due_date, assigned_to)
                           VALUES (?, ?, ?, ?, ?, ?, ?)""",
                        (result.title, result.description, result.context, result.priority,
                         project_id, result.due_date, result.assigned_to),
                    )
                    task_id = cursor.lastrowid
                    for tag in result.tags or []:
                        await db.execute(
                            "INSERT OR IGNORE INTO task_tags (task_id, tag) VALUES (?, ?)",
                            (task_id, tag.strip().lower()),
                        )
                    await db.execute(
                        "UPDATE inbox SET processing_status = 'processed' WHERE id = ?",
                        (item["id"],),
                    )
                processed += 1
                logger.info(f"Reprocessed inbox #{item['id']}: {result.intent} (confidence={result.confidence})")
            else:
                await db.execute(
                    "UPDATE inbox SET processing_status = 'failed', processed_at = ? WHERE id = ?",
                    (now, item["id"]),
                )
                logger.warning(f"Reprocess failed for inbox #{item['id']}")

        await db.commit()
        return {"detail": f"Reprocessed {processed}/{len(rows)} items", "processed": processed}
    finally:
        await db.close()
