"""``run_evaluation``: degrade, restore through one adapter attempt, and score (Requirement 25)."""

from __future__ import annotations

import math
from collections.abc import Sequence
from dataclasses import dataclass

import numpy as np
import numpy.typing as npt

from rvr_eval.degrade import ColorMode, CompressionProfile, encode_frame
from rvr_eval.imageio import decode_png, encode_png, resize_to
from rvr_eval.metrics import cap_psnr, percentile95, psnr, ssim, to_luma
from rvr_eval.report import DECIMALS, Report, SampleReport
from rvr_server.adapters.base import RestorationKind, RestorationRequest, RestorationRunnable
from rvr_server.clock import Clock
from rvr_server.ratelimit import Allowed, SlidingWindowRateLimiter

EVAL_SESSION_ID = "eval"


@dataclass(frozen=True)
class LoadedSample:
    id: str
    rgb: npt.NDArray[np.uint8]


@dataclass(frozen=True)
class EvalOptions:
    mode: ColorMode
    profile: CompressionProfile
    budget_ms: float
    adapter: RestorationRunnable
    rate_limit_per_min: int
    clock: Clock


async def run_evaluation(samples: Sequence[LoadedSample], opts: EvalOptions) -> Report:
    """Evaluate ``samples`` in the given order, one adapter attempt per sample.

    The adapter is called directly (no retry or fallback wrapper) with an infinite deadline.
    The Rate_Limit is honored with the shared ``SlidingWindowRateLimiter`` and the injected
    clock: a rejected acquire sleeps ``retry_after_sec`` on that clock. Errors from the adapter
    (including ``MissingRecordingError``) and metric errors propagate and fail the run.
    """
    if not samples:
        raise ValueError("no samples to evaluate")
    limiter = SlidingWindowRateLimiter(opts.rate_limit_per_min, opts.clock)
    rows: list[SampleReport] = []
    for sample in samples:
        degraded = encode_frame(sample.rgb, opts.mode, opts.profile)
        payload = encode_png(degraded)
        while True:
            decision = limiter.try_acquire(EVAL_SESSION_ID)
            if isinstance(decision, Allowed):
                break
            await opts.clock.sleep_ms(decision.retry_after_sec * 1000.0)
        started = opts.clock.now_ms()
        result = await opts.adapter.ainvoke(
            RestorationRequest(
                kind=RestorationKind.FRAME,
                payload=payload,
                content_type="image/png",
                deadline_ms=math.inf,
            )
        )
        latency = opts.clock.now_ms() - started
        height, width = sample.rgb.shape[:2]
        restored = resize_to(decode_png(result.payload), width, height)
        reference_luma, restored_luma = to_luma(sample.rgb), to_luma(restored)
        rows.append(
            SampleReport(
                id=sample.id,
                psnr=round(cap_psnr(psnr(reference_luma, restored_luma)), DECIMALS),
                ssim=round(ssim(reference_luma, restored_luma), DECIMALS),
                latency_ms=round(latency, DECIMALS),
            )
        )
    latencies = [r.latency_ms for r in rows]
    return Report(
        provider_id=opts.adapter.provider_id,
        video_model_id=opts.adapter.video_model_id,
        per_sample=rows,
        mean_psnr=round(sum(r.psnr for r in rows) / len(rows), DECIMALS),
        mean_ssim=round(sum(r.ssim for r in rows) / len(rows), DECIMALS),
        p95_latency_ms=round(percentile95(latencies), DECIMALS),
        over_budget_count=sum(1 for x in latencies if x > opts.budget_ms),
    )
