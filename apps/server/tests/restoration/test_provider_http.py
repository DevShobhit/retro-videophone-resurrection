"""Wire-level unit cases for the provider runnables (Requirements 13.3, 13.4, 13.13, 14.5).

Complements tests/test_adapters.py and tests/test_huggingface.py: it asserts request method, URL
and Authorization shape on every hop, and the error mapping plus token redaction on the hops
those files leave out (poll response, output download, JSON-mode Hugging Face).
"""

from __future__ import annotations

import base64
import json
from collections.abc import AsyncIterator
from typing import Any

import aiohttp
import pytest
from pydantic import SecretStr

from rvr_server.adapters import (
    ProviderError,
    RestorationKind,
    RestorationRequest,
    TransientProviderError,
)
from rvr_server.adapters.huggingface import HuggingFaceEndpointRunnable
from rvr_server.adapters.replicate import ReplicateRunnable
from rvr_server.clock import MonotonicClock
from tests.support.provider import ProviderServer

TOKEN = "tok_secret/value+xyz=="
PNG = b"\x89PNG-fake-bytes"
OUT = b"restored-bytes"
BEARER = f"Bearer {TOKEN}"


@pytest.fixture
async def session() -> AsyncIterator[aiohttp.ClientSession]:
    async with aiohttp.ClientSession() as s:
        yield s


@pytest.fixture
def server(provider_server: ProviderServer) -> ProviderServer:
    provider_server.clear()
    return provider_server


def req(kind: RestorationKind = RestorationKind.FRAME) -> RestorationRequest:
    return RestorationRequest(
        kind=kind,
        payload=PNG,
        content_type="image/png" if kind is RestorationKind.FRAME else "audio/wav",
        deadline_ms=1e18,
    )


def replicate(session: aiohttp.ClientSession, server: ProviderServer) -> ReplicateRunnable:
    return ReplicateRunnable(
        session,
        MonotonicClock(),
        SecretStr(TOKEN),
        "vmodel",
        "amodel",
        base_url=server.url.rstrip("/"),
        allowed_hosts=("127.0.0.1",),
        allowed_schemes=("http",),
        poll_interval_ms=1.0,
    )


def hf(
    session: aiohttp.ClientSession, server: ProviderServer, **kw: Any
) -> HuggingFaceEndpointRunnable:
    return HuggingFaceEndpointRunnable(
        session,
        MonotonicClock(),
        SecretStr(TOKEN),
        server.url_for("/video"),
        server.url_for("/audio"),
        "vmodel",
        "amodel",
        **kw,
    )


async def test_replicate_hops_method_url_and_auth(
    session: aiohttp.ClientSession, server: ProviderServer
) -> None:
    """Create (POST, Prefer: wait), poll (GET) and download (GET) with the right auth shape."""
    server.server.expect_request("/v1/predictions", method="POST").respond_with_json(
        {"status": "starting", "urls": {"get": server.url_for("/poll/1")}}
    )
    server.server.expect_request("/poll/1", method="GET").respond_with_json(
        {"status": "succeeded", "output": [server.url_for("/files/out.png")]}
    )
    server.server.expect_request("/files/out.png", method="GET").respond_with_data(OUT)

    result = await replicate(session, server).ainvoke(req())

    assert result.payload == OUT
    create, poll, download = server.requests
    assert [(r.method, r.path) for r in (create, poll, download)] == [
        ("POST", "/v1/predictions"),
        ("GET", "/poll/1"),
        ("GET", "/files/out.png"),
    ]
    assert create.headers["Authorization"] == BEARER and create.headers["Prefer"] == "wait"
    assert poll.headers["Authorization"] == BEARER
    assert "Authorization" not in download.headers


@pytest.mark.parametrize("status", [429, 500, 502, 504])
async def test_replicate_poll_transient_status(
    session: aiohttp.ClientSession, server: ProviderServer, status: int
) -> None:
    server.server.expect_request("/v1/predictions", method="POST").respond_with_json(
        {"status": "processing", "urls": {"get": server.url_for("/poll")}}
    )
    server.server.expect_request("/poll").respond_with_data(f"echo {TOKEN}", status=status)
    with pytest.raises(TransientProviderError) as info:
        await replicate(session, server).ainvoke(req())
    assert TOKEN not in str(info.value)


@pytest.mark.parametrize("status", [429, 500, 502, 504])
async def test_replicate_download_transient_status(
    session: aiohttp.ClientSession, server: ProviderServer, status: int
) -> None:
    server.server.expect_request("/v1/predictions", method="POST").respond_with_json(
        {"status": "succeeded", "output": [server.url_for("/o")]}
    )
    server.server.expect_request("/o").respond_with_data(f"echo {TOKEN}", status=status)
    with pytest.raises(TransientProviderError) as info:
        await replicate(session, server).ainvoke(req())
    assert TOKEN not in str(info.value)


@pytest.mark.parametrize("status", [400, 401, 403, 404, 503])
async def test_replicate_download_permanent_status(
    session: aiohttp.ClientSession, server: ProviderServer, status: int
) -> None:
    server.server.expect_request("/v1/predictions", method="POST").respond_with_json(
        {"status": "succeeded", "output": [server.url_for("/o")]}
    )
    server.server.expect_request("/o").respond_with_data(f"echo {TOKEN}", status=status)
    with pytest.raises(ProviderError) as info:
        await replicate(session, server).ainvoke(req())
    assert not isinstance(info.value, TransientProviderError)
    assert TOKEN not in str(info.value)


@pytest.mark.parametrize("status", [400, 401, 404, 503])
async def test_replicate_create_permanent_status_hides_token(
    session: aiohttp.ClientSession, server: ProviderServer, status: int
) -> None:
    server.server.expect_request("/v1/predictions", method="POST").respond_with_data(
        f"echo {TOKEN}", status=status
    )
    with pytest.raises(ProviderError) as info:
        await replicate(session, server).ainvoke(req())
    assert not isinstance(info.value, TransientProviderError)
    assert TOKEN not in str(info.value)


async def test_replicate_output_outside_allowlist_hides_token_and_fetches_nothing(
    session: aiohttp.ClientSession, server: ProviderServer
) -> None:
    server.server.expect_request("/v1/predictions", method="POST").respond_with_json(
        {"status": "succeeded", "output": [f"https://evil.example/{TOKEN}"]}
    )
    with pytest.raises(ProviderError) as info:
        await replicate(session, server).ainvoke(req())
    assert TOKEN not in str(info.value)
    assert [r.path for r in server.requests] == ["/v1/predictions"]


async def test_hf_json_mode_method_url_and_auth(
    session: aiohttp.ClientSession, server: ProviderServer
) -> None:
    server.server.expect_request("/video", method="POST").respond_with_data(OUT)
    result = await hf(session, server, payload_mode="json", video_params={"s": 1}).ainvoke(req())
    assert result.payload == OUT
    (sent,) = server.requests
    assert (sent.method, sent.path) == ("POST", "/video")
    assert sent.headers["Authorization"] == BEARER
    assert sent.headers["Content-Type"].startswith("application/json")
    assert json.loads(sent.get_data()) == {
        "inputs": base64.b64encode(PNG).decode(),
        "parameters": {"s": 1},
    }


async def test_hf_audio_routes_to_audio_endpoint_in_bytes_mode(
    session: aiohttp.ClientSession, server: ProviderServer
) -> None:
    server.server.expect_request("/audio", method="POST").respond_with_data(OUT)
    await hf(session, server).ainvoke(req(RestorationKind.AUDIO))
    (sent,) = server.requests
    assert sent.path == "/audio" and sent.headers["Content-Type"] == "audio/wav"
    assert sent.headers["Authorization"] == BEARER


@pytest.mark.parametrize("mode", ["bytes", "json"])
@pytest.mark.parametrize(
    ("status", "transient"),
    [(429, True), (500, True), (503, False), (400, False), (401, False), (404, False)],
)
async def test_hf_error_mapping_in_both_modes(
    session: aiohttp.ClientSession,
    server: ProviderServer,
    mode: str,
    status: int,
    transient: bool,
) -> None:
    server.server.expect_request("/video", method="POST").respond_with_data(
        f"Model is loading {TOKEN} {server.url_for('/video')}", status=status
    )
    runnable = hf(session, server, payload_mode=mode)
    with pytest.raises(ProviderError) as info:
        await runnable.ainvoke(req())
    assert isinstance(info.value, TransientProviderError) is transient
    assert TOKEN not in str(info.value)
    assert server.url_for("/video") not in str(info.value)
