"""Application factory: ``create_app`` wires settings, state, middleware, routers and lifespan.

Run it with ``uvicorn rvr_server.app:create_app --factory`` (one worker: the session registry and
the rate limiter live in memory).
"""

from __future__ import annotations

import contextlib
import os
import secrets as _secrets
import time
from collections.abc import AsyncIterator, Callable
from dataclasses import dataclass
from typing import Any, cast

import aiohttp
import structlog
from fastapi import FastAPI
from langchain_core.runnables import Runnable, RunnableConfig
from pydantic import SecretStr
from starlette.requests import HTTPConnection

import rvr_server
from rvr_server.adapters.base import RestorationRequest, RestorationResult
from rvr_server.adapters.chain import build_restoration_chain
from rvr_server.clock import Clock, MonotonicClock
from rvr_server.cost import CostLedger
from rvr_server.hub import SignalingHub
from rvr_server.logging import configure_logging
from rvr_server.middleware import SecurityHeadersMiddleware, add_cors
from rvr_server.ratelimit import (
    ConnectionCaps,
    IceRateLimiter,
    SlidingWindowRateLimiter,
    TokenBucket,
)
from rvr_server.registry import SessionInfo, SessionRegistry
from rvr_server.routers.ice import create_ice_router
from rvr_server.routers.restore import create_restore_router, register_restore_exception_handlers
from rvr_server.routers.signaling import create_signaling_router
from rvr_server.settings import Settings, environment_with_dotenv, startup
from rvr_server.tokens import TokenSigner
from rvr_server.turn import TurnProvider, build_turn_provider

_log = structlog.get_logger("rvr_server.app")

Adapter = Runnable[RestorationRequest, RestorationResult]


@dataclass
class AppState:
    """Everything the routes share. Stored on ``app.state.rvr``; tests may replace members."""

    settings: Settings
    clock: Clock
    registry: SessionRegistry
    hub: SignalingHub
    limiter: SlidingWindowRateLimiter
    ice_limiter: IceRateLimiter
    message_limiter_factory: Callable[[], TokenBucket]
    connection_caps: ConnectionCaps
    token_signer: TokenSigner
    trusted_proxy: bool
    ledger: CostLedger
    adapter: Adapter | None
    turn_provider: TurnProvider
    secrets: Callable[[], list[str]]
    session: aiohttp.ClientSession | None = None


def get_state(connection: HTTPConnection) -> AppState:
    """FastAPI dependency (and helper) returning the ``AppState`` of the running app."""
    return cast(AppState, connection.app.state.rvr)


class _StateChain:
    """Stands in for the chain in the restore router: reads ``AppState.adapter`` per call, so the
    lifespan can build the real chain after the router exists and tests can replace it."""

    def __init__(self, app: FastAPI) -> None:
        self._app = app

    async def ainvoke(
        self, input: RestorationRequest, config: RunnableConfig | None = None, **kwargs: Any
    ) -> RestorationResult:
        adapter = get_state_from_app(self._app).adapter
        if adapter is None:
            raise RuntimeError("restoration adapter is not ready")
        return await adapter.ainvoke(input, config, **kwargs)


def get_state_from_app(app: FastAPI) -> AppState:
    return cast(AppState, app.state.rvr)


def _log_availability(settings: Settings) -> None:
    """Log what ``startup`` logs, for settings that were passed in instead of loaded."""
    missing = settings.key_missing
    if missing is not None:
        _log.error("missing key", variable=missing)
    if settings.restoration_provider is None:
        _log.warning("no restoration provider configured")
    for name in settings.usable_chain()[1]:
        _log.warning("fallback provider dropped, missing variable", variable=name)


def create_app(
    settings: Settings | None = None,
    *,
    adapter: Adapter | None = None,
    clock: Clock | None = None,
    registry: SessionRegistry | None = None,
) -> FastAPI:
    """Build the application.

    ``settings=None`` loads and validates the process environment and exits with status 1 on any
    issue. ``adapter`` replaces the Restoration_Adapter that the lifespan would build. The proxy
    reports Unavailable (503) whenever ``settings`` has no usable primary provider, even when an
    adapter is injected.
    """
    current: list[Settings] = []

    def secrets() -> list[str]:
        return current[0].secret_values() if current else []

    configure_logging(secrets)

    issues = rvr_server.STARTUP_TRACING_ISSUES
    if issues:
        for issue in issues:
            _log.error("tracing configuration is not allowed", variable=issue.field)
        raise SystemExit(1)

    if settings is None:
        settings = startup(environment_with_dotenv(os.environ)).settings
    else:
        _log_availability(settings)
    if settings.signing_secret is None or not settings.signing_secret.get_secret_value():
        # Settings built outside `startup` (tests, eval harness). Production fails closed, as
        # `startup` does; development never signs with an empty key.
        if settings.app_env == "production":
            raise RuntimeError("SIGNING_SECRET is required when APP_ENV is production")
        settings = settings.model_copy(
            update={"signing_secret": SecretStr(_secrets.token_urlsafe(32))}
        )
        _log.warning("generated an ephemeral SIGNING_SECRET; Session_Tokens expire on restart")
    signing_secret = settings.signing_secret
    assert signing_secret is not None  # set above: from settings or ephemeral (development)
    current.append(settings)
    config = settings

    clock = clock if clock is not None else MonotonicClock()
    registry = registry if registry is not None else SessionRegistry()
    limiter = SlidingWindowRateLimiter(settings.rate_limit_per_min, clock)
    ledger = CostLedger(limiter, clock)
    ice_limiter = IceRateLimiter(
        SlidingWindowRateLimiter(
            settings.ice_rate_limit_per_min, clock, settings.ice_rate_limit_window_s * 1000
        ),
        SlidingWindowRateLimiter(
            settings.ice_rate_limit_burst, clock, settings.ice_rate_limit_burst_window_s * 1000
        ),
    )
    message_capacity = settings.message_rate_limit_burst
    message_rate = float(settings.message_rate_limit_per_s)
    shared_clock = clock
    registry.add_close_listener(lambda info: _end_session(ledger, info))
    state = AppState(
        settings=settings,
        clock=clock,
        registry=registry,
        hub=SignalingHub(registry),
        limiter=limiter,
        ice_limiter=ice_limiter,
        message_limiter_factory=lambda: TokenBucket(message_capacity, message_rate, shared_clock),
        connection_caps=ConnectionCaps(
            settings.connection_cap_per_ip, settings.connection_cap_global
        ),
        token_signer=TokenSigner(signing_secret, settings.token_lifetime_seconds),
        trusted_proxy=settings.trusted_proxy,
        ledger=ledger,
        adapter=adapter,
        turn_provider=build_turn_provider(settings),
        secrets=settings.secret_values,
    )

    @contextlib.asynccontextmanager
    async def lifespan(app: FastAPI) -> AsyncIterator[None]:
        built = False
        async with aiohttp.ClientSession() as session:
            state.session = session
            try:
                if state.adapter is None and config.usable_chain()[0]:
                    state.adapter = build_restoration_chain(config, session, state.clock)
                    built = True
                yield
            finally:
                if built:
                    state.adapter = None
                state.session = None

    production = settings.app_env == "production"
    app = FastAPI(
        title="Retro Videophone Resurrection",
        lifespan=lifespan,
        docs_url=None if production else "/docs",
        redoc_url=None if production else "/redoc",
        openapi_url=None if production else "/openapi.json",
    )
    app.state.rvr = state

    # Starlette makes the last middleware added the outermost: security headers wrap CORS.
    add_cors(app, settings.allowed_origins)
    app.add_middleware(SecurityHeadersMiddleware, app_env=settings.app_env)

    chain = (
        cast(Adapter, _StateChain(app))
        if adapter is not None or settings.usable_chain()[0]
        else None
    )
    app.include_router(
        create_signaling_router(lambda: get_state_from_app(app), settings.allowed_origins)
    )
    app.include_router(create_ice_router(lambda: get_state_from_app(app).turn_provider, time.time))
    app.include_router(
        create_restore_router(
            chain=chain,
            limiter=limiter,
            registry=registry,
            ledger=ledger,
            clock=clock,
            settings=settings,
        )
    )
    register_restore_exception_handlers(app, settings.secret_values)

    @app.get("/healthz")
    async def healthz() -> dict[str, str]:
        return {"status": "ok"}

    return app


def _end_session(ledger: CostLedger, info: SessionInfo) -> None:
    ledger.end_session(info.session_id)


__all__ = ["AppState", "create_app", "get_state"]
