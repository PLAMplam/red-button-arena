"""
Red Button Arena — FastAPI Batch-Tick Server (server.py)
Run with:
    uvicorn server:app --host 0.0.0.0 --port 8000 --no-access-log
"""

from main import app, game  # noqa: F401
