"""Signaling hub: connected participants, routing by identifier, and the origin check.

The hub carries only validated ``SignalMessage`` models. It has no code path for media, chat or
whiteboard payloads.
"""

from __future__ import annotations

import asyncio
from collections.abc import Awaitable, Callable, Collection
from dataclasses import dataclass

from rvr_server.models.signaling import (
    ERR_SPOOFED_SENDER,
    ERR_UNKNOWN_PARTICIPANT,
    SignalMessage,
    SignalType,
)
from rvr_server.registry import SessionRegistry

OUTBOUND_QUEUE_SIZE = 256


@dataclass(frozen=True)
class SignalResult:
    ok: bool
    error_code: int | None = None
    reason: str = ""


DELIVERED = SignalResult(ok=True)


def origin_allowed(origin: str | None, allowed_origins: Collection[str]) -> bool:
    """True only for a present ``Origin`` header that is listed in the configuration."""
    return origin is not None and origin in allowed_origins


class Connection:
    """One connected participant with a bounded queue of serialized outbound frames."""

    def __init__(self, participant_id: str, max_queue: int = OUTBOUND_QUEUE_SIZE) -> None:
        self.participant_id = participant_id
        self.outbound: asyncio.Queue[str] = asyncio.Queue(maxsize=max_queue)
        self.overflowed = False
        self.client_ip: str | None = None  # set by the route when it acquires a cap slot
        self.slot_held = False  # True while this connection owns one ConnectionCaps slot
        self.replaced = False  # set by SignalingHub.replace
        self.close: Callable[[int, str], Awaitable[None]] | None = None  # optional, set by route

    def enqueue(self, frame: str) -> bool:
        """Queue a frame without waiting. A full queue marks the connection as overflowed."""
        try:
            self.outbound.put_nowait(frame)
        except asyncio.QueueFull:
            self.overflowed = True
            return False
        return True


class SignalingHub:
    def __init__(self, registry: SessionRegistry, max_queue: int = OUTBOUND_QUEUE_SIZE) -> None:
        self._registry = registry
        self._max_queue = max_queue
        self._connections: dict[str, Connection] = {}

    def try_register(self, participant_id: str) -> Connection | None:
        """Register a participant, or return None if the id is already connected."""
        if participant_id in self._connections:
            return None
        connection = Connection(participant_id, self._max_queue)
        self._connections[participant_id] = connection
        return connection

    def get(self, participant_id: str) -> Connection | None:
        return self._connections.get(participant_id)

    def replace(self, participant_id: str) -> tuple[Connection, Connection] | None:
        """Atomically swap in a new connection for a held id: returns (new, old), or None.

        Synchronous (no await), so no other coroutine observes an intermediate state. The hub
        never closes the old socket; the route does.
        """
        old = self._connections.get(participant_id)
        if old is None:
            return None
        new = Connection(participant_id, self._max_queue)
        old.replaced = True
        self._connections[participant_id] = new
        for session_id in self._registry.sessions_for(participant_id):
            self._registry.close(session_id)
        return new, old

    def unregister(self, connection: Connection) -> None:
        """Remove a connection and close the sessions of its participant in the registry."""
        participant_id = connection.participant_id
        if self._connections.get(participant_id) is not connection:
            return
        del self._connections[participant_id]
        for session_id in self._registry.sessions_for(participant_id):
            self._registry.close(session_id)

    def is_connected(self, participant_id: str) -> bool:
        return participant_id in self._connections

    def route(self, msg: SignalMessage, sender: str) -> SignalResult:
        """Forward ``msg`` to its addressee. Performs no I/O beyond the enqueue."""
        if msg.from_participant != sender:
            return SignalResult(False, ERR_SPOOFED_SENDER, "fromParticipant does not match sender")
        target = self._connections.get(msg.to_participant)
        if target is None:
            return SignalResult(False, ERR_UNKNOWN_PARTICIPANT, "unknown participant")
        if msg.type is SignalType.OFFER:
            self._registry.open(msg.session_id, (msg.from_participant, msg.to_participant))
        elif msg.type in (SignalType.HANGUP, SignalType.DECLINE):
            self._registry.close(msg.session_id)
        if not target.enqueue(msg.model_dump_json(by_alias=True, exclude_none=True)):
            return SignalResult(
                False, ERR_UNKNOWN_PARTICIPANT, "recipient is not accepting messages"
            )
        return DELIVERED
