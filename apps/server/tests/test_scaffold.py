"""Install-time checks for the project scaffold (task 1.7)."""

from __future__ import annotations

import asyncio
import socket
from typing import Any

import aiohttp
import pytest
import uvicorn
from hypothesis import given
from hypothesis import strategies as st

from tests.support.asgi import http_request, websocket_connect
from tests.support.provider import ProviderServer


async def echo_app(scope: dict[str, Any], receive: Any, send: Any) -> None:
    if scope["type"] == "http":
        await receive()
        await send({"type": "http.response.start", "status": 200, "headers": [(b"x-a", b"1")]})
        await send({"type": "http.response.body", "body": scope["path"].encode()})
    else:
        await receive()
        await send({"type": "websocket.accept"})
        msg = await receive()
        await send({"type": "websocket.send", "text": msg["text"]})
        await receive()


async def test_asgi_driver_http() -> None:
    resp = await http_request(echo_app, "GET", "/x")
    assert (resp.status, resp.body, resp.header("X-A")) == (200, b"/x", "1")


async def test_asgi_driver_websocket() -> None:
    async with websocket_connect(echo_app, "/ws") as ws:
        await ws.send_text("hi")
        assert await ws.receive_text() == "hi"


@pytest.mark.property
@given(st.integers(), st.integers())
def test_hypothesis_given_sync_with_asyncio_run(a: int, b: int) -> None:
    async def add() -> int:
        await asyncio.sleep(0)
        return a + b

    assert asyncio.run(add()) == a + b


@pytest.mark.parametrize("ws_impl", ["websockets", "websockets-sansio"])
async def test_uvicorn_websockets_and_aiohttp(ws_impl: str) -> None:
    import websockets

    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        port = s.getsockname()[1]
    config = uvicorn.Config(echo_app, host="127.0.0.1", port=port, ws=ws_impl, log_level="warning")
    server = uvicorn.Server(config)
    task = asyncio.create_task(server.serve())
    try:
        while not server.started:
            await asyncio.sleep(0.01)
        async with (
            aiohttp.ClientSession() as session,
            session.get(f"http://127.0.0.1:{port}/p") as r,
        ):
            assert await r.text() == "/p"
        async with websockets.connect(f"ws://127.0.0.1:{port}/ws") as ws:
            await ws.send("hello")
            assert await ws.recv() == "hello"
    finally:
        server.should_exit = True
        await task


async def test_provider_server_records_and_clears(provider_server: ProviderServer) -> None:
    provider_server.clear()
    provider_server.server.expect_request("/ping").respond_with_data("pong")
    async with (
        aiohttp.ClientSession() as session,
        session.get(provider_server.url_for("/ping")) as r,
    ):
        assert await r.text() == "pong"
    assert [req.path for req in provider_server.requests] == ["/ping"]
    provider_server.clear()
    assert provider_server.requests == []


def test_external_network_is_blocked(no_external_network: list[Any]) -> None:
    s = socket.socket()
    try:
        with pytest.raises(AssertionError, match="non-loopback"):
            s.connect(("93.184.216.34", 80))
    finally:
        s.close()
    no_external_network.clear()  # the blocked attempt was expected
