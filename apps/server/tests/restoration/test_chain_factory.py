"""Guard and chain factory behavior (task 3.15) with scripted legs on the ManualClock."""

from __future__ import annotations

import asyncio
from collections.abc import Callable
from typing import Any, cast

import aiohttp
import anyio
import pytest
from langchain_core.exceptions import LangChainException

from rvr_server.adapters import chain as chain_mod
from rvr_server.adapters.base import (
    BudgetExhausted,
    ProviderError,
    RestorationKind,
    RestorationRequest,
    RestorationRunnable,
    TransientProviderError,
)
from rvr_server.adapters.chain import (
    RESTORATION_CONFIG,
    build_restoration_chain,
    map_restoration_error,
)
from rvr_server.adapters.guard import GuardedRunnable
from rvr_server.adapters.registry import MODEL_REGISTRY, ProviderSpec
from rvr_server.clock import ManualClock
from rvr_server.models.restoration import ProxyErrorCode
from rvr_server.settings import Settings, load_settings
from tests.support.fakes import HANG, ProbeRunnable, ScriptedRunnable

_ENV = {
    "RESTORATION_PROVIDER": "replicate",
    "RESTORATION_FALLBACKS": "huggingface",
    "REPLICATE_API_TOKEN": "tok-r",
    "HF_API_TOKEN": "tok-h",
    "HF_VIDEO_ENDPOINT_URL": "http://127.0.0.1:1/v",
    "HF_AUDIO_ENDPOINT_URL": "http://127.0.0.1:1/a",
}


def _settings(**extra: str) -> Settings:
    s, issues = load_settings({**_ENV, **extra})
    assert s is not None, issues
    return s


def _req(deadline: float, payload: bytes = b"x") -> RestorationRequest:
    return RestorationRequest(
        kind=RestorationKind.FRAME, payload=payload, content_type="image/png", deadline_ms=deadline
    )


def _install(monkeypatch: pytest.MonkeyPatch, legs: dict[str, ScriptedRunnable]) -> None:
    for pid, leg in legs.items():
        factory: Callable[..., RestorationRunnable] = lambda *_a, _leg=leg: _leg  # noqa: E731
        monkeypatch.setitem(
            MODEL_REGISTRY, pid, ProviderSpec(pid, factory, MODEL_REGISTRY[pid].required)
        )


def _build(settings: Settings, clock: ManualClock) -> Any:
    return build_restoration_chain(settings, cast(aiohttp.ClientSession, object()), clock)


async def test_guard_refuses_attempt_at_deadline() -> None:
    clock = ManualClock(100)
    leg = ScriptedRunnable("replicate", clock, [b"ok"])
    guard = GuardedRunnable(leg, clock, anyio.CapacityLimiter(1))
    with pytest.raises(BudgetExhausted):
        await guard.ainvoke(_req(100))
    assert leg.calls == []
    assert (await guard.ainvoke(_req(101))).payload == b"ok"


async def test_guard_releases_slot_on_error_and_budget_wait_times_out() -> None:
    clock = ManualClock()
    slots = anyio.CapacityLimiter(1)
    leg = ScriptedRunnable("replicate", clock, [ProviderError("x")])
    guard = GuardedRunnable(leg, clock, slots)
    with pytest.raises(ProviderError):
        await guard.ainvoke(_req(1000))
    assert slots.borrowed_tokens == 0
    await slots.acquire_on_behalf_of(
        object()
    )  # a busy slot: the wait counts against the 20 ms budget
    with pytest.raises(BudgetExhausted):
        await guard.ainvoke(_req(20))
    assert leg.calls == [leg.calls[0]]  # only the first call reached the leaf
    assert slots.borrowed_tokens == 1


async def test_guard_rechecks_deadline_after_wait() -> None:
    clock = ManualClock()
    slots = anyio.CapacityLimiter(1)
    leg = ScriptedRunnable("replicate", clock, [b"ok"])
    guard = GuardedRunnable(leg, clock, slots)
    holder = object()
    await slots.acquire_on_behalf_of(holder)
    task = asyncio.create_task(guard.ainvoke(_req(500)))
    await asyncio.sleep(0)
    clock.advance(500)  # budget used up while waiting
    slots.release_on_behalf_of(holder)
    with pytest.raises(BudgetExhausted):
        await task
    assert leg.calls == [] and slots.borrowed_tokens == 0


async def test_retry_then_fallback_in_order(monkeypatch: pytest.MonkeyPatch) -> None:
    clock = ManualClock()
    log: list[Any] = []
    a = ScriptedRunnable("replicate", clock, [TransientProviderError("t")], call_log=log)
    b = ScriptedRunnable("huggingface", clock, [b"fine"], call_log=log)
    _install(monkeypatch, {"replicate": a, "huggingface": b})
    result = await _build(_settings(PROVIDER_MAX_ATTEMPTS="3"), clock).ainvoke(
        _req(10_000), RESTORATION_CONFIG
    )
    assert result.provider_id == "huggingface"
    assert [c.provider_id for c in log] == ["replicate"] * 3 + ["huggingface"]


async def test_non_transient_error_falls_back_without_retry(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    clock = ManualClock()
    a = ScriptedRunnable("replicate", clock, [ProviderError("no")])
    b = ScriptedRunnable("huggingface", clock, [b"fine"])
    _install(monkeypatch, {"replicate": a, "huggingface": b})
    await _build(_settings(PROVIDER_MAX_ATTEMPTS="3"), clock).ainvoke(_req(10_000))
    assert len(a.calls) == 1 and len(b.calls) == 1


async def test_budget_exhausted_wins_over_earlier_provider_error(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    clock = ManualClock()
    a = ScriptedRunnable("replicate", clock, [ProviderError("no")], latencies_ms=[60])
    b = ScriptedRunnable("huggingface", clock, [b"late"])
    _install(monkeypatch, {"replicate": a, "huggingface": b})
    with pytest.raises(BudgetExhausted):
        await _build(_settings(), clock).ainvoke(_req(50))
    assert b.calls == []


async def test_no_attempt_starts_at_deadline(monkeypatch: pytest.MonkeyPatch) -> None:
    clock = ManualClock()
    a = ScriptedRunnable("replicate", clock, [TransientProviderError("t")], latencies_ms=[40])
    _install(monkeypatch, {"replicate": a})
    chain = _build(_settings(RESTORATION_FALLBACKS="", PROVIDER_MAX_ATTEMPTS="5"), clock)
    with pytest.raises(BudgetExhausted):
        await chain.ainvoke(_req(120))
    assert [c.started_ms for c in a.calls] == [0, 40, 80]  # the attempt at 120 is not made


async def test_dropped_fallback_gives_single_leg(monkeypatch: pytest.MonkeyPatch) -> None:
    clock = ManualClock()
    a = ScriptedRunnable("replicate", clock, [TransientProviderError("t")])
    _install(monkeypatch, {"replicate": a})
    chain = _build(_settings(HF_API_TOKEN=""), clock)
    with pytest.raises(TransientProviderError):
        await chain.ainvoke(_req(1000))
    assert len(a.calls) == 2  # PROVIDER_MAX_ATTEMPTS default


async def test_concurrency_cap_shared_across_requests(monkeypatch: pytest.MonkeyPatch) -> None:
    clock = ManualClock()
    in_flight = 0
    peak = 0

    class Slow(ScriptedRunnable):
        async def ainvoke(self, input: Any, config: Any = None, **kw: Any) -> Any:
            nonlocal in_flight, peak
            in_flight += 1
            peak = max(peak, in_flight)
            await asyncio.sleep(0.01)
            in_flight -= 1
            return await super().ainvoke(input, config)

    a = Slow("replicate", clock, [b"ok"])
    _install(monkeypatch, {"replicate": a})
    chain = _build(_settings(RESTORATION_FALLBACKS="", PROVIDER_MAX_CONCURRENCY="2"), clock)
    await asyncio.gather(*(chain.ainvoke(_req(10_000), RESTORATION_CONFIG) for _ in range(8)))
    assert peak == 2 and len(a.calls) == 8


async def test_hung_leg_is_cancellable_and_frees_slot() -> None:
    clock = ManualClock()
    slots = anyio.CapacityLimiter(1)
    guard = GuardedRunnable(ScriptedRunnable("replicate", clock, [HANG]), clock, slots)
    task = asyncio.create_task(guard.ainvoke(_req(1000)))
    await asyncio.sleep(0.01)
    task.cancel()
    with pytest.raises(asyncio.CancelledError):
        await task
    assert slots.borrowed_tokens == 0


async def test_explicit_config_attaches_no_callbacks(monkeypatch: pytest.MonkeyPatch) -> None:
    clock = ManualClock()
    probe = ProbeRunnable(provider_id="replicate")
    _install(monkeypatch, {"replicate": cast(Any, probe)})
    await _build(_settings(RESTORATION_FALLBACKS=""), clock).ainvoke(_req(1000), RESTORATION_CONFIG)
    assert probe.seen_handlers == [[]]


def test_no_usable_provider_raises() -> None:
    s, _ = load_settings({})
    assert s is not None
    with pytest.raises(ValueError):
        build_restoration_chain(s, cast(aiohttp.ClientSession, object()), ManualClock())


def test_registry_required_lists_missing_variables() -> None:
    s, _ = load_settings({"HF_API_TOKEN": "t"})
    assert s is not None
    assert MODEL_REGISTRY["replicate"].required(s) == ["REPLICATE_API_TOKEN"]
    assert MODEL_REGISTRY["huggingface"].required(s) == [
        "HF_VIDEO_ENDPOINT_URL",
        "HF_AUDIO_ENDPOINT_URL",
    ]
    assert chain_mod.INTERNAL_ERROR_MESSAGE


def test_real_registry_factories_build_runnables() -> None:
    s = _settings(RESTORATION_VIDEO_MODEL="v", RESTORATION_AUDIO_MODEL="a")
    session = cast(aiohttp.ClientSession, object())
    for pid in ("replicate", "huggingface"):
        leaf = MODEL_REGISTRY[pid].factory(s, session, ManualClock())
        assert leaf.provider_id == pid and leaf.video_model_id == "v"


@pytest.mark.parametrize(
    ("exc", "expected"),
    [
        (BudgetExhausted("b"), (ProxyErrorCode.PROVIDER_TIMEOUT, 504)),
        (TimeoutError(), (ProxyErrorCode.PROVIDER_TIMEOUT, 504)),
        (ProviderError("p"), (ProxyErrorCode.PROVIDER_ERROR, 502)),
        (TransientProviderError("t"), (ProxyErrorCode.PROVIDER_ERROR, 502)),
        (LangChainException("l"), (ProxyErrorCode.INTERNAL_ERROR, 500)),
        (RuntimeError("r"), (ProxyErrorCode.INTERNAL_ERROR, 500)),
    ],
)
def test_error_mapping(exc: BaseException, expected: tuple[ProxyErrorCode, int]) -> None:
    assert map_restoration_error(exc) == expected
