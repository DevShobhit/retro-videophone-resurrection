"""Hardened ``/signal`` route: Session_Token delivery, takeover, caps and message rate limit."""

from __future__ import annotations

import asyncio
import json
from typing import Any, cast

import pytest
from fastapi import FastAPI

from rvr_server.app import AppState
from rvr_server.clock import ManualClock
from rvr_server.models.signaling import REPLACED_REASON, WS_POLICY_VIOLATION
from tests.support.apps import make_app
from tests.support.asgi import WebSocketClosed, WebSocketSession
from tests.support.live_server import _capture_logs
from tests.test_signaling import close_of, connect, msg, settle

IP_A = ("10.0.0.1", 40001)
IP_B = ("10.0.0.2", 40002)


def state_of(app: FastAPI) -> AppState:
    return cast(AppState, app.state.rvr)


def build(**overrides: Any) -> tuple[FastAPI, AppState, ManualClock]:
    clock = ManualClock(1_000_000.0)
    app = make_app(clock=clock, **overrides)
    return app, state_of(app), clock


async def next_token(ws: WebSocketSession, timeout: float = 1.0) -> dict[str, Any]:
    frame = json.loads(await ws.receive_text(timeout=timeout))
    assert frame["type"] == "SESSION_TOKEN"
    return cast(dict[str, Any], frame)


async def test_token_message_is_first_frame_and_verifies() -> None:
    app, state, clock = build()
    async with connect(app, "alice", skip_token=False) as ws:
        frame = await next_token(ws)
        now_s = clock.now_ms() / 1000.0
        assert set(frame) == {"type", "token", "expiresAt"}
        assert frame["expiresAt"] == int(now_s) + state.settings.token_lifetime_seconds
        payload = state.token_signer.verify(frame["token"], "alice", now_s)
        assert payload is not None and payload.expires_at == frame["expiresAt"]
        assert state.token_signer.verify(frame["token"], "bob", now_s) is None


async def test_token_is_reissued_before_expiry_and_loop_stops_on_close() -> None:
    app, state, clock = build(token_lifetime_seconds=2)
    async with connect(app, "alice", skip_token=False) as ws:
        first = await next_token(ws)
        with pytest.raises(TimeoutError):  # nothing before half the lifetime
            await ws.receive_text(timeout=0.15)
        clock.advance(1000)  # half of 2 s
        second = await next_token(ws, timeout=2.0)
        assert second["token"] != first["token"] and second["expiresAt"] > first["expiresAt"]
        assert clock.now_ms() / 1000.0 < first["expiresAt"]  # delivered before the old one expired
        assert state.token_signer.verify(second["token"], "alice", clock.now_ms() / 1000.0)
    await settle()
    tasks = [t for t in asyncio.all_tasks() if "_reissue_loop" in repr(t.get_coro())]
    assert not tasks


async def test_takeover_with_valid_token_same_ip_keeps_counters() -> None:
    app, state, _ = build()
    caps = state.connection_caps
    async with connect(app, "alice", skip_token=False, client=IP_A) as old:
        token = (await next_token(old))["token"]
        async with connect(app, "alice", query=f"&token={token}", client=IP_A) as new:
            assert await close_of(old) == (WS_POLICY_VIOLATION, REPLACED_REASON)
            assert state.hub.get("alice") is not None and caps.total == 1
            assert caps.count("10.0.0.1") == 1
            async with connect(app, "bob") as bob:
                await settle()
                await bob.send_text(msg("OFFER", "bob", "alice"))
                assert json.loads(await new.receive_text(timeout=1.0))["type"] == "OFFER"
        await settle()
    await settle()
    assert caps.total == 0 and not state.hub.is_connected("alice")


async def test_takeover_from_other_ip_moves_one_slot() -> None:
    app, state, _ = build()
    caps = state.connection_caps
    async with connect(app, "alice", skip_token=False, client=IP_A) as old:
        token = (await next_token(old))["token"]
        async with connect(app, "alice", query=f"&token={token}", client=IP_B):
            assert await close_of(old) == (WS_POLICY_VIOLATION, REPLACED_REASON)
            await settle()
            assert (caps.count("10.0.0.1"), caps.count("10.0.0.2"), caps.total) == (0, 1, 1)


async def test_takeover_refused_at_full_cap_leaves_old_connection_untouched() -> None:
    app, state, _ = build(connection_cap_per_ip=1)
    caps = state.connection_caps
    async with connect(app, "alice", skip_token=False, client=IP_A) as old:
        token = (await next_token(old))["token"]
        async with connect(app, "bob", client=IP_B):
            held = state.hub.get("alice")
            async with connect(
                app, "alice", query=f"&token={token}", client=IP_B, skip_token=False
            ) as refused:
                assert await close_of(refused) == (
                    WS_POLICY_VIOLATION,
                    "maximum number of users exceeded",
                )
            await settle()
            assert state.hub.get("alice") is held and not held.replaced  # type: ignore[union-attr]
            assert (caps.count("10.0.0.1"), caps.count("10.0.0.2")) == (1, 1)
            with pytest.raises(TimeoutError):
                await old.receive(timeout=0.1)


async def test_held_id_without_valid_bound_token_is_refused() -> None:
    app, state, clock = build()
    async with connect(app, "alice", skip_token=False) as holder:
        good = (await next_token(holder))["token"]
        other = state.token_signer.issue_and_encode("bob", clock.now_ms() / 1000.0)[1]
        for query in ("", "&token=garbage", f"&token={other}"):
            async with connect(app, "alice", query=query, skip_token=False) as dup:
                assert await close_of(dup) == (WS_POLICY_VIOLATION, "participant id in use")
        clock.advance(301_000)  # the token is now expired
        async with connect(app, "alice", query=f"&token={good}", skip_token=False) as dup:
            assert await close_of(dup) == (WS_POLICY_VIOLATION, "participant id in use")
        assert state.connection_caps.total == 1  # refusals took no slot
        assert not state.hub.get("alice").replaced  # type: ignore[union-attr]


async def test_cap_refusal_and_release() -> None:
    app, state, _ = build(connection_cap_per_ip=1)
    caps = state.connection_caps
    async with connect(app, "alice", client=IP_A):
        async with connect(app, "bob", client=IP_A, skip_token=False) as refused:
            assert await close_of(refused) == (
                WS_POLICY_VIOLATION,
                "maximum number of users exceeded",
            )
        assert not state.hub.is_connected("bob") and caps.total == 1
        async with connect(app, "carol", client=IP_B):  # another IP is unaffected
            assert caps.total == 2
    await settle()
    assert caps.total == 0
    async with connect(app, "bob", client=IP_A):  # the slot was released
        assert caps.count("10.0.0.1") == 1


async def test_global_cap_refusal() -> None:
    app, _, _ = build(connection_cap_global=1)
    async with connect(app, "alice", client=IP_A):
        async with connect(app, "bob", client=IP_B, skip_token=False) as refused:
            assert (await close_of(refused))[1] == "maximum number of users exceeded"


async def test_message_rate_limit_closes_on_first_breach_without_routing() -> None:
    app, _, _ = build(message_rate_limit_burst=2, message_rate_limit_per_s=1)
    async with connect(app, "alice") as alice, connect(app, "bob") as bob:
        await settle()
        for n in range(3):
            await alice.send_text(msg("OFFER", "alice", "bob", session=f"s{n}"))
        assert await close_of_after_frames(alice) == (
            WS_POLICY_VIOLATION,
            "message rate limit exceeded",
        )
        received = [json.loads(await bob.receive_text(timeout=1.0))["sessionId"] for _ in range(2)]
        assert received == ["s0", "s1"]
        with pytest.raises(TimeoutError):
            await bob.receive_text(timeout=0.1)


async def close_of_after_frames(ws: WebSocketSession) -> tuple[int, str]:
    while True:
        try:
            await ws.receive(timeout=1.0)
        except WebSocketClosed as exc:
            return exc.code, exc.reason


async def test_token_never_appears_in_close_reasons_or_logs() -> None:
    app, state, clock = build(connection_cap_per_ip=1, message_rate_limit_burst=1)
    async with _capture_logs() as logs:
        async with connect(app, "alice", skip_token=False, client=IP_A) as holder:
            token = (await next_token(holder))["token"]
            reasons = []
            async with connect(
                app, "alice", query=f"&token={token}x", skip_token=False, client=IP_A
            ) as bad:
                reasons.append((await close_of(bad))[1])
            async with connect(
                app, "bob", query=f"&token={token}", skip_token=False, client=IP_A
            ) as capped:
                reasons.append((await close_of(capped))[1])
            await holder.send_text(msg("OFFER", "alice", "nobody"))
            await holder.send_text(msg("OFFER", "alice", "nobody"))
            reasons.append((await close_of_after_frames(holder))[1])
        await settle()
        assert reasons and all(token not in r and token[:10] not in r for r in reasons)
        assert token not in logs() and token.split(".")[0] not in logs()
    assert state.token_signer.verify(token, "alice", clock.now_ms() / 1000.0 - 1000) is not None
