"""Injectable monotonic clock: ``Clock``, ``MonotonicClock`` and ``ManualClock``."""

from __future__ import annotations

import asyncio
import math
import time
from typing import Protocol


class Clock(Protocol):
    def now_ms(self) -> float:
        """Monotonic milliseconds."""
        ...

    async def sleep_ms(self, ms: float) -> None: ...


class MonotonicClock:
    """Real time from ``time.monotonic()``; ``sleep_ms`` waits with ``asyncio.sleep``."""

    def now_ms(self) -> float:
        return time.monotonic() * 1000.0

    async def sleep_ms(self, ms: float) -> None:
        await asyncio.sleep(max(0.0, ms) / 1000.0)


class ManualClock:
    """Test clock. Time moves only through ``advance`` or ``sleep_ms``, which never waits."""

    def __init__(self, start_ms: float = 0.0) -> None:
        self._now = float(start_ms)

    def now_ms(self) -> float:
        return self._now

    def advance(self, ms: float) -> None:
        if not math.isfinite(ms) or ms < 0:
            raise ValueError("advance requires a finite, non-negative number of milliseconds")
        self._now += ms

    async def sleep_ms(self, ms: float) -> None:
        self.advance(max(0.0, ms))
