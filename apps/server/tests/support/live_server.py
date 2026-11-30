"""Live-server fixture: a real ``uvicorn.Server`` on a loopback port inside the test's event loop.

Clients are ``aiohttp`` (HTTP) and ``websockets`` (signaling). The fake restoration provider is
the session-scoped ``pytest-httpserver`` from ``tests.support.provider``, reached through a real
``ReplicateRunnable`` (``allowed_schemes=("http",)``, ``allowed_hosts=("127.0.0.1",)``), so no
request leaves the loopback interface.
"""

from __future__ import annotations

import asyncio
import contextlib
import io
import logging
from collections.abc import AsyncIterator, Callable
from dataclasses import dataclass
from typing import Any, cast

import aiohttp
import pytest
import structlog
import uvicorn
from pydantic import SecretStr

from rvr_server.__main__ import uvicorn_options
from rvr_server.adapters.replicate import ReplicateRunnable
from rvr_server.app import AppState
from rvr_server.clock import MonotonicClock
from tests.support.apps import TEST_KEY, TEST_ORIGIN, TEST_SIGNING_SECRET, make_app
from tests.support.provider import ProviderServer

HOST = "127.0.0.1"
VIDEO_MODEL = "test-video-model"
AUDIO_MODEL = "test-audio-model"


class OffsetClock(MonotonicClock):
    """Real time shifted by ``offset_ms``. A negative offset gives the provider client more time
    than the proxy allows, so the proxy's own budget timeout fires first (504)."""

    def __init__(self, offset_ms: float) -> None:
        self._offset_ms = offset_ms

    def now_ms(self) -> float:
        return super().now_ms() + self._offset_ms


@dataclass
class LiveServer:
    base_url: str  # http://127.0.0.1:<port>
    ws_url: str  # ws://127.0.0.1:<port>
    state: AppState
    server: uvicorn.Server
    logs: Callable[[], str]  # everything the application logged so far (JSON lines)

    def url(self, path: str) -> str:
        return f"{self.base_url}{path}"

    def ws(self, participant_id: str) -> str:
        return f"{self.ws_url}/signal?participantId={participant_id}"


@contextlib.asynccontextmanager
async def _capture_logs() -> AsyncIterator[Callable[[], str]]:
    """Attach a second handler that shares the redacting formatter of the application's handler."""
    buffer = io.StringIO()
    handler = logging.StreamHandler(buffer)
    root = logging.getLogger()
    for existing in root.handlers:
        if isinstance(existing.formatter, structlog.stdlib.ProcessorFormatter):
            handler.setFormatter(existing.formatter)
            break
    root.addHandler(handler)
    try:
        yield buffer.getvalue
    finally:
        root.removeHandler(handler)


@contextlib.asynccontextmanager
async def start_live_server(
    provider: ProviderServer | None = None,
    *,
    provider_clock_offset_ms: float = 0.0,
    **overrides: Any,
) -> AsyncIterator[LiveServer]:
    """Run the app under uvicorn on an ephemeral loopback port until the block exits.

    ``overrides`` go to ``make_app`` (settings fields, ``adapter``, ``clock``, ``registry``). The
    clock defaults to the real monotonic clock. With ``provider`` the restoration adapter is a
    ``ReplicateRunnable`` aimed at that fake provider, using the test key.
    """
    options = uvicorn_options()
    assert options["workers"] == 1  # the registry and the rate limiter live in this process
    async with contextlib.AsyncExitStack() as stack:
        overrides.setdefault("clock", MonotonicClock())
        overrides.setdefault("app_env", "development")
        overrides.setdefault("signing_secret", TEST_SIGNING_SECRET)
        if provider is not None:
            session = await stack.enter_async_context(aiohttp.ClientSession())
            overrides["adapter"] = ReplicateRunnable(
                session,
                OffsetClock(provider_clock_offset_ms),
                SecretStr(TEST_KEY),
                VIDEO_MODEL,
                AUDIO_MODEL,
                base_url=provider.url,
                allowed_hosts=(HOST,),
                allowed_schemes=("http",),
                poll_interval_ms=10,
            )
        logs = await stack.enter_async_context(_capture_logs())
        app = make_app(**overrides)
        config = uvicorn.Config(
            app,
            host=HOST,
            port=0,
            ws=options["ws"],
            ws_max_size=options["ws_max_size"],
            log_config=None,
            log_level="info",
        )
        server = uvicorn.Server(config)
        task = asyncio.create_task(server.serve())
        try:
            while not server.started:
                if task.done():
                    await task  # surfaces the startup error
                await asyncio.sleep(0.005)
            port = server.servers[0].sockets[0].getsockname()[1]
            yield LiveServer(
                base_url=f"http://{HOST}:{port}",
                ws_url=f"ws://{HOST}:{port}",
                state=cast(AppState, app.state.rvr),
                server=server,
                logs=logs,
            )
        finally:
            server.should_exit = True
            await task


@pytest.fixture
async def live_server() -> AsyncIterator[LiveServer]:
    """A live server with a passthrough restoration adapter and the test origin allowed."""
    async with start_live_server() as live:
        yield live


__all__ = [
    "AUDIO_MODEL",
    "TEST_ORIGIN",
    "VIDEO_MODEL",
    "LiveServer",
    "OffsetClock",
    "live_server",
    "start_live_server",
]
