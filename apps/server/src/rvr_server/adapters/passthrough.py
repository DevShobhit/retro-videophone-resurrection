"""``PassthroughRunnable``: returns the request payload unchanged (harness baseline)."""

from __future__ import annotations

from typing import Any

from langchain_core.runnables import RunnableConfig

from rvr_server.adapters.base import RestorationRequest, RestorationResult, RestorationRunnable


class PassthroughRunnable(RestorationRunnable):
    provider_id = "passthrough"

    def __init__(
        self, video_model_id: str = "passthrough", audio_model_id: str = "passthrough"
    ) -> None:
        self.video_model_id = video_model_id
        self.audio_model_id = audio_model_id

    async def ainvoke(
        self, input: RestorationRequest, config: RunnableConfig | None = None, **kwargs: Any
    ) -> RestorationResult:
        return RestorationResult(
            kind=input.kind,
            payload=input.payload,
            content_type=input.content_type,
            provider_id=self.provider_id,
            model_id=self.model_id_for(input.kind),
        )
