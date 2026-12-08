import json
import logging
import re
from datetime import date
from difflib import SequenceMatcher

import httpx

from config import LLM_URL, LLM_TIMEOUT
from models import LLMParseResult

logger = logging.getLogger(__name__)

SYSTEM_PROMPT_TEMPLATE = """Task parser. Input: EN/FR/HU. Output JSON only, terse, same language as input.
Today: {today}. Convert relative dates to YYYY-MM-DD (demain/holnap/tomorrow=+1d, lundi prochain=next Monday).

Context: pro=work, perso=personal(default), family=family/household, community=school/associations/volunteering.
Title: keep original wording, names, brands, abbreviations exactly. description: null unless caller adds extra detail.
Priority: default "medium". urgent/ASAP→"high"|"critical". someday/majd/un jour→"someday".
Recurrence: daily/weekly/monthly/yearly from "every", "tous les", "minden". Else null.
Intent: most→"new_task". URLs→"new_task". Questions about existing tasks→"query". Pure observation, no action→"note".
project_name: only if user explicitly names one, else null.

When intent="query", also fill the "query" field. Map "due": today/tomorrow/this_week/overdue from "aujourd'hui|today|mára|demain|holnap|cette semaine|en retard|overdue". "status": "open" by default; "done" only if user asks for finished tasks. "context"/"priority"/"project"/"search" only if explicit. Leave query=null for new_task/note.

new_task: {{"intent":"new_task","title":"...","description":null,"context":"perso","priority":"medium","due_date":null,"tags":[],"project_name":null,"assigned_to":null,"recurrence":null,"confidence":0.9,"query":null}}
query:    {{"intent":"query","title":"original message","description":null,"context":"perso","priority":"medium","due_date":null,"tags":[],"project_name":null,"assigned_to":null,"recurrence":null,"confidence":0.9,"query":{{"context":null,"due":"today","status":"open","priority":null,"project":null,"search":null,"limit":10}}}}"""


async def _get_active_projects(db) -> list[dict]:
    rows = await db.execute_fetchall(
        "SELECT id, name, context FROM projects WHERE status = 'active' ORDER BY name"
    )
    return [{"id": r["id"], "name": r["name"], "context": r["context"]} for r in rows]


def _fuzzy_match_project(name: str | None, projects: list[dict]) -> dict | None:
    """Match a project name against active projects using normalized fuzzy comparison."""
    if not name or not projects:
        return None
    target = name.lower().strip()
    best = None
    best_score = 0.0
    for p in projects:
        score = SequenceMatcher(None, target, p["name"].lower()).ratio()
        # also accept substring match with high confidence
        if target in p["name"].lower() or p["name"].lower() in target:
            score = max(score, 0.85)
        if score > best_score:
            best_score = score
            best = p
    return best if best_score >= 0.6 else None


async def _call_llm(prompt: str, system: str) -> str:
    """Call llama-server's OpenAI-compatible API and return the response text."""
    async with httpx.AsyncClient(timeout=LLM_TIMEOUT) as client:
        resp = await client.post(
            f"{LLM_URL}/v1/chat/completions",
            json={
                "messages": [
                    {"role": "system", "content": system},
                    {"role": "user", "content": prompt},
                ],
                "temperature": 0.1,
                "max_tokens": 384,
                "response_format": {"type": "json_object"},
            },
        )
        resp.raise_for_status()
        content = resp.json()["choices"][0]["message"]["content"]
        return _strip_thinking(content)


def _strip_thinking(text: str) -> str:
    """Remove <think>...</think> blocks (defensive, server is configured to skip thinking)."""
    return re.sub(r"<think>.*?</think>", "", text, flags=re.DOTALL).strip()


def _extract_json(text: str) -> dict:
    """Parse JSON from response. Handles legacy markdown fences if the server returns them."""
    text = text.strip()
    if text.startswith("```"):
        lines = text.split("\n")
        lines = [l for l in lines if not l.strip().startswith("```")]
        text = "\n".join(lines).strip()
    return json.loads(text)


async def parse_message(message: str, db) -> tuple[LLMParseResult | None, str | None]:
    """Parse a natural language message using llama-server.
    Returns (result, raw_llm_output). Both None on failure.

    Project name resolution happens in Python via fuzzy match against active projects,
    so we keep the system prompt short."""
    system = SYSTEM_PROMPT_TEMPLATE.format(today=date.today().isoformat())

    raw = None
    try:
        raw = await _call_llm(message, system)
        data = _extract_json(raw)
        result = LLMParseResult(**data)

        if result.project_name:
            projects = await _get_active_projects(db)
            matched = _fuzzy_match_project(result.project_name, projects)
            if matched:
                result.project_name = matched["name"]
            else:
                result.project_name = None

        return result, raw
    except (httpx.ConnectError, httpx.TimeoutException):
        # Genuine "LLM unavailable": proxy down / network / timeout.
        logger.warning(f"LLM unreachable or timed out at {LLM_URL} (proxy down?)")
    except Exception as e:
        # The LLM answered but we couldn't use the response (bad JSON, schema
        # mismatch, etc.). Logged with type + raw so it's diagnosable instead of
        # being silently reported to the user as "LLM unavailable".
        logger.error(f"LLM parse error ({type(e).__name__}): {e} — raw: {raw[:300] if raw else '?'}")

    return None, raw
