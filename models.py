from pydantic import BaseModel, Field
from typing import Optional
from datetime import date, datetime
from enum import Enum


# --- Enums ---


class Context(str, Enum):
    pro = "pro"
    perso = "perso"
    family = "family"
    community = "community"


class TaskStatus(str, Enum):
    backlog = "backlog"
    todo = "todo"
    in_progress = "in_progress"
    blocked = "blocked"
    done = "done"
    cancelled = "cancelled"


class Priority(str, Enum):
    critical = "critical"
    high = "high"
    medium = "medium"
    low = "low"
    someday = "someday"


class ProjectStatus(str, Enum):
    active = "active"
    on_hold = "on_hold"
    completed = "completed"
    archived = "archived"


class InboxStatus(str, Enum):
    pending = "pending"
    processed = "processed"
    failed = "failed"
    manual_review = "manual_review"


class Recurrence(str, Enum):
    daily = "daily"
    weekly = "weekly"
    monthly = "monthly"
    yearly = "yearly"


class NoteSource(str, Enum):
    telegram = "telegram"
    web = "web"
    import_ = "import"


# --- Projects ---


class ProjectCreate(BaseModel):
    name: str
    description: Optional[str] = None
    context: Context
    status: ProjectStatus = ProjectStatus.active


class ProjectUpdate(BaseModel):
    name: Optional[str] = None
    description: Optional[str] = None
    context: Optional[Context] = None
    status: Optional[ProjectStatus] = None


class ProjectResponse(BaseModel):
    id: int
    name: str
    description: Optional[str]
    context: Context
    status: ProjectStatus
    created_at: datetime
    updated_at: datetime
    task_count: Optional[int] = None
    total_tasks: Optional[int] = 0
    done_tasks: Optional[int] = 0


# --- Tasks ---


class TaskCreate(BaseModel):
    title: str
    description: Optional[str] = None
    context: Context = Context.perso
    status: TaskStatus = TaskStatus.backlog
    priority: Priority = Priority.medium
    project_id: Optional[int] = None
    parent_task_id: Optional[int] = None
    due_date: Optional[date] = None
    assigned_to: Optional[str] = None
    tags: list[str] = Field(default_factory=list)
    recurrence: Optional[Recurrence] = None


class TaskUpdate(BaseModel):
    title: Optional[str] = None
    description: Optional[str] = None
    context: Optional[Context] = None
    status: Optional[TaskStatus] = None
    priority: Optional[Priority] = None
    project_id: Optional[int] = None
    parent_task_id: Optional[int] = None
    due_date: Optional[date] = None
    assigned_to: Optional[str] = None
    tags: Optional[list[str]] = None
    recurrence: Optional[Recurrence] = None


class TaskResponse(BaseModel):
    id: int
    title: str
    description: Optional[str]
    context: Context
    status: TaskStatus
    priority: Priority
    project_id: Optional[int]
    project_name: Optional[str] = None
    parent_task_id: Optional[int]
    due_date: Optional[date]
    assigned_to: Optional[str]
    tags: list[str]
    recurrence: Optional[Recurrence] = None
    created_at: datetime
    updated_at: datetime
    completed_at: Optional[datetime]


class TaskSnooze(BaseModel):
    days: int = Field(default=1, ge=1, le=365)


# --- Notes ---


class NoteCreate(BaseModel):
    content: str
    task_id: Optional[int] = None
    project_id: Optional[int] = None
    source: NoteSource = NoteSource.web


class NoteResponse(BaseModel):
    id: int
    content: str
    task_id: Optional[int]
    project_id: Optional[int]
    source: str
    created_at: datetime


# --- Inbox ---


class InboxResponse(BaseModel):
    id: int
    raw_message: str
    telegram_message_id: Optional[int]
    parsed_json: Optional[str]
    processing_status: InboxStatus
    created_at: datetime
    processed_at: Optional[datetime]


class InboxEdit(BaseModel):
    title: str
    context: Context = Context.perso
    priority: Priority = Priority.medium
    project_id: Optional[int] = None
    due_date: Optional[date] = None
    assigned_to: Optional[str] = None
    tags: list[str] = Field(default_factory=list)


# --- Stats ---


class StatsResponse(BaseModel):
    total_tasks: int
    by_status: dict[str, int]
    by_context: dict[str, int]
    by_priority: dict[str, int]
    overdue_count: int
    due_this_week: int
    completed_this_week: int
    inbox_pending: int


# --- LLM ---


class LLMParseResult(BaseModel):
    intent: str  # new_task, update_task, query, note
    title: Optional[str] = None
    description: Optional[str] = None
    context: Context = Context.perso
    priority: Priority = Priority.medium
    due_date: Optional[date] = None
    tags: list[str] = Field(default_factory=list)
    project_name: Optional[str] = None
    assigned_to: Optional[str] = None
    recurrence: Optional[Recurrence] = None
    confidence: float = 0.0
