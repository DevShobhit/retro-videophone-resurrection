"""Property 4: Signaling routing by identifier (requirements 2.2, 2.4), at hub level."""

from __future__ import annotations

import json
from dataclasses import dataclass, field
from typing import Any

import pytest
from hypothesis import given
from hypothesis import strategies as st

from rvr_server.hub import Connection, SignalingHub
from rvr_server.models.signaling import (
    ERR_SPOOFED_SENDER,
    ERR_UNKNOWN_PARTICIPANT,
    SignalMessage,
    SignalType,
)
from rvr_server.registry import SessionRegistry

# Small pools force collisions: duplicate ids, reused sessions, stale connections.
PIDS = ["a", "b", "c", "d"]
SESSIONS = ["s1", "s2", "s3"]

pid_st = st.sampled_from(PIDS)

op_st = st.one_of(
    st.tuples(st.just("connect"), pid_st),
    st.tuples(st.just("disconnect"), st.integers(min_value=0, max_value=40)),
    st.tuples(
        st.just("send"),
        pid_st,  # authenticated sender
        pid_st,  # fromParticipant
        pid_st,  # toParticipant
        st.sampled_from(SESSIONS),
        st.sampled_from(list(SignalType)),
    ),
)


@dataclass
class Model:
    current: dict[str, Connection] = field(default_factory=dict)
    sessions: dict[str, frozenset[str]] = field(default_factory=dict)
    expected: dict[int, list[dict[str, Any]]] = field(default_factory=dict)


def _drain(conn: Connection) -> list[dict[str, Any]]:
    frames: list[dict[str, Any]] = []
    while not conn.outbound.empty():
        frames.append(json.loads(conn.outbound.get_nowait()))
    return frames


@pytest.mark.property(4)
@given(ops=st.lists(op_st, max_size=60))
def test_property_4_signaling_routing_by_identifier(ops: list[tuple[Any, ...]]) -> None:
    """Feature: retro-videophone-resurrection, Property 4: Signaling routing by identifier.

    **Validates: Requirements 2.2, 2.4**
    """
    registry = SessionRegistry()
    hub = SignalingHub(registry)
    model = Model()
    everyone: list[Connection] = []  # every connection ever issued, live or stale
    delivered: dict[int, list[dict[str, Any]]] = {}  # id(conn) -> frames the model expects

    for op in ops:
        if op[0] == "connect":
            pid = op[1]
            conn = hub.try_register(pid)
            if pid in model.current:
                assert conn is None
            else:
                assert conn is not None
                assert conn.participant_id == pid
                model.current[pid] = conn
                everyone.append(conn)
                delivered[id(conn)] = []
        elif op[0] == "disconnect":
            if not everyone:
                continue
            old: Connection = everyone[op[1] % len(everyone)]
            hub.unregister(old)
            if model.current.get(old.participant_id) is old:
                del model.current[old.participant_id]
                for sid in [s for s, m in model.sessions.items() if old.participant_id in m]:
                    del model.sessions[sid]
            # A stale connection leaves the newer registration untouched.
            for pid, live in model.current.items():
                assert hub.is_connected(pid) and live.participant_id == pid
        else:
            _, sender, frm, to, sid, kind = op
            msg = SignalMessage(
                type=kind,
                session_id=sid,
                from_participant=frm,
                to_participant=to,
                payload="x",
            )
            before = {id(c): c.outbound.qsize() for c in everyone}
            result = hub.route(msg, sender)
            after = {id(c): c.outbound.qsize() for c in everyone}
            if frm != sender:
                assert not result.ok and result.error_code == ERR_SPOOFED_SENDER
                assert before == after
            elif to not in model.current:
                assert not result.ok and result.error_code == ERR_UNKNOWN_PARTICIPANT
                assert before == after
            else:
                assert result.ok and result.error_code is None
                target = model.current[to]
                for c in everyone:
                    grew = after[id(c)] - before[id(c)]
                    assert grew == (1 if c is target else 0)
                delivered[id(target)].append(json.loads(msg.model_dump_json(by_alias=True)))
                if kind is SignalType.OFFER:
                    model.sessions.setdefault(sid, frozenset({frm, to}))
                elif kind in (SignalType.HANGUP, SignalType.DECLINE):
                    model.sessions.pop(sid, None)
            # Rejected messages never touch the registry.
            assert {s for s in SESSIONS if registry.is_active(s)} == set(model.sessions)

    assert registry.active_count() == len(model.sessions)
    for sid, members in model.sessions.items():
        for pid in members:
            assert sid in registry.sessions_for(pid)
    for pid in PIDS:
        expected = {s for s, m in model.sessions.items() if pid in m}
        assert registry.sessions_for(pid) == expected
    for conn in everyone:
        got = _drain(conn)
        want = [{k: v for k, v in frame.items() if v is not None} for frame in delivered[id(conn)]]
        assert got == want
