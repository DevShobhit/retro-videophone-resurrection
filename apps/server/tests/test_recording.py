"""Record, replay, and passthrough runnables (Property 40 core, requirements 13.3, 25.6)."""

from __future__ import annotations

import socket
from pathlib import Path
from typing import Any

import pytest
from hypothesis import given
from hypothesis import strategies as st
from langchain_core.runnables import RunnableConfig

from rvr_server.adapters.base import (
    MissingRecordingError,
    ProviderError,
    RestorationKind,
    RestorationRequest,
    RestorationResult,
    RestorationRunnable,
)
from rvr_server.adapters.passthrough import PassthroughRunnable
from rvr_server.adapters.recording import (
    JsonDirStore,
    RecordedResponse,
    RecordRunnable,
    ReplayRunnable,
    record_key,
)
from rvr_server.clock import ManualClock


class _Inner(RestorationRunnable):
    provider_id = "fake"
    video_model_id = "v-model"
    audio_model_id = "a-model"

    def __init__(self, clock: ManualClock, latency: float, fail: bool = False) -> None:
        self.clock = clock
        self.latency = latency
        self.fail = fail

    async def ainvoke(
        self, input: RestorationRequest, config: RunnableConfig | None = None, **kwargs: Any
    ) -> RestorationResult:
        self.clock.advance(self.latency)
        if self.fail:
            raise ProviderError("boom")
        return RestorationResult(
            kind=input.kind,
            payload=input.payload[::-1],
            content_type=input.content_type,
            provider_id=self.provider_id,
            model_id=self.model_id_for(input.kind),
        )


def _req(payload: bytes, kind: RestorationKind = RestorationKind.FRAME) -> RestorationRequest:
    if kind is RestorationKind.FRAME:
        return RestorationRequest(
            kind=kind, payload=payload, content_type="image/png", deadline_ms=1e9
        )
    return RestorationRequest(kind=kind, payload=payload, content_type="audio/wav", deadline_ms=1e9)


def test_record_key_is_stable_and_separates_fields() -> None:
    a = record_key("m", RestorationKind.FRAME, b"x")
    assert a == record_key("m", RestorationKind.FRAME, b"x")
    assert len(a) == 64
    assert a != record_key("m", RestorationKind.AUDIO, b"x")
    assert a != record_key("n", RestorationKind.FRAME, b"x")
    assert record_key("ab", RestorationKind.FRAME, b"c") != record_key(
        "a", RestorationKind.FRAME, b"bc"
    )


def test_json_dir_store_round_trip(tmp_path: Path) -> None:
    store = JsonDirStore(tmp_path / "rec")
    key = record_key("m", RestorationKind.FRAME, b"x")
    assert store.get(key) is None
    value = RecordedResponse(body_b64="AAE=", latency_ms=12.5)
    store.put(key, value)
    assert store.get(key) == value
    with pytest.raises(ValueError):
        store.get("../evil")


@pytest.mark.property(40)
@given(payload=st.binary(max_size=64), latency=st.floats(0, 5000), audio=st.booleans())
def test_replay_matches_recording(payload: bytes, latency: float, audio: bool) -> None:
    """Feature: retro-videophone-resurrection, Property 40: Replay determinism and comparison."""
    import tempfile

    kind = RestorationKind.AUDIO if audio else RestorationKind.FRAME
    with tempfile.TemporaryDirectory() as d:
        store = JsonDirStore(Path(d))
        rec_clock = ManualClock()
        recorder = RecordRunnable(_Inner(rec_clock, latency), store, rec_clock)
        expected = _run(recorder.ainvoke(_req(payload, kind)))
        assert rec_clock.now_ms() == latency
        replay_clock = ManualClock(100.0)
        replay = ReplayRunnable(store, "fake", "v-model", "a-model", replay_clock)
        got = _run(replay.ainvoke(_req(payload, kind)))
        assert got == expected
        assert replay_clock.now_ms() == 100.0 + latency


def _run(coro: Any) -> Any:
    import asyncio

    return asyncio.run(coro)


async def test_missing_recording_names_key_and_opens_no_socket(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    def _no_connect(*_a: object, **_k: object) -> None:
        raise AssertionError("network used")

    monkeypatch.setattr(socket.socket, "connect", _no_connect)
    replay = ReplayRunnable(JsonDirStore(tmp_path), "fake", "v", "a", ManualClock())
    key = record_key("v", RestorationKind.FRAME, b"x")
    with pytest.raises(MissingRecordingError, match=key):
        await replay.ainvoke(_req(b"x"))


async def test_recorded_provider_error_replays(tmp_path: Path) -> None:
    store = JsonDirStore(tmp_path)
    clock = ManualClock()
    with pytest.raises(ProviderError):
        await RecordRunnable(_Inner(clock, 7.0, fail=True), store, clock).ainvoke(_req(b"x"))
    replay_clock = ManualClock()
    replay = ReplayRunnable(store, "fake", "v-model", "a-model", replay_clock)
    with pytest.raises(ProviderError, match="boom"):
        await replay.ainvoke(_req(b"x"))
    assert replay_clock.now_ms() == 7.0


async def test_passthrough_returns_payload_unchanged() -> None:
    req = _req(b"\x00\x01abc", RestorationKind.AUDIO)
    result = await PassthroughRunnable().ainvoke(req)
    assert result.payload == req.payload
    assert result.kind is req.kind
    assert result.content_type == req.content_type
