"""The ``/signal`` WebSocket route. Carries signaling messages only.

Refusals other than the Origin check happen after ``accept`` so a browser can read the close
reason. Close reasons are fixed literals and never contain the Session_Token.
"""

from __future__ import annotations

import asyncio
import contextlib
from collections.abc import Callable, Collection
from typing import TYPE_CHECKING, Annotated

from fastapi import APIRouter, Query, WebSocket, WebSocketDisconnect
from pydantic import ValidationError

from rvr_server.clientip import client_ip_of
from rvr_server.hub import Connection, origin_allowed
from rvr_server.models.signaling import (
    REPLACED_REASON,
    WS_INVALID_PAYLOAD,
    WS_POLICY_VIOLATION,
    Id,
    SignalError,
    SignalMessage,
    TokenMessage,
)
from rvr_server.tokens import TokenSigner

if TYPE_CHECKING:
    from rvr_server.app import AppState

ID_IN_USE_REASON = "participant id in use"
CAP_REASON = "maximum number of users exceeded"
RATE_REASON = "message rate limit exceeded"
REPLACE_CLOSE_TIMEOUT_S = 2.0
MAX_REISSUE_POLL_S = 1.0


async def _pump(ws: WebSocket, connection: Connection) -> None:
    """Single writer: send queued frames, and close a connection that overflowed its queue."""
    while True:
        frame = await connection.outbound.get()
        if connection.overflowed:
            await ws.close(code=WS_POLICY_VIOLATION)
            return
        await ws.send_text(frame)


def _enqueue_token(connection: Connection, signer: TokenSigner, now_s: float) -> float:
    """Issue a token for the connection and queue it. Returns the token lifetime in seconds."""
    payload, encoded = signer.issue_and_encode(connection.participant_id, now_s)
    message = TokenMessage(token=encoded, expires_at=payload.expires_at)
    connection.enqueue(message.model_dump_json(by_alias=True))
    return float(payload.expires_at - int(now_s))


async def _reissue_loop(
    connection: Connection, signer: TokenSigner, state_of: Callable[[], AppState], lifetime_s: float
) -> None:
    """Send a fresh token every half lifetime, timed by ``AppState.clock``.

    Polls the injected clock (``ManualClock.sleep_ms`` never waits, so it cannot drive a loop).
    """
    while True:
        clock = state_of().clock
        due_ms = clock.now_ms() + lifetime_s * 500.0
        poll_s = min(MAX_REISSUE_POLL_S, max(lifetime_s / 20.0, 0.01))
        while clock.now_ms() < due_ms:
            await asyncio.sleep(poll_s)
        lifetime_s = _enqueue_token(connection, signer, clock.now_ms() / 1000.0)


async def _refuse(ws: WebSocket, reason: str) -> None:
    """Accept, then close with 1008 and a fixed reason so the client can read it."""
    with contextlib.suppress(WebSocketDisconnect, RuntimeError):
        await ws.accept()
        await ws.close(code=WS_POLICY_VIOLATION, reason=reason)


def create_signaling_router(
    state_of: Callable[[], AppState], allowed_origins: Collection[str]
) -> APIRouter:
    router = APIRouter()

    @router.websocket("/signal")
    async def signal(
        ws: WebSocket,
        participant_id: Annotated[Id, Query(alias="participantId")],
        token: Annotated[str | None, Query(alias="token")] = None,
    ) -> None:
        # The Origin check is a browser-only control: non-browser clients can send any Origin.
        if not origin_allowed(ws.headers.get("origin"), allowed_origins):
            await ws.close(code=WS_POLICY_VIOLATION)
            return
        state = state_of()
        hub, caps, signer = state.hub, state.connection_caps, state.token_signer
        client_ip = client_ip_of(ws, state.trusted_proxy) or "unknown"
        now_s = state.clock.now_ms() / 1000.0

        # No await between the held check and the swap.
        old: Connection | None = None
        connection: Connection
        if hub.is_connected(participant_id):
            if token is None or signer.verify(token, participant_id, now_s) is None:
                await _refuse(ws, ID_IN_USE_REASON)
                return
            holder = hub.get(participant_id)
            assert holder is not None  # no await since the held check
            same_ip = holder.slot_held and holder.client_ip == client_ip
            if not same_ip and not caps.try_acquire(client_ip):
                await _refuse(ws, CAP_REASON)  # the old connection stays untouched
                return
            swapped = hub.replace(participant_id)
            assert swapped is not None
            connection, old = swapped
            if same_ip:
                old.slot_held = False  # the slot moves to the new connection
            elif old.slot_held:
                caps.release(old.client_ip or "unknown")
                old.slot_held = False
            connection.client_ip, connection.slot_held = client_ip, True
        else:
            registered = hub.try_register(participant_id)
            if registered is None:
                await _refuse(ws, ID_IN_USE_REASON)
                return
            connection = registered
            if not caps.try_acquire(client_ip):
                hub.unregister(connection)
                await _refuse(ws, CAP_REASON)
                return
            connection.client_ip, connection.slot_held = client_ip, True

        bucket = state.message_limiter_factory()
        writer: asyncio.Task[None] | None = None
        reissue: asyncio.Task[None] | None = None
        try:
            await ws.accept()
            connection.close = lambda code, reason: ws.close(code=code, reason=reason)
            lifetime_s = _enqueue_token(connection, signer, state.clock.now_ms() / 1000.0)
            writer = asyncio.create_task(_pump(ws, connection))
            reissue = asyncio.create_task(_reissue_loop(connection, signer, state_of, lifetime_s))
            if old is not None and old.close is not None:
                # The old socket may be dead; the new connection never depends on this close.
                with contextlib.suppress(Exception):
                    await asyncio.wait_for(
                        old.close(WS_POLICY_VIOLATION, REPLACED_REASON),
                        timeout=REPLACE_CLOSE_TIMEOUT_S,
                    )
            async for raw in ws.iter_text():
                if connection.replaced:
                    return
                if not bucket.try_take():
                    await ws.close(code=WS_POLICY_VIOLATION, reason=RATE_REASON)
                    return
                try:
                    msg = SignalMessage.model_validate_json(raw)
                except ValidationError:
                    await ws.close(code=WS_INVALID_PAYLOAD)
                    return
                result = hub.route(msg, sender=participant_id)
                if not result.ok and result.error_code is not None:
                    err = SignalError(
                        error_code=result.error_code,
                        message=result.reason,
                        session_id=msg.session_id,
                    )
                    connection.enqueue(err.model_dump_json(by_alias=True))
        except WebSocketDisconnect:
            pass
        finally:
            for task in (reissue, writer):
                if task is not None:
                    task.cancel()
                    with contextlib.suppress(asyncio.CancelledError, Exception):
                        await task
            hub.unregister(connection)
            if connection.slot_held:
                connection.slot_held = False
                caps.release(client_ip)

    return router
