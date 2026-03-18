import json
import logging
import re
from datetime import date

import httpx

from config import LLM_URL, LLM_TIMEOUT
from models import LLMParseResult

logger = logging.getLogger(__name__)

SYSTEM_PROMPT_TEMPLATE = """Task parser. Input: message in any language. Output: JSON only, no markdown.
Today: {today}. Convert relative dates (tomorrow, next Monday, etc.) to YYYY-MM-DD.

Context: pro=work, perso=personal(default), family=family/household.
Customize these contexts in your config to match your life areas.

Projects: {project_list}
Match project ONLY if explicitly mentioned, else null.

Title: preserve original wording, ALL names, brands, abbreviations exactly as written. Same language as input.
Priority: default "medium". urgent/ASAP->"high"/"critical". someday->"someday".
Recurrence: daily/weekly/monthly/yearly from keywords like "every week", "every month". Else null.
Intent: most messages->"new_task". Messages with URLs/links->always "new_task". Only "query" for questions about existing tasks. Only "note" for pure observations with no action.

{{"intent":"new_task","title":"...","description":null,"context":"perso","priority":"medium","due_date":null,"tags":[],"project_name":null,"assigned_to":null,"recurrence":null,"confidence":0.9}}"""


async def _get_project_list(db) -> str:
    rows = await db.execute_fetchall(
        "SELECT name, context FROM projects WHERE status = 'active' ORDER BY name"
    )
    if not rows:
        return "No projects defined yet."
    return "\n".join(f"- {r['name']} ({r['context']})" for r in rows)


async def _call_llm(prompt: str, system: str) -> str:
    """Call an OpenAI-compatible API and return the response text."""
    async with httpx.AsyncClient(timeout=LLM_TIMEOUT) as client:
        resp = await client.post(
            f"{LLM_URL}/v1/chat/completions",
            json={
                "messages": [
                    {"role": "system", "content": system},
                    {"role": "user", "content": prompt},
                ],
                "temperature": 0.1,
                "max_tokens": 512,
            },
        )
        resp.raise_for_status()
        content = resp.json()["choices"][0]["message"]["content"]
        return _strip_thinking(content)


def _strip_thinking(text: str) -> str:
    """Remove <think>...</think> blocks from model output (e.g. Qwen3.5)."""
    return re.sub(r"<think>.*?</think>", "", text, flags=re.DOTALL).strip()


def _extract_json(text: str) -> dict:
    """Extract JSON from LLM response, handling markdown code blocks."""
    text = text.strip()
    # Strip markdown code fences if present
    if text.startswith("```"):
        lines = text.split("\n")
        lines = [l for l in lines if not l.strip().startswith("```")]
        text = "\n".join(lines).strip()
    return json.loads(text)


async def parse_message(message: str, db) -> tuple[LLMParseResult | None, str | None]:
    """Parse a natural language message using the configured LLM.
    Returns (result, raw_llm_output). Both None on failure."""
    project_list = await _get_project_list(db)
    system = SYSTEM_PROMPT_TEMPLATE.format(
        project_list=project_list, today=date.today().isoformat()
    )

    raw = None
    try:
        raw = await _call_llm(message, system)
        data = _extract_json(raw)
        return LLMParseResult(**data), raw
    except httpx.ConnectError:
        logger.warning(f"LLM server not reachable at {LLM_URL}")
    except (json.JSONDecodeError, KeyError, Exception) as e:
        logger.error(f"LLM parse error: {e} — raw: {raw[:200] if raw else '?'}")

    return None, raw
