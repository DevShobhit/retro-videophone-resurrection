"""Restoration_Adapter contract and ReplicateRunnable (Requirements 13.3, 13.13, 14.3, 14.5)."""

from __future__ import annotations

import base64
import json
import time
from collections.abc import AsyncIterator
from typing import Any

import aiohttp
import pytest
from pydantic import SecretStr, ValidationError
from werkzeug.wrappers import Request, Response

from rvr_server.adapters import (
    BudgetExhausted,
    ProviderError,
    RestorationKind,
    RestorationRequest,
    RestorationResult,
    TransientProviderError,
)
from rvr_server.adapters.replicate import ReplicateRunnable
from rvr_server.clock import ManualClock, MonotonicClock
from tests.support.provider import ProviderServer

TOKEN = "r8_secret/token+value=="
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


def make(session: aiohttp.ClientSession, server: ProviderServer, **kw: Any) -> ReplicateRunnable:
    kwargs: dict[str, Any] = {
        "base_url": server.url.rstrip("/"),
        "allowed_hosts": ("127.0.0.1",),
        "allowed_schemes": ("http",),
        "video_params": {"scale": 2},
        "poll_interval_ms": 1.0,
    }
    kwargs.update(kw)
    return ReplicateRunnable(
        session,
        MonotonicClock(),
        SecretStr(TOKEN),
        "vmodel",
        "amodel",
        **kwargs,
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


def test_models_are_frozen_and_hide_payload() -> None:
    req = request()
    assert "PNG" not in repr(req) and str(PNG) not in repr(req)
    with pytest.raises(ValidationError):
        req.deadline_ms = 1.0
    res = RestorationResult(
        kind=req.kind, payload=OUT, content_type="image/png", provider_id="p", model_id="m"
    )
    assert "restored" not in repr(res)


async def test_sync_invoke_unsupported(
    session: aiohttp.ClientSession, server: ProviderServer
) -> None:
    with pytest.raises(NotImplementedError):
        make(session, server).invoke(request())


async def test_sync_prediction_and_download(
    session: aiohttp.ClientSession, server: ProviderServer
) -> None:
    out_url = server.url_for("/files/out.png")
    server.server.expect_request("/v1/predictions", method="POST").respond_with_json(
        {"status": "succeeded", "output": [out_url]}
    )
    server.server.expect_request("/files/out.png").respond_with_data(OUT)
    result = await make(session, server).ainvoke(request())
    assert result.payload == OUT
    assert (result.provider_id, result.model_id, result.kind) == ("replicate", "vmodel", "frame")
    create, download = server.requests
    assert create.headers["Authorization"] == f"Bearer {TOKEN}"
    assert create.headers["Prefer"] == "wait"
    body = json.loads(create.get_data())
    assert body["version"] == "vmodel"
    assert body["input"]["scale"] == 2
    assert body["input"]["image"] == "data:image/png;base64," + base64.b64encode(PNG).decode()
    assert "Authorization" not in download.headers


async def test_audio_uses_audio_model(
    session: aiohttp.ClientSession, server: ProviderServer
) -> None:
    server.server.expect_request("/v1/predictions", method="POST").respond_with_json(
        {"status": "succeeded", "output": server.url_for("/o")}
    )
    server.server.expect_request("/o").respond_with_data(OUT)
    result = await make(session, server).ainvoke(request(RestorationKind.AUDIO))
    assert result.model_id == "amodel"
    assert "audio" in json.loads(server.requests[0].get_data())["input"]


async def test_polls_until_done(session: aiohttp.ClientSession, server: ProviderServer) -> None:
    poll_url = server.url_for("/poll")
    replies = [
        {"status": "processing", "urls": {"get": poll_url}},
        {"status": "succeeded", "output": server.url_for("/o")},
    ]

    def poll(_: Request) -> Response:
        return Response(json.dumps(replies.pop(0)), content_type="application/json")

    server.server.expect_request("/v1/predictions", method="POST").respond_with_json(
        {"status": "starting", "urls": {"get": poll_url}}
    )
    server.server.expect_request("/poll").respond_with_handler(poll)
    server.server.expect_request("/o").respond_with_data(OUT)
    result = await make(session, server).ainvoke(request())
    assert result.payload == OUT
    polls = [r for r in server.requests if r.path == "/poll"]
    assert len(polls) == 2
    assert all(p.headers["Authorization"] == f"Bearer {TOKEN}" for p in polls)


async def test_poll_stops_at_deadline(
    session: aiohttp.ClientSession, server: ProviderServer
) -> None:
    server.server.expect_request("/v1/predictions", method="POST").respond_with_json(
        {"status": "processing", "urls": {"get": server.url_for("/poll")}}
    )
    server.server.expect_request("/poll").respond_with_json(
        {"status": "processing", "urls": {"get": server.url_for("/poll")}}
    )
    clock = ManualClock(0)
    runnable = make(session, server)
    runnable._clock = clock
    with pytest.raises(TransientProviderError):
        await runnable.ainvoke(request(deadline_ms=2500))
    assert clock.now_ms() >= 2500


async def test_failed_prediction_redacts_error(
    session: aiohttp.ClientSession, server: ProviderServer
) -> None:
    server.server.expect_request("/v1/predictions", method="POST").respond_with_json(
        {
            "status": "failed",
            "error": f"bad key {TOKEN} and {base64.b64encode(TOKEN.encode()).decode()}",
        }
    )
    with pytest.raises(ProviderError) as info:
        await make(session, server).ainvoke(request())
    assert TOKEN not in str(info.value)
    assert not isinstance(info.value, TransientProviderError)


@pytest.mark.parametrize("status", [429, 500, 502, 504])
async def test_transient_statuses(
    session: aiohttp.ClientSession, server: ProviderServer, status: int
) -> None:
    server.server.expect_request("/v1/predictions", method="POST").respond_with_data(
        f"oops {TOKEN}", status=status
    )
    with pytest.raises(TransientProviderError) as info:
        await make(session, server).ainvoke(request())
    assert TOKEN not in str(info.value)


@pytest.mark.parametrize("status", [400, 401, 404, 503])
async def test_other_statuses_are_permanent(
    session: aiohttp.ClientSession, server: ProviderServer, status: int
) -> None:
    server.server.expect_request("/v1/predictions", method="POST").respond_with_data(
        "no", status=status
    )
    with pytest.raises(ProviderError) as info:
        await make(session, server).ainvoke(request())
    assert not isinstance(info.value, TransientProviderError)


async def test_connection_error_is_transient(session: aiohttp.ClientSession) -> None:
    runnable = ReplicateRunnable(
        session,
        MonotonicClock(),
        SecretStr(TOKEN),
        "v",
        "a",
        base_url="http://127.0.0.1:1",
    )
    with pytest.raises(TransientProviderError) as info:
        await runnable.ainvoke(request())
    assert info.value.__cause__ is None and info.value.__suppress_context__


async def test_timeout_is_transient(
    session: aiohttp.ClientSession, server: ProviderServer, monkeypatch: pytest.MonkeyPatch
) -> None:
    def slow(_: Request) -> Response:
        time.sleep(0.5)
        return Response("x")

    server.server.expect_request("/v1/predictions", method="POST").respond_with_handler(slow)
    monkeypatch.setattr("rvr_server.adapters.replicate.PROVIDER_GRACE_MS", 50.0)
    runnable = make(session, server)
    runnable._clock = ManualClock(0)
    with pytest.raises(TransientProviderError):
        await runnable.ainvoke(request(deadline_ms=0))


@pytest.mark.parametrize(
    "url",
    [
        "https://evil.example/o",
        "http://replicate.delivery/o",
        "https://replicate.delivery.evil.example/o",
        "https://notreplicate.delivery/o",
        "file:///etc/passwd",
    ],
)
async def test_output_url_allowlist_default(
    session: aiohttp.ClientSession, server: ProviderServer, url: str
) -> None:
    server.server.expect_request("/v1/predictions", method="POST").respond_with_json(
        {"status": "succeeded", "output": url}
    )
    runnable = make(
        session,
        server,
        allowed_hosts=("replicate.delivery", "api.replicate.com"),
        allowed_schemes=("https",),
    )
    with pytest.raises(ProviderError):
        await runnable.ainvoke(request())
    assert {r.path for r in server.requests} == {"/v1/predictions"}  # nothing fetched


async def test_output_url_subdomain_allowed(
    session: aiohttp.ClientSession, server: ProviderServer
) -> None:
    runnable = make(
        session, server, allowed_hosts=("replicate.delivery",), allowed_schemes=("https",)
    )
    assert runnable._url_allowed("https://pbxt.replicate.delivery/x.png")
    assert runnable._url_allowed("https://replicate.delivery/x.png")
    assert not runnable._url_allowed("http://pbxt.replicate.delivery/x.png")


async def test_poll_url_must_be_allowed(
    session: aiohttp.ClientSession, server: ProviderServer
) -> None:
    server.server.expect_request("/v1/predictions", method="POST").respond_with_json(
        {"status": "starting", "urls": {"get": "https://evil.example/poll"}}
    )
    with pytest.raises(ProviderError):
        await make(session, server).ainvoke(request())


async def test_budget_exhausted_is_not_translated() -> None:
    assert not issubclass(BudgetExhausted, ProviderError)
