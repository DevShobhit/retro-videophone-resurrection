"""Chain test fakes: a scripted provider leg and a callback probe."""

from __future__ import annotations

import asyncio
from collections.abc import Sequence
from dataclasses import dataclass, field
from typing import Any, Final

from langchain_core.runnables import RunnableConfig

from rvr_server.adapters.base import (
    ProviderError,
    RestorationRequest,
    RestorationResult,
    RestorationRunnable,
    TransientProviderError,
)
from rvr_server.clock import ManualClock


class Hang:
    """Script step: the call never returns until it is cancelled."""


HANG: Final = Hang()

# One step per call: success payload bytes, an exception to raise, or HANG.
ScriptStep = bytes | TransientProviderError | ProviderError | Hang


@dataclass(frozen=True)
class CallRecord:
    """What a leg saw on one call."""

    provider_id: str
    deadline_ms: float
    started_ms: float


@dataclass
class ScriptedRunnable(RestorationRunnable):
    """Follows a per-call script, advances the ManualClock by a scripted latency, records calls.

    Calls past the end of the script repeat the last step. ``calls`` is shared when
    ``call_log`` is passed, so several legs can record a global call order.
    """

    provider_id: str
    clock: ManualClock
    script: Sequence[ScriptStep]
    latencies_ms: Sequence[float] = ()
    video_model_id: str = "fake-video"
    audio_model_id: str = "fake-audio"
    calls: list[CallRecord] = field(default_factory=list)
    call_log: list[CallRecord] | None = None

    def _step(self, index: int) -> ScriptStep:
        return self.script[min(index, len(self.script) - 1)]

    def _latency(self, index: int) -> float:
        if not self.latencies_ms:
            return 0.0
        return self.latencies_ms[min(index, len(self.latencies_ms) - 1)]

    async def ainvoke(
        self, input: RestorationRequest, config: RunnableConfig | None = None, **kwargs: Any
    ) -> RestorationResult:
        index = len(self.calls)
        record = CallRecord(self.provider_id, input.deadline_ms, self.clock.now_ms())
        self.calls.append(record)
        if self.call_log is not None:
            self.call_log.append(record)
        step = self._step(index)
        if isinstance(step, Hang):
            await asyncio.Event().wait()
        self.clock.advance(self._latency(index))
        if isinstance(step, Exception):
            raise step
        assert isinstance(step, bytes)
        return RestorationResult(
            kind=input.kind,
            payload=step,
            content_type=input.content_type,
            provider_id=self.provider_id,
            model_id=self.model_id_for(input.kind),
        )


@dataclass
class ProbeRunnable(RestorationRunnable):
    """Echoes the request and records the callback handlers present in the received config."""

    provider_id: str = "probe"
    video_model_id: str = "probe-video"
    audio_model_id: str = "probe-audio"
    seen_handlers: list[list[object]] = field(default_factory=list)

    async def ainvoke(
        self, input: RestorationRequest, config: RunnableConfig | None = None, **kwargs: Any
    ) -> RestorationResult:
        callbacks = (config or {}).get("callbacks")
        if callbacks is None:
            handlers: list[object] = []
        elif isinstance(callbacks, list):
            handlers = list(callbacks)
        else:
            handlers = list(callbacks.handlers)  # a callback manager
        self.seen_handlers.append(handlers)
        return RestorationResult(
            kind=input.kind,
            payload=input.payload,
            content_type=input.content_type,
            provider_id=self.provider_id,
            model_id=self.model_id_for(input.kind),
        )
