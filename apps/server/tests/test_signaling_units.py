"""Signaling server unit cases (task 4.7): only the five signaling types are forwarded, malformed
frames close with 1007 and are never routed, and nothing else is carried (Requirements 1.4, 2.4,
23.4). Handshake and live-socket cases live in ``test_signaling.py`` and
``integration/test_live_server.py``."""

from __future__ import annotations

import json
from contextlib import AsyncExitStack

import pytest

from rvr_server.models.signaling import WS_INVALID_PAYLOAD, SignalMessage, SignalType
from tests.support.asgi import WebSocketClosed, websocket_connect
from tests.test_signaling import connect, make_app, msg, settle


def test_signal_type_is_exactly_the_five_signaling_types() -> None:
    assert {t.value for t in SignalType} == {"OFFER", "ANSWER", "ICE", "DECLINE", "HANGUP"}


@pytest.mark.parametrize("kind", [t.value for t in SignalType])
async def test_each_signaling_type_is_forwarded_unchanged(kind: str) -> None:
    app, _, _ = make_app()
    async with AsyncExitStack() as stack:
        a = await stack.enter_async_context(connect(app, "alice"))
        b = await stack.enter_async_context(connect(app, "bob"))
        await settle()
        sent = msg(kind, "alice", "bob")
        await a.send_text(sent)
        got = json.loads(await b.receive_text(timeout=1.0))
        assert got == json.loads(sent)


_VALID = json.loads(msg("OFFER", "alice", "bob"))
MALFORMED = {
    "not json": "not json",
    "json array": "[]",
    "unknown type": json.dumps({**_VALID, "type": "CHAT"}),
    "media field": json.dumps({**_VALID, "frame": "AAAA"}),
    "missing field": json.dumps({k: v for k, v in _VALID.items() if k != "payload"}),
    "oversized payload": json.dumps({**_VALID, "payload": "x" * 65_537}),
    "invalid id": json.dumps({**_VALID, "toParticipant": "bob!"}),
}


@pytest.mark.parametrize("frame", MALFORMED.values(), ids=MALFORMED.keys())
async def test_malformed_frame_closes_1007_and_nothing_is_routed(frame: str) -> None:
    app, _, registry = make_app()
    async with AsyncExitStack() as stack:
        a = await stack.enter_async_context(connect(app, "alice"))
        b = await stack.enter_async_context(connect(app, "bob"))
        await settle()
        await a.send_text(frame)
        with pytest.raises(WebSocketClosed) as exc:
            await a.receive(timeout=1.0)
        assert exc.value.code == WS_INVALID_PAYLOAD
        with pytest.raises(TimeoutError):
            await b.receive_text(timeout=0.1)
        assert not registry.is_active("s1")


async def test_valid_message_still_routes_after_peer_sent_garbage() -> None:
    app, hub, _ = make_app()
    async with AsyncExitStack() as stack:
        a = await stack.enter_async_context(connect(app, "alice"))
        b = await stack.enter_async_context(connect(app, "bob"))
        await settle()
        await a.send_text("garbage")
        with pytest.raises(WebSocketClosed):
            await a.receive(timeout=1.0)
        await settle()
        assert not hub.is_connected("alice") and hub.is_connected("bob")
        await b.send_text(msg("OFFER", "bob", "alice"))  # alice is gone, so this is a 4404
        assert json.loads(await b.receive_text(timeout=1.0))["errorCode"] == 4404


async def test_other_websocket_paths_are_not_served() -> None:
    app, _, _ = make_app()
    async with websocket_connect(app, "/media", headers=[("origin", "https://app.example")]) as ws:
        with pytest.raises(WebSocketClosed):
            await ws.receive(timeout=1.0)
        assert not ws.accepted


def test_signal_message_has_no_field_for_media_chat_or_whiteboard() -> None:
    assert set(SignalMessage.model_fields) == {
        "type",
        "session_id",
        "from_participant",
        "to_participant",
        "payload",
        "display_name",
    }
