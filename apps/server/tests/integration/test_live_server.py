"""End-to-end tests over real sockets: uvicorn, ``websockets`` and ``aiohttp`` clients, and a
loopback fake provider (Requirements 1.2, 14.7, 15.2, 23.2)."""

from __future__ import annotations

import asyncio
import json
import time
from collections.abc import AsyncIterator, Iterator
from typing import Any

import aiohttp
import pytest
import websockets
from multidict import CIMultiDictProxy
from websockets.asyncio.client import ClientConnection
from websockets.exceptions import ConnectionClosed, InvalidStatus
from werkzeug.wrappers import Request, Response

from rvr_server.routers.restore import HEALTH_PNG
from tests.support.apps import TEST_KEY, TEST_ORIGIN
from tests.support.live_server import LiveServer, start_live_server
from tests.support.provider import ProviderServer

SID = "sess-1"
RESTORED = b"\x89PNG\r\n\x1a\nrestored-bytes"
WAIT = 2.0


def signal(kind: str, sender: str, target: str, payload: str = "x") -> str:
    return json.dumps(
        {
            "type": kind,
            "sessionId": SID,
            "fromParticipant": sender,
            "toParticipant": target,
            "payload": payload,
        }
    )


async def connect(
    live: LiveServer, participant: str, *, skip_token: bool = True
) -> ClientConnection:
    """Open a signaling socket; by default consume the SESSION_TOKEN frame sent on accept."""
    ws = await websockets.connect(live.ws(participant), origin=TEST_ORIGIN)  # type: ignore[arg-type]
    if skip_token:
        assert (await recv_json(ws))["type"] == "SESSION_TOKEN"
    return ws


async def recv_json(ws: ClientConnection) -> dict[str, Any]:
    data = json.loads(await asyncio.wait_for(ws.recv(), WAIT))
    assert isinstance(data, dict)
    return data


async def open_session(live: LiveServer) -> tuple[ClientConnection, ClientConnection]:
    a, b = await connect(live, "alice"), await connect(live, "bob")
    await a.send(signal("OFFER", "alice", "bob"))
    assert (await recv_json(b))["type"] == "OFFER"
    return a, b


# -- signaling ----------------------------------------------------------------------------------


async def test_offer_answer_ice_hangup_within_one_second(live_server: LiveServer) -> None:
    a, b = await connect(live_server, "alice"), await connect(live_server, "bob")
    async with a, b:
        started = time.monotonic()
        await a.send(signal("OFFER", "alice", "bob", "sdp-offer"))
        offer = await recv_json(b)
        assert time.monotonic() - started < 1.0
        assert (offer["type"], offer["fromParticipant"], offer["payload"]) == (
            "OFFER",
            "alice",
            "sdp-offer",
        )
        await b.send(signal("ANSWER", "bob", "alice", "sdp-answer"))
        assert (await recv_json(a))["type"] == "ANSWER"
        await a.send(signal("ICE", "alice", "bob", "{}"))
        assert (await recv_json(b))["type"] == "ICE"
        assert live_server.state.registry.is_active(SID)
        await b.send(signal("HANGUP", "bob", "alice"))
        assert (await recv_json(a))["type"] == "HANGUP"
        assert not live_server.state.registry.is_active(SID)


async def test_spoofed_sender_and_unknown_participant_report_errors(
    live_server: LiveServer,
) -> None:
    a, b = await connect(live_server, "alice"), await connect(live_server, "bob")
    async with a, b:
        await a.send(signal("OFFER", "bob", "bob"))  # claims to be bob
        assert (await recv_json(a))["errorCode"] == 4403
        await a.send(signal("OFFER", "alice", "nobody"))
        assert (await recv_json(a))["errorCode"] == 4404
        assert not live_server.state.registry.is_active(SID)


async def test_invalid_frame_closes_with_1007(live_server: LiveServer) -> None:
    async with await connect(live_server, "alice") as a:
        await a.send('{"type": "OFFER"}')
        with pytest.raises(ConnectionClosed):
            await asyncio.wait_for(a.recv(), WAIT)
        assert a.close_code == 1007


async def test_disallowed_origin_is_refused(live_server: LiveServer) -> None:
    for origin in ("http://evil.test", None):
        with pytest.raises((InvalidStatus, ConnectionClosed)) as caught:
            async with websockets.connect(live_server.ws("eve"), origin=origin) as ws:  # type: ignore[arg-type]
                await asyncio.wait_for(ws.recv(), WAIT)
        if isinstance(caught.value, InvalidStatus):
            assert caught.value.response.status_code == 403
    assert not live_server.state.hub.is_connected("eve")


async def test_duplicate_participant_id_is_rejected(live_server: LiveServer) -> None:
    async with await connect(live_server, "alice"):
        async with await connect(live_server, "alice", skip_token=False) as second:
            with pytest.raises(ConnectionClosed):
                await asyncio.wait_for(second.recv(), WAIT)
            assert (second.close_code, second.close_reason) == (1008, "participant id in use")
        assert live_server.state.hub.is_connected("alice")  # the first connection is untouched


# -- plain HTTP ---------------------------------------------------------------------------------


async def test_ice_config_and_healthz_without_rate_limiting() -> None:
    async with start_live_server(rate_limit_per_min=2) as live, aiohttp.ClientSession() as http:
        for _ in range(6):  # more than the limit: /healthz is never limited
            async with http.get(live.url("/healthz")) as r:
                assert (r.status, await r.json()) == (200, {"status": "ok"})
        async with http.get(live.url("/ice"), params={"participantId": "alice"}) as r:
            assert r.status == 401  # no token
        async with await connect(live, "alice", skip_token=False) as ws:
            token = (await recv_json(ws))["token"]
            headers = {"Authorization": f"Bearer {token}"}
            async with http.get(
                live.url("/ice"), params={"participantId": "alice"}, headers=headers
            ) as r:
                assert (r.status, await r.json()) == (200, {"iceServers": []})
        async with http.get(live.url("/restore/config")) as r:
            body = await r.json()
            assert r.status == 200
            assert body["available"] is True and body["rateLimitPerMin"] == 2
            assert set(body) == {
                "latencyBudgetMs",
                "samplingRateFps",
                "rateLimitPerMin",
                "audioClipSeconds",
                "available",
            }
        async with http.get(live.url("/ice")) as r:  # participantId is required
            assert r.status == 400


# -- restoration through a fake provider --------------------------------------------------------


@pytest.fixture
def provider(provider_server: ProviderServer) -> Iterator[ProviderServer]:
    """The shared provider, emptied before and after, because other modules share it."""
    provider_server.clear()
    yield provider_server
    provider_server.clear()


def provider_succeeds(provider: ProviderServer) -> None:
    out = provider.url_for("/out.png")
    provider.server.expect_request("/v1/predictions", method="POST").respond_with_json(
        {"status": "succeeded", "output": [out]}
    )
    provider.server.expect_request("/out.png").respond_with_data(RESTORED, content_type="image/png")


async def post_frame(
    http: aiohttp.ClientSession,
    live: LiveServer,
    body: Any = HEALTH_PNG,
    *,
    session: str | None = SID,
    seq: int = 0,
    content_type: str = "image/png",
) -> tuple[int, CIMultiDictProxy[str], bytes]:
    headers = {"Content-Type": content_type, "X-Frame-Seq": str(seq)}
    if session is not None:
        headers["X-Session-Id"] = session
    async with http.post(live.url("/restore/frame"), data=body, headers=headers) as r:
        return r.status, r.headers, await r.read()


@pytest.fixture
async def restoring(provider: ProviderServer) -> AsyncIterator[LiveServer]:
    async with start_live_server(
        provider, rate_limit_per_min=3, max_payload_bytes=256, latency_budget_ms=500
    ) as live:
        yield live


def assert_key_absent(live: LiveServer, *responses: tuple[Any, bytes]) -> None:
    for headers, body in responses:
        assert TEST_KEY.encode() not in body
        assert TEST_KEY not in "\n".join(f"{k}: {v}" for k, v in headers.items())
    assert TEST_KEY not in live.logs()


async def test_restore_frame_returns_restored_bytes(
    restoring: LiveServer, provider: ProviderServer
) -> None:
    provider_succeeds(provider)
    a, b = await open_session(restoring)
    async with a, b, aiohttp.ClientSession() as http:
        status, headers, body = await post_frame(http, restoring)
        assert (status, body) == (200, RESTORED)
        assert headers["Content-Type"] == "image/png"
        sent = provider.requests[0]
        assert sent.headers["Authorization"] == f"Bearer {TEST_KEY}"  # the proxy holds the key
        assert_key_absent(restoring, (headers, body))


async def test_rate_limit_returns_429_with_retry_after_and_health_is_unaffected(
    restoring: LiveServer, provider: ProviderServer
) -> None:
    provider_succeeds(provider)
    a, b = await open_session(restoring)
    async with a, b, aiohttp.ClientSession() as http:
        for seq in range(3):
            assert (await post_frame(http, restoring, seq=seq))[0] == 200
        status, headers, body = await post_frame(http, restoring, seq=3)
        assert status == 429
        assert int(headers["Retry-After"]) >= 1
        error = json.loads(body)
        assert error["code"] == "RATE_LIMITED" and error["retryAfterSec"] >= 1
        async with http.get(restoring.url("/healthz")) as r:
            assert r.status == 200
        assert_key_absent(restoring, (headers, body))


async def test_rejects_oversize_and_malformed_requests(
    restoring: LiveServer, provider: ProviderServer
) -> None:
    provider_succeeds(provider)
    a, b = await open_session(restoring)

    async def chunks() -> AsyncIterator[bytes]:
        yield HEALTH_PNG
        yield b"\x00" * 300

    async with a, b, aiohttp.ClientSession() as http:
        big = HEALTH_PNG + b"\x00" * 300
        assert (await post_frame(http, restoring, big))[0] == 413  # Content-Length over the limit
        assert (await post_frame(http, restoring, chunks()))[0] == 413  # streamed, no length
        for bad in (
            {"body": b"not a png"},
            {"content_type": "text/plain"},
            {"session": None},
        ):
            status, headers, body = await post_frame(http, restoring, **bad)
            assert (status, json.loads(body)["code"]) == (400, "MALFORMED_REQUEST")
        assert (await post_frame(http, restoring, session="nope"))[0] == 404
        assert provider.requests == []  # nothing reached the provider
        assert_key_absent(restoring, (headers, body))


async def test_provider_failure_returns_502_with_fixed_message(
    restoring: LiveServer, provider: ProviderServer
) -> None:
    provider.server.expect_request("/v1/predictions", method="POST").respond_with_data(
        f"boom: Bearer {TEST_KEY}", status=400
    )
    a, b = await open_session(restoring)
    async with a, b, aiohttp.ClientSession() as http:
        status, headers, body = await post_frame(http, restoring)
        assert status == 502
        assert json.loads(body) == {
            "code": "PROVIDER_ERROR",
            "message": "The restoration provider failed.",
        }
        assert_key_absent(restoring, (headers, body))


async def test_provider_timeout_returns_504_with_fixed_message(provider: ProviderServer) -> None:
    def slow(_request: Request) -> Response:
        time.sleep(2.0)  # longer than the 500 ms budget plus the 1 s grace
        return Response("{}", content_type="application/json")

    provider.server.expect_request("/v1/predictions", method="POST").respond_with_handler(slow)
    # The provider client's clock runs 5 s behind, so only the proxy's own budget timer fires.
    async with start_live_server(
        provider, latency_budget_ms=500, provider_clock_offset_ms=-5000
    ) as live:
        a, b = await open_session(live)
        async with a, b, aiohttp.ClientSession() as http:
            status, headers, body = await post_frame(http, live)
            assert status == 504
            assert json.loads(body) == {
                "code": "PROVIDER_TIMEOUT",
                "message": "The restoration provider timed out.",
            }
            assert_key_absent(live, (headers, body))
        deadline = time.monotonic() + 3.0  # the slow handler logs its request only when it returns
        while not provider.requests and time.monotonic() < deadline:
            await asyncio.sleep(0.05)
