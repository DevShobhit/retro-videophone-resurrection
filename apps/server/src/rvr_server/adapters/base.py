"""Restoration_Adapter contract: request and result models, errors, and the Runnable base."""

from __future__ import annotations

from abc import abstractmethod
from enum import StrEnum
from typing import Any, Literal

from langchain_core.runnables import Runnable, RunnableConfig
from pydantic import BaseModel, ConfigDict, Field

# Extra time an attempt may run past the request deadline (design: "remaining + PROVIDER_GRACE_MS").
PROVIDER_GRACE_MS = 1000.0

ContentType = Literal["image/png", "audio/wav"]


class RestorationKind(StrEnum):
    FRAME = "frame"
    AUDIO = "audio"


class RestorationRequest(BaseModel):
    """Media to restore. ``payload`` is excluded from ``repr`` so logs never carry media."""

    model_config = ConfigDict(frozen=True, extra="forbid")

    kind: RestorationKind
    payload: bytes = Field(repr=False)
    content_type: ContentType
    deadline_ms: float  # absolute time on the injected Clock


class RestorationResult(BaseModel):
    model_config = ConfigDict(frozen=True, extra="forbid")

    kind: RestorationKind
    payload: bytes = Field(repr=False)
    content_type: ContentType
    provider_id: str
    model_id: str


class RestorationError(Exception):
    """Base error. Messages are already redacted."""


class ProviderError(RestorationError):
    """Not retried. Triggers the next provider in the chain."""


class TransientProviderError(ProviderError):
    """Network error, attempt timeout, HTTP 429, 500, 502 or 504. Retried."""


class BudgetExhausted(RestorationError):
    """The request deadline passed before an attempt could start."""


class MissingRecordingError(RestorationError):
    """Replay mode found no recording for the request."""


class RestorationRunnable(Runnable[RestorationRequest, RestorationResult]):
    """Async-only Runnable. Concrete runnables implement ``ainvoke``."""

    provider_id: str
    video_model_id: str
    audio_model_id: str

    def model_id_for(self, kind: RestorationKind) -> str:
        return self.video_model_id if kind is RestorationKind.FRAME else self.audio_model_id

    def invoke(
        self, input: RestorationRequest, config: RunnableConfig | None = None, **kwargs: Any
    ) -> RestorationResult:
        raise NotImplementedError("use ainvoke")

    @abstractmethod
    async def ainvoke(
        self, input: RestorationRequest, config: RunnableConfig | None = None, **kwargs: Any
    ) -> RestorationResult: ...
