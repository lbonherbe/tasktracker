"""
TaskTracker MCP server (stdio transport).

Gives an MCP client (Claude Desktop, Claude Code, ...) tools to read and write
your TaskTracker. It reaches the API by whichever route is up:

  1. Local      TASKTRACKER_URL         (default http://localhost:8099)
  2. Remote     TASKTRACKER_REMOTE_URL  (optional, e.g. a Cloudflare Tunnel hostname)

The local route is probed first and the verdict cached for a minute; any failure
there retries once on the remote route. If the remote hostname sits behind
Cloudflare Access, machine clients get through with a service token, sent as
CF-Access-Client-Id / CF-Access-Client-Secret (see docs/REMOTE-ACCESS.md).

All configuration comes from the environment:

  TASKTRACKER_URL           local base URL
  TASKTRACKER_REMOTE_URL    optional remote base URL
  TASKTRACKER_API_TOKEN     bearer token, when the server has REQUIRE_AUTH on
  CF_ACCESS_CLIENT_ID       Cloudflare Access service token id (remote only)
  CF_ACCESS_CLIENT_SECRET   Cloudflare Access service token secret (remote only)
  TASKTRACKER_ACTOR         name written to the activity log (default "mcp")

Run it with (mcp is pinned to v1: v2 renamed FastMCP to MCPServer):
  uv run --no-project --with 'mcp<2' --with httpx mcp_server.py
"""
import os
import time
from typing import Any, Optional

import httpx
from mcp.server.fastmcp import FastMCP

# Config
LAN_URL = os.getenv("TASKTRACKER_URL", "http://localhost:8099").rstrip("/")
REMOTE_URL = os.getenv("TASKTRACKER_REMOTE_URL", "").rstrip("/")
ACTOR = os.getenv("TASKTRACKER_ACTOR", "mcp")
LAN_PROBE_TIMEOUT = float(os.getenv("TASKTRACKER_LAN_TIMEOUT", "2.0"))
REQUEST_TIMEOUT = float(os.getenv("TASKTRACKER_TIMEOUT", "20.0"))
ROUTE_CACHE_TTL = float(os.getenv("TASKTRACKER_ROUTE_TTL", "60"))

CF_ID = os.getenv("CF_ACCESS_CLIENT_ID", "")
CF_SECRET = os.getenv("CF_ACCESS_CLIENT_SECRET", "")
BEARER = os.getenv("TASKTRACKER_API_TOKEN", "")

app = FastMCP("tasktracker")

_route_cache: dict[str, Any] = {"base": None, "via": None, "at": 0.0}


def _headers(remote: bool) -> dict[str, str]:
    h = {"Accept": "application/json", "X-Actor": ACTOR}
    if BEARER:
        h["Authorization"] = f"Bearer {BEARER}"
    if remote and CF_ID and CF_SECRET:
        h["CF-Access-Client-Id"] = CF_ID
        h["CF-Access-Client-Secret"] = CF_SECRET
    return h


# Routing

def _lan_is_up() -> bool:
    try:
        r = httpx.get(f"{LAN_URL}/api/stats", headers=_headers(False), timeout=LAN_PROBE_TIMEOUT)
        return r.status_code == 200
    except Exception:
        return False


def _resolve_route(force: bool = False) -> tuple[str, str]:
    """Return (base_url, route_name), preferring the LAN and caching the verdict."""
    now = time.time()
    if not force and _route_cache["base"] and (now - _route_cache["at"]) < ROUTE_CACHE_TTL:
        return _route_cache["base"], _route_cache["via"]

    if _lan_is_up() or not REMOTE_URL:
        base, via = LAN_URL, "lan"
    else:
        base, via = REMOTE_URL, "remote"

    _route_cache.update({"base": base, "via": via, "at": now})
    return base, via


def _request(method: str, path: str, *, params: Optional[dict] = None,
             body: Optional[dict] = None) -> Any:
    """
    Call the TaskTracker API, local route first and remote second.

    Any failure on the local route (including a route cached as up but now gone)
    retries once against the remote URL, when one is configured.
    """
    params = dict(params or {})
    params.setdefault("actor", ACTOR)

    base, via = _resolve_route()
    attempts = [(base, via)]
    if via == "lan" and REMOTE_URL:
        attempts.append((REMOTE_URL, "remote"))

    last_err = None
    for url_base, route in attempts:
        remote = route == "remote"
        try:
            r = httpx.request(
                method, f"{url_base}{path}",
                params=params, json=body,
                headers=_headers(remote),
                timeout=REQUEST_TIMEOUT,
                follow_redirects=False,
            )
        except Exception as e:
            last_err = f"{route}: {type(e).__name__}: {e}"
            continue

        # A 302 to cloudflareaccess.com means the service token was missing or rejected.
        if remote and r.status_code in (301, 302, 303, 307, 308):
            loc = r.headers.get("location", "")
            if "cloudflareaccess.com" in loc:
                have = bool(CF_ID and CF_SECRET)
                last_err = (
                    "remote: blocked by Cloudflare Access "
                    + ("(service token present but rejected: check that the Access "
                       "policy allows this token)" if have
                       else "(no service token: set CF_ACCESS_CLIENT_ID and "
                            "CF_ACCESS_CLIENT_SECRET)")
                )
                continue
            last_err = f"remote: unexpected redirect to {loc}"
            continue

        if r.status_code >= 400:
            last_err = f"{route}: HTTP {r.status_code}: {r.text[:300]}"
            # Server-side errors are worth retrying on the other route, 4xx are not.
            if r.status_code < 500:
                break
            continue

        _route_cache.update({"base": url_base, "via": route, "at": time.time()})
        if not r.text:
            return {"ok": True, "via": route}
        try:
            return r.json()
        except Exception:
            return {"ok": True, "via": route, "raw": r.text[:2000]}

    raise RuntimeError(f"TaskTracker unreachable. Last error: {last_err}")


# Diagnostics

@app.tool()
def connection_status() -> dict:
    """
    Report which route to TaskTracker is live (local vs remote) and which
    credentials are configured. Use this first when calls fail.
    """
    out: dict[str, Any] = {
        "local_url": LAN_URL,
        "remote_url": REMOTE_URL or None,
        "actor": ACTOR,
        "service_token_present": bool(CF_ID and CF_SECRET),
        "bearer_token_present": bool(BEARER),
    }
    try:
        r = httpx.get(f"{LAN_URL}/api/stats", headers=_headers(False), timeout=LAN_PROBE_TIMEOUT)
        out["local"] = {"reachable": r.status_code == 200, "status": r.status_code}
    except Exception as e:
        out["local"] = {"reachable": False, "error": f"{type(e).__name__}: {e}"}

    if REMOTE_URL:
        try:
            r = httpx.get(f"{REMOTE_URL}/api/stats", headers=_headers(True),
                          timeout=REQUEST_TIMEOUT, follow_redirects=False)
            blocked = r.status_code in (301, 302, 303, 307, 308) and \
                "cloudflareaccess.com" in r.headers.get("location", "")
            out["remote"] = {
                "reachable": r.status_code == 200,
                "status": r.status_code,
                "blocked_by_access": blocked,
            }
        except Exception as e:
            out["remote"] = {"reachable": False, "error": f"{type(e).__name__}: {e}"}

    base, via = _resolve_route(force=True)
    out["active_route"] = via
    out["active_base_url"] = base
    return out


# Tasks

@app.tool()
def list_tasks(context: Optional[str] = None, status: Optional[str] = None,
               priority: Optional[str] = None, project_id: Optional[int] = None,
               tag: Optional[str] = None, search: Optional[str] = None,
               overdue: Optional[bool] = None, due_before: Optional[str] = None,
               limit: int = 50, offset: int = 0) -> Any:
    """
    List tasks. context: pro/perso/family/community. status: backlog/todo/in_progress/
    blocked/done/cancelled. priority: critical/high/medium/low/someday.
    due_before is YYYY-MM-DD.
    """
    p = {k: v for k, v in {
        "context": context, "status": status, "priority": priority,
        "project_id": project_id, "tag": tag, "search": search,
        "overdue": overdue, "due_before": due_before,
        "limit": limit, "offset": offset,
    }.items() if v is not None}
    return _request("GET", "/api/tasks", params=p)


@app.tool()
def get_task(task_id: int) -> Any:
    """Get one task by id."""
    return _request("GET", f"/api/tasks/{task_id}")


@app.tool()
def create_task(title: str, context: str = "perso", priority: str = "medium",
                status: str = "todo", description: Optional[str] = None,
                project_id: Optional[int] = None, due_date: Optional[str] = None,
                tags: Optional[list[str]] = None,
                recurrence: Optional[str] = None,
                parent_task_id: Optional[int] = None) -> Any:
    """
    Create a task. due_date is YYYY-MM-DD. recurrence: daily/weekly/monthly/yearly.
    """
    body = {"title": title, "context": context, "priority": priority, "status": status,
            "description": description, "project_id": project_id, "due_date": due_date,
            "tags": tags or [], "recurrence": recurrence, "parent_task_id": parent_task_id}
    return _request("POST", "/api/tasks", body={k: v for k, v in body.items() if v is not None})


@app.tool()
def update_task(task_id: int, title: Optional[str] = None, status: Optional[str] = None,
                priority: Optional[str] = None, context: Optional[str] = None,
                description: Optional[str] = None, project_id: Optional[int] = None,
                due_date: Optional[str] = None, tags: Optional[list[str]] = None,
                recurrence: Optional[str] = None) -> Any:
    """Partial update of a task. Only the fields you pass are changed."""
    body = {k: v for k, v in {
        "title": title, "status": status, "priority": priority, "context": context,
        "description": description, "project_id": project_id, "due_date": due_date,
        "tags": tags, "recurrence": recurrence,
    }.items() if v is not None}
    return _request("PUT", f"/api/tasks/{task_id}", body=body)


@app.tool()
def complete_task(task_id: int) -> Any:
    """Mark a task done. Recurring tasks are cloned with the next due date.
    If this was a parent's last open subtask, advanced_parent_id is set when the
    parent carries the 'auto-close' tag and was closed; otherwise parent_ready_id
    is set and the parent stays open. An already-done task is a no-op."""
    return _request("POST", f"/api/tasks/{task_id}/done")


@app.tool()
def snooze_task(task_id: int, days: int = 1) -> Any:
    """Push a task's due date out by N days."""
    return _request("POST", f"/api/tasks/{task_id}/snooze", body={"days": days})


@app.tool()
def delete_task(task_id: int) -> Any:
    """Soft delete a task (sets status to cancelled)."""
    return _request("DELETE", f"/api/tasks/{task_id}")


# Projects

@app.tool()
def list_projects(context: Optional[str] = None, status: Optional[str] = None) -> Any:
    """List projects. status: active/on_hold/sustainment/completed/archived."""
    p = {k: v for k, v in {"context": context, "status": status}.items() if v is not None}
    return _request("GET", "/api/projects", params=p)


@app.tool()
def create_project(name: str, context: str = "perso",
                   description: Optional[str] = None) -> Any:
    """Create a project."""
    body = {"name": name, "context": context}
    if description:
        body["description"] = description
    return _request("POST", "/api/projects", body=body)


@app.tool()
def project_tasks(project_id: int) -> Any:
    """List every task belonging to a project."""
    return _request("GET", f"/api/projects/{project_id}/tasks")


# Inbox, notes, stats

@app.tool()
def list_inbox(status: str = "pending") -> Any:
    """List inbox items submitted via Telegram. status: pending/processed/failed/manual_review."""
    return _request("GET", "/api/inbox", params={"status": status})


@app.tool()
def approve_inbox(item_id: int) -> Any:
    """Approve an inbox item and turn it into a task."""
    return _request("POST", f"/api/inbox/{item_id}/approve")


@app.tool()
def dismiss_inbox(item_id: int) -> Any:
    """Dismiss an inbox item without creating a task."""
    return _request("POST", f"/api/inbox/{item_id}/dismiss")


@app.tool()
def add_note(content: str, task_id: Optional[int] = None,
             project_id: Optional[int] = None) -> Any:
    """Attach a note to a task and/or a project."""
    body = {"content": content}
    if task_id is not None:
        body["task_id"] = task_id
    if project_id is not None:
        body["project_id"] = project_id
    return _request("POST", "/api/notes", body=body)


@app.tool()
def stats() -> Any:
    """Dashboard statistics: counts by status, context, overdue, and so on."""
    return _request("GET", "/api/stats")


@app.tool()
def export_review() -> Any:
    """Weekly review: a Markdown note (done, overdue, due soon, stale) plus a short summary."""
    return _request("GET", "/api/export/review")


@app.tool()
def telegram_log(limit: int = 30) -> Any:
    """Recent Telegram bot conversation log."""
    return _request("GET", "/api/telegram-log", params={"limit": limit})


if __name__ == "__main__":
    app.run()
