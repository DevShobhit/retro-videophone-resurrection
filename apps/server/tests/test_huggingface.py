"""HuggingFaceEndpointRunnable (Requirements 13.3, 13.4, 13.5, 13.13, 14.5)."""

from __future__ import annotations

import base64
import json
import time
from collections.abc import AsyncIterator
from typing import Any

import aiohttp
import pytest
from pydantic import SecretStr
from werkzeug.wrappers import Request, Response

from rvr_server.adapters import (
    ProviderError,
    RestorationKind,
    RestorationRequest,
    TransientProviderError,
)
from rvr_server.adapters.huggingface import HuggingFaceEndpointRunnable
from rvr_server.clock import ManualClock, MonotonicClock
from tests.support.provider import ProviderServer

TOKEN = "hf_secret/token+value=="
PNG = b"\x89PNG-fake-bytes"
OUT = b"restored-bytes"


@pytest.fixture
async def session() -> AsyncIterator[aiohttp.ClientSession]:
    async with aiohttp.ClientSession() as s:
        yield s


@pytest.fixture
def server(provider_server: ProviderServer) -> ProviderServer:
    provider_server.clear()
    return provider_server


def make(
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


def request(
    kind: RestorationKind = RestorationKind.FRAME, deadline_ms: float = 1e18
) -> RestorationRequest:
    return RestorationRequest(
        kind=kind,
        payload=PNG,
        content_type="image/png" if kind is RestorationKind.FRAME else "audio/wav",
        deadline_ms=deadline_ms,
    )


async def test_bytes_mode_default(session: aiohttp.ClientSession, server: ProviderServer) -> None:
    server.server.expect_request("/video", method="POST").respond_with_data(OUT)
    result = await make(session, server).ainvoke(request())
    assert result.payload == OUT
    assert (result.provider_id, result.model_id, result.kind) == ("huggingface", "vmodel", "frame")
    (sent,) = server.requests
    assert sent.get_data() == PNG
    assert sent.headers["Content-Type"] == "image/png"
    assert sent.headers["Authorization"] == f"Bearer {TOKEN}"


async def test_json_mode_audio(session: aiohttp.ClientSession, server: ProviderServer) -> None:
    server.server.expect_request("/audio", method="POST").respond_with_data(OUT)
    runnable = make(session, server, payload_mode="json", audio_params={"strength": 3})
    result = await runnable.ainvoke(request(RestorationKind.AUDIO))
    assert result.payload == OUT and result.model_id == "amodel"
    body = json.loads(server.requests[0].get_data())
    assert body == {"inputs": base64.b64encode(PNG).decode(), "parameters": {"strength": 3}}


async def test_repr_hides_secret_and_payload(
    session: aiohttp.ClientSession, server: ProviderServer
) -> None:
    assert TOKEN not in repr(make(session, server)._token)
    assert "PNG" not in repr(request())


@pytest.mark.parametrize("status", [429, 500, 502, 504])
async def test_transient_statuses(
    session: aiohttp.ClientSession, server: ProviderServer, status: int
) -> None:
    server.server.expect_request("/video", method="POST").respond_with_data(
        f"oops {TOKEN}", status=status
    )
    with pytest.raises(TransientProviderError) as info:
        await make(session, server).ainvoke(request())
    assert TOKEN not in str(info.value)


@pytest.mark.parametrize("status", [400, 401, 404, 503])
async def test_other_statuses_are_permanent(
    session: aiohttp.ClientSession, server: ProviderServer, status: int
) -> None:
    server.server.expect_request("/video", method="POST").respond_with_data(
        f"Model is loading {TOKEN}", status=status
    )
    with pytest.raises(ProviderError) as info:
        await make(session, server).ainvoke(request())
    assert not isinstance(info.value, TransientProviderError)
    assert TOKEN not in str(info.value)


async def test_connection_error_is_transient(session: aiohttp.ClientSession) -> None:
    runnable = HuggingFaceEndpointRunnable(
        session, MonotonicClock(), SecretStr(TOKEN), "http://127.0.0.1:1", "http://127.0.0.1:1",
        "v", "a",
    )  # fmt: skip
    with pytest.raises(TransientProviderError) as info:
        await runnable.ainvoke(request())
    assert info.value.__cause__ is None and info.value.__suppress_context__


async def test_timeout_is_transient(
    session: aiohttp.ClientSession, server: ProviderServer, monkeypatch: pytest.MonkeyPatch
) -> None:
    def slow(_: Request) -> Response:
        time.sleep(0.5)
        return Response("x")

    server.server.expect_request("/video", method="POST").respond_with_handler(slow)
    monkeypatch.setattr("rvr_server.adapters.huggingface.PROVIDER_GRACE_MS", 50.0)
    runnable = make(session, server)
    runnable._clock = ManualClock(0)
    with pytest.raises(TransientProviderError):
        await runnable.ainvoke(request(deadline_ms=0))


async def test_redirect_not_followed_with_token(
    session: aiohttp.ClientSession, server: ProviderServer
) -> None:
    server.server.expect_request("/video", method="POST").respond_with_data(
        "", status=302, headers={"Location": server.url_for("/elsewhere")}
    )
    with pytest.raises(ProviderError):
        await make(session, server).ainvoke(request())
    assert {r.path for r in server.requests} == {"/video"}
