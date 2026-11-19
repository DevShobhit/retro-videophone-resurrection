"""The ``/signal`` WebSocket route. Carries signaling messages only."""

from __future__ import annotations

import asyncio
import contextlib
from collections.abc import Collection
from typing import Annotated

from fastapi import APIRouter, Query, WebSocket, WebSocketDisconnect
from pydantic import ValidationError

from rvr_server.hub import Connection, SignalingHub, origin_allowed
from rvr_server.models.signaling import (
    WS_INVALID_PAYLOAD,
    WS_POLICY_VIOLATION,
    Id,
    SignalError,
    SignalMessage,
)


async def _pump(ws: WebSocket, connection: Connection) -> None:
    """Single writer: send queued frames, and close a connection that overflowed its queue."""
    while True:
        frame = await connection.outbound.get()
        if connection.overflowed:
            await ws.close(code=WS_POLICY_VIOLATION)
            return
        await ws.send_text(frame)


def create_signaling_router(hub: SignalingHub, allowed_origins: Collection[str]) -> APIRouter:
    router = APIRouter()

    @router.websocket("/signal")
    async def signal(
        ws: WebSocket, participant_id: Annotated[Id, Query(alias="participantId")]
    ) -> None:
        if not origin_allowed(ws.headers.get("origin"), allowed_origins):
            await ws.close(code=WS_POLICY_VIOLATION)
            return
        connection = hub.try_register(participant_id)
        if connection is None:
            await ws.close(code=WS_POLICY_VIOLATION)
            return
        writer: asyncio.Task[None] | None = None
        try:
            await ws.accept()
            writer = asyncio.create_task(_pump(ws, connection))
            async for raw in ws.iter_text():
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
            if writer is not None:
                writer.cancel()
                with contextlib.suppress(asyncio.CancelledError, Exception):
                    await writer
            hub.unregister(connection)

    return router
