"""Signaling hub and ``/signal`` route, driven through the in-house ASGI driver."""

from __future__ import annotations

import asyncio
import json
from collections.abc import AsyncIterator
from contextlib import AsyncExitStack, asynccontextmanager

import pytest
from fastapi import FastAPI

from rvr_server.hub import SignalingHub, origin_allowed
from rvr_server.models.signaling import (
    ERR_SPOOFED_SENDER,
    ERR_UNKNOWN_PARTICIPANT,
    WS_INVALID_PAYLOAD,
    WS_POLICY_VIOLATION,
    SignalMessage,
    SignalType,
)
from rvr_server.registry import SessionRegistry
from rvr_server.routers.signaling import create_signaling_router
from tests.support.asgi import WebSocketClosed, WebSocketSession, websocket_connect

ORIGIN = "https://app.example"


def make_app() -> tuple[FastAPI, SignalingHub, SessionRegistry]:
    registry = SessionRegistry()
    hub = SignalingHub(registry)
    app = FastAPI()
    app.include_router(create_signaling_router(hub, {ORIGIN}))
    return app, hub, registry


def msg(kind: str, frm: str, to: str, session: str = "s1") -> str:
    return json.dumps(
        {
            "type": kind,
            "sessionId": session,
            "fromParticipant": frm,
            "toParticipant": to,
            "payload": "x",
        }
    )


@asynccontextmanager
async def connect(
    app: FastAPI, pid: str, origin: str | None = ORIGIN
) -> AsyncIterator[WebSocketSession]:
    headers = [("origin", origin)] if origin else []
    async with websocket_connect(
        app, "/signal", headers=headers, query=f"participantId={pid}"
    ) as ws:
        yield ws


async def settle() -> None:
    for _ in range(5):
        await asyncio.sleep(0)


def test_origin_allowed() -> None:
    assert origin_allowed(ORIGIN, {ORIGIN})
    assert not origin_allowed(None, {ORIGIN})
    assert not origin_allowed("https://evil.example", {ORIGIN})
    assert not origin_allowed(ORIGIN, set())


async def test_offer_forwarded_and_session_tracked() -> None:
    app, _, registry = make_app()
    async with AsyncExitStack() as stack:
        a = await stack.enter_async_context(connect(app, "alice"))
        b = await stack.enter_async_context(connect(app, "bob"))
        await settle()
        await a.send_text(msg("OFFER", "alice", "bob"))
        got = SignalMessage.model_validate_json(await b.receive_text(timeout=1.0))
        assert got.type is SignalType.OFFER and got.from_participant == "alice"
        assert registry.is_active("s1")
        await b.send_text(msg("DECLINE", "bob", "alice"))
        assert (
            SignalMessage.model_validate_json(await a.receive_text(timeout=1.0)).type
            is SignalType.DECLINE
        )
        assert not registry.is_active("s1")


async def test_unknown_and_spoofed_are_rejected_not_forwarded() -> None:
    app, _, _ = make_app()
    async with AsyncExitStack() as stack:
        a = await stack.enter_async_context(connect(app, "alice"))
        b = await stack.enter_async_context(connect(app, "bob"))
        await settle()
        await a.send_text(msg("OFFER", "alice", "nobody"))
        err = json.loads(await a.receive_text(timeout=1.0))
        assert err["errorCode"] == ERR_UNKNOWN_PARTICIPANT and err["sessionId"] == "s1"
        await a.send_text(msg("OFFER", "bob", "bob"))
        assert json.loads(await a.receive_text(timeout=1.0))["errorCode"] == ERR_SPOOFED_SENDER
        with pytest.raises(TimeoutError):
            await b.receive_text(timeout=0.1)


async def test_invalid_frame_closes_1007() -> None:
    app, _, _ = make_app()
    async with connect(app, "alice") as a:
        await a.send_text('{"type": "CHAT"}')
        with pytest.raises(WebSocketClosed) as exc:
            await a.receive(timeout=1.0)
        assert exc.value.code == WS_INVALID_PAYLOAD


@pytest.mark.parametrize("origin", [None, "https://evil.example"])
async def test_bad_origin_closed_before_accept(origin: str | None) -> None:
    app, hub, _ = make_app()
    async with connect(app, "alice", origin) as a:
        with pytest.raises(WebSocketClosed) as exc:
            await a.receive(timeout=1.0)
        assert exc.value.code == WS_POLICY_VIOLATION
        assert not a.accepted
    assert not hub.is_connected("alice")


async def test_duplicate_id_rejected_and_reconnect_after_close() -> None:
    app, hub, registry = make_app()
    async with connect(app, "alice") as first:
        await settle()
        async with connect(app, "alice") as dup:
            with pytest.raises(WebSocketClosed) as exc:
                await dup.receive(timeout=1.0)
            assert exc.value.code == WS_POLICY_VIOLATION
        assert hub.is_connected("alice")
        async with connect(app, "bob") as b:
            await settle()
            await first.send_text(msg("OFFER", "alice", "bob"))
            await b.receive_text(timeout=1.0)
            assert registry.is_active("s1")
    await settle()
    assert not registry.is_active("s1")
    assert not hub.is_connected("alice")
    async with connect(app, "alice") as again:
        await settle()
        assert again.accepted and hub.is_connected("alice")


async def test_invalid_participant_id_rejected() -> None:
    app, hub, _ = make_app()
    async with connect(app, "bad id!") as a:
        with pytest.raises(WebSocketClosed) as exc:
            await a.receive(timeout=1.0)
        assert exc.value.code == WS_POLICY_VIOLATION
    assert not hub.is_connected("bad id!")
