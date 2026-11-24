"""Property 41 extensions: evaluation honors the rate limit (Requirement 25.8)."""

from __future__ import annotations

import math
from typing import Any
from unittest import mock

import numpy as np
import pytest
from hypothesis import given, settings
from hypothesis import strategies as st
from langchain_core.runnables import RunnableConfig

from rvr_eval.harness import EvalOptions, LoadedSample, run_evaluation
from rvr_server.adapters.base import RestorationRequest, RestorationResult, RestorationRunnable
from rvr_server.clock import ManualClock

WINDOW_MS = 60_000.0


class _Probe(RestorationRunnable):
    """Echoes the payload, records the clock at each call, and takes a fixed latency."""

    provider_id = "probe"
    video_model_id = "m"
    audio_model_id = "m"

    def __init__(self, clock: ManualClock, latencies: list[int]) -> None:
        self.clock = clock
        self.latencies = latencies
        self.stamps: list[float] = []

    async def ainvoke(
        self, input: RestorationRequest, config: RunnableConfig | None = None, **kwargs: Any
    ) -> RestorationResult:
        self.stamps.append(self.clock.now_ms())
        self.clock.advance(self.latencies[len(self.stamps) - 1])
        return RestorationResult(
            kind=input.kind,
            payload=input.payload,
            content_type="image/png",
            provider_id=self.provider_id,
            model_id=self.video_model_id,
        )


def _reference(limit: int, latencies: list[int]) -> tuple[list[float], float]:
    """Independent model: call times and final time of a window-limited sequential run."""
    now = 0.0
    calls: list[float] = []
    for latency in latencies:
        while True:
            recent = [t for t in calls if t > now - WINDOW_MS]
            if len(recent) < limit:
                break
            wait_s = max(1, math.ceil((recent[0] + WINDOW_MS - now) / 1000))
            now += wait_s * 1000.0
        calls.append(now)
        now += latency
    return calls, now


@settings(max_examples=100, deadline=None)
@given(
    limit=st.integers(1, 12),
    latencies=st.lists(
        st.one_of(st.integers(0, 500), st.integers(0, 90_000)), min_size=1, max_size=30
    ),
)
@pytest.mark.property(41)
async def test_evaluation_rate_limit_with_latencies(limit: int, latencies: list[int]) -> None:
    """Feature: retro-videophone-resurrection, Property 41: Evaluation honors the rate limit.

    **Validates: Requirements 25.8**
    """
    clock = ManualClock()
    probe = _Probe(clock, latencies)
    rng = np.random.default_rng(0)
    samples = [
        LoadedSample(f"s{i}", rng.integers(0, 256, size=(16, 16, 3), dtype=np.uint8))
        for i in range(len(latencies))
    ]
    opts = EvalOptions(
        mode="Grayscale_4bit",
        profile="Standard",
        budget_ms=100.0,
        adapter=probe,
        rate_limit_per_min=limit,
        clock=clock,
    )
    with mock.patch("asyncio.sleep", side_effect=AssertionError("real sleep")):
        report = await run_evaluation(samples, opts)

    # No 60 s sliding window holds more than `limit` provider calls.
    for i, t in enumerate(probe.stamps):
        assert sum(1 for u in probe.stamps[: i + 1] if u > t - WINDOW_MS) <= limit
    # Every sample is evaluated exactly once, in order.
    assert [r.id for r in report.per_sample] == [s.id for s in samples]
    assert len(probe.stamps) == len(samples)
    # Waiting matches the reference model on the manual clock.
    expected_calls, expected_end = _reference(limit, latencies)
    assert probe.stamps == expected_calls
    assert clock.now_ms() == expected_end
