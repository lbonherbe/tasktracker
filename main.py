import asyncio
import logging
from contextlib import asynccontextmanager

from fastapi import FastAPI
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles

from config import WEB_HOST, WEB_PORT
from database import init_db
from routers import tasks, projects, inbox, notes, export, stats, telegram_log, activity
from services.auth import AuthMiddleware
from services.telegram_bot import create_bot_app
from services.backup import backup_db

logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s [%(name)s] %(levelname)s: %(message)s",
)
# httpx logs every request URL at INFO, and Telegram Bot API URLs carry the bot token
logging.getLogger("httpx").setLevel(logging.WARNING)
logger = logging.getLogger(__name__)

bot_app = None


async def run_backup_scheduler():
    """Run nightly backup at 2 AM."""
    while True:
        from datetime import datetime
        now = datetime.now()
        # Calculate seconds until next 2 AM
        target = now.replace(hour=2, minute=0, second=0, microsecond=0)
        if now >= target:
            from datetime import timedelta
            target += timedelta(days=1)
        wait = (target - now).total_seconds()
        logger.info(f"Next backup in {wait / 3600:.1f} hours")
        await asyncio.sleep(wait)
        logger.info("Running nightly backup...")
        backup_db()


@asynccontextmanager
async def lifespan(app: FastAPI):
    # Startup
    logger.info("Initializing database...")
    await init_db()

    # Start Telegram bot
    global bot_app
    bot_app = create_bot_app()
    if bot_app:
        logger.info("Starting Telegram bot...")
        await bot_app.initialize()
        await bot_app.start()
        await bot_app.updater.start_polling(drop_pending_updates=True)

    # Start backup scheduler
    backup_task = asyncio.create_task(run_backup_scheduler())

    logger.info(f"TaskTracker ready on {WEB_HOST}:{WEB_PORT}")
    yield

    # Shutdown
    backup_task.cancel()
    if bot_app:
        logger.info("Stopping Telegram bot...")
        await bot_app.updater.stop()
        await bot_app.stop()
        await bot_app.shutdown()


app = FastAPI(title="TaskTracker", version="2.0.0", lifespan=lifespan)

# Auth guard for all /api* paths. Off by default; see docs/REMOTE-ACCESS.md.
app.add_middleware(AuthMiddleware)

# Register API routers
app.include_router(tasks.router)
app.include_router(projects.router)
app.include_router(inbox.router)
app.include_router(notes.router)
app.include_router(export.router)
app.include_router(stats.router)
app.include_router(telegram_log.router)
app.include_router(activity.router)

# Serve web dashboard
@app.get("/")
async def root():
    return FileResponse("static/index.html")

@app.get("/service-worker.js")
async def service_worker():
    return FileResponse(
        "static/service-worker.js",
        media_type="application/javascript",
        headers={"Service-Worker-Allowed": "/"},
    )

@app.get("/manifest.json")
async def manifest():
    return FileResponse("static/manifest.json", media_type="application/manifest+json")

app.mount("/static", StaticFiles(directory="static"), name="static")


if __name__ == "__main__":
    import uvicorn
    uvicorn.run("main:app", host=WEB_HOST, port=WEB_PORT, reload=True)
