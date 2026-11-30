"""Per-session sliding-window rate limiter (Requirement 15)."""

from __future__ import annotations

import math
import threading
from collections import deque
from dataclasses import dataclass, field

from rvr_server.clock import Clock

WINDOW_MS = 60_000


@dataclass(frozen=True)
class Allowed:
    count: int  # accepted requests inside the window, including this one


@dataclass(frozen=True)
class Rejected:
    retry_after_sec: int  # at least 1


@dataclass(frozen=True)
class SessionCounts:
    accepted: int
    rejected: int


class SlidingWindowRateLimiter:
    """At most ``limit`` accepted requests per session within the preceding ``window_ms``.

    ``try_acquire`` is synchronous and never awaits, and a ``threading.Lock`` guards the state
    for callers on other threads. Rejected requests do not enter the window.
    """

    def __init__(self, limit: int, clock: Clock, window_ms: int = WINDOW_MS) -> None:
        if limit < 1:
            raise ValueError("limit must be a positive integer")
        if window_ms < 1:
            raise ValueError("window_ms must be a positive integer")
        self._limit = limit
        self._clock = clock
        self._window_ms = window_ms
        self._lock = threading.Lock()
        self._log: dict[str, deque[float]] = {}
        self._totals: dict[str, list[int]] = {}  # [accepted, rejected]

    def try_acquire(self, session_id: str) -> Allowed | Rejected:
        with self._lock:
            now = self._clock.now_ms()
            queue = self._log.setdefault(session_id, deque())
            totals = self._totals.setdefault(session_id, [0, 0])
            while queue and queue[0] <= now - self._window_ms:
                queue.popleft()
            if len(queue) >= self._limit:
                totals[1] += 1
                wait_ms = queue[0] + self._window_ms - now
                return Rejected(retry_after_sec=max(1, math.ceil(wait_ms / 1000)))
            queue.append(now)
            totals[0] += 1
            return Allowed(count=len(queue))

    def counts(self, session_id: str) -> SessionCounts:
        with self._lock:
            accepted, rejected = self._totals.get(session_id, (0, 0))
            return SessionCounts(accepted, rejected)

    def forget(self, session_id: str) -> SessionCounts:
        """Remove the session and return its final totals."""
        with self._lock:
            self._log.pop(session_id, None)
            accepted, rejected = self._totals.pop(session_id, (0, 0))
            return SessionCounts(accepted, rejected)


@dataclass
class TokenBucket:
    """Per-connection bucket: starts full, refills continuously, one token per message."""

    capacity: int
    rate_per_s: float
    clock: Clock
    tokens: float = field(init=False)
    _last_ms: float = field(init=False)

    def __post_init__(self) -> None:
        if self.capacity < 1:
            raise ValueError("capacity must be a positive integer")
        if self.rate_per_s <= 0:
            raise ValueError("rate_per_s must be positive")
        self.tokens = float(self.capacity)
        self._last_ms = self.clock.now_ms()

    def try_take(self) -> bool:
        now = self.clock.now_ms()
        elapsed_s = (now - self._last_ms) / 1000.0
        self._last_ms = now
        self.tokens = min(float(self.capacity), self.tokens + elapsed_s * self.rate_per_s)
        if self.tokens < 1.0:
            return False
        self.tokens -= 1.0
        return True


class ConnectionCaps:
    """Per-Client_IP and global concurrent-connection caps (Requirement 10).

    ``release`` is a no-op when nothing is held for the address, so a caller may call it
    unconditionally.
    """

    def __init__(self, per_ip: int, global_cap: int) -> None:
        if per_ip < 1 or global_cap < 1:
            raise ValueError("caps must be positive integers")
        self._per_ip = per_ip
        self._global_cap = global_cap
        self._lock = threading.Lock()
        self._by_ip: dict[str, int] = {}
        self._total = 0

    def try_acquire(self, client_ip: str) -> bool:
        with self._lock:
            if self._total >= self._global_cap:
                return False
            if self._by_ip.get(client_ip, 0) >= self._per_ip:
                return False
            self._by_ip[client_ip] = self._by_ip.get(client_ip, 0) + 1
            self._total += 1
            return True

    def release(self, client_ip: str) -> None:
        with self._lock:
            count = self._by_ip.get(client_ip, 0)
            if count <= 0:
                return
            if count == 1:
                del self._by_ip[client_ip]
            else:
                self._by_ip[client_ip] = count - 1
            self._total -= 1

    def count(self, client_ip: str) -> int:
        with self._lock:
            return self._by_ip.get(client_ip, 0)

    @property
    def total(self) -> int:
        with self._lock:
            return self._total


class IceRateLimiter:
    """Sustained and burst windows per Client_IP. Both always see every request."""

    def __init__(
        self, sustained: SlidingWindowRateLimiter, burst: SlidingWindowRateLimiter
    ) -> None:
        self._sustained = sustained
        self._burst = burst

    def try_acquire(self, client_ip: str) -> Allowed | Rejected:
        sustained = self._sustained.try_acquire(client_ip)
        burst = self._burst.try_acquire(client_ip)
        if isinstance(sustained, Allowed) and isinstance(burst, Allowed):
            return Allowed(count=sustained.count)
        retry = max(
            sustained.retry_after_sec if isinstance(sustained, Rejected) else 0,
            burst.retry_after_sec if isinstance(burst, Rejected) else 0,
        )
        return Rejected(retry_after_sec=retry)
