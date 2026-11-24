"""Property 40: replay determinism and comparison (Requirements 25.6, 25.7)."""

from __future__ import annotations

import math
from dataclasses import dataclass
from pathlib import Path
from typing import Any

import numpy as np
import numpy.typing as npt
import pytest
from hypothesis import assume, given
from hypothesis import strategies as st
from hypothesis.extra import numpy as hnp
from langchain_core.runnables import RunnableConfig

from rvr_eval.degrade import encode_frame
from rvr_eval.harness import EvalOptions, LoadedSample, run_evaluation
from rvr_eval.imageio import encode_png
from rvr_eval.report import Report, compare_reports, report_json
from rvr_server.adapters.base import (
    ProviderError,
    RestorationRequest,
    RestorationResult,
    RestorationRunnable,
)
from rvr_server.adapters.recording import JsonDirStore, RecordRunnable, ReplayRunnable
from rvr_server.clock import ManualClock

Image = npt.NDArray[np.uint8]

SIZE = 12  # smallest size the SSIM window accepts is 11
TOL = 2e-6  # six-decimal rounding applied independently to recorded and replayed values


class _Fake(RestorationRunnable):
    """Answers call i with a scripted image, latency, and optional failure."""

    provider_id = "fake"
    video_model_id = "fake-model"
    audio_model_id = "fake-model"

    def __init__(
        self,
        clock: ManualClock,
        images: list[Image],
        latencies: list[float],
        failures: list[bool],
        model_id: str = "fake-model",
    ) -> None:
        self.clock = clock
        self.images = images
        self.latencies = latencies
        self.failures = failures
        self.video_model_id = model_id
        self.calls = 0

    async def ainvoke(
        self, input: RestorationRequest, config: RunnableConfig | None = None, **kwargs: Any
    ) -> RestorationResult:
        i = self.calls
        self.calls += 1
        self.clock.advance(self.latencies[i])
        if self.failures[i]:
            raise ProviderError(f"scripted failure {i}")
        return RestorationResult(
            kind=input.kind,
            payload=encode_png(self.images[i]),
            content_type="image/png",
            provider_id=self.provider_id,
            model_id=self.video_model_id,
        )


@dataclass(frozen=True)
class Scenario:
    refs: list[Image]
    outputs: list[Image]
    latencies: list[float]
    failures: list[bool]
    budget: float


_PIXELS = hnp.arrays(np.uint8, (SIZE, SIZE, 3))
_LATENCY = st.integers(0, 5000).map(lambda x: x / 10.0)


@st.composite
def _scenarios(draw: st.DrawFn) -> Scenario:
    n = draw(st.integers(1, 4))
    refs = [draw(_PIXELS) for _ in range(n)]
    outputs = [draw(_PIXELS) for _ in range(n)]
    latencies = [draw(_LATENCY) for _ in range(n)]
    failures = [draw(st.booleans()) if draw(st.integers(0, 3)) == 0 else False for _ in range(n)]
    budget = float(draw(st.integers(0, 500)))
    # Recordings are keyed by request bytes, so two samples must not degrade to the same bytes.
    payloads = {encode_png(encode_frame(r, "Color_24bit", "Standard")) for r in refs}
    assume(len(payloads) == n)
    return Scenario(refs, outputs, latencies, failures, budget)


def _samples(refs: list[Image]) -> list[LoadedSample]:
    return [LoadedSample(f"s{i}", r) for i, r in enumerate(refs)]


def _opts(adapter: RestorationRunnable, clock: ManualClock, budget: float) -> EvalOptions:
    return EvalOptions(
        mode="Color_24bit",
        profile="Standard",
        budget_ms=budget,
        adapter=adapter,
        rate_limit_per_min=100000,
        clock=clock,
    )


async def _record(sc: Scenario, store: JsonDirStore) -> Report:
    clock = ManualClock()
    adapter = RecordRunnable(_Fake(clock, sc.outputs, sc.latencies, sc.failures), store, clock)
    return await run_evaluation(_samples(sc.refs), _opts(adapter, clock, sc.budget))


async def _replay(sc: Scenario, store: JsonDirStore) -> Report:
    clock = ManualClock()
    adapter = ReplayRunnable(store, "fake", "fake-model", "fake-model", clock)
    return await run_evaluation(_samples(sc.refs), _opts(adapter, clock, sc.budget))


@pytest.mark.property(40)
@given(sc=_scenarios())
async def test_replay_is_byte_identical_and_matches_recorded_run(
    sc: Scenario, tmp_path_factory: pytest.TempPathFactory
) -> None:
    """Feature: retro-videophone-resurrection, Property 40: Replay determinism and comparison.

    **Validates: Requirements 25.6, 25.7**
    """
    store = JsonDirStore(Path(tmp_path_factory.mktemp("rec")))
    if any(sc.failures):
        # A recorded error replays as ProviderError and fails the run, as the original did.
        with pytest.raises(ProviderError) as original:
            await _record(sc, store)
        for _ in range(2):
            with pytest.raises(ProviderError) as replayed:
                await _replay(sc, store)
            assert str(replayed.value) == str(original.value)
        return
    recorded = await _record(sc, store)
    first = await _replay(sc, store)
    second = await _replay(sc, store)
    assert report_json(first) == report_json(second)
    assert first.provider_id == recorded.provider_id
    assert first.video_model_id == recorded.video_model_id
    assert [r.id for r in first.per_sample] == [r.id for r in recorded.per_sample]
    assert first.over_budget_count == recorded.over_budget_count
    for got, want in zip(first.per_sample, recorded.per_sample, strict=True):
        assert got.psnr == pytest.approx(want.psnr, abs=TOL)
        assert got.ssim == pytest.approx(want.ssim, abs=TOL)
        assert got.latency_ms == pytest.approx(want.latency_ms, abs=TOL)
    assert first.mean_psnr == pytest.approx(recorded.mean_psnr, abs=TOL)
    assert first.mean_ssim == pytest.approx(recorded.mean_ssim, abs=TOL)
    assert first.p95_latency_ms == pytest.approx(recorded.p95_latency_ms, abs=TOL)


@st.composite
def _report_pairs(draw: st.DrawFn) -> tuple[Report, Report]:
    n = draw(st.integers(1, 4))
    refs = [draw(_PIXELS) for _ in range(n)]
    reports: list[Report] = []
    for model in ("model-a", "model-b"):
        outputs = [draw(_PIXELS) for _ in range(n)]
        latencies = [draw(_LATENCY) for _ in range(n)]
        clock = ManualClock()
        adapter = _Fake(clock, outputs, latencies, [False] * n, model_id=model)
        budget = float(draw(st.integers(0, 500)))
        reports.append(await_run(adapter, clock, refs, budget))
    return reports[0], reports[1]


def await_run(
    adapter: RestorationRunnable, clock: ManualClock, refs: list[Image], budget: float
) -> Report:
    import asyncio

    return asyncio.run(run_evaluation(_samples(refs), _opts(adapter, clock, budget)))


@pytest.mark.property(40)
@given(pair=_report_pairs())
def test_comparison_matches_independent_differences_and_is_antisymmetric(
    pair: tuple[Report, Report],
) -> None:
    """Feature: retro-videophone-resurrection, Property 40: Replay determinism and comparison.

    **Validates: Requirements 25.6, 25.7**
    """
    a, b = pair
    ab = compare_reports(a, b)
    ba = compare_reports(b, a)
    n = len(a.per_sample)
    # Every sample appears with both models' metrics.
    assert [row.id for row in ab.per_sample] == [r.id for r in a.per_sample]
    for row, x, y in zip(ab.per_sample, a.per_sample, b.per_sample, strict=True):
        assert (row.a.psnr, row.a.ssim, row.a.latency_ms) == (x.psnr, x.ssim, x.latency_ms)
        assert (row.b.psnr, row.b.ssim, row.b.latency_ms) == (y.psnr, y.ssim, y.latency_ms)
    assert ab.a.video_model_id == "model-a"
    assert ab.b.video_model_id == "model-b"
    # Deltas equal the independently computed mean of per-sample differences (b - a).
    mean_dpsnr = sum(y.psnr - x.psnr for x, y in zip(a.per_sample, b.per_sample, strict=True)) / n
    mean_dssim = sum(y.ssim - x.ssim for x, y in zip(a.per_sample, b.per_sample, strict=True)) / n
    assert ab.delta_psnr == pytest.approx(mean_dpsnr, abs=TOL)
    assert ab.delta_ssim == pytest.approx(mean_dssim, abs=TOL)
    # Swapping the arguments negates the deltas and swaps the sides of every row.
    assert ba.delta_psnr == -ab.delta_psnr
    assert ba.delta_ssim == -ab.delta_ssim
    assert ba.a == ab.b
    assert ba.b == ab.a
    for r1, r2 in zip(ab.per_sample, ba.per_sample, strict=True):
        assert r1.id == r2.id
        assert r1.a == r2.b
        assert r1.b == r2.a
        assert math.isfinite(r1.b.psnr - r1.a.psnr)
        assert (r2.b.psnr - r2.a.psnr) == -(r1.b.psnr - r1.a.psnr)
        assert (r2.b.ssim - r2.a.ssim) == -(r1.b.ssim - r1.a.ssim)


@pytest.mark.property(40)
@given(pair=_report_pairs(), data=st.data())
def test_comparison_rejects_mismatched_samples(
    pair: tuple[Report, Report], data: st.DataObject
) -> None:
    """Feature: retro-videophone-resurrection, Property 40: Replay determinism and comparison.

    **Validates: Requirements 25.7**
    """
    a, b = pair
    rows = list(b.per_sample)
    variant = data.draw(st.sampled_from(["rename", "drop", "reorder"]))
    if variant == "rename":
        i = data.draw(st.integers(0, len(rows) - 1))
        rows[i] = rows[i].model_copy(update={"id": "other"})
    elif variant == "drop":
        assume(len(rows) > 1)
        rows.pop(data.draw(st.integers(0, len(rows) - 1)))
    else:
        assume(len(rows) > 1)
        rows.reverse()
    bad = b.model_copy(update={"per_sample": rows})
    with pytest.raises(ValueError):
        compare_reports(a, bad)
    with pytest.raises(ValueError):
        compare_reports(bad, a)
