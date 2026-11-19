"""Report models, comparison, and deterministic JSON output (Requirements 25.3, 25.4, 25.7)."""

from __future__ import annotations

import json
import math
from pathlib import Path
from typing import Any

from pydantic import BaseModel, ConfigDict

DECIMALS = 6


class SampleReport(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)

    id: str
    psnr: float
    ssim: float
    latency_ms: float


class Report(BaseModel):
    """Result of one evaluation run. PSNR values are already capped at 100 dB."""

    model_config = ConfigDict(extra="forbid", frozen=True)

    provider_id: str
    video_model_id: str
    per_sample: list[SampleReport]
    mean_psnr: float
    mean_ssim: float
    p95_latency_ms: float
    over_budget_count: int


class SampleMetrics(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)

    psnr: float
    ssim: float
    latency_ms: float


class SampleComparison(BaseModel):
    """One sample with both models' metrics side by side."""

    model_config = ConfigDict(extra="forbid", frozen=True)

    id: str
    a: SampleMetrics
    b: SampleMetrics


class ModelSummary(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)

    provider_id: str
    video_model_id: str
    mean_psnr: float
    mean_ssim: float
    p95_latency_ms: float
    over_budget_count: int


class ComparisonReport(BaseModel):
    """Both models' metrics side by side. ``delta_*`` is ``b - a``."""

    model_config = ConfigDict(extra="forbid", frozen=True)

    a: ModelSummary
    b: ModelSummary
    delta_psnr: float
    delta_ssim: float
    per_sample: list[SampleComparison]


def _summary(report: Report) -> ModelSummary:
    return ModelSummary(
        provider_id=report.provider_id,
        video_model_id=report.video_model_id,
        mean_psnr=report.mean_psnr,
        mean_ssim=report.mean_ssim,
        p95_latency_ms=report.p95_latency_ms,
        over_budget_count=report.over_budget_count,
    )


def compare_reports(a: Report, b: Report) -> ComparisonReport:
    """Side-by-side comparison. Both reports must cover the same sample ids in the same order."""
    ids_a = [s.id for s in a.per_sample]
    ids_b = [s.id for s in b.per_sample]
    if ids_a != ids_b:
        raise ValueError("reports cover different samples and cannot be compared")
    rows = [
        SampleComparison(
            id=x.id,
            a=SampleMetrics(psnr=x.psnr, ssim=x.ssim, latency_ms=x.latency_ms),
            b=SampleMetrics(psnr=y.psnr, ssim=y.ssim, latency_ms=y.latency_ms),
        )
        for x, y in zip(a.per_sample, b.per_sample, strict=True)
    ]
    return ComparisonReport(
        a=_summary(a),
        b=_summary(b),
        delta_psnr=b.mean_psnr - a.mean_psnr,
        delta_ssim=b.mean_ssim - a.mean_ssim,
        per_sample=rows,
    )


def _round_floats(value: Any) -> Any:
    if isinstance(value, bool):
        return value
    if isinstance(value, float):
        # NaN and infinity are left alone so ``allow_nan=False`` rejects them.
        return round(value, DECIMALS) if math.isfinite(value) else value
    if isinstance(value, dict):
        return {k: _round_floats(v) for k, v in value.items()}
    if isinstance(value, list):
        return [_round_floats(v) for v in value]
    return value


def report_json(report: Report | ComparisonReport) -> str:
    """Deterministic JSON: sorted keys, floats rounded to 6 decimals, no NaN or Infinity."""
    data = _round_floats(report.model_dump(mode="python"))
    return json.dumps(data, sort_keys=True, indent=2, allow_nan=False) + "\n"


def write_report(report: Report | ComparisonReport, path: Path) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(report_json(report), encoding="utf-8")


def load_report(path: Path) -> Report:
    return Report.model_validate_json(path.read_text(encoding="utf-8"))
