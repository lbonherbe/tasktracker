import json
import logging
from datetime import datetime, date, timedelta

from telegram import Update, InlineKeyboardButton, InlineKeyboardMarkup
from telegram.ext import (
    Application, CommandHandler, MessageHandler, CallbackQueryHandler,
    ContextTypes, filters,
)
from telegram.constants import ParseMode

from config import TELEGRAM_BOT_TOKEN, TELEGRAM_ALLOWED_USERS
from database import get_db
from services.llm import parse_message
from services.queries import execute_query, format_query_results

logger = logging.getLogger(__name__)

_RECURRENCE_UNIT_PLURAL = {"daily": "days", "weekly": "weeks", "monthly": "months", "yearly": "years"}


def _format_recurrence(recurrence: str | None, interval: int | None) -> str:
    if not recurrence:
        return ""
    if not interval or interval <= 1:
        return recurrence
    return f"every {interval} {_RECURRENCE_UNIT_PLURAL.get(recurrence, recurrence)}"


# --- Helpers ---

def is_authorized(user_id: int) -> bool:
    if not TELEGRAM_ALLOWED_USERS:
        return True  # No restriction configured
    return user_id in TELEGRAM_ALLOWED_USERS


async def _log(direction: str, user_id: int, chat_id: int, text: str, handler: str):
    """Log a Telegram message (in or out) to the telegram_log table."""
    try:
        db = await get_db()
        try:
            await db.execute(
                "INSERT INTO telegram_log (direction, user_id, chat_id, message_text, handler) VALUES (?, ?, ?, ?, ?)",
                (direction, user_id, chat_id, text[:4000], handler),
            )
            await db.commit()
        finally:
            await db.close()
    except Exception as e:
        logger.error(f"Failed to log telegram message: {e}")


def format_task_card(task_id, title, context, priority, due_date=None, project=None):
    ctx_emoji = {"pro": "💼", "perso": "🟢", "family": "🍊", "community": "🎓"}.get(context, "📋")
    prio_emoji = {
        "critical": "🔴", "high": "🟠", "medium": "🟡", "low": "⚪", "someday": "💭"
    }.get(priority, "")

    lines = [
        f"✅ Added task #{task_id}",
        f"📋 {title}",
        f"{ctx_emoji} {context.capitalize()}" + (f" → {project}" if project else ""),
        f"{prio_emoji} Priority: {priority.capitalize()}",
    ]
    if due_date:
        lines.append(f"📅 Due: {due_date}")
    return "\n".join(lines)


# --- Command Handlers ---

async def cmd_start(update: Update, context: ContextTypes.DEFAULT_TYPE):
    if not is_authorized(update.effective_user.id):
        return
    uid, cid = update.effective_user.id, update.effective_chat.id
    await _log("in", uid, cid, update.message.text, "cmd_start")
    reply = (
        "👋 TaskTracker bot ready!\n\n"
        "Send me any message and I'll parse it into a task.\n\n"
        "Commands:\n"
        "/add <title> — Quick add task\n"
        "/list — Today's tasks\n"
        "/list <context> — Tasks by context (pro/perso/family/community)\n"
        "/list overdue — Overdue tasks\n"
        "/done <id> — Mark task done\n"
        "/status — Summary stats\n"
        "/inbox — Pending inbox items\n"
        "/search <query> — Search tasks\n"
        "/log — Recent conversation log"
    )
    await update.message.reply_text(reply)
    await _log("out", uid, cid, reply, "cmd_start")


async def cmd_add(update: Update, context: ContextTypes.DEFAULT_TYPE):
    if not is_authorized(update.effective_user.id):
        return
    uid, cid = update.effective_user.id, update.effective_chat.id
    await _log("in", uid, cid, update.message.text, "cmd_add")

    text = update.message.text.replace("/add", "", 1).strip()
    if not text:
        reply = "Usage: /add <task title>"
        await update.message.reply_text(reply)
        await _log("out", uid, cid, reply, "cmd_add")
        return

    # Detect context from prefix
    task_context = "perso"
    for prefix in ["pro ", "family ", "community "]:
        if text.lower().startswith(prefix):
            task_context = prefix.strip()
            text = text[len(prefix):]
            break

    # Detect recurrence from suffix
    recurrence = None
    for rec in ["daily", "weekly", "monthly", "yearly"]:
        if text.lower().endswith(f" {rec}"):
            recurrence = rec
            text = text[:-(len(rec) + 1)].strip()
            break

    db = await get_db()
    try:
        cursor = await db.execute(
            "INSERT INTO tasks (title, context, recurrence) VALUES (?, ?, ?)",
            (text, task_context, recurrence),
        )
        await db.commit()
        task_id = cursor.lastrowid
        rec_label = f"\n🔁 Recurs: {recurrence}" if recurrence else ""
        reply = format_task_card(task_id, text, task_context, "medium") + rec_label
        await update.message.reply_text(reply)
        await _log("out", uid, cid, reply, "cmd_add")
    finally:
        await db.close()


async def cmd_list(update: Update, context: ContextTypes.DEFAULT_TYPE):
    if not is_authorized(update.effective_user.id):
        return
    uid, cid = update.effective_user.id, update.effective_chat.id
    await _log("in", uid, cid, update.message.text, "cmd_list")

    args = update.message.text.replace("/list", "", 1).strip().lower()
    db = await get_db()
    try:
        if args == "overdue":
            rows = await db.execute_fetchall(
                """SELECT id, title, context, priority, due_date FROM tasks
                   WHERE due_date < date('now') AND status NOT IN ('done', 'cancelled')
                   ORDER BY due_date LIMIT 20"""
            )
            header = "⚠️ *Overdue Tasks*"
        elif args in ("pro", "perso", "family", "community"):
            rows = await db.execute_fetchall(
                """SELECT id, title, context, priority, due_date FROM tasks
                   WHERE context = ? AND status NOT IN ('done', 'cancelled')
                   ORDER BY priority, due_date LIMIT 20""",
                (args,),
            )
            header = f"📋 *{args.capitalize()} Tasks*"
        else:
            rows = await db.execute_fetchall(
                """SELECT id, title, context, priority, due_date FROM tasks
                   WHERE status NOT IN ('done', 'cancelled')
                   AND (due_date IS NULL OR due_date <= date('now', '+7 days'))
                   ORDER BY due_date ASC NULLS LAST, priority LIMIT 20"""
            )
            header = "📋 *This Week's Tasks*"

        if not rows:
            reply = "No tasks found."
            await update.message.reply_text(reply)
            await _log("out", uid, cid, reply, "cmd_list")
            return

        lines = [header, ""]
        for r in rows:
            prio = {"critical": "🔴", "high": "🟠", "medium": "🟡", "low": "⚪", "someday": "💭"}.get(r["priority"], "")
            due = f" 📅{r['due_date']}" if r["due_date"] else ""
            lines.append(f"{prio} `#{r['id']}` {r['title']}{due}")

        # Add inline keyboard for quick done
        keyboard = [[
            InlineKeyboardButton("✅ Done", callback_data=f"done_{rows[0]['id']}"),
        ]] if rows else []

        reply = "\n".join(lines)
        await update.message.reply_text(
            reply,
            parse_mode=ParseMode.MARKDOWN,
            reply_markup=InlineKeyboardMarkup(keyboard) if keyboard else None,
        )
        await _log("out", uid, cid, reply, "cmd_list")
    finally:
        await db.close()


async def cmd_done(update: Update, context: ContextTypes.DEFAULT_TYPE):
    if not is_authorized(update.effective_user.id):
        return
    uid, cid = update.effective_user.id, update.effective_chat.id
    await _log("in", uid, cid, update.message.text, "cmd_done")

    args = update.message.text.replace("/done", "", 1).strip()
    try:
        task_id = int(args.replace("#", ""))
    except (ValueError, AttributeError):
        reply = "Usage: /done <task_id>"
        await update.message.reply_text(reply)
        await _log("out", uid, cid, reply, "cmd_done")
        return

    db = await get_db()
    try:
        rows = await db.execute_fetchall("SELECT * FROM tasks WHERE id = ?", (task_id,))
        if not rows:
            await update.message.reply_text(f"Task #{task_id} not found.")
            return

        task = rows[0]
        now = datetime.now().isoformat()
        await db.execute(
            "UPDATE tasks SET status = 'done', completed_at = ?, updated_at = ? WHERE id = ?",
            (now, now, task_id),
        )

        msg = f"✅ Done: #{task_id} {task['title']}"

        # Clone if recurring
        if task["recurrence"]:
            from routers.tasks import _next_due_date
            current_due = date.fromisoformat(task["due_date"]) if task["due_date"] else None
            keys = task.keys()
            interval = task["recurrence_interval"] if "recurrence_interval" in keys else None
            next_due = _next_due_date(current_due, task["recurrence"], interval)
            cursor = await db.execute(
                """INSERT INTO tasks (title, description, context, status, priority,
                   project_id, parent_task_id, due_date, assigned_to, recurrence, recurrence_interval)
                   VALUES (?, ?, ?, 'todo', ?, ?, ?, ?, ?, ?, ?)""",
                (task["title"], task["description"], task["context"],
                 task["priority"], task["project_id"], task["parent_task_id"],
                 next_due.isoformat(), task["assigned_to"], task["recurrence"], interval),
            )
            new_id = cursor.lastrowid
            # Copy tags
            tag_rows = await db.execute_fetchall(
                "SELECT tag FROM task_tags WHERE task_id = ?", (task_id,)
            )
            for tr in tag_rows:
                await db.execute(
                    "INSERT INTO task_tags (task_id, tag) VALUES (?, ?)",
                    (new_id, tr["tag"]),
                )
            label = _format_recurrence(task["recurrence"], interval)
            msg += f"\n🔁 Next ({label}): #{new_id} due {next_due}"

        await db.commit()
        await update.message.reply_text(msg)
        await _log("out", uid, cid, msg, "cmd_done")
    finally:
        await db.close()


async def cmd_status(update: Update, context: ContextTypes.DEFAULT_TYPE):
    if not is_authorized(update.effective_user.id):
        return
    uid, cid = update.effective_user.id, update.effective_chat.id
    await _log("in", uid, cid, update.message.text, "cmd_status")

    db = await get_db()
    try:
        total = await db.execute_fetchall(
            "SELECT COUNT(*) as c FROM tasks WHERE status NOT IN ('done', 'cancelled')"
        )
        overdue = await db.execute_fetchall(
            "SELECT COUNT(*) as c FROM tasks WHERE due_date < date('now') AND status NOT IN ('done', 'cancelled')"
        )
        due_week = await db.execute_fetchall(
            "SELECT COUNT(*) as c FROM tasks WHERE due_date BETWEEN date('now') AND date('now', '+7 days') AND status NOT IN ('done', 'cancelled')"
        )
        inbox = await db.execute_fetchall(
            "SELECT COUNT(*) as c FROM inbox WHERE processing_status IN ('pending', 'manual_review')"
        )

        reply = (
            f"📊 *TaskTracker Status*\n\n"
            f"Total active: {total[0]['c']}\n"
            f"⚠️ Overdue: {overdue[0]['c']}\n"
            f"📅 Due this week: {due_week[0]['c']}\n"
            f"📥 Inbox pending: {inbox[0]['c']}"
        )
        await update.message.reply_text(reply, parse_mode=ParseMode.MARKDOWN)
        await _log("out", uid, cid, reply, "cmd_status")
    finally:
        await db.close()


async def cmd_inbox(update: Update, context: ContextTypes.DEFAULT_TYPE):
    if not is_authorized(update.effective_user.id):
        return
    uid, cid = update.effective_user.id, update.effective_chat.id
    await _log("in", uid, cid, update.message.text, "cmd_inbox")

    db = await get_db()
    try:
        rows = await db.execute_fetchall(
            """SELECT * FROM inbox
               WHERE processing_status IN ('pending', 'manual_review')
               ORDER BY created_at DESC LIMIT 10"""
        )
        if not rows:
            reply = "📥 Inbox is empty!"
            await update.message.reply_text(reply)
            await _log("out", uid, cid, reply, "cmd_inbox")
            return

        lines = ["📥 *Inbox Items*", ""]
        for r in rows:
            lines.append(f"`#{r['id']}` {r['raw_message'][:80]}")
            lines.append(f"   Status: {r['processing_status']}")

        reply = "\n".join(lines)
        await update.message.reply_text(reply, parse_mode=ParseMode.MARKDOWN)
        await _log("out", uid, cid, reply, "cmd_inbox")
    finally:
        await db.close()


async def cmd_search(update: Update, context: ContextTypes.DEFAULT_TYPE):
    if not is_authorized(update.effective_user.id):
        return
    uid, cid = update.effective_user.id, update.effective_chat.id
    await _log("in", uid, cid, update.message.text, "cmd_search")

    query = update.message.text.replace("/search", "", 1).strip()
    if not query:
        reply = "Usage: /search <keyword>"
        await update.message.reply_text(reply)
        await _log("out", uid, cid, reply, "cmd_search")
        return

    db = await get_db()
    try:
        rows = await db.execute_fetchall(
            """SELECT id, title, context, status, priority FROM tasks
               WHERE (title LIKE ? OR description LIKE ?) AND status != 'cancelled'
               ORDER BY status, priority LIMIT 15""",
            (f"%{query}%", f"%{query}%"),
        )
        if not rows:
            reply = f"No tasks matching '{query}'"
            await update.message.reply_text(reply)
            await _log("out", uid, cid, reply, "cmd_search")
            return

        lines = [f"🔍 *Search: {query}*", ""]
        for r in rows:
            status_mark = "✅" if r["status"] == "done" else "📋"
            lines.append(f"{status_mark} `#{r['id']}` {r['title']} ({r['context']})")

        reply = "\n".join(lines)
        await update.message.reply_text(reply, parse_mode=ParseMode.MARKDOWN)
        await _log("out", uid, cid, reply, "cmd_search")
    finally:
        await db.close()


async def cmd_log(update: Update, context: ContextTypes.DEFAULT_TYPE):
    """Show recent conversation log."""
    if not is_authorized(update.effective_user.id):
        return
    uid, cid = update.effective_user.id, update.effective_chat.id
    await _log("in", uid, cid, update.message.text, "cmd_log")

    db = await get_db()
    try:
        rows = await db.execute_fetchall(
            """SELECT direction, message_text, handler, created_at
               FROM telegram_log ORDER BY created_at DESC LIMIT 30"""
        )
        if not rows:
            reply = "No conversation history yet."
            await update.message.reply_text(reply)
            await _log("out", uid, cid, reply, "cmd_log")
            return

        lines = ["📜 *Recent Conversation Log*", ""]
        for r in reversed(rows):
            arrow = "➡️" if r["direction"] == "in" else "⬅️"
            ts = r["created_at"][11:16] if r["created_at"] else ""
            msg_preview = r["message_text"][:80].replace("\n", " ")
            lines.append(f"`{ts}` {arrow} {msg_preview}")

        reply = "\n".join(lines)
        # Telegram max message length is 4096
        if len(reply) > 4000:
            reply = reply[:4000] + "\n..."
        await update.message.reply_text(reply, parse_mode=ParseMode.MARKDOWN)
        await _log("out", uid, cid, "[log output]", "cmd_log")
    finally:
        await db.close()


# --- Natural Language Handler ---

async def handle_message(update: Update, context: ContextTypes.DEFAULT_TYPE):
    """Handle free-text messages via LLM parsing."""
    if not is_authorized(update.effective_user.id):
        return

    text = update.message.text
    if not text:
        return
    uid, cid = update.effective_user.id, update.effective_chat.id
    await _log("in", uid, cid, text, "handle_message")

    db = await get_db()
    try:
        # Save to inbox
        cursor = await db.execute(
            "INSERT INTO inbox (raw_message, telegram_message_id) VALUES (?, ?)",
            (text, update.message.message_id),
        )
        await db.commit()
        inbox_id = cursor.lastrowid

        # Parse with LLM
        result, llm_raw = await parse_message(text, db)

        if result is None:
            # Parse failed: either the LLM was unreachable OR the message was
            # unparseable/odd. The precise cause is in the services.llm logs
            # (unreachable -> warning, parse/schema error -> error). Don't assert
            # "LLM unavailable" to the user, since it usually is available.
            await db.execute(
                "UPDATE inbox SET processing_status = 'failed' WHERE id = ?",
                (inbox_id,),
            )
            await db.commit()
            reply = "⚠️ Couldn't parse that. Saved to inbox for manual review."
            await update.message.reply_text(reply)
            await _log("out", uid, cid, reply, "handle_message")
            return

        # Store parsed result + raw LLM output
        await db.execute(
            "UPDATE inbox SET parsed_json = ?, llm_raw_output = ? WHERE id = ?",
            (json.dumps(result.model_dump(), default=str), llm_raw, inbox_id),
        )

        if result.intent == "query":
            if result.query is None:
                # LLM parsed intent=query but didn't fill the query block; degrade gracefully
                await db.commit()
                reply = "🔍 I see this is a question, but I couldn't extract the filters. Try /list or /search."
                await update.message.reply_text(reply)
                await _log("out", uid, cid, reply, "handle_message")
                return

            try:
                rows = await execute_query(result.query, db)
                reply = format_query_results(rows, result.query)
            except Exception as e:
                logger.exception("query execution failed")
                reply = f"❌ Query failed: {e}"

            # Mark inbox row as processed so it doesn't pile up
            await db.execute(
                "UPDATE inbox SET processing_status = 'processed', processed_at = ? WHERE id = ?",
                (datetime.now().isoformat(), inbox_id),
            )
            await db.commit()
            await update.message.reply_text(reply, parse_mode=ParseMode.MARKDOWN)
            await _log("out", uid, cid, reply, "handle_message")
            return

        if result.intent == "note":
            # Save as note AND keep in inbox for review
            await db.execute(
                "INSERT INTO notes (content, source) VALUES (?, 'telegram')",
                (text,),
            )
            await db.commit()
            reply = "📝 Noted! Also kept in inbox for review."
            await update.message.reply_text(reply)
            await _log("out", uid, cid, reply, "handle_message")
            return

        if result.confidence >= 0.7 and result.intent == "new_task":
            # Auto-create task
            project_id = None
            project_name = result.project_name
            if result.project_name:
                proj = await db.execute_fetchall(
                    "SELECT id FROM projects WHERE name = ?", (result.project_name,)
                )
                if proj:
                    project_id = proj[0]["id"]

            cursor = await db.execute(
                """INSERT INTO tasks (title, description, context, priority,
                   project_id, due_date, assigned_to, recurrence, recurrence_interval)
                   VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)""",
                (
                    result.title, result.description, result.context.value,
                    result.priority.value, project_id,
                    result.due_date.isoformat() if result.due_date else None,
                    result.assigned_to,
                    result.recurrence.value if result.recurrence else None,
                    result.recurrence_interval,
                ),
            )
            task_id = cursor.lastrowid

            for tag in result.tags:
                await db.execute(
                    "INSERT OR IGNORE INTO task_tags (task_id, tag) VALUES (?, ?)",
                    (task_id, tag.strip().lower()),
                )

            await db.execute(
                "UPDATE inbox SET processing_status = 'processed', processed_at = ? WHERE id = ?",
                (datetime.now().isoformat(), inbox_id),
            )
            await db.commit()

            reply = format_task_card(
                task_id, result.title, result.context.value,
                result.priority.value, str(result.due_date) if result.due_date else None,
                project_name,
            )
            await update.message.reply_text(reply)
            await _log("out", uid, cid, reply, "handle_message")
        else:
            # Low confidence — ask user to confirm
            await db.execute(
                "UPDATE inbox SET processing_status = 'manual_review' WHERE id = ?",
                (inbox_id,),
            )
            await db.commit()

            keyboard = [
                [
                    InlineKeyboardButton("💼 Pro", callback_data=f"ctx_pro_{inbox_id}"),
                    InlineKeyboardButton("🟢 Perso", callback_data=f"ctx_perso_{inbox_id}"),
                    InlineKeyboardButton("🍊 Family", callback_data=f"ctx_family_{inbox_id}"),
                    InlineKeyboardButton("🎓 Community", callback_data=f"ctx_community_{inbox_id}"),
                ],
                [
                    InlineKeyboardButton("✅ Approve as-is", callback_data=f"approve_{inbox_id}"),
                    InlineKeyboardButton("❌ Dismiss", callback_data=f"dismiss_{inbox_id}"),
                ],
            ]
            reply = (
                f"🤔 I'm not confident about this one:\n"
                f"📋 Title: {result.title}\n"
                f"Context: {result.context.value}\n"
                f"Priority: {result.priority.value}\n\n"
                f"Which context?"
            )
            await update.message.reply_text(
                reply,
                reply_markup=InlineKeyboardMarkup(keyboard),
            )
            await _log("out", uid, cid, reply, "handle_message")
    finally:
        await db.close()


# --- Callback Query Handler ---

async def handle_callback(update: Update, context: ContextTypes.DEFAULT_TYPE):
    query = update.callback_query
    await query.answer()
    data = query.data

    if data.startswith("done_"):
        task_id = int(data.split("_")[1])
        db = await get_db()
        try:
            rows = await db.execute_fetchall("SELECT * FROM tasks WHERE id = ?", (task_id,))
            if not rows:
                await query.edit_message_text(f"Task #{task_id} not found.")
                return
            task = rows[0]
            now = datetime.now().isoformat()
            await db.execute(
                "UPDATE tasks SET status = 'done', completed_at = ?, updated_at = ? WHERE id = ?",
                (now, now, task_id),
            )
            msg = f"✅ Done: #{task_id} {task['title']}"
            if task["recurrence"]:
                from routers.tasks import _next_due_date
                current_due = date.fromisoformat(task["due_date"]) if task["due_date"] else None
                keys = task.keys()
                interval = task["recurrence_interval"] if "recurrence_interval" in keys else None
                next_due = _next_due_date(current_due, task["recurrence"], interval)
                cursor = await db.execute(
                    """INSERT INTO tasks (title, description, context, status, priority,
                       project_id, parent_task_id, due_date, assigned_to, recurrence, recurrence_interval)
                       VALUES (?, ?, ?, 'todo', ?, ?, ?, ?, ?, ?, ?)""",
                    (task["title"], task["description"], task["context"],
                     task["priority"], task["project_id"], task["parent_task_id"],
                     next_due.isoformat(), task["assigned_to"], task["recurrence"], interval),
                )
                new_id = cursor.lastrowid
                tag_rows = await db.execute_fetchall(
                    "SELECT tag FROM task_tags WHERE task_id = ?", (task_id,)
                )
                for tr in tag_rows:
                    await db.execute(
                        "INSERT INTO task_tags (task_id, tag) VALUES (?, ?)",
                        (new_id, tr["tag"]),
                    )
                label = _format_recurrence(task["recurrence"], interval)
                msg += f"\n🔁 Next ({label}): #{new_id} due {next_due}"
            await db.commit()
            await query.edit_message_text(msg)
        finally:
            await db.close()

    elif data.startswith("ctx_"):
        parts = data.split("_")
        ctx = parts[1]
        inbox_id = int(parts[2])
        db = await get_db()
        try:
            rows = await db.execute_fetchall("SELECT * FROM inbox WHERE id = ?", (inbox_id,))
            if not rows:
                return

            parsed = json.loads(rows[0]["parsed_json"]) if rows[0]["parsed_json"] else {}
            parsed["context"] = ctx
            title = parsed.get("title", rows[0]["raw_message"][:100])

            cursor = await db.execute(
                "INSERT INTO tasks (title, context, priority) VALUES (?, ?, ?)",
                (title, ctx, parsed.get("priority", "medium")),
            )
            task_id = cursor.lastrowid
            await db.execute(
                "UPDATE inbox SET processing_status = 'processed', processed_at = ? WHERE id = ?",
                (datetime.now().isoformat(), inbox_id),
            )
            await db.commit()
            await query.edit_message_text(
                format_task_card(task_id, title, ctx, parsed.get("priority", "medium"))
            )
        finally:
            await db.close()

    elif data.startswith("approve_"):
        inbox_id = int(data.split("_")[1])
        db = await get_db()
        try:
            rows = await db.execute_fetchall("SELECT * FROM inbox WHERE id = ?", (inbox_id,))
            if not rows or not rows[0]["parsed_json"]:
                return

            parsed = json.loads(rows[0]["parsed_json"])
            cursor = await db.execute(
                """INSERT INTO tasks (title, description, context, priority, due_date, assigned_to)
                   VALUES (?, ?, ?, ?, ?, ?)""",
                (
                    parsed.get("title", rows[0]["raw_message"][:100]),
                    parsed.get("description"),
                    parsed.get("context", "perso"),
                    parsed.get("priority", "medium"),
                    parsed.get("due_date"),
                    parsed.get("assigned_to"),
                ),
            )
            task_id = cursor.lastrowid
            await db.execute(
                "UPDATE inbox SET processing_status = 'processed', processed_at = ? WHERE id = ?",
                (datetime.now().isoformat(), inbox_id),
            )
            await db.commit()
            await query.edit_message_text(
                format_task_card(
                    task_id, parsed.get("title", "?"),
                    parsed.get("context", "perso"), parsed.get("priority", "medium"),
                )
            )
        finally:
            await db.close()

    elif data.startswith("dismiss_"):
        inbox_id = int(data.split("_")[1])
        db = await get_db()
        try:
            await db.execute(
                "UPDATE inbox SET processing_status = 'processed', processed_at = ? WHERE id = ?",
                (datetime.now().isoformat(), inbox_id),
            )
            await db.commit()
            await query.edit_message_text("❌ Dismissed")
        finally:
            await db.close()


def create_bot_app() -> Application | None:
    """Create and configure the Telegram bot application."""
    if not TELEGRAM_BOT_TOKEN:
        logger.warning("No Telegram bot token configured — bot disabled")
        return None

    app = Application.builder().token(TELEGRAM_BOT_TOKEN).build()

    app.add_handler(CommandHandler("start", cmd_start))
    app.add_handler(CommandHandler("help", cmd_start))
    app.add_handler(CommandHandler("add", cmd_add))
    app.add_handler(CommandHandler("list", cmd_list))
    app.add_handler(CommandHandler("done", cmd_done))
    app.add_handler(CommandHandler("status", cmd_status))
    app.add_handler(CommandHandler("inbox", cmd_inbox))
    app.add_handler(CommandHandler("search", cmd_search))
    app.add_handler(CommandHandler("log", cmd_log))
    app.add_handler(CallbackQueryHandler(handle_callback))
    app.add_handler(MessageHandler(filters.TEXT & ~filters.COMMAND, handle_message))

    return app
