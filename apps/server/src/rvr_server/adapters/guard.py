"""``GuardedRunnable``: deadline check and shared concurrency slot around one provider leaf."""

from __future__ import annotations

from typing import Any

import anyio
from langchain_core.runnables import RunnableConfig

from rvr_server.adapters.base import (
    BudgetExhausted,
    RestorationRequest,
    RestorationResult,
    RestorationRunnable,
)
from rvr_server.clock import Clock


class GuardedRunnable(RestorationRunnable):
    """Runs once per attempt (it sits inside ``with_retry``).

    Raises ``BudgetExhausted`` when the clock is at or past ``deadline_ms``, before and after
    waiting for a slot of the shared ``anyio.CapacityLimiter``. The slot wait is limited to the
    remaining budget, and the slot is always released.
    """

    def __init__(
        self, leaf: RestorationRunnable, clock: Clock, slots: anyio.CapacityLimiter
    ) -> None:
        self._leaf = leaf
        self._clock = clock
        self._slots = slots
        self.provider_id = leaf.provider_id
        self.video_model_id = leaf.video_model_id
        self.audio_model_id = leaf.audio_model_id

    def _check(self, req: RestorationRequest) -> float:
        remaining = req.deadline_ms - self._clock.now_ms()
        if remaining <= 0:
            raise BudgetExhausted("request deadline reached before the attempt started")
        return remaining

    async def ainvoke(
        self, input: RestorationRequest, config: RunnableConfig | None = None, **kwargs: Any
    ) -> RestorationResult:
        remaining = self._check(input)
        borrower = object()  # distinct per attempt, so one task may hold several slots
        acquired = False
        try:
            try:
                with anyio.fail_after(remaining / 1000.0):
                    await self._slots.acquire_on_behalf_of(borrower)
                    acquired = True
            except TimeoutError:
                raise BudgetExhausted("request deadline reached while waiting for a slot") from None
            self._check(input)
            return await self._leaf.ainvoke(input, config, **kwargs)
        finally:
            if acquired:
                self._slots.release_on_behalf_of(borrower)
