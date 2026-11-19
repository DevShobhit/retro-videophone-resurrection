"""In-memory registry of active sessions, shared by signaling and the proxy."""

from __future__ import annotations

import threading
from collections.abc import Callable
from dataclasses import dataclass


@dataclass(frozen=True)
class SessionInfo:
    session_id: str
    participants: frozenset[str]


class SessionRegistry:
    """Active sessions and the participants in each. Single process, single worker."""

    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._sessions: dict[str, SessionInfo] = {}
        self._by_participant: dict[str, set[str]] = {}
        self._close_listeners: list[Callable[[SessionInfo], None]] = []

    def add_close_listener(self, listener: Callable[[SessionInfo], None]) -> None:
        """Call ``listener`` with the session after each ``close`` that ended an active session.
        Listeners run outside the lock."""
        self._close_listeners.append(listener)

    def open(self, session_id: str, participants: tuple[str, ...] | frozenset[str]) -> bool:
        """Register a session. Returns False, changing nothing, if it is already active."""
        with self._lock:
            if session_id in self._sessions:
                return False
            members = frozenset(participants)
            self._sessions[session_id] = SessionInfo(session_id, members)
            for participant in members:
                self._by_participant.setdefault(participant, set()).add(session_id)
            return True

    def close(self, session_id: str) -> SessionInfo | None:
        """Remove a session. Returns it, or None if it was not active."""
        with self._lock:
            info = self._sessions.pop(session_id, None)
            if info is None:
                return None
            for participant in info.participants:
                owned = self._by_participant.get(participant)
                if owned is not None:
                    owned.discard(session_id)
                    if not owned:
                        del self._by_participant[participant]
        for listener in self._close_listeners:
            listener(info)
        return info

    def is_active(self, session_id: str) -> bool:
        with self._lock:
            return session_id in self._sessions

    def sessions_for(self, participant_id: str) -> frozenset[str]:
        with self._lock:
            return frozenset(self._by_participant.get(participant_id, ()))

    def active_count(self) -> int:
        with self._lock:
            return len(self._sessions)
