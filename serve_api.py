"""
Run the FastAPI app from the Quishing repo root (fixes `ModuleNotFoundError: app`).

Usage (from this directory):
  python serve_api.py
"""
from __future__ import annotations

import subprocess
import sys
from pathlib import Path

BACKEND = Path(__file__).resolve().parent / "backend"


def main() -> int:
    if not (BACKEND / "app" / "main.py").is_file():
        print("Expected backend layout missing: backend/app/main.py", file=sys.stderr)
        return 1
    cmd = [
        sys.executable,
        "-m",
        "uvicorn",
        "app.main:app",
        "--reload",
        "--host",
        "127.0.0.1",
        "--port",
        "8000",
    ]
    return int(subprocess.call(cmd, cwd=str(BACKEND)))


if __name__ == "__main__":
    raise SystemExit(main())
