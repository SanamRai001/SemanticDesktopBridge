#!/usr/bin/env python3
"""Maple loopback-only TLS entrypoint for the NOCA browser controller."""

from __future__ import annotations

import asyncio
import logging
import multiprocessing
import os
import sys
from pathlib import Path

PACKAGE_DIR = Path(__file__).resolve().parent
CONTROLLER_DIR = PACKAGE_DIR / "browser_controller"

for entry in (str(CONTROLLER_DIR), str(PACKAGE_DIR)):
    if entry not in sys.path:
        sys.path.insert(0, entry)

DEFAULT_HOST = "127.0.0.1"
DEFAULT_PORT = 8001
ALLOWED_LOOPBACK_HOSTS = {"127.0.0.1"}


def _default_state_root() -> Path:
    if sys.platform == "win32":
        local_app_data = os.getenv("LOCALAPPDATA")
        base = Path(local_app_data) if local_app_data else (Path.home() / "AppData" / "Local")
        return base / "Maple" / "noca-browser"
    return Path.home() / ".maple" / "noca-browser"


def _resolve_host() -> str:
    raw = os.getenv("NOCA_BROWSER_HOST", DEFAULT_HOST).strip() or DEFAULT_HOST
    if raw not in ALLOWED_LOOPBACK_HOSTS:
        raise RuntimeError(
            f"NOCA_BROWSER_HOST must be loopback-only (127.0.0.1), got {raw!r}"
        )
    return raw


def _resolve_port() -> int:
    raw = os.getenv("NOCA_BROWSER_PORT", str(DEFAULT_PORT)).strip() or str(DEFAULT_PORT)
    try:
        port = int(raw)
    except ValueError as exc:
        raise RuntimeError(f"Invalid NOCA_BROWSER_PORT: {raw!r}") from exc
    if port < 1024 or port > 65535:
        raise RuntimeError(f"NOCA_BROWSER_PORT out of range (1024..65535): {port}")
    return port


def main() -> None:
    multiprocessing.freeze_support()

    if sys.platform == "win32":
        asyncio.set_event_loop_policy(asyncio.WindowsProactorEventLoopPolicy())

    host = _resolve_host()
    port = _resolve_port()

    state_root = _default_state_root()
    browser_root = os.getenv("NOCA_BROWSER_ROOT") or str(state_root)
    os.environ["NOCA_BROWSER_ROOT"] = browser_root
    os.environ.setdefault(
        "BROWSER_USER_DATA_DIR",
        str(Path(browser_root) / "profile" / "default"),
    )
    os.environ.setdefault(
        "BROWSER_DOWNLOADS_PATH",
        str(Path(browser_root) / "downloads"),
    )
    os.environ["NOCA_SERVICE_AUTH_PUBLIC_DOCS"] = "false"

    log_base = Path(os.getenv("NOCA_LOG_DIR") or browser_root)
    log_base.mkdir(parents=True, exist_ok=True)

    from core.runtime import configure_logging, hide_console_window, log_runtime_context
    from service_transport import uvicorn_tls_kwargs

    log_file = configure_logging(base_dir=log_base)
    logger = logging.getLogger(__name__)
    logger.info("NOCA browser controller logging configured at %s", log_file)

    hide_console_window(logger)
    log_runtime_context(logger)

    tls_kwargs = uvicorn_tls_kwargs()

    import uvicorn
    from core.lifespan import get_session_count
    from main import app

    if not any(getattr(route, "path", None) == "/health/ready" for route in app.routes):
        @app.get("/health/ready")
        def health_ready():
            return {
                "ok": True,
                "ready": True,
                "service": "noca-browser",
                "port": port,
                "executable_configured": bool(
                    os.getenv("BROWSER_EXECUTABLE_PATH") or os.getenv("BROWSER_CDP_URL")
                ),
                "active_sessions": get_session_count(),
            }

    logger.info("Starting NOCA browser controller on https://%s:%s", host, port)
    uvicorn.run(
        app,
        host=host,
        port=port,
        log_level="info",
        http="h11",
        ws="websockets",
        ws_max_size=1024 * 1024 * 1024,
        **tls_kwargs,
    )


if __name__ == "__main__":
    main()
