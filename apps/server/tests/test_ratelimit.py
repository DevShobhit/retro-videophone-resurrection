from __future__ import annotations

import asyncio

from hypothesis import given
from hypothesis import strategies as st
from structlog.testing import capture_logs

from rvr_server.clock import ManualClock, MonotonicClock
from rvr_server.cost import CostLedger
from rvr_server.ratelimit import Allowed, Rejected, SessionCounts, SlidingWindowRateLimiter
from rvr_server.registry import SessionRegistry


def test_manual_clock_sleep_advances() -> None:
    clock = ManualClock(5)
    asyncio.run(clock.sleep_ms(250))
    clock.advance(10)
    assert clock.now_ms() == 265


def test_monotonic_clock_is_non_decreasing() -> None:
    clock = MonotonicClock()
    a = clock.now_ms()
    assert clock.now_ms() >= a


def test_rejects_at_limit_and_recovers() -> None:
    clock = ManualClock()
    limiter = SlidingWindowRateLimiter(2, clock)
    assert limiter.try_acquire("s") == Allowed(1)
    clock.advance(1000)
    assert limiter.try_acquire("s") == Allowed(2)
    assert limiter.try_acquire("s") == Rejected(59)
    clock.advance(58_999)
    assert isinstance(limiter.try_acquire("s"), Rejected)  # first entry still inside the window
    clock.advance(1)
    assert limiter.try_acquire("s") == Allowed(2)
    assert limiter.counts("s") == SessionCounts(3, 2)


def test_retry_after_is_at_least_one_second() -> None:
    clock = ManualClock()
    limiter = SlidingWindowRateLimiter(1, clock)
    limiter.try_acquire("s")
    clock.advance(59_999.9)
    assert limiter.try_acquire("s") == Rejected(1)


def test_sessions_are_independent_and_forget_clears() -> None:
    limiter = SlidingWindowRateLimiter(1, ManualClock())
    limiter.try_acquire("a")
    assert isinstance(limiter.try_acquire("a"), Rejected)
    assert limiter.try_acquire("b") == Allowed(1)
    assert limiter.forget("a") == SessionCounts(1, 1)
    assert limiter.counts("a") == SessionCounts(0, 0)
    assert limiter.try_acquire("a") == Allowed(1)


@given(
    limit=st.integers(1, 20),
    steps=st.lists(st.integers(0, 30_000), max_size=80),
)
def test_never_more_than_limit_in_any_window(limit: int, steps: list[int]) -> None:
    """**Validates: Requirements 15.1, 15.2, 15.4**"""
    clock = ManualClock()
    limiter = SlidingWindowRateLimiter(limit, clock)
    accepted: list[float] = []
    for step in steps:
        clock.advance(step)
        now = clock.now_ms()
        result = limiter.try_acquire("s")
        inside = [t for t in accepted if t > now - 60_000]
        if len(inside) >= limit:
            assert isinstance(result, Rejected) and result.retry_after_sec >= 1
        else:
            assert isinstance(result, Allowed)
            accepted.append(now)
    assert limiter.counts("s").accepted == len(accepted)


def test_registry_open_close_and_participants() -> None:
    registry = SessionRegistry()
    assert registry.open("s1", ("a", "b"))
    assert not registry.open("s1", ("a", "b"))
    assert registry.open("s2", ("a", "c"))
    assert registry.is_active("s1")
    assert registry.sessions_for("a") == {"s1", "s2"}
    info = registry.close("s1")
    assert info is not None and info.participants == {"a", "b"}
    assert not registry.is_active("s1")
    assert registry.sessions_for("b") == frozenset()
    assert registry.close("s1") is None
    assert registry.active_count() == 1


def test_ledger_logs_record_then_forgets() -> None:
    clock = ManualClock(100)
    limiter = SlidingWindowRateLimiter(1, clock)
    ledger = CostLedger(limiter, clock)
    ledger.start_session("s")
    limiter.try_acquire("s")
    limiter.try_acquire("s")
    clock.advance(500)
    with capture_logs() as logs:
        record = ledger.end_session("s")
    assert (record.accepted, record.rejected, record.started_at, record.ended_at) == (
        1,
        1,
        100,
        600,
    )
    assert logs[0]["session_id"] == "s" and logs[0]["accepted"] == 1
    assert limiter.counts("s") == SessionCounts(0, 0)
