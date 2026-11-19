"""Record and replay runnables for deterministic, network-free evaluation."""

from __future__ import annotations

import base64
import hashlib
import json
from pathlib import Path
from typing import Any, Protocol

from langchain_core.runnables import RunnableConfig
from pydantic import BaseModel

from rvr_server.adapters.base import (
    MissingRecordingError,
    ProviderError,
    RestorationKind,
    RestorationRequest,
    RestorationResult,
    RestorationRunnable,
)
from rvr_server.clock import Clock, ManualClock


class RecordedResponse(BaseModel):
    body_b64: str
    latency_ms: float
    error: str | None = None


class RecordingStore(Protocol):
    def get(self, key: str) -> RecordedResponse | None: ...

    def put(self, key: str, value: RecordedResponse) -> None: ...


def record_key(model_id: str, kind: RestorationKind, body: bytes) -> str:
    """sha256 hex of the model id, the kind, and the request bytes (length-prefixed fields)."""
    digest = hashlib.sha256()
    for part in (model_id.encode("utf-8"), str(kind.value).encode("utf-8"), body):
        digest.update(len(part).to_bytes(8, "big"))
        digest.update(part)
    return digest.hexdigest()


class JsonDirStore:
    """One JSON file per key under a directory (sorted keys, UTF-8)."""

    def __init__(self, directory: Path) -> None:
        self._dir = directory

    def _path(self, key: str) -> Path:
        if not key or any(c not in "0123456789abcdef" for c in key):
            raise ValueError("recording key must be a lowercase hex string")
        return self._dir / f"{key}.json"

    def get(self, key: str) -> RecordedResponse | None:
        path = self._path(key)
        try:
            text = path.read_text(encoding="utf-8")
        except FileNotFoundError:
            return None
        return RecordedResponse.model_validate_json(text)

    def put(self, key: str, value: RecordedResponse) -> None:
        path = self._path(key)
        self._dir.mkdir(parents=True, exist_ok=True)
        text = json.dumps(value.model_dump(), sort_keys=True, indent=2, ensure_ascii=False)
        path.write_text(text + "\n", encoding="utf-8")


class RecordRunnable(RestorationRunnable):
    """Wraps a runnable, stores each response body and its latency, and returns the result."""

    def __init__(self, inner: RestorationRunnable, store: RecordingStore, clock: Clock) -> None:
        self._inner = inner
        self._store = store
        self._clock = clock
        self.provider_id = inner.provider_id
        self.video_model_id = inner.video_model_id
        self.audio_model_id = inner.audio_model_id

    async def ainvoke(
        self, input: RestorationRequest, config: RunnableConfig | None = None, **kwargs: Any
    ) -> RestorationResult:
        key = record_key(self.model_id_for(input.kind), input.kind, input.payload)
        started = self._clock.now_ms()
        try:
            result = await self._inner.ainvoke(input, config, **kwargs)
        except ProviderError as exc:
            latency = max(0.0, self._clock.now_ms() - started)
            self._store.put(key, RecordedResponse(body_b64="", latency_ms=latency, error=str(exc)))
            raise
        latency = max(0.0, self._clock.now_ms() - started)
        body = base64.b64encode(result.payload).decode("ascii")
        self._store.put(key, RecordedResponse(body_b64=body, latency_ms=latency))
        return result


class ReplayRunnable(RestorationRunnable):
    """Returns recorded bytes and advances the ``ManualClock`` by the recorded latency.

    It holds no network client. A missing key raises ``MissingRecordingError`` naming the key.
    """

    def __init__(
        self,
        store: RecordingStore,
        provider_id: str,
        video_model_id: str,
        audio_model_id: str,
        clock: ManualClock,
    ) -> None:
        self._store = store
        self._clock = clock
        self.provider_id = provider_id
        self.video_model_id = video_model_id
        self.audio_model_id = audio_model_id

    async def ainvoke(
        self, input: RestorationRequest, config: RunnableConfig | None = None, **kwargs: Any
    ) -> RestorationResult:
        model_id = self.model_id_for(input.kind)
        key = record_key(model_id, input.kind, input.payload)
        recorded = self._store.get(key)
        if recorded is None:
            raise MissingRecordingError(f"no recording for key {key}")
        self._clock.advance(recorded.latency_ms)
        if recorded.error is not None:
            raise ProviderError(recorded.error)
        return RestorationResult(
            kind=input.kind,
            payload=base64.b64decode(recorded.body_b64),
            content_type=input.content_type,
            provider_id=self.provider_id,
            model_id=model_id,
        )
