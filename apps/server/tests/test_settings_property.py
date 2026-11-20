"""Property 20: Configuration validation (requirements 13.4, 13.10, 13.11, 15.5)."""

from __future__ import annotations

import math
import re

import pytest
from hypothesis import given
from hypothesis import strategies as st

from rvr_server.settings import load_settings

PROVIDERS = ["replicate", "huggingface"]
_DECIMAL = re.compile(r"[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?")
_DIGITS = re.compile(r"[0-9]+")

SPECIAL = ["NaN", "nan", "Infinity", "-Infinity", "inf", "-inf", "", "abc", "1e2", "2.0", "-1"]
number_st = st.one_of(
    st.sampled_from(SPECIAL),
    st.integers(-100, 40000).map(str),
    st.floats(-100, 40000, allow_nan=False).map(repr),
    st.floats(0, 3, allow_nan=False).map(repr),
    st.integers(0, 3).map(lambda n: f"{n}e{n}"),
)
int_st = st.one_of(
    st.sampled_from(SPECIAL + ["+3", " 3", "٣"]),
    st.integers(-3, 10).map(str),
    st.floats(0, 10, allow_nan=False).map(repr),
)
fallbacks_st = st.lists(st.sampled_from([*PROVIDERS, "openai", ""]), max_size=4).map(",".join)
primary_st = st.sampled_from(["", *PROVIDERS])


def _finite_in(raw: str, low: float, high: float) -> bool:
    if not _DECIMAL.fullmatch(raw):
        return False  # NaN, Infinity, empty and words are never valid numbers
    value = float(raw)
    return math.isfinite(value) and low <= value <= high


def _int_in(raw: str, low: int, high: int | None = None) -> bool:
    return bool(_DIGITS.fullmatch(raw)) and int(raw) >= low and (high is None or int(raw) <= high)


def _fallbacks_ok(primary: str, raw: str) -> bool:
    items = [i.strip() for i in raw.split(",")] if raw.strip() else []
    return (
        all(i in PROVIDERS for i in items)
        and len(set(items)) == len(items)
        and (not primary or primary not in items)
    )


@pytest.mark.property(20)
@given(
    budget=number_st,
    fps=number_st,
    limit=int_st,
    attempts=int_st,
    concurrency=int_st,
    primary=primary_st,
    fallbacks=fallbacks_st,
    token=st.just("SECRET::token"),
)
def test_property_20_configuration_validation(
    budget: str,
    fps: str,
    limit: str,
    attempts: str,
    concurrency: str,
    primary: str,
    fallbacks: str,
    token: str,
) -> None:
    """Feature: retro-videophone-resurrection, Property 20: Configuration validation.
    **Validates: Requirements 13.4, 13.10, 13.11, 15.5**
    """
    env = {
        "LATENCY_BUDGET_MS": budget,
        "SAMPLING_RATE_FPS": fps,
        "RATE_LIMIT_PER_MIN": limit,
        "PROVIDER_MAX_ATTEMPTS": attempts,
        "PROVIDER_MAX_CONCURRENCY": concurrency,
        "RESTORATION_FALLBACKS": fallbacks,
        "REPLICATE_API_TOKEN": token,
    }
    if primary:
        env["RESTORATION_PROVIDER"] = primary

    expected_bad = set()
    if not _finite_in(budget, 500, 30000):
        expected_bad.add("LATENCY_BUDGET_MS")
    if not _finite_in(fps, 0.5, 2):
        expected_bad.add("SAMPLING_RATE_FPS")
    if not _int_in(limit, 1):
        expected_bad.add("RATE_LIMIT_PER_MIN")
    if not _int_in(attempts, 1, 5):
        expected_bad.add("PROVIDER_MAX_ATTEMPTS")
    if not _int_in(concurrency, 1):
        expected_bad.add("PROVIDER_MAX_CONCURRENCY")
    if not _fallbacks_ok(primary, fallbacks):
        expected_bad.add("RESTORATION_FALLBACKS")

    settings, issues = load_settings(env)

    # Success if and only if every field is valid; otherwise each offender is reported.
    assert (settings is not None) == (not expected_bad)
    assert (settings is None) == bool(issues)
    assert {i.field for i in issues} == expected_bad
    for issue in issues:
        assert issue.value == env[issue.field]  # non-secret values are echoed
        assert token not in repr(issue)
    if settings is not None:
        assert settings.latency_budget_ms == float(budget)
        assert settings.sampling_rate_fps == float(fps)
        assert settings.rate_limit_per_min == int(limit)
        assert settings.provider_max_attempts == int(attempts)
        assert settings.provider_max_concurrency == int(concurrency)


DEFAULTS = {
    "LATENCY_BUDGET_MS": ("latency_budget_ms", 3000),
    "SAMPLING_RATE_FPS": ("sampling_rate_fps", 1),
    "RATE_LIMIT_PER_MIN": ("rate_limit_per_min", 120),
    "PROVIDER_MAX_ATTEMPTS": ("provider_max_attempts", 2),
    "PROVIDER_MAX_CONCURRENCY": ("provider_max_concurrency", 4),
}


@pytest.mark.property(20)
@given(present=st.sets(st.sampled_from(sorted(DEFAULTS))))
def test_property_20_absent_values_take_defaults(present: set[str]) -> None:
    """Feature: retro-videophone-resurrection, Property 20: Configuration validation.
    **Validates: Requirements 13.4, 15.5**
    """
    env = {name: "7" for name in present if name != "LATENCY_BUDGET_MS"}
    if "LATENCY_BUDGET_MS" in present:
        env["LATENCY_BUDGET_MS"] = "7000"
    if "SAMPLING_RATE_FPS" in present:
        env["SAMPLING_RATE_FPS"] = "2"
    if "PROVIDER_MAX_ATTEMPTS" in present:
        env["PROVIDER_MAX_ATTEMPTS"] = "3"
    settings, issues = load_settings(env)
    assert issues == [] and settings is not None
    for name, (attr, default) in DEFAULTS.items():
        if name not in present:
            assert getattr(settings, attr) == default
