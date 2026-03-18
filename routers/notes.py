from fastapi import APIRouter, HTTPException, Query
from typing import Optional

from database import get_db
from models import NoteCreate, NoteResponse

router = APIRouter(prefix="/api/notes", tags=["notes"])


@router.get("", response_model=list[NoteResponse])
async def list_notes(
    task_id: Optional[int] = None,
    project_id: Optional[int] = None,
    limit: int = Query(default=50, le=200),
):
    db = await get_db()
    try:
        conditions = []
        params = []
        if task_id is not None:
            conditions.append("task_id = ?")
            params.append(task_id)
        if project_id is not None:
            conditions.append("project_id = ?")
            params.append(project_id)

        where = " AND ".join(conditions) if conditions else "1=1"
        rows = await db.execute_fetchall(
            f"SELECT * FROM notes WHERE {where} ORDER BY created_at DESC LIMIT ?",
            params + [limit],
        )
        return [NoteResponse(**dict(r)) for r in rows]
    finally:
        await db.close()


@router.post("", response_model=NoteResponse, status_code=201)
async def create_note(note: NoteCreate):
    db = await get_db()
    try:
        cursor = await db.execute(
            "INSERT INTO notes (content, task_id, project_id, source) VALUES (?, ?, ?, ?)",
            (note.content, note.task_id, note.project_id, note.source.value),
        )
        await db.commit()
        rows = await db.execute_fetchall("SELECT * FROM notes WHERE id = ?", (cursor.lastrowid,))
        return NoteResponse(**dict(rows[0]))
    finally:
        await db.close()


@router.delete("/{note_id}")
async def delete_note(note_id: int):
    db = await get_db()
    try:
        rows = await db.execute_fetchall("SELECT id FROM notes WHERE id = ?", (note_id,))
        if not rows:
            raise HTTPException(status_code=404, detail="Note not found")
        await db.execute("DELETE FROM notes WHERE id = ?", (note_id,))
        await db.commit()
        return {"detail": "Note deleted"}
    finally:
        await db.close()
