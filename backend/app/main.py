import asyncio
import sys

# Playwright drives Chromium via subprocesses. On Windows, SelectorEventLoop cannot spawn
# subprocesses and raises NotImplementedError — Proactor is required.
if sys.platform == "win32":
    asyncio.set_event_loop_policy(asyncio.WindowsProactorEventLoopPolicy())

from fastapi import FastAPI
from fastapi.staticfiles import StaticFiles

from app.api.v1.scan import router as scan_router
from app.core.config import get_settings

app = FastAPI(
    title="Baseer API",
    description="CyberTwin — Baseer: Quishing (QR phishing) analysis backend",
    version="0.1.0",
)

app.include_router(scan_router, prefix="/api/v1")

_settings = get_settings()
_settings.security_scans_dir.mkdir(parents=True, exist_ok=True)
app.mount(
    "/security-scans",
    StaticFiles(directory=str(_settings.security_scans_dir)),
    name="security_scans",
)


@app.get("/health")
async def health() -> dict[str, bool]:
    return {"ok": True}
