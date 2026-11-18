"""Per-session cost record and ledger (Requirement 15.6)."""

from __future__ import annotations

import threading
from dataclasses import dataclass

import structlog

from rvr_server.clock import Clock
from rvr_server.ratelimit import SlidingWindowRateLimiter

_log = structlog.get_logger("rvr_server.cost")


@dataclass(frozen=True)
class CostRecord:
    session_id: str
    accepted: int
    rejected: int
    started_at: float  # clock milliseconds
    ended_at: float


class CostLedger:
    """Remembers when sessions start. ``end_session`` logs the final record, then forgets the
    session in the limiter."""

    def __init__(self, limiter: SlidingWindowRateLimiter, clock: Clock) -> None:
        self._limiter = limiter
        self._clock = clock
        self._lock = threading.Lock()
        self._started: dict[str, float] = {}

    def start_session(self, session_id: str) -> None:
        with self._lock:
            self._started.setdefault(session_id, self._clock.now_ms())

    def end_session(self, session_id: str) -> CostRecord:
        ended_at = self._clock.now_ms()
        with self._lock:
            started_at = self._started.pop(session_id, ended_at)
        counts = self._limiter.counts(session_id)
        record = CostRecord(session_id, counts.accepted, counts.rejected, started_at, ended_at)
        try:
            _log.info(
                "session cost",
                session_id=record.session_id,
                accepted=record.accepted,
                rejected=record.rejected,
                started_at=record.started_at,
                ended_at=record.ended_at,
            )
        finally:
            self._limiter.forget(session_id)
        return record
