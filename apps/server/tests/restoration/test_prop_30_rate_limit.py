"""Property 30: rate limit enforcement and recovery (requirements 15.1, 15.2, 15.4, 15.7).

``tests/test_ratelimit.py`` already checks the limiter against a reference model. This file drives
``POST /restore/frame`` through the in-house ASGI driver with a chain whose provider attempts
retry and fall back, and checks what the proxy adds: the status and ``Retry-After`` consistency,
no provider call for a rejected request, one window entry per accepted request whatever the
provider does, independence across sessions, and recovery at the retry-after time.
"""

from __future__ import annotations

import asyncio
from collections import deque
from typing import Any

import pytest
from fastapi import FastAPI
from hypothesis import given
from hypothesis import strategies as st
from langchain_core.runnables import Runnable, RunnableLambda

from rvr_server.adapters.base import (
    ProviderError,
    RestorationRequest,
    RestorationResult,
    TransientProviderError,
)
from rvr_server.clock import ManualClock
from rvr_server.cost import CostLedger
from rvr_server.ratelimit import WINDOW_MS, SlidingWindowRateLimiter
from rvr_server.registry import SessionRegistry
from rvr_server.routers.restore import (
    create_restore_router,
    register_restore_exception_handlers,
)
from rvr_server.settings import Settings
from tests.support.asgi import http_request

PNG = b"\x89PNG\r\n\x1a\n" + b"frame"
SESSIONS = ("s1", "s2")
# Provider outcome per request mapped to the expected HTTP status.
OUTCOMES: dict[str, int] = {"ok": 200, "retry": 200, "fallback": 200, "fail": 502}
MAX_ATTEMPTS = 2


class Harness:
    """A proxy with a retrying, falling-back chain whose behavior is set per request."""

    def __init__(self, limit: int) -> None:
        self.clock = ManualClock()
        self.outcomes: deque[str] = deque()
        self.provider_calls = 0
        self._primary_attempts = 0
        values: dict[str, Any] = {
            "restoration_provider": "replicate",
            "replicate_api_token": "tok",
            "rate_limit_per_min": limit,
            "max_payload_bytes": 64,
        }
        settings = Settings(**values)
        registry = SessionRegistry()
        for sid in SESSIONS:
            registry.open(sid, ("a", "b"))
        self.limiter = SlidingWindowRateLimiter(limit, self.clock)
        self.app = FastAPI()
        self.app.include_router(
            create_restore_router(
                chain=self._build_chain(),
                limiter=self.limiter,
                registry=registry,
                ledger=CostLedger(self.limiter, self.clock),
                clock=self.clock,
                settings=settings,
            )
        )
        register_restore_exception_handlers(self.app, settings.secret_values)

    def _result(self, req: RestorationRequest) -> RestorationResult:
        return RestorationResult(
            kind=req.kind,
            payload=b"R",
            content_type=req.content_type,
            provider_id="p",
            model_id="m",
        )

    def _build_chain(self) -> Runnable[RestorationRequest, RestorationResult]:
        async def primary(req: RestorationRequest) -> RestorationResult:
            self.provider_calls += 1
            self._primary_attempts += 1
            outcome = self.outcomes[0]
            if outcome == "retry" and self._primary_attempts < MAX_ATTEMPTS:
                raise TransientProviderError("transient")
            if outcome in ("fallback", "fail"):
                raise ProviderError("permanent")
            return self._result(req)

        async def secondary(req: RestorationRequest) -> RestorationResult:
            self.provider_calls += 1
            if self.outcomes[0] == "fail":
                raise ProviderError("permanent")
            return self._result(req)

        retry: dict[str, Any] = {
            "retry_if_exception_type": (TransientProviderError,),
            "wait_exponential_jitter": False,
            "stop_after_attempt": MAX_ATTEMPTS,
        }
        leg_a = RunnableLambda(lambda _r: None, afunc=primary).with_retry(**retry)
        leg_b = RunnableLambda(lambda _r: None, afunc=secondary).with_retry(**retry)
        chain: Runnable[RestorationRequest, RestorationResult] = leg_a.with_fallbacks(
            [leg_b], exceptions_to_handle=(ProviderError,)
        )  # type: ignore[assignment]
        return chain

    async def post(self, sid: str, outcome: str) -> Any:
        self.outcomes.appendleft(outcome)
        self._primary_attempts = 0
        try:
            return await http_request(
                self.app,
                "POST",
                "/restore/frame",
                headers=[
                    ("x-session-id", sid),
                    ("x-frame-seq", "0"),
                    ("content-type", "image/png"),
                ],
                body=PNG,
            )
        finally:
            self.outcomes.clear()


step_st = st.tuples(
    st.sampled_from(SESSIONS),
    st.integers(min_value=0, max_value=45_000),  # non-decreasing times: advance by this much
    st.sampled_from(sorted(OUTCOMES)),
)


@pytest.mark.property(30)
@given(limit=st.integers(min_value=1, max_value=5), steps=st.lists(step_st, max_size=40))
def test_property_30_rate_limit_enforcement_and_recovery(
    limit: int, steps: list[tuple[str, int, str]]
) -> None:
    """Feature: retro-videophone-resurrection, Property 30: Rate limit enforcement and recovery.

    **Validates: Requirements 15.1, 15.2, 15.4, 15.7**
    """

    async def run() -> None:
        h = Harness(limit)
        accepted_at: dict[str, list[float]] = {sid: [] for sid in SESSIONS}

        def in_window(sid: str) -> int:
            now = h.clock.now_ms()
            return sum(1 for t in accepted_at[sid] if t > now - WINDOW_MS)

        for sid, dt, outcome in steps:
            h.clock.advance(dt)
            expect_accept = in_window(sid) < limit
            window_before = {s: h.limiter.counts(s) for s in SESSIONS}
            calls_before = h.provider_calls
            res = await h.post(sid, outcome)

            if expect_accept:
                assert res.status == OUTCOMES[outcome]
                accepted_at[sid].append(h.clock.now_ms())
                assert h.provider_calls > calls_before
                # One window entry per accepted request, however many attempts followed.
                after = h.limiter.counts(sid)
                assert after.accepted == window_before[sid].accepted + 1
                assert after.rejected == window_before[sid].rejected
            else:
                assert res.status == 429
                body = res.json()
                assert body["code"] == "RATE_LIMITED"
                retry_after = int(res.header("retry-after") or "0")
                assert retry_after >= 1
                assert body["retryAfterSec"] == retry_after
                assert h.provider_calls == calls_before  # chain never invoked
                after = h.limiter.counts(sid)
                assert after.accepted == window_before[sid].accepted  # not in the window
                assert after.rejected == window_before[sid].rejected + 1
            # Sessions are independent: the other session's totals do not move.
            for other in SESSIONS:
                if other != sid:
                    assert h.limiter.counts(other) == window_before[other]

        # Recovery: waiting the advertised time, with no other request in between, succeeds.
        for sid in SESSIONS:
            res = await h.post(sid, "ok")
            if res.status == 429:
                retry_after = int(res.header("retry-after") or "0")
                h.clock.advance(retry_after * 1000)
                again = await h.post(sid, "ok")
                assert again.status == 200

    asyncio.run(run())
