"""Property 39: evaluation metrics and report (Requirements 25.1-25.4, 25.9, 25.10)."""

from __future__ import annotations

import json
import math
from pathlib import Path
from typing import Any

import numpy as np
import numpy.typing as npt
import pytest
from hypothesis import given
from hypothesis import strategies as st
from hypothesis.extra import numpy as hnp
from langchain_core.runnables import RunnableConfig
from skimage.metrics import structural_similarity

from rvr_eval.harness import EvalOptions, LoadedSample, run_evaluation
from rvr_eval.imageio import encode_png
from rvr_eval.metrics import to_luma
from rvr_eval.report import Report, report_json, write_report
from rvr_server.adapters.base import RestorationRequest, RestorationResult, RestorationRunnable
from rvr_server.clock import ManualClock

Image = npt.NDArray[np.uint8]


class _Scripted(RestorationRunnable):
    """Returns a known restored image per call and advances the clock by a known latency."""

    provider_id = "scripted"
    video_model_id = "model-x"
    audio_model_id = "model-x"

    def __init__(self, clock: ManualClock, images: list[Image], latencies: list[float]) -> None:
        self.clock = clock
        self.images = images
        self.latencies = latencies
        self.calls = 0

    async def ainvoke(
        self, input: RestorationRequest, config: RunnableConfig | None = None, **kwargs: Any
    ) -> RestorationResult:
        i = self.calls
        self.calls += 1
        self.clock.advance(self.latencies[i])
        return RestorationResult(
            kind=input.kind,
            payload=encode_png(self.images[i]),
            content_type="image/png",
            provider_id=self.provider_id,
            model_id=self.video_model_id,
        )


@st.composite
def _scenarios(
    draw: st.DrawFn,
) -> tuple[list[Image], list[Image], list[float], float]:
    n = draw(st.integers(1, 5))
    h = draw(st.integers(12, 16))
    w = draw(st.integers(12, 16))
    pixels = hnp.arrays(np.uint8, (h, w, 3))
    refs = [draw(pixels) for _ in range(n)]
    restored: list[Image] = []
    for ref in refs:
        kind = draw(st.sampled_from(["same", "offset", "random"]))
        if kind == "same":  # PSNR is infinite and must be reported as 100 dB
            restored.append(ref.copy())
        elif kind == "offset":
            d = draw(st.integers(-40, 40))
            restored.append(np.clip(ref.astype(int) + d, 0, 255).astype(np.uint8))
        else:
            restored.append(draw(pixels))
    latencies = [float(x) for x in draw(st.lists(st.integers(0, 400), min_size=n, max_size=n))]
    budget = float(draw(st.integers(0, 400)))
    return refs, restored, latencies, budget


def _nearest_rank_p95(values: list[float]) -> float:
    ordered = sorted(values)
    return ordered[math.ceil(0.95 * len(ordered)) - 1]


def _expected_psnr(ref: Image, restored: Image) -> float:
    a = to_luma(ref).astype(np.float64)
    b = to_luma(restored).astype(np.float64)
    mse = float(np.mean((a - b) ** 2))
    return 100.0 if mse == 0.0 else min(100.0, 10.0 * math.log10(255.0**2 / mse))


def _expected_ssim(ref: Image, restored: Image) -> float:
    return float(
        structural_similarity(  # type: ignore[no-untyped-call]
            to_luma(ref),
            to_luma(restored),
            data_range=255,
            win_size=11,
            gaussian_weights=True,
            sigma=1.5,
            use_sample_covariance=False,
            K1=0.01,
            K2=0.03,
        )
    )


async def _run(
    refs: list[Image], restored: list[Image], latencies: list[float], budget: float
) -> Report:
    clock = ManualClock()
    opts = EvalOptions(
        mode="Color_24bit",
        profile="Standard",
        budget_ms=budget,
        adapter=_Scripted(clock, restored, latencies),
        rate_limit_per_min=1000,
        clock=clock,
    )
    samples = [LoadedSample(f"s{i}", r) for i, r in enumerate(refs)]
    return await run_evaluation(samples, opts)


def _reject_constant(name: str) -> Any:
    raise AssertionError(f"report JSON contains {name}")


@pytest.mark.property(39)
@given(scenario=_scenarios())
async def test_report_fields_match_independent_statistics(
    scenario: tuple[list[Image], list[Image], list[float], float],
) -> None:
    """Feature: retro-videophone-resurrection, Property 39: Evaluation metrics and report.

    **Validates: Requirements 25.1, 25.2, 25.3, 25.4, 25.9, 25.10**
    """
    refs, restored, latencies, budget = scenario
    report = await _run(refs, restored, latencies, budget)

    assert report.provider_id == "scripted"
    assert report.video_model_id == "model-x"
    assert [r.id for r in report.per_sample] == [f"s{i}" for i in range(len(refs))]

    exp_psnr = [_expected_psnr(a, b) for a, b in zip(refs, restored, strict=True)]
    exp_ssim = [_expected_ssim(a, b) for a, b in zip(refs, restored, strict=True)]
    for row, p, s, lat in zip(report.per_sample, exp_psnr, exp_ssim, latencies, strict=True):
        assert row.psnr <= 100.0
        assert row.psnr == pytest.approx(p, abs=1e-5)
        assert row.ssim == pytest.approx(s, abs=1e-5)
        assert row.latency_ms == lat

    n = len(refs)
    assert report.mean_psnr == pytest.approx(sum(exp_psnr) / n, abs=2e-6)
    assert report.mean_ssim == pytest.approx(sum(exp_ssim) / n, abs=2e-6)
    assert report.mean_psnr == pytest.approx(sum(r.psnr for r in report.per_sample) / n, abs=1e-6)
    assert report.mean_ssim == pytest.approx(sum(r.ssim for r in report.per_sample) / n, abs=1e-6)
    assert report.p95_latency_ms == _nearest_rank_p95(latencies)
    assert report.over_budget_count == sum(1 for x in latencies if x > budget)


@pytest.mark.property(39)
@given(scenario=_scenarios())
async def test_report_json_is_deterministic_and_finite(
    scenario: tuple[list[Image], list[Image], list[float], float],
    tmp_path_factory: pytest.TempPathFactory,
) -> None:
    """Feature: retro-videophone-resurrection, Property 39: Evaluation metrics and report.

    **Validates: Requirements 25.3, 25.4, 25.10**
    """
    refs, restored, latencies, budget = scenario
    first = await _run(refs, restored, latencies, budget)
    second = await _run(refs, restored, latencies, budget)

    text = report_json(first)
    assert text == report_json(second)

    path = tmp_path_factory.mktemp("report") / "nested" / "report.json"
    write_report(first, Path(path))
    assert path.read_text(encoding="utf-8") == text

    data = json.loads(text, parse_constant=_reject_constant)
    assert json.dumps(data, sort_keys=True, indent=2) + "\n" == text
    assert max(r["psnr"] for r in data["per_sample"]) <= 100.0
