"""Property 47: tracing disabled and content stays on the provider path (requirements 14.8-14.10).

``tests/test_tracing.py`` covers the guard functions by example and by one narrow Hypothesis test,
and ``tests/test_langchain_compat.py`` checks one probe chain. This file generates whole
environment mappings and chain configurations and checks three things: ``create_app`` exits with
status 1 exactly when a tracing variable enables tracing, the installed ``langsmith`` reports
tracing off after ``force_tracing_off`` when startup would have been accepted, and no callback
handler reaches any leg of a built chain. ``no_external_network`` (autouse) fails any example
that contacts a non-loopback host.
"""

from __future__ import annotations

import json
import os
import subprocess
import sys
from collections.abc import Callable, Mapping
from typing import Any, cast

import aiohttp
import pytest
from hypothesis import given
from hypothesis import strategies as st
from langchain_core.globals import get_debug, get_verbose

import rvr_server
from rvr_server.adapters.base import (
    ProviderError,
    RestorationKind,
    RestorationRequest,
    RestorationResult,
    RestorationRunnable,
    TransientProviderError,
)
from rvr_server.adapters.chain import RESTORATION_CONFIG, build_restoration_chain
from rvr_server.adapters.registry import MODEL_REGISTRY, ProviderSpec
from rvr_server.app import create_app
from rvr_server.clock import ManualClock
from rvr_server.settings import _PROVIDER_VARIABLES, load_settings
from rvr_server.tracing import tracing_issues
from tests.support.apps import TEST_KEY
from tests.support.fakes import ProbeRunnable

_PREFIXES = ("LANGSMITH", "LANGCHAIN")
_FLAG_SUFFIXES = ("TRACING", "TRACING_V2", "OTEL_ENABLED", "OTEL_ONLY")
_FORBIDDEN_SUFFIXES = ("API_KEY", "ENDPOINT", "API_URL", "BASE_URL", "RUNS_ENDPOINTS")
_OTHER_SUFFIXES = (
    "TRACING_MODE",
    "PROJECT",
    "TEST_TRACKING",
    "TRACING_SAMPLING_RATE",
    "HIDE_INPUTS",
)
_TRUE_LIKE = {"1", "true", "yes", "on", "local"}

_names = st.one_of(
    st.builds(
        "{}_{}".format,
        st.sampled_from(_PREFIXES),
        st.sampled_from(_FLAG_SUFFIXES + _FORBIDDEN_SUFFIXES + _OTHER_SUFFIXES),
    ),
    st.sampled_from(["PATH", "PORT", "LANG", "OPENAI_API_KEY", "TRACING", "XLANGSMITH_TRACING"]),
)
_words = st.sampled_from(
    ["1", "0", "true", "false", "yes", "no", "on", "off", "local", "TRUE", "On", " LOCAL ", ""]
)
_text = st.text(
    alphabet=st.characters(blacklist_categories=["Cs"], blacklist_characters="\x00"), max_size=12
)
_values = st.one_of(_words, _text)
environments = st.dictionaries(_names, _values, max_size=10)


def _expected_names(env: Mapping[str, str]) -> list[str]:
    """Independent reference for the variables that must stop startup."""
    names: set[str] = set()
    for name, value in env.items():
        prefix, _, suffix = name.partition("_")
        if prefix not in _PREFIXES:
            continue
        if suffix in _FLAG_SUFFIXES and value.strip().lower() in _TRUE_LIKE:
            names.add(name)
        if suffix in _FORBIDDEN_SUFFIXES and value.strip() != "":
            names.add(name)
    return sorted(names)


@pytest.mark.property(47)
@given(env=environments)
def test_create_app_exits_with_status_1_iff_tracing_variable_enables_tracing(
    capsys: pytest.CaptureFixture[str], env: dict[str, str]
) -> None:
    """Feature: retro-videophone-resurrection, Property 47: Tracing disabled and content stays on
    the provider path.

    **Validates: Requirements 14.8, 14.9**
    """
    issues = tracing_issues(env)
    expected = _expected_names(env)
    assert [issue.field for issue in issues] == expected
    assert all(issue.value is None for issue in issues)  # names only, never values

    settings, problems = load_settings(
        {"RESTORATION_PROVIDER": "replicate", "REPLICATE_API_TOKEN": TEST_KEY}
    )
    assert settings is not None, problems
    saved = rvr_server.STARTUP_TRACING_ISSUES
    rvr_server.STARTUP_TRACING_ISSUES = issues
    capsys.readouterr()
    try:
        if expected:
            with pytest.raises(SystemExit) as exit_info:
                create_app(settings)
            assert exit_info.value.code == 1
            lines = [ln for ln in capsys.readouterr().err.splitlines() if ln.startswith("{")]
            logged = [json.loads(ln) for ln in lines]
            assert sorted(e["variable"] for e in logged if "variable" in e) == expected
            assert all(
                set(e) <= {"variable", "event", "level", "logger", "timestamp"} for e in logged
            )
        else:
            create_app(settings)
    finally:
        rvr_server.STARTUP_TRACING_ISSUES = saved


_CHILD = (
    "import os, sys, json\n"
    "import rvr_server\n"
    "assert 'langchain_core' not in sys.modules and 'langsmith' not in sys.modules\n"
    "from langsmith.utils import tracing_is_enabled\n"
    "print(json.dumps({'issues': [i.field for i in rvr_server.STARTUP_TRACING_ISSUES],\n"
    "  'enabled': tracing_is_enabled(), 'flags': [os.environ['LANGSMITH_TRACING'],\n"
    "  os.environ['LANGCHAIN_TRACING_V2']]}))\n"
)


@pytest.mark.property(47)
@given(env=environments)
def test_langsmith_reports_tracing_off_after_package_import(env: dict[str, str]) -> None:
    """Feature: retro-videophone-resurrection, Property 47: Tracing disabled and content stays on
    the provider path.

    A child process imports ``rvr_server`` with the generated environment, as startup does, and
    asks the installed ``langsmith`` (never imported in this process) whether tracing is on.

    **Validates: Requirements 14.8, 14.9**
    """
    child_env = {k: v for k, v in os.environ.items() if not k.startswith(_PREFIXES)}
    child_env.update(env)
    run = subprocess.run(
        [sys.executable, "-c", _CHILD], env=child_env, capture_output=True, text=True, check=False
    )
    assert run.returncode == 0, run.stderr
    report = json.loads(run.stdout)
    assert report["issues"] == _expected_names(env)
    assert report["flags"] == ["false", "false"]
    if not report[
        "issues"
    ]:  # an accepted startup must not trace; a rejected one exits in create_app
        assert report["enabled"] is False


class _LegProbe(ProbeRunnable):
    """Records the handlers it receives, then succeeds or fails as scripted."""

    outcomes: list[str]

    def __init__(self, provider_id: str, outcomes: list[str]) -> None:
        super().__init__()
        self.provider_id = provider_id
        self.outcomes = outcomes

    async def ainvoke(
        self, input: RestorationRequest, config: Any = None, **kwargs: Any
    ) -> RestorationResult:
        result = await super().ainvoke(input, config, **kwargs)
        outcome = self.outcomes[min(len(self.seen_handlers) - 1, len(self.outcomes) - 1)]
        if outcome == "transient":
            raise TransientProviderError(self.provider_id)
        if outcome == "permanent":
            raise ProviderError(self.provider_id)
        return result


_LEG_IDS = ("replicate", "huggingface", "extra3", "extra4")
_outcome_lists = st.lists(st.sampled_from(["ok", "transient", "permanent"]), min_size=1, max_size=4)


@pytest.mark.property(47)
@pytest.mark.asyncio
@given(
    legs=st.lists(_outcome_lists, min_size=1, max_size=4),
    max_attempts=st.integers(min_value=1, max_value=4),
    concurrency=st.integers(min_value=1, max_value=4),
    kind=st.sampled_from(list(RestorationKind)),
)
async def test_no_callback_handler_reaches_any_leg_of_a_built_chain(
    legs: list[list[str]], max_attempts: int, concurrency: int, kind: RestorationKind
) -> None:
    """Feature: retro-videophone-resurrection, Property 47: Tracing disabled and content stays on
    the provider path.

    **Validates: Requirements 14.10**
    """
    probes = {pid: _LegProbe(pid, script) for pid, script in zip(_LEG_IDS, legs, strict=False)}
    saved_registry = dict(MODEL_REGISTRY)
    saved_variables = dict(_PROVIDER_VARIABLES)
    try:
        for pid, probe in probes.items():
            factory: Callable[..., RestorationRunnable] = lambda *_a, _p=probe: _p  # noqa: E731
            MODEL_REGISTRY[pid] = ProviderSpec(pid, factory, lambda _s: [])
            _PROVIDER_VARIABLES[pid] = ()
        base, issues = load_settings(
            {
                "RESTORATION_PROVIDER": "replicate",
                "REPLICATE_API_TOKEN": "tok-r",
                "PROVIDER_MAX_ATTEMPTS": str(max_attempts),
                "PROVIDER_MAX_CONCURRENCY": str(concurrency),
            }
        )
        assert base is not None, issues
        settings = base.model_copy(update={"restoration_fallbacks": list(probes)[1:]})
        chain = build_restoration_chain(
            settings, cast(aiohttp.ClientSession, object()), ManualClock()
        )
        request = RestorationRequest(
            kind=kind, payload=b"x", content_type="image/png", deadline_ms=10_000
        )
        try:
            await chain.ainvoke(request, RESTORATION_CONFIG)
        except ProviderError:
            pass  # every leg failed: the handlers seen so far are still checked
    finally:
        MODEL_REGISTRY.clear()
        MODEL_REGISTRY.update(saved_registry)
        _PROVIDER_VARIABLES.clear()
        _PROVIDER_VARIABLES.update(saved_variables)

    assert probes["replicate"].seen_handlers, "the first leg was never called"
    for probe in probes.values():
        assert all(handlers == [] for handlers in probe.seen_handlers)
    assert RESTORATION_CONFIG.get("callbacks") == []
    assert get_debug() is False
    assert get_verbose() is False
