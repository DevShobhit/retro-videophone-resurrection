"""``/restore/*`` router, driven through the in-house ASGI driver with scripted chains."""

from __future__ import annotations

import asyncio
import contextlib
import json
from dataclasses import dataclass
from typing import Any

import pytest
from fastapi import FastAPI
from hypothesis import given
from hypothesis import settings as hsettings
from hypothesis import strategies as st
from langchain_core.runnables import Runnable

from rvr_server.adapters.base import (
    BudgetExhausted,
    ProviderError,
    RestorationRequest,
    RestorationResult,
    TransientProviderError,
)
from rvr_server.adapters.chain import INTERNAL_ERROR_MESSAGE
from rvr_server.clock import ManualClock
from rvr_server.cost import CostLedger
from rvr_server.ratelimit import SlidingWindowRateLimiter
from rvr_server.registry import SessionRegistry
from rvr_server.routers.restore import (
    create_restore_router,
    register_restore_exception_handlers,
)
from rvr_server.settings import Settings
from tests.support.asgi import HttpResponse, http_request
from tests.support.fakes import HANG, ProbeRunnable, ScriptedRunnable, ScriptStep

KEY = "sk-very-secret-key-123"
PNG = b"\x89PNG\r\n\x1a\n" + b"frame-data"
WAV = b"RIFF\x00\x00\x00\x00WAVEdata"
SID = "s1"


def make_settings(**overrides: Any) -> Settings:
    values: dict[str, Any] = {
        "restoration_provider": "replicate",
        "replicate_api_token": KEY,
        "rate_limit_per_min": 3,
        "max_payload_bytes": 64,
    }
    values.update(overrides)
    return Settings(**values)


@dataclass
class Env:
    app: FastAPI
    clock: ManualClock
    registry: SessionRegistry
    limiter: SlidingWindowRateLimiter
    ledger: CostLedger
    settings: Settings


def make_env(
    chain: Runnable[RestorationRequest, RestorationResult] | None,
    clock: ManualClock | None = None,
    **overrides: Any,
) -> Env:
    clock = clock or ManualClock()
    cfg = make_settings(**overrides)
    registry = SessionRegistry()
    registry.open(SID, ("a", "b"))
    limiter = SlidingWindowRateLimiter(cfg.rate_limit_per_min, clock)
    ledger = CostLedger(limiter, clock)
    app = FastAPI()
    app.include_router(
        create_restore_router(
            chain=chain,
            limiter=limiter,
            registry=registry,
            ledger=ledger,
            clock=clock,
            settings=cfg,
        )
    )
    register_restore_exception_handlers(app, cfg.secret_values)
    return Env(app, clock, registry, limiter, ledger, cfg)


def scripted(clock: ManualClock, *script: ScriptStep) -> ScriptedRunnable:
    return ScriptedRunnable("p", clock, script)


def frame_headers(
    sid: str = SID, seq: str = "0", ctype: str = "image/png"
) -> list[tuple[str, str]]:
    return [("x-session-id", sid), ("x-frame-seq", seq), ("content-type", ctype)]


async def post_frame(env: Env, body: bytes = PNG, **kw: Any) -> HttpResponse:
    return await http_request(
        env.app, "POST", "/restore/frame", headers=frame_headers(**kw), body=body
    )


async def test_frame_success_returns_restored_png() -> None:
    clock = ManualClock()
    leg = scripted(clock, b"RESTORED")
    env = make_env(leg, clock)
    res = await post_frame(env)
    assert res.status == 200
    assert res.body == b"RESTORED"
    assert res.header("content-type") == "image/png"
    assert leg.calls[0].deadline_ms == clock.now_ms() + env.settings.latency_budget_ms


async def test_audio_success_and_headers() -> None:
    clock = ManualClock()
    env = make_env(scripted(clock, b"WAVOUT"), clock)
    res = await http_request(
        env.app,
        "POST",
        "/restore/audio",
        headers=[("x-session-id", SID), ("x-clip-seq", "4"), ("content-type", "audio/wav")],
        body=WAV,
    )
    assert (res.status, res.body, res.header("content-type")) == (200, b"WAVOUT", "audio/wav")


async def test_chain_receives_config_without_callbacks() -> None:
    probe = ProbeRunnable()
    env = make_env(probe)
    assert (await post_frame(env)).status == 200
    assert probe.seen_handlers == [[]]


async def test_config_endpoint_is_public_only() -> None:
    env = make_env(None)
    res = await http_request(env.app, "GET", "/restore/config")
    assert res.status == 200
    assert res.json()["available"] is True
    assert set(res.json()) == {
        "latencyBudgetMs",
        "samplingRateFps",
        "rateLimitPerMin",
        "audioClipSeconds",
        "available",
    }
    assert KEY not in res.body.decode()


async def test_unavailable_when_chain_missing_or_key_missing() -> None:
    env = make_env(None)
    res = await post_frame(env)
    assert res.status == 503
    assert res.json()["code"] == "RESTORATION_UNAVAILABLE"
    clock = ManualClock()
    env2 = make_env(scripted(clock, b"x"), clock, replicate_api_token=None)
    assert (await post_frame(env2)).status == 503
    assert env2.limiter.counts(SID).accepted == 0


async def test_gate_order_413_before_400_before_404_before_429() -> None:
    clock = ManualClock()
    leg = scripted(clock, b"x")
    env = make_env(leg, clock)
    # 413 by content-length, even though the headers are bad too.
    big = b"\x89PNG\r\n\x1a\n" + b"x" * 100
    res = await http_request(
        env.app, "POST", "/restore/frame", headers=[("content-length", "101")], body=big
    )
    assert (res.status, res.json()["code"]) == (413, "PAYLOAD_TOO_LARGE")
    # 413 by streamed size when no content-length is declared.
    assert (await post_frame(env, big)).status == 413
    # 400 before 404: bad type for an unknown session.
    assert (await post_frame(env, sid="nope", ctype="text/plain")).status == 400
    assert (await post_frame(env, sid="nope")).status == 404
    assert env.limiter.counts("nope").accepted == 0 and leg.calls == []


@pytest.mark.parametrize(
    ("kwargs", "body"),
    [
        ({"sid": ""}, PNG),
        ({"seq": "-1"}, PNG),
        ({"seq": "abc"}, PNG),
        ({"ctype": "image/jpeg"}, PNG),
        ({}, b"not a png"),
        ({}, b""),
    ],
)
async def test_malformed_requests_return_400_without_echo(
    kwargs: dict[str, str], body: bytes
) -> None:
    clock = ManualClock()
    leg = scripted(clock, b"x")
    env = make_env(leg, clock)
    res = await post_frame(env, body, **kwargs)
    assert res.status == 400
    assert res.json() == {"code": "MALFORMED_REQUEST", "message": "Malformed request."}
    assert leg.calls == [] and env.limiter.counts(SID).accepted == 0


async def test_audio_requires_clip_seq_and_riff_wave() -> None:
    env = make_env(scripted(ManualClock(), b"x"))
    h = [("x-session-id", SID), ("x-frame-seq", "1"), ("content-type", "audio/wav")]
    res = await http_request(env.app, "POST", "/restore/audio", headers=h, body=WAV)
    assert res.status == 400
    h = [("x-session-id", SID), ("x-clip-seq", "1"), ("content-type", "audio/wav")]
    res = await http_request(env.app, "POST", "/restore/audio", headers=h, body=b"RIFF0000XXXXdata")
    assert res.status == 400


async def test_rate_limit_returns_429_with_retry_after_and_no_provider_call() -> None:
    clock = ManualClock()
    leg = scripted(clock, b"x")
    env = make_env(leg, clock, rate_limit_per_min=2)
    assert (await post_frame(env)).status == 200
    assert (await post_frame(env)).status == 200
    res = await post_frame(env)
    assert res.status == 429
    assert res.json()["code"] == "RATE_LIMITED"
    retry = int(res.header("retry-after") or "0")
    assert retry >= 1 and res.json()["retryAfterSec"] == retry
    assert len(leg.calls) == 2
    clock.advance(retry * 1000)
    assert (await post_frame(env)).status == 200


async def test_retries_and_fallbacks_count_once() -> None:
    clock = ManualClock()
    first = scripted(clock, TransientProviderError("t"), ProviderError("p"))
    second = scripted(clock, b"OK")
    chain = first.with_retry(
        retry_if_exception_type=(TransientProviderError,),
        wait_exponential_jitter=False,
        stop_after_attempt=3,
    ).with_fallbacks([second], exceptions_to_handle=(ProviderError,))
    env = make_env(chain, clock)
    res = await post_frame(env)
    assert res.status == 200 and len(first.calls) == 2 and len(second.calls) == 1
    assert env.limiter.counts(SID).accepted == 1


@pytest.mark.parametrize(
    ("error", "status", "code"),
    [
        (BudgetExhausted("late"), 504, "PROVIDER_TIMEOUT"),
        (TimeoutError("slow"), 504, "PROVIDER_TIMEOUT"),
        (ProviderError(f"bad {KEY}"), 502, "PROVIDER_ERROR"),
        (ValueError(f"boom {KEY}"), 500, "INTERNAL_ERROR"),
    ],
)
async def test_error_mapping_and_secrecy(error: Any, status: int, code: str) -> None:
    clock = ManualClock()
    env = make_env(scripted(clock, error), clock)
    res = await post_frame(env)
    assert (res.status, res.json()["code"]) == (status, code)
    assert KEY not in res.body.decode()
    assert all(KEY not in v.decode() for _, v in res.headers)
    if status == 500:
        assert res.json()["message"] == INTERNAL_ERROR_MESSAGE


async def test_hung_provider_times_out_with_504(monkeypatch: pytest.MonkeyPatch) -> None:
    clock = ManualClock()
    env = make_env(scripted(clock, HANG), clock, latency_budget_ms=500)
    monkeypatch.setattr("rvr_server.routers.restore.PROVIDER_GRACE_MS", 0.0)
    res = await post_frame(env)
    assert (res.status, res.json()["code"]) == (504, "PROVIDER_TIMEOUT")


async def test_health_counts_toward_limit_and_checks_session() -> None:
    clock = ManualClock()
    leg = scripted(clock, b"x")
    env = make_env(leg, clock)
    res = await http_request(env.app, "GET", "/restore/health", headers=[("x-session-id", SID)])
    assert (res.status, res.json()) == (200, {"status": "ok"})
    assert leg.calls and env.limiter.counts(SID).accepted == 1
    res = await http_request(env.app, "GET", "/restore/health", headers=[("x-session-id", "zz")])
    assert res.status == 404
    res = await http_request(env.app, "GET", "/restore/health")
    assert res.status == 400


async def test_openapi_documents_routes_and_error_models() -> None:
    env = make_env(None)
    doc = json.dumps(env.app.openapi())
    for path in ("/restore/frame", "/restore/audio", "/restore/health", "/restore/config"):
        assert path in doc
    for status in ("400", "404", "413", "429", "502", "503", "504"):
        assert f'"{status}"' in doc
    assert "ProxyErrorBody" in doc and "X-Session-Id" in doc and KEY not in doc


async def test_unexpected_gate_error_is_500_with_fixed_message(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    env = make_env(scripted(ManualClock(), b"x"))

    def boom(_sid: str) -> bool:
        raise RuntimeError(f"db down {KEY}")

    monkeypatch.setattr(env.registry, "is_active", boom)
    # Starlette sends the 500 response, then re-raises for the server to log.
    res = await _capture_500(env)
    assert res[0] == 500
    assert json.loads(res[1]) == {"code": "INTERNAL_ERROR", "message": INTERNAL_ERROR_MESSAGE}


async def _capture_500(env: Env) -> tuple[int, bytes]:
    status = 0
    chunks: list[bytes] = []
    sent_body = False

    async def receive() -> Any:
        nonlocal sent_body
        if not sent_body:
            sent_body = True
            return {"type": "http.request", "body": PNG, "more_body": False}
        await asyncio.Event().wait()

    async def send(message: Any) -> None:
        nonlocal status
        if message["type"] == "http.response.start":
            status = message["status"]
        elif message["type"] == "http.response.body":
            chunks.append(message.get("body", b""))

    scope = {
        "type": "http",
        "asgi": {"version": "3.0"},
        "http_version": "1.1",
        "method": "POST",
        "scheme": "http",
        "path": "/restore/frame",
        "raw_path": b"/restore/frame",
        "query_string": b"",
        "root_path": "",
        "headers": [(k.encode(), v.encode()) for k, v in frame_headers()],
        "client": ("127.0.0.1", 1),
        "server": ("testserver", 80),
    }
    with contextlib.suppress(RuntimeError):
        await env.app(scope, receive, send)
    return status, b"".join(chunks)


@hsettings(max_examples=25, deadline=None)
@given(limit=st.integers(1, 5), extra=st.integers(1, 4), attempts=st.integers(1, 4))
async def test_limiter_counts_one_per_request_regardless_of_attempts(
    limit: int, extra: int, attempts: int
) -> None:
    """**Validates: Requirements 15.1, 15.2, 15.6**"""
    clock = ManualClock()
    leg = scripted(clock, *([TransientProviderError("t")] * (attempts - 1)), b"ok")
    chain = leg.with_retry(
        retry_if_exception_type=(TransientProviderError,),
        wait_exponential_jitter=False,
        stop_after_attempt=attempts,
    )
    env = make_env(chain, clock, rate_limit_per_min=limit)
    statuses = [(await post_frame(env)).status for _ in range(limit + extra)]
    assert statuses == [200] * limit + [429] * extra
    assert env.limiter.counts(SID).accepted == limit
    assert env.limiter.counts(SID).rejected == extra
    assert len(leg.calls) == attempts + (limit - 1)
