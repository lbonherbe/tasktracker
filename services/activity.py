"""Task activity logging: who (actor) changed what, when.

Called from the HTTP write handlers. The actor is resolved by the auth
middleware and stashed on ``request.state.actor`` (e.g. ``cf:you@example.com`` for
remote Access, ``claude`` / ``web`` / ``telegram`` from an ?actor= hint, or
``anon``/``lan`` when unauthenticated). See docs/REMOTE-ACCESS.md.
"""

from typing import Optional


def _s(v) -> Optional[str]:
    if v is None:
        return None
    return str(v)


async def log_activity(db, task_id, actor, action, field=None, old=None, new=None):
    """Insert one activity row. Never raises into the request path."""
    try:
        await db.execute(
            "INSERT INTO activity (task_id, actor, action, field, old_value, new_value) "
            "VALUES (?, ?, ?, ?, ?, ?)",
            (task_id, (actor or "system")[:60], action, field, _s(old), _s(new)),
        )
    except Exception:
        # Activity logging is best-effort; a logging failure must not break the write.
        pass


async def log_field_changes(db, task_id, actor, old_row, changes: dict, fields: set):
    """Log one row per changed scalar field (old_row is the pre-update DB row)."""
    for key, new in changes.items():
        if key not in fields:
            continue
        old = old_row[key] if key in old_row.keys() else None
        new_norm = new.value if hasattr(new, "value") else new
        if str(old) == str(new_norm):
            continue
        await log_activity(db, task_id, actor, "updated", field=key, old=old, new=new_norm)
