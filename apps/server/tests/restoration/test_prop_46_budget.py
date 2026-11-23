"""Property 46: retry and concurrency bounded by the Latency_Budget (requirements 13.13-13.15).

``test_chain_factory.py`` covers the limiter by example (8 requests, cap 2) and
``test_prop_45_failover.py`` covers call order. This file generates budgets, attempt limits, caps,
chains, scripted latencies and staggered concurrent requests on a ``ManualClock`` and checks the
deadline, the in-flight cap, the 504 mapping and slot release.
"""

from __future__ import annotations

import asyncio
from collections.abc import Callable
from dataclasses import dataclass, field
from types import SimpleNamespace
from typing import Any, cast

import aiohttp
import anyio
import pytest
from hypothesis import given
from hypothesis import strategies as st
from langchain_core.runnables import RunnableConfig

from rvr_server.adapters import chain as chain_mod
from rvr_server.adapters.base import (
    BudgetExhausted,
    ProviderError,
    RestorationKind,
    RestorationRequest,
    RestorationResult,
    RestorationRunnable,
    TransientProviderError,
)
from rvr_server.adapters.chain import RESTORATION_CONFIG, build_restoration_chain
from rvr_server.adapters.registry import MODEL_REGISTRY, ProviderSpec
from rvr_server.clock import ManualClock
from rvr_server.models.restoration import ProxyErrorCode
from rvr_server.settings import _PROVIDER_VARIABLES, load_settings
from tests.support.fakes import HANG, ScriptedRunnable, ScriptStep

PROVIDER_IDS = ("replicate", "huggingface", "extra3", "extra4")
_ENV = {"RESTORATION_PROVIDER": "replicate", "REPLICATE_API_TOKEN": "tok-r"}


@dataclass
class Tracker:
    """Shared across legs: in-flight count, its peak, and one record per provider attempt."""

    in_flight: int = 0
    peak: int = 0
    attempts: list[tuple[int, str, float, float, str]] = field(default_factory=list)
    # (request index, provider, started_ms, deadline_ms, outcome)


class TrackedLeg(RestorationRunnable):
    """Wraps a ScriptedRunnable: counts calls in flight and yields so that calls overlap."""

    def __init__(self, inner: ScriptedRunnable, tracker: Tracker) -> None:
        self.inner = inner
        self.tracker = tracker
        self.provider_id = inner.provider_id
        self.video_model_id = inner.video_model_id
        self.audio_model_id = inner.audio_model_id

    async def ainvoke(
        self, input: RestorationRequest, config: RunnableConfig | None = None, **kwargs: Any
    ) -> RestorationResult:
        t = self.tracker
        t.in_flight += 1
        t.peak = max(t.peak, t.in_flight)
        started = self.inner.clock.now_ms()
        index = int(input.payload)
        outcome = "cancelled"
        try:
            for _ in range(3):
                await asyncio.sleep(0)
            result = await self.inner.ainvoke(input, config, **kwargs)
            outcome = "ok"
            return result
        except TransientProviderError:
            outcome = "transient"
            raise
        except ProviderError:
            outcome = "permanent"
            raise
        finally:
            t.in_flight -= 1
            t.attempts.append((index, self.provider_id, started, input.deadline_ms, outcome))


def _step(kind: str, pid: str) -> ScriptStep:
    if kind == "ok":
        return pid.encode()
    if kind == "transient":
        return TransientProviderError(f"{pid} transient")
    if kind == "permanent":
        return ProviderError(f"{pid} permanent")
    return HANG


def _build(
    monkeypatch: pytest.MonkeyPatch,
    clock: ManualClock,
    tracker: Tracker,
    scripts: list[list[str]],
    latencies: list[list[float]],
    max_attempts: int,
    max_concurrency: int,
) -> tuple[Any, list[anyio.CapacityLimiter]]:
    limiters: list[anyio.CapacityLimiter] = []

    def make_limiter(total: float) -> anyio.CapacityLimiter:
        limiter = anyio.CapacityLimiter(total)
        limiters.append(limiter)
        return limiter

    monkeypatch.setattr(chain_mod, "anyio", SimpleNamespace(CapacityLimiter=make_limiter))
    ids: list[str] = []
    for pid, script, lat in zip(PROVIDER_IDS, scripts, latencies, strict=False):
        leg = TrackedLeg(
            ScriptedRunnable(pid, clock, [_step(k, pid) for k in script], latencies_ms=lat),
            tracker,
        )
        factory: Callable[..., RestorationRunnable] = lambda *_a, _leg=leg: _leg  # noqa: E731
        monkeypatch.setitem(MODEL_REGISTRY, pid, ProviderSpec(pid, factory, lambda _s: []))
        monkeypatch.setitem(_PROVIDER_VARIABLES, pid, ())
        ids.append(pid)
    base, issues = load_settings(
        {
            **_ENV,
            "PROVIDER_MAX_ATTEMPTS": str(max_attempts),
            "PROVIDER_MAX_CONCURRENCY": str(max_concurrency),
        }
    )
    assert base is not None, issues
    settings = base.model_copy(update={"restoration_fallbacks": ids[1:]})
    chain = build_restoration_chain(settings, cast(aiohttp.ClientSession, object()), clock)
    return chain, limiters


def _request(index: int, deadline_ms: float) -> RestorationRequest:
    return RestorationRequest(
        kind=RestorationKind.FRAME,
        payload=str(index).encode(),
        content_type="image/png",
        deadline_ms=deadline_ms,
    )


leg_scripts = st.lists(st.sampled_from(["ok", "transient", "permanent"]), min_size=1, max_size=5)
leg_latencies = st.lists(st.integers(min_value=0, max_value=300).map(float), min_size=1, max_size=5)


@pytest.mark.property(46)
@given(
    budget_ms=st.integers(min_value=1, max_value=1500),
    max_attempts=st.integers(min_value=1, max_value=5),
    max_concurrency=st.integers(min_value=1, max_value=4),
    scripts=st.lists(leg_scripts, min_size=1, max_size=4),
    latencies=st.lists(leg_latencies, min_size=4, max_size=4),
    gaps=st.lists(st.integers(min_value=0, max_value=400).map(float), min_size=1, max_size=8),
)
async def test_attempts_and_concurrency_bounded_by_budget(
    monkeypatch: pytest.MonkeyPatch,
    budget_ms: int,
    max_attempts: int,
    max_concurrency: int,
    scripts: list[list[str]],
    latencies: list[list[float]],
    gaps: list[float],
) -> None:
    """Feature: retro-videophone-resurrection, Property 46: Retry and concurrency bounds.
    **Validates: Requirements 13.13, 13.14, 13.15**
    """
    clock = ManualClock()
    tracker = Tracker()
    chain, limiters = _build(
        monkeypatch, clock, tracker, scripts, latencies, max_attempts, max_concurrency
    )
    tasks: list[asyncio.Task[RestorationResult]] = []
    for index, gap in enumerate(gaps):  # request i starts gap ms after the previous one
        clock.advance(gap)
        deadline = clock.now_ms() + budget_ms
        tasks.append(
            asyncio.ensure_future(chain.ainvoke(_request(index, deadline), RESTORATION_CONFIG))
        )
        await asyncio.sleep(0)
    outcomes = await asyncio.gather(*tasks, return_exceptions=True)

    # No attempt starts at or after its request's deadline.
    for _idx, _pid, started, deadline, _out in tracker.attempts:
        assert started < deadline
    # In-flight provider calls never exceed the cap, and every slot is back.
    assert tracker.peak <= max_concurrency
    assert tracker.in_flight == 0
    assert len(limiters) == 1
    assert limiters[0].borrowed_tokens == 0
    assert limiters[0].total_tokens == max_concurrency

    n_legs = len(scripts)
    for index, outcome in enumerate(outcomes):
        mine = [a for a in tracker.attempts if a[0] == index]
        assert len(mine) <= n_legs * max_attempts
        if isinstance(outcome, BudgetExhausted):
            assert chain_mod.map_restoration_error(outcome) == (
                ProxyErrorCode.PROVIDER_TIMEOUT,
                504,
            )
        elif isinstance(outcome, ProviderError):
            # Without budget exhaustion, every leg ended on a permanent error or N transients.
            assert chain_mod.map_restoration_error(outcome) == (ProxyErrorCode.PROVIDER_ERROR, 502)
            for pid in PROVIDER_IDS[:n_legs]:
                leg = [a[4] for a in mine if a[1] == pid]
                assert leg
                assert leg[-1] == "permanent" or (
                    len(leg) == max_attempts and set(leg) == {"transient"}
                )
        else:
            assert isinstance(outcome, RestorationResult)
            assert mine[-1][4] == "ok"


@pytest.mark.property(46)
@given(
    max_concurrency=st.integers(min_value=1, max_value=4),
    n_requests=st.integers(min_value=1, max_value=8),
    n_legs=st.integers(min_value=1, max_value=3),
    max_attempts=st.integers(min_value=1, max_value=3),
)
async def test_slots_released_after_cancellation(
    monkeypatch: pytest.MonkeyPatch,
    max_concurrency: int,
    n_requests: int,
    n_legs: int,
    max_attempts: int,
) -> None:
    """Feature: retro-videophone-resurrection, Property 46: Retry and concurrency bounds.
    **Validates: Requirements 13.13, 13.14, 13.15**
    """
    clock = ManualClock()
    tracker = Tracker()
    chain, limiters = _build(
        monkeypatch,
        clock,
        tracker,
        [["hang"]] * n_legs,
        [[0.0]] * n_legs,
        max_attempts,
        max_concurrency,
    )
    tasks = [
        asyncio.ensure_future(chain.ainvoke(_request(i, 60_000.0), RESTORATION_CONFIG))
        for i in range(n_requests)
    ]
    for _ in range(20):
        await asyncio.sleep(0)
    # Hung calls hold slots; the rest wait for one.
    assert tracker.in_flight == min(n_requests, max_concurrency)
    assert limiters[0].borrowed_tokens == tracker.in_flight
    for task in tasks:
        task.cancel()
    results = await asyncio.gather(*tasks, return_exceptions=True)
    assert all(isinstance(r, asyncio.CancelledError) for r in results)
    assert tracker.peak <= max_concurrency
    assert tracker.in_flight == 0
    assert limiters[0].borrowed_tokens == 0
