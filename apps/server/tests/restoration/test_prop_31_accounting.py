"""Property 31: request accounting (requirements 15.6, 15.7).

``test_prop_30_rate_limit.py`` checks the window per request. This file checks the totals that
end up in the per-session cost record: for generated request sequences over several sessions,
with scripted retries and fallbacks, the record logged when the registry closes a session has
``accepted`` equal to the requests that entered the chain, ``rejected`` equal to the rate-limited
requests, and the two sum to the requests that passed validation. Malformed requests count for
neither.
"""

from __future__ import annotations

import asyncio
from typing import Any

import pytest
from fastapi import FastAPI
from hypothesis import given
from hypothesis import strategies as st
from langchain_core.runnables import Runnable, RunnableLambda
from structlog.testing import capture_logs

from rvr_server.adapters.base import (
    ProviderError,
    RestorationRequest,
    RestorationResult,
    TransientProviderError,
)
from rvr_server.clock import ManualClock
from rvr_server.cost import CostLedger
from rvr_server.ratelimit import SlidingWindowRateLimiter
from rvr_server.registry import SessionInfo, SessionRegistry
from rvr_server.routers.restore import (
    create_restore_router,
    register_restore_exception_handlers,
)
from rvr_server.settings import Settings
from tests.support.asgi import http_request

PNG = b"\x89PNG\r\n\x1a\n" + b"frame"
SESSIONS = ("s1", "s2", "s3")
MAX_ATTEMPTS = 2
OUTCOMES = ("ok", "retry", "fallback", "fail")
# "bad" is a malformed request (missing frame sequence header); the others are valid.
KINDS = (*OUTCOMES, "bad")


class Harness:
    def __init__(self, limit: int) -> None:
        self.clock = ManualClock()
        self.outcome = "ok"
        self.provider_calls = 0
        self.chain_entries: dict[str, int] = {sid: 0 for sid in SESSIONS}
        self._attempts = 0
        self._current = ""
        values: dict[str, Any] = {
            "restoration_provider": "replicate",
            "replicate_api_token": "tok",
            "rate_limit_per_min": limit,
            "max_payload_bytes": 64,
        }
        settings = Settings(**values)
        self.registry = SessionRegistry()
        self.limiter = SlidingWindowRateLimiter(limit, self.clock)
        self.ledger = CostLedger(self.limiter, self.clock)
        # Same wiring as the app factory.
        self.registry.add_close_listener(self._end_session)
        for sid in SESSIONS:
            self.registry.open(sid, ("a", "b"))
        self.app = FastAPI()
        self.app.include_router(
            create_restore_router(
                chain=self._build_chain(),
                limiter=self.limiter,
                registry=self.registry,
                ledger=self.ledger,
                clock=self.clock,
                settings=settings,
            )
        )
        register_restore_exception_handlers(self.app, settings.secret_values)

    def _end_session(self, info: SessionInfo) -> None:
        self.ledger.end_session(info.session_id)

    def _result(self, req: RestorationRequest) -> RestorationResult:
        return RestorationResult(
            kind=req.kind,
            payload=b"R",
            content_type=req.content_type,
            provider_id="p",
            model_id="m",
        )

    def _build_chain(self) -> Runnable[RestorationRequest, RestorationResult]:
        async def entry(req: RestorationRequest) -> RestorationRequest:  # counts chain entries
            self.chain_entries[self._current] += 1
            self._attempts = 0
            return req

        async def primary(req: RestorationRequest) -> RestorationResult:
            self.provider_calls += 1
            self._attempts += 1
            if self.outcome == "retry" and self._attempts < MAX_ATTEMPTS:
                raise TransientProviderError("transient")
            if self.outcome in ("fallback", "fail"):
                raise ProviderError("permanent")
            return self._result(req)

        async def secondary(req: RestorationRequest) -> RestorationResult:
            self.provider_calls += 1
            if self.outcome == "fail":
                raise ProviderError("permanent")
            return self._result(req)

        retry: dict[str, Any] = {
            "retry_if_exception_type": (TransientProviderError,),
            "wait_exponential_jitter": False,
            "stop_after_attempt": MAX_ATTEMPTS,
        }
        leg_a = RunnableLambda(lambda _r: None, afunc=primary).with_retry(**retry)
        leg_b = RunnableLambda(lambda _r: None, afunc=secondary).with_retry(**retry)
        providers: Runnable[RestorationRequest, RestorationResult] = leg_a.with_fallbacks(
            [leg_b], exceptions_to_handle=(ProviderError,)
        )  # type: ignore[assignment]
        entry_step: Runnable[RestorationRequest, RestorationRequest] = RunnableLambda(
            lambda _r: _r, afunc=entry
        )
        chain: Runnable[RestorationRequest, RestorationResult] = entry_step.pipe(providers)
        return chain

    async def post(self, sid: str, kind: str) -> Any:
        self._current = sid
        if kind != "bad":
            self.outcome = kind
        headers = [("x-session-id", sid), ("content-type", "image/png")]
        if kind != "bad":
            headers.append(("x-frame-seq", "0"))
        return await http_request(self.app, "POST", "/restore/frame", headers=headers, body=PNG)


step_st = st.tuples(
    st.sampled_from(SESSIONS),
    st.integers(min_value=0, max_value=45_000),
    st.sampled_from(KINDS),
)


@pytest.mark.property(31)
@given(
    limit=st.integers(min_value=1, max_value=5),
    steps=st.lists(step_st, max_size=40),
    end_order=st.permutations(SESSIONS),
    ended_count=st.integers(min_value=0, max_value=len(SESSIONS)),
    close_twice=st.booleans(),
)
def test_property_31_request_accounting(
    limit: int,
    steps: list[tuple[str, int, str]],
    end_order: list[str],
    ended_count: int,
    close_twice: bool,
) -> None:
    """Feature: retro-videophone-resurrection, Property 31: Request accounting.
    **Validates: Requirements 15.6, 15.7**
    """

    async def run() -> None:
        h = Harness(limit)
        accepted = {sid: 0 for sid in SESSIONS}  # reference counts of chain entries
        rejected = {sid: 0 for sid in SESSIONS}
        valid = {sid: 0 for sid in SESSIONS}
        calls_all_first_try = True
        for sid, dt, kind in steps:
            h.clock.advance(dt)
            before_entries = h.chain_entries[sid]
            before_calls = h.provider_calls
            res = await h.post(sid, kind)
            if kind == "bad":
                assert res.status == 400
                assert h.chain_entries[sid] == before_entries
                continue
            valid[sid] += 1
            if res.status == 429:
                rejected[sid] += 1
                assert h.chain_entries[sid] == before_entries
            else:
                accepted[sid] += 1
                assert h.chain_entries[sid] == before_entries + 1
                if h.provider_calls - before_calls != 1:
                    calls_all_first_try = False
        # Reference counts agree with what actually entered the chain.
        assert accepted == h.chain_entries
        for sid in SESSIONS:
            assert accepted[sid] + rejected[sid] == valid[sid]
        if calls_all_first_try:
            assert h.provider_calls == sum(accepted.values())

        ended = end_order[:ended_count]
        end_time = {}
        with capture_logs() as logs:
            for sid in ended:
                end_time[sid] = h.clock.now_ms()
                assert h.registry.close(sid) is not None
                if close_twice:
                    assert h.registry.close(sid) is None
                h.clock.advance(1)
        records = [e for e in logs if e.get("event") == "session cost"]
        # Exactly one record per ended session, none for sessions still open.
        assert sorted(r["session_id"] for r in records) == sorted(ended)
        for r in records:
            sid = r["session_id"]
            assert r["accepted"] == accepted[sid]
            assert r["rejected"] == rejected[sid]
            assert r["started_at"] <= r["ended_at"]
            assert r["ended_at"] == end_time[sid]
            assert h.limiter.counts(sid).accepted == 0  # forgotten afterwards
            assert h.limiter.counts(sid).rejected == 0
        for sid in SESSIONS:
            if sid not in ended:
                counts = h.limiter.counts(sid)
                assert (counts.accepted, counts.rejected) == (accepted[sid], rejected[sid])

    asyncio.run(run())
