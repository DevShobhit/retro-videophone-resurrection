"""Harness, report, comparison and CLI (Requirements 25.1, 25.3, 25.4, 25.6 to 25.10)."""

from __future__ import annotations

import json
import socket
from pathlib import Path
from typing import Any

import numpy as np
import pytest
from hypothesis import given, settings
from hypothesis import strategies as st
from langchain_core.runnables import RunnableConfig

from rvr_eval.__main__ import main
from rvr_eval.harness import EvalOptions, LoadedSample, run_evaluation
from rvr_eval.imageio import decode_png, encode_png
from rvr_eval.report import (
    Report,
    SampleReport,
    compare_reports,
    load_report,
    report_json,
    write_report,
)
from rvr_server.adapters.base import (
    MissingRecordingError,
    RestorationRequest,
    RestorationResult,
    RestorationRunnable,
)
from rvr_server.adapters.passthrough import PassthroughRunnable
from rvr_server.adapters.recording import JsonDirStore, RecordRunnable, ReplayRunnable
from rvr_server.clock import ManualClock


def _image(seed: int, w: int = 48, h: int = 40) -> np.ndarray:
    rng = np.random.default_rng(seed)
    return rng.integers(0, 256, size=(h, w, 3), dtype=np.uint8)


def _samples(n: int = 3) -> list[LoadedSample]:
    return [LoadedSample(f"s{i}", _image(i)) for i in range(n)]


class _Scripted(RestorationRunnable):
    """Brightens the frame and advances the clock by a per-call latency."""

    provider_id = "scripted"
    video_model_id = "m-a"
    audio_model_id = "m-a"

    def __init__(self, clock: ManualClock, latencies: list[float], delta: int = 8) -> None:
        self.clock = clock
        self.latencies = latencies
        self.delta = delta
        self.calls = 0

    async def ainvoke(
        self, input: RestorationRequest, config: RunnableConfig | None = None, **kwargs: Any
    ) -> RestorationResult:
        self.clock.advance(self.latencies[self.calls % len(self.latencies)])
        self.calls += 1
        img = decode_png(input.payload).astype(int) + self.delta
        payload = encode_png(np.clip(img, 0, 255).astype(np.uint8))
        return RestorationResult(
            kind=input.kind,
            payload=payload,
            content_type="image/png",
            provider_id=self.provider_id,
            model_id=self.video_model_id,
        )


def _opts(adapter: RestorationRunnable, clock: ManualClock, **kw: Any) -> EvalOptions:
    base: dict[str, Any] = {
        "mode": "Grayscale_4bit",
        "profile": "Standard",
        "budget_ms": 100.0,
        "rate_limit_per_min": 120,
    }
    base.update(kw)
    return EvalOptions(adapter=adapter, clock=clock, **base)


async def _record(directory: Path, samples: list[LoadedSample], latencies: list[float]) -> None:
    clock = ManualClock()
    rec = RecordRunnable(_Scripted(clock, latencies), JsonDirStore(directory), clock)
    await run_evaluation(samples, _opts(rec, clock))


async def _replay(directory: Path, samples: list[LoadedSample], **kw: Any) -> Report:
    clock = ManualClock()
    adapter = ReplayRunnable(JsonDirStore(directory), "scripted", "m-a", "m-a", clock)
    return await run_evaluation(samples, _opts(adapter, clock, **kw))


async def test_passthrough_report_fields_and_stats() -> None:
    clock = ManualClock()
    report = await run_evaluation(_samples(), _opts(PassthroughRunnable(), clock))
    assert report.provider_id == "passthrough"
    assert [s.id for s in report.per_sample] == ["s0", "s1", "s2"]
    assert all(s.latency_ms == 0 for s in report.per_sample)
    assert report.over_budget_count == 0
    n = len(report.per_sample)
    assert abs(report.mean_psnr - sum(s.psnr for s in report.per_sample) / n) < 1e-6
    assert abs(report.mean_ssim - sum(s.ssim for s in report.per_sample) / n) < 1e-6


async def test_identical_image_gives_ssim_1_and_psnr_100() -> None:
    # A 16-gray-level image already survives degrade unchanged at its own size.
    gray = (np.arange(160) // 10 * 17).astype(np.uint8)
    rgb = np.repeat(np.tile(gray, (120, 1))[..., None], 3, axis=2)
    report = await run_evaluation(
        [LoadedSample("flat", rgb)], _opts(PassthroughRunnable(), ManualClock())
    )
    assert report.per_sample[0].ssim == 1.0
    assert report.per_sample[0].psnr == 100.0
    assert "Infinity" not in report_json(report)


async def test_latency_p95_and_over_budget(tmp_path: Path) -> None:
    samples = _samples(4)
    await _record(tmp_path, samples, [10.0, 50.0, 200.0, 300.0])
    report = await _replay(tmp_path, samples, budget_ms=100.0)
    assert [s.latency_ms for s in report.per_sample] == [10.0, 50.0, 200.0, 300.0]
    assert report.p95_latency_ms == 300.0
    assert report.over_budget_count == 2


async def test_replay_is_byte_identical_and_missing_recording_fails(tmp_path: Path) -> None:
    samples = _samples()
    await _record(tmp_path, samples, [12.5, 40.0])
    first = report_json(await _replay(tmp_path, samples))
    second = report_json(await _replay(tmp_path, samples))
    assert first == second
    with pytest.raises(MissingRecordingError):
        await _replay(tmp_path, [*samples, LoadedSample("new", _image(99))])


async def test_replay_makes_no_network_calls(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    samples = _samples(2)
    await _record(tmp_path, samples, [5.0])

    def _no_connect(*args: Any, **kwargs: Any) -> None:
        raise AssertionError("network used")

    monkeypatch.setattr(socket.socket, "connect", _no_connect)
    await _replay(tmp_path, samples)


async def test_restored_size_is_resized_to_reference() -> None:
    # Reference is 200x150 but the adapter returns the 160x120 degraded frame.
    sample = LoadedSample("big", _image(1, w=200, h=150))
    report = await run_evaluation([sample], _opts(PassthroughRunnable(), ManualClock()))
    assert len(report.per_sample) == 1


async def test_rate_limit_waits_on_the_injected_clock() -> None:
    clock = ManualClock()
    adapter = _Scripted(clock, [0.0])
    await run_evaluation(_samples(5), _opts(adapter, clock, rate_limit_per_min=2))
    assert adapter.calls == 5
    # 5 requests at 2 per minute need three window waits, none of them real.
    assert clock.now_ms() >= 2 * 60_000


@settings(max_examples=25, deadline=None)
@given(
    limit=st.integers(1, 4),
    n=st.integers(1, 9),
)
@pytest.mark.property(41)
async def test_evaluation_never_exceeds_rate_limit(limit: int, n: int) -> None:
    """Feature: retro-videophone-resurrection, Property 41: Evaluation honors the rate limit.

    **Validates: Requirements 25.8**
    """
    clock = ManualClock()
    stamps: list[float] = []

    class _Stamp(_Scripted):
        async def ainvoke(
            self, input: RestorationRequest, config: RunnableConfig | None = None, **kw: Any
        ) -> RestorationResult:
            stamps.append(clock.now_ms())
            return await super().ainvoke(input, config, **kw)

    samples = [LoadedSample(f"s{i}", _image(0, 24, 24)) for i in range(n)]
    await run_evaluation(samples, _opts(_Stamp(clock, [1.0]), clock, rate_limit_per_min=limit))
    for i, t in enumerate(stamps):
        assert sum(1 for u in stamps[: i + 1] if u > t - 60_000) <= limit


def _report(name: str, psnr: float, ids: tuple[str, ...] = ("a", "b")) -> Report:
    rows = [SampleReport(id=i, psnr=psnr, ssim=0.5, latency_ms=10.0) for i in ids]
    return Report(
        provider_id="p",
        video_model_id=name,
        per_sample=rows,
        mean_psnr=psnr,
        mean_ssim=0.5,
        p95_latency_ms=10.0,
        over_budget_count=0,
    )


def test_compare_reports_side_by_side() -> None:
    cmp = compare_reports(_report("m1", 20.0), _report("m2", 25.0))
    assert cmp.a.video_model_id == "m1" and cmp.b.video_model_id == "m2"
    assert cmp.delta_psnr == 5.0
    assert [(r.id, r.a.psnr, r.b.psnr) for r in cmp.per_sample] == [
        ("a", 20.0, 25.0),
        ("b", 20.0, 25.0),
    ]
    with pytest.raises(ValueError):
        compare_reports(_report("m1", 1.0), _report("m2", 1.0, ids=("a", "c")))


def test_write_report_rounds_sorts_and_rejects_nan(tmp_path: Path) -> None:
    out = tmp_path / "sub" / "r.json"
    write_report(_report("m", 12.3456789), out)
    text = out.read_text()
    data = json.loads(text)
    assert data["mean_psnr"] == 12.345679
    assert list(data) == sorted(data)
    assert text.endswith("\n")
    assert load_report(out).mean_psnr == 12.345679
    with pytest.raises(ValueError):
        report_json(_report("m", float("nan")))


def _write_images(directory: Path, n: int = 2) -> None:
    from PIL import Image

    directory.mkdir()
    for i in range(n):
        Image.fromarray(_image(i, 64, 48)).save(directory / f"img{i}.png")


def test_cli_baseline_run_and_compare(tmp_path: Path) -> None:
    images = tmp_path / "images"
    _write_images(images)
    a, b, c = tmp_path / "a.json", tmp_path / "b.json", tmp_path / "c.json"
    assert main(["run", "--images", str(images), "--baseline", "passthrough", "--out", str(a)]) == 0
    assert (
        main(
            [
                "run",
                "--images",
                str(images),
                "--baseline",
                "passthrough",
                "--profile",
                "High_Res",
                "--out",
                str(b),
            ]
        )
        == 0
    )
    again = tmp_path / "a2.json"
    assert (
        main(["run", "--images", str(images), "--baseline", "passthrough", "--out", str(again)])
        == 0
    )
    assert a.read_text() == again.read_text()
    assert main(["compare", str(a), str(b), "--out", str(c)]) == 0
    assert [r["id"] for r in json.loads(c.read_text())["per_sample"]] == ["img0", "img1"]


async def test_cli_replay_matches_library_replay(tmp_path: Path) -> None:
    import asyncio

    images = tmp_path / "images"
    _write_images(images)
    from rvr_eval.__main__ import load_samples

    samples = load_samples(images)
    rec = tmp_path / "rec"
    await _record(rec, samples, [20.0])
    out = tmp_path / "r.json"
    args = [
        "run",
        "--images",
        str(images),
        "--replay",
        str(rec),
        "--provider-id",
        "scripted",
        "--model-id",
        "m-a",
        "--out",
        str(out),
    ]
    code = await asyncio.to_thread(main, args)
    assert code == 0
    expected = report_json(await _replay(rec, samples))
    assert out.read_text() == expected


def test_cli_errors(tmp_path: Path, capsys: pytest.CaptureFixture[str]) -> None:
    images = tmp_path / "images"
    _write_images(images)
    out = str(tmp_path / "o.json")
    assert (
        main(["run", "--images", str(images), "--replay", str(tmp_path / "none"), "--out", out])
        == 1
    )
    assert "no recording for key" in capsys.readouterr().err
    assert main(["run", "--images", str(images), "--live", "replicate", "--out", out]) == 2
    assert (
        main(["run", "--images", str(tmp_path / "x"), "--baseline", "passthrough", "--out", out])
        == 1
    )
