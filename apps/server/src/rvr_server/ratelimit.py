"""Per-session sliding-window rate limiter (Requirement 15)."""

from __future__ import annotations

import math
import threading
from collections import deque
from dataclasses import dataclass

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
