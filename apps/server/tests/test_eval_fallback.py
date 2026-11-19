"""Fallback scenario generation (Requirements 25.5, 16.1 to 16.4)."""

from __future__ import annotations

import asyncio
import json
from pathlib import Path
from typing import Any

import pytest

from rvr_eval.fallback import (
    DEFAULT_OUT,
    SCENARIOS,
    Action,
    ScenarioSpec,
    generate_scenarios,
    main,
    run_scenario,
    scenarios_json,
)


@pytest.fixture(scope="module")
def document() -> dict[str, Any]:
    return asyncio.run(generate_scenarios())


def _scenario(document: dict[str, Any], name: str) -> dict[str, Any]:
    return next(s for s in document["scenarios"] if s["name"] == name)


def test_generation_is_deterministic(document: dict[str, Any]) -> None:
    assert scenarios_json(asyncio.run(generate_scenarios())) == scenarios_json(document)


def test_committed_file_is_current(document: dict[str, Any]) -> None:
    assert DEFAULT_OUT.read_text(encoding="utf-8") == scenarios_json(document)


def test_late_frame_is_degraded_with_authentic_pane(document: dict[str, Any]) -> None:
    first = _scenario(document, "late-frame")["steps"][0]
    assert first["response"]["status"] == 200
    assert first["response"]["elapsedMs"] == 3500
    assert (first["expected"]["state"], first["expected"]["pane"]) == ("Degraded", "authentic")


def test_three_late_frames_suspend_and_probe_after_30s(document: dict[str, Any]) -> None:
    steps = _scenario(document, "three-late-suspends-then-probe-resumes")["steps"]
    third = steps[2]["expected"]
    assert (third["state"], third["consecutiveLate"], third["mayRequest"]) == (
        "Unavailable",
        3,
        False,
    )
    assert third["nextProbeAtMs"] == steps[2]["atMs"] + 30_000
    assert steps[1]["response"]["code"] == "PROVIDER_TIMEOUT"
    assert steps[5]["op"] == "probe"
    assert steps[5]["expected"]["state"] == "Active"


def test_error_responses_are_unavailable(document: dict[str, Any]) -> None:
    for name, code in (
        ("provider-error", "PROVIDER_ERROR"),
        ("internal-error", "INTERNAL_ERROR"),
        ("proxy-unavailable", "RESTORATION_UNAVAILABLE"),
    ):
        step = _scenario(document, name)["steps"][0]
        assert step["response"]["code"] == code
        assert step["expected"]["state"] == "Unavailable"
        assert step["expected"]["indicator"] == "restoration-unavailable"


def test_rate_limited_is_an_overlay(document: dict[str, Any]) -> None:
    steps = _scenario(document, "rate-limited-keeps-late-count")["steps"]
    limited = steps[2]
    assert limited["response"]["status"] == 429
    assert limited["response"]["retryAfterSec"] == 53
    assert limited["expected"]["state"] == "Degraded"
    assert limited["expected"]["consecutiveLate"] == 2
    assert limited["expected"]["rateLimitedUntilMs"] == 60_000
    assert limited["expected"]["mayRequest"] is False
    assert steps[3]["expected"]["mayRequest"] is True
    assert steps[4]["expected"]["state"] == "Unavailable"


def test_forbidden_request_is_rejected() -> None:
    spec = ScenarioSpec("bad", "", (Action("frame", 0, "provider_error"), Action("frame")))
    with pytest.raises(ValueError, match="forbids requests"):
        asyncio.run(run_scenario(spec))


def test_every_scenario_has_unique_name() -> None:
    names = [s.name for s in SCENARIOS]
    assert len(names) == len(set(names))


def test_cli_writes_and_checks(tmp_path: Path) -> None:
    out = tmp_path / "out.json"
    assert main(["--out", str(out), "--check"]) == 1
    assert main(["--out", str(out)]) == 0
    assert main(["--out", str(out), "--check"]) == 0
    assert json.loads(out.read_text(encoding="utf-8"))["schemaVersion"] == 1
