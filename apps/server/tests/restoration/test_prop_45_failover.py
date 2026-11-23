"""Property 45: provider failover ordering (requirements 13.5, 13.12, 13.13).

``test_chain_factory.py`` checks retry-then-fallback by example. This file generates chains of one
to four legs (the registry only names two real providers, so extra fake ids are registered), a
per-leg script and a maximum attempt count, and compares the chain with a reference model.
"""

from __future__ import annotations

import asyncio
from collections.abc import Callable
from dataclasses import dataclass
from typing import Any, Literal, cast

import aiohttp
import pytest
from hypothesis import given
from hypothesis import strategies as st

from rvr_server.adapters import chain as chain_mod
from rvr_server.adapters.base import (
    ProviderError,
    RestorationKind,
    RestorationRequest,
    RestorationRunnable,
    TransientProviderError,
)
from rvr_server.adapters.chain import RESTORATION_CONFIG, build_restoration_chain
from rvr_server.adapters.registry import MODEL_REGISTRY, ProviderSpec
from rvr_server.clock import ManualClock
from rvr_server.models.restoration import ProxyErrorCode
from rvr_server.settings import _PROVIDER_VARIABLES, load_settings
from tests.support.fakes import HANG, ScriptedRunnable, ScriptStep

Kind = Literal["ok", "transient", "permanent", "hang"]
PROVIDER_IDS = ("replicate", "huggingface", "extra3", "extra4")
_ENV = {
    "RESTORATION_PROVIDER": "replicate",
    "REPLICATE_API_TOKEN": "tok-r",
}

# One leg script: the outcome of each attempt (the last step repeats).
scripts = st.lists(
    st.sampled_from(["ok", "transient", "permanent", "hang"]), min_size=1, max_size=5
)


@dataclass(frozen=True)
class Expected:
    calls: list[tuple[str, int]]  # (provider id, attempt number) in call order
    outcome: Literal["success", "error", "hang"]
    winner: str | None = None


def _step(kind: str, pid: str) -> ScriptStep:
    if kind == "ok":
        return pid.encode()
    if kind == "transient":
        return TransientProviderError(f"{pid} transient")
    if kind == "permanent":
        return ProviderError(f"{pid} permanent")
    return HANG


def _model(legs: list[list[str]], max_attempts: int) -> Expected:
    """Reference behavior: retry transient errors up to N attempts, then fall back."""
    calls: list[tuple[str, int]] = []
    for pid, script in zip(PROVIDER_IDS, legs, strict=False):
        for attempt in range(max_attempts):
            kind = script[min(attempt, len(script) - 1)]
            calls.append((pid, attempt + 1))
            if kind == "ok":
                return Expected(calls, "success", pid)
            if kind == "hang":
                return Expected(calls, "hang")
            if kind == "permanent":
                break
    return Expected(calls, "error")


@pytest.mark.property(45)
@given(
    legs=st.lists(scripts, min_size=1, max_size=4),
    max_attempts=st.integers(min_value=1, max_value=5),
)
async def test_failover_order_matches_reference(
    monkeypatch: pytest.MonkeyPatch, legs: list[list[str]], max_attempts: int
) -> None:
    """Feature: retro-videophone-resurrection, Property 45: Provider failover ordering.

    **Validates: Requirements 13.5, 13.12, 13.13**
    """
    clock = ManualClock()
    log: list[Any] = []
    fakes: dict[str, ScriptedRunnable] = {}
    for pid, script in zip(PROVIDER_IDS, legs, strict=False):
        fakes[pid] = ScriptedRunnable(
            pid, clock, [_step(kind, pid) for kind in script], call_log=log
        )
        factory: Callable[..., RestorationRunnable] = lambda *_a, _leg=fakes[pid]: _leg  # noqa: E731
        monkeypatch.setitem(MODEL_REGISTRY, pid, ProviderSpec(pid, factory, lambda _s: []))
        monkeypatch.setitem(_PROVIDER_VARIABLES, pid, ())
    base, issues = load_settings({**_ENV, "PROVIDER_MAX_ATTEMPTS": str(max_attempts)})
    assert base is not None, issues
    # The settings type only allows two provider ids, so the longer chain skips validation.
    settings = base.model_copy(update={"restoration_fallbacks": list(fakes)[1:]})
    chain = build_restoration_chain(settings, cast(aiohttp.ClientSession, object()), clock)
    request = RestorationRequest(
        kind=RestorationKind.FRAME, payload=b"x", content_type="image/png", deadline_ms=10_000
    )
    expected = _model(legs, max_attempts)

    task = asyncio.ensure_future(chain.ainvoke(request, RESTORATION_CONFIG))
    if expected.outcome == "hang":
        # A hung leg never finishes. Yield enough times for every scripted attempt to run.
        for _ in range(100 * len(legs) * max_attempts):
            await asyncio.sleep(0)
        assert not task.done()
        task.cancel()
        with pytest.raises(asyncio.CancelledError):
            await task
    elif expected.outcome == "success":
        result = await asyncio.wait_for(task, timeout=30)
        assert result.provider_id == expected.winner
        assert result.payload == expected.winner.encode()
    else:
        done, _pending = await asyncio.wait({task}, timeout=30)
        assert done, "chain did not settle within the safety timeout"
        exc = task.exception()
        assert isinstance(exc, ProviderError)
        assert chain_mod.map_restoration_error(exc) == (ProxyErrorCode.PROVIDER_ERROR, 502)
    # Exact call order, which also covers: nothing after a success, at most N attempts per leg.
    seen: list[tuple[str, int]] = []
    counts: dict[str, int] = {}
    for record in log:
        counts[record.provider_id] = counts.get(record.provider_id, 0) + 1
        seen.append((record.provider_id, counts[record.provider_id]))
    assert seen == expected.calls
    assert all(n <= max_attempts for n in counts.values())
    if expected.winner is not None:
        later = PROVIDER_IDS[PROVIDER_IDS.index(expected.winner) + 1 :]
        assert all(fakes.get(pid) is None or fakes[pid].calls == [] for pid in later)
