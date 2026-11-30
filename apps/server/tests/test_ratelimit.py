from __future__ import annotations

import asyncio

from hypothesis import given
from hypothesis import strategies as st
from structlog.testing import capture_logs

from rvr_server.clock import ManualClock, MonotonicClock
from rvr_server.cost import CostLedger
from rvr_server.ratelimit import (
    Allowed,
    ConnectionCaps,
    IceRateLimiter,
    Rejected,
    SessionCounts,
    SlidingWindowRateLimiter,
    TokenBucket,
)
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


def test_token_bucket_starts_full_and_refills() -> None:
    clock = ManualClock()
    bucket = TokenBucket(3, 2.0, clock)
    assert [bucket.try_take() for _ in range(4)] == [True, True, True, False]
    clock.advance(499)
    assert bucket.try_take() is False
    clock.advance(1)  # 0.5 s at 2/s: exactly one token
    assert bucket.try_take() is True
    assert bucket.try_take() is False
    clock.advance(60_000)  # refill is capped at capacity
    assert [bucket.try_take() for _ in range(4)] == [True, True, True, False]


def test_token_bucket_rejects_bad_arguments() -> None:
    for capacity, rate in ((0, 1.0), (1, 0.0)):
        try:
            TokenBucket(capacity, rate, ManualClock())
        except ValueError:
            continue
        raise AssertionError("expected ValueError")


def test_caps_per_ip_boundary_and_independence() -> None:
    caps = ConnectionCaps(2, 10)
    assert caps.try_acquire("a") and caps.try_acquire("a")
    assert caps.try_acquire("a") is False
    assert caps.try_acquire("b") is True  # other address unaffected
    assert (caps.count("a"), caps.count("b"), caps.total) == (2, 1, 3)


def test_caps_global_boundary_and_release() -> None:
    caps = ConnectionCaps(5, 2)
    assert caps.try_acquire("a") and caps.try_acquire("b")
    assert caps.try_acquire("c") is False
    caps.release("a")
    assert caps.try_acquire("c") is True
    assert caps.total == 2


def test_caps_release_without_acquire_is_noop() -> None:
    caps = ConnectionCaps(1, 1)
    caps.release("a")
    assert caps.total == 0
    assert caps.try_acquire("a")
    caps.release("a")
    caps.release("a")  # second release must not free another connection's slot
    assert caps.try_acquire("b") is True
    assert caps.try_acquire("a") is False
    assert caps.total == 1


def test_caps_takeover_transfer_semantics() -> None:
    caps = ConnectionCaps(1, 1)
    assert caps.try_acquire("a")
    # Same IP: the route moves the slot by flag, no caps call, counters unchanged.
    assert (caps.count("a"), caps.total) == (1, 1)
    # Different IP while full: refusal leaves the old slot untouched.
    assert caps.try_acquire("b") is False
    assert (caps.count("a"), caps.total) == (1, 1)
    # Different IP with room: acquire new, then release old moves one slot.
    roomy = ConnectionCaps(1, 2)
    assert roomy.try_acquire("a")
    assert roomy.try_acquire("b")
    roomy.release("a")
    assert (roomy.count("a"), roomy.count("b"), roomy.total) == (0, 1, 1)


def _ice(clock: ManualClock) -> IceRateLimiter:
    return IceRateLimiter(
        SlidingWindowRateLimiter(3, clock, window_ms=60_000),
        SlidingWindowRateLimiter(2, clock, window_ms=10_000),
    )


def test_ice_limiter_retry_after_is_max_of_both_windows() -> None:
    clock = ManualClock()
    ice = _ice(clock)
    assert ice.try_acquire("a") == Allowed(1)
    assert ice.try_acquire("a") == Allowed(2)
    assert ice.try_acquire("a") == Rejected(10)  # burst rejects, sustained would allow
    clock.advance(10_000)
    assert ice.try_acquire("a") == Rejected(50)  # sustained full, burst window reopened
    assert ice.try_acquire("a") == Rejected(50)  # burst also rejects (10 s), max is 50


def test_ice_limiter_counts_request_in_both_windows() -> None:
    clock = ManualClock()
    sustained = SlidingWindowRateLimiter(3, clock, window_ms=60_000)
    burst = SlidingWindowRateLimiter(1, clock, window_ms=10_000)
    ice = IceRateLimiter(sustained, burst)
    assert isinstance(ice.try_acquire("a"), Allowed)
    assert isinstance(ice.try_acquire("a"), Rejected)  # burst rejects
    assert sustained.counts("a") == SessionCounts(2, 0)  # still counted by the other window
    assert burst.counts("a") == SessionCounts(1, 1)


def test_ice_limiter_is_per_ip() -> None:
    ice = _ice(ManualClock())
    for _ in range(3):
        ice.try_acquire("a")
    assert isinstance(ice.try_acquire("a"), Rejected)
    assert ice.try_acquire("b") == Allowed(1)
