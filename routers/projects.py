from fastapi import APIRouter, HTTPException
from datetime import datetime

from database import get_db
from models import ProjectCreate, ProjectUpdate, ProjectResponse, TaskResponse, Context, ProjectStatus
from routers.tasks import _row_to_task
from typing import Optional

router = APIRouter(prefix="/api/projects", tags=["projects"])


@router.get("", response_model=list[ProjectResponse])
async def list_projects(
    context: Optional[Context] = None,
    status: Optional[ProjectStatus] = None,
):
    db = await get_db()
    try:
        conditions = []
        params = []
        if context:
            conditions.append("p.context = ?")
            params.append(context.value)
        if status:
            conditions.append("p.status = ?")
            params.append(status.value)

        where = " AND ".join(conditions) if conditions else "1=1"
        rows = await db.execute_fetchall(
            f"""SELECT p.*,
                   (SELECT COUNT(*) FROM tasks t WHERE t.project_id = p.id
                    AND t.status NOT IN ('done', 'cancelled')) as task_count,
                   (SELECT COUNT(*) FROM tasks t WHERE t.project_id = p.id
                    AND t.status != 'cancelled') as total_tasks,
                   (SELECT COUNT(*) FROM tasks t WHERE t.project_id = p.id
                    AND t.status = 'done') as done_tasks
               FROM projects p WHERE {where}
               ORDER BY p.name""",
            params,
        )
        return [
            ProjectResponse(
                id=r["id"], name=r["name"], description=r["description"],
                context=r["context"], status=r["status"],
                created_at=r["created_at"], updated_at=r["updated_at"],
                task_count=r["task_count"],
                total_tasks=r["total_tasks"], done_tasks=r["done_tasks"],
            )
            for r in rows
        ]
    finally:
        await db.close()


@router.post("", response_model=ProjectResponse, status_code=201)
async def create_project(project: ProjectCreate):
    db = await get_db()
    try:
        cursor = await db.execute(
            "INSERT INTO projects (name, description, context, status) VALUES (?, ?, ?, ?)",
            (project.name, project.description, project.context.value, project.status.value),
        )
        await db.commit()
        pid = cursor.lastrowid

        rows = await db.execute_fetchall("SELECT * FROM projects WHERE id = ?", (pid,))
        r = rows[0]
        return ProjectResponse(
            id=r["id"], name=r["name"], description=r["description"],
            context=r["context"], status=r["status"],
            created_at=r["created_at"], updated_at=r["updated_at"],
            task_count=0,
        )
    finally:
        await db.close()


@router.put("/{project_id}", response_model=ProjectResponse)
async def update_project(project_id: int, update: ProjectUpdate):
    db = await get_db()
    try:
        rows = await db.execute_fetchall("SELECT * FROM projects WHERE id = ?", (project_id,))
        if not rows:
            raise HTTPException(status_code=404, detail="Project not found")

        data = update.model_dump(exclude_unset=True)
        if not data:
            raise HTTPException(status_code=400, detail="No fields to update")

        fields = []
        params = []
        for key, value in data.items():
            if hasattr(value, "value"):
                value = value.value
            fields.append(f"{key} = ?")
            params.append(value)

        fields.append("updated_at = ?")
        params.append(datetime.now().isoformat())
        params.append(project_id)

        await db.execute(
            f"UPDATE projects SET {', '.join(fields)} WHERE id = ?", params
        )
        await db.commit()

        rows = await db.execute_fetchall(
            """SELECT p.*,
                   (SELECT COUNT(*) FROM tasks t WHERE t.project_id = p.id
                    AND t.status NOT IN ('done', 'cancelled')) as task_count,
                   (SELECT COUNT(*) FROM tasks t WHERE t.project_id = p.id
                    AND t.status != 'cancelled') as total_tasks,
                   (SELECT COUNT(*) FROM tasks t WHERE t.project_id = p.id
                    AND t.status = 'done') as done_tasks
               FROM projects p WHERE p.id = ?""",
            (project_id,),
        )
        r = rows[0]
        return ProjectResponse(
            id=r["id"], name=r["name"], description=r["description"],
            context=r["context"], status=r["status"],
            created_at=r["created_at"], updated_at=r["updated_at"],
            task_count=r["task_count"],
            total_tasks=r["total_tasks"], done_tasks=r["done_tasks"],
        )
    finally:
        await db.close()


@router.get("/{project_id}/tasks", response_model=list[TaskResponse])
async def get_project_tasks(project_id: int):
    db = await get_db()
    try:
        rows = await db.execute_fetchall("SELECT * FROM projects WHERE id = ?", (project_id,))
        if not rows:
            raise HTTPException(status_code=404, detail="Project not found")

        task_rows = await db.execute_fetchall(
            """SELECT * FROM tasks WHERE project_id = ?
               ORDER BY
                   CASE priority
                       WHEN 'critical' THEN 0 WHEN 'high' THEN 1
                       WHEN 'medium' THEN 2 WHEN 'low' THEN 3 WHEN 'someday' THEN 4
                   END,
                   due_date ASC NULLS LAST""",
            (project_id,),
        )
        return [await _row_to_task(r, db) for r in task_rows]
    finally:
        await db.close()
