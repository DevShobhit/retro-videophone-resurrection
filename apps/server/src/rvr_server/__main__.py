"""Development entry point: ``uv run python -m rvr_server``.

Production starts ``uvicorn rvr_server.app:create_app --factory`` directly with one worker.
"""

from __future__ import annotations

import os
from typing import Any

import uvicorn

from rvr_server.settings import environment_with_dotenv, load_settings

APP_TARGET = "rvr_server.app:create_app"
MAX_WS_MESSAGE_BYTES = 65536


def uvicorn_options(host: str = "127.0.0.1", *, reload: bool = False) -> dict[str, Any]:
    """Keyword arguments for ``uvicorn.run``.

    ``log_config=None`` leaves logging to ``configure_logging`` so uvicorn logs are redacted.
    ``ws="websockets-sansio"`` avoids the deprecated legacy ``websockets`` implementation.
    ``access_log=False`` keeps the ``token`` query parameter out of access log lines.
    One worker, because the registry and the rate limiter are in memory.
    """
    settings, _issues = load_settings(environment_with_dotenv(os.environ))
    port = settings.port if settings is not None else 8080  # the factory reports invalid settings
    return {
        "factory": True,
        "host": host,
        "port": port,
        "ws": "websockets-sansio",
        "ws_max_size": MAX_WS_MESSAGE_BYTES,
        "log_config": None,
        "access_log": False,
        "workers": 1,
        "reload": reload,
    }


def main() -> None:
    os.environ.setdefault("APP_ENV", "development")
    uvicorn.run(APP_TARGET, **uvicorn_options(reload=True))


if __name__ == "__main__":
    main()
