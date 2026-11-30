"""Application factory (task 4.3): wiring, middleware order, lifespan, entry point."""

from __future__ import annotations

import asyncio
import json
import os
import socket
import time
from pathlib import Path
from typing import Any, cast

import aiohttp
import pytest
import websockets
from fastapi import FastAPI
from hypothesis import given
from hypothesis import strategies as st
from structlog.testing import capture_logs
from websockets.exceptions import ConnectionClosed, InvalidStatus

import rvr_server
from rvr_server import contracts
from rvr_server.__main__ import MAX_WS_MESSAGE_BYTES, uvicorn_options
from rvr_server.adapters.base import RestorationResult
from rvr_server.app import AppState, create_app
from rvr_server.clock import ManualClock
from rvr_server.settings import ConfigIssue, Settings
from tests.support.apps import TEST_KEY, TEST_ORIGIN, make_app
from tests.support.asgi import WebSocketClosed, http_request, websocket_connect

PNG = b"\x89PNG\r\n\x1a\n" + b"frame"
SESSION_HEADERS = [("x-session-id", "s1"), ("x-frame-seq", "1"), ("content-type", "image/png")]


def settings_of(**values: Any) -> Settings:
    return Settings(**values)


def state_of(app: FastAPI) -> AppState:
    return cast(AppState, app.state.rvr)


async def test_healthz_ok_and_never_rate_limited() -> None:
    app = make_app(rate_limit_per_min=1)
    for _ in range(5):
        resp = await http_request(app, "GET", "/healthz")
        assert (resp.status, resp.json()) == (200, {"status": "ok"})
    assert state_of(app).limiter.counts("healthz").accepted == 0


async def test_security_headers_are_outermost_and_cors_is_inside() -> None:
    app = make_app()
    resp = await http_request(
        app,
        "OPTIONS",
        "/restore/config",
        headers=[
            ("origin", TEST_ORIGIN),
            ("access-control-request-method", "GET"),
        ],
    )
    assert resp.header("access-control-allow-origin") == TEST_ORIGIN
    assert resp.header("x-content-type-options") == "nosniff"
    assert resp.header("content-security-policy") is not None
    names = [getattr(m.cls, "__name__", "") for m in app.user_middleware]
    assert names == ["SecurityHeadersMiddleware", "CORSMiddleware"]


async def test_disallowed_origin_gets_no_cors_header() -> None:
    resp = await http_request(
        make_app(), "GET", "/restore/config", headers=[("origin", "http://evil.test")]
    )
    assert resp.status == 200
    assert resp.header("access-control-allow-origin") is None


async def test_signaling_origin_check() -> None:
    app = make_app()
    async with websocket_connect(
        app, "/signal", query="participantId=a", headers=[("origin", TEST_ORIGIN)]
    ) as ws:
        await asyncio.sleep(0.05)
        assert ws.accepted
    async with websocket_connect(
        app, "/signal", query="participantId=a", headers=[("origin", "http://evil.test")]
    ) as ws:
        with pytest.raises(WebSocketClosed) as closed:
            await ws.receive_text()
        assert closed.value.code == 1008
        assert not ws.accepted


def _bearer(app: Any, pid: str = "a") -> list[tuple[str, str]]:
    token = app.state.rvr.token_signer.issue_and_encode(pid, 0.0)[1]
    return [("authorization", f"Bearer {token}")]


async def test_ice_uses_wall_clock_for_hmac_expiry() -> None:
    app = make_app(turn_urls="turn:turn.test:3478", turn_shared_secret="shh", turn_ttl_seconds=3600)
    before = int(time.time())
    resp = await http_request(app, "GET", "/ice", query="participantId=a", headers=_bearer(app))
    assert resp.status == 200
    username = resp.json()["iceServers"][0]["username"]
    expiry = int(username.split(":")[0])
    assert before + 3600 <= expiry <= int(time.time()) + 3600
    assert resp.header("cache-control") == "no-store"


async def test_ice_without_turn_is_empty() -> None:
    app = make_app()
    resp = await http_request(app, "GET", "/ice", query="participantId=a", headers=_bearer(app))
    assert resp.json() == {"iceServers": []}


async def test_restore_config_and_frame_through_injected_adapter() -> None:
    app = make_app()
    state_of(app).registry.open("s1", ("a", "b"))
    config = await http_request(app, "GET", "/restore/config")
    assert config.json()["available"] is True
    resp = await http_request(app, "POST", "/restore/frame", headers=SESSION_HEADERS, body=PNG)
    assert (resp.status, resp.body) == (200, PNG)


async def test_default_settings_without_keys_start_unavailable() -> None:
    app = create_app(settings_of(), clock=ManualClock())
    config = await http_request(app, "GET", "/restore/config")
    assert config.json()["available"] is False
    state_of(app).registry.open("s1", ("a", "b"))
    resp = await http_request(app, "POST", "/restore/frame", headers=SESSION_HEADERS, body=PNG)
    assert (resp.status, resp.json()["code"]) == (503, "RESTORATION_UNAVAILABLE")
    assert (await http_request(app, "GET", "/healthz")).status == 200


async def test_unexpected_error_body_is_redacted_json() -> None:
    class Boom:
        async def ainvoke(self, *args: Any, **kwargs: Any) -> RestorationResult:
            raise RuntimeError(f"failed with {TEST_KEY}")

    app = make_app(adapter=Boom())
    state_of(app).registry.open("s1", ("a", "b"))
    resp = await http_request(app, "POST", "/restore/frame", headers=SESSION_HEADERS, body=PNG)
    assert resp.status == 500
    assert TEST_KEY not in resp.body.decode()


def test_cost_record_is_logged_when_a_session_ends() -> None:
    app = make_app()
    state = state_of(app)
    state.registry.open("s1", ("a", "b"))
    state.ledger.start_session("s1")
    with capture_logs() as logs:
        state.registry.close("s1")
        state.registry.close("s1")  # already closed: no second record
    costs = [entry for entry in logs if entry["event"] == "session cost"]
    assert [c["session_id"] for c in costs] == ["s1"]


def test_cost_record_when_hub_unregisters_a_participant() -> None:
    app = make_app()
    state = state_of(app)
    connection = state.hub.try_register("a")
    assert connection is not None
    state.registry.open("s9", ("a", "b"))
    with capture_logs() as logs:
        state.hub.unregister(connection)
    assert [e["session_id"] for e in logs if e["event"] == "session cost"] == ["s9"]


async def test_lifespan_builds_and_closes_the_chain_and_session() -> None:
    app = create_app(
        settings_of(restoration_provider="replicate", replicate_api_token=TEST_KEY),
        clock=ManualClock(),
    )
    state = state_of(app)
    assert state.adapter is None
    async with app.router.lifespan_context(app):
        assert state.adapter is not None
        session = state.session
        assert session is not None and not session.closed
    assert state.adapter is None and state.session is None
    assert session.closed


async def test_lifespan_keeps_an_injected_adapter() -> None:
    app = make_app()
    adapter = state_of(app).adapter
    async with app.router.lifespan_context(app):
        assert state_of(app).adapter is adapter
    assert state_of(app).adapter is adapter


def stderr_events(capsys: pytest.CaptureFixture[str]) -> list[dict[str, Any]]:
    lines = capsys.readouterr().err.splitlines()
    return [json.loads(line) for line in lines if line.startswith("{")]


def test_dropped_fallback_variables_are_logged(capsys: pytest.CaptureFixture[str]) -> None:
    settings = settings_of(
        restoration_provider="replicate",
        replicate_api_token=TEST_KEY,
        restoration_fallbacks=["huggingface"],
    )
    create_app(settings)
    logs = stderr_events(capsys)
    variables = {e["variable"] for e in logs if e["event"].startswith("fallback provider dropped")}
    assert variables == {"HF_API_TOKEN", "HF_VIDEO_ENDPOINT_URL", "HF_AUDIO_ENDPOINT_URL"}


def test_tracing_issues_exit_with_status_1(
    monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    issue = ConfigIssue(field="LANGSMITH_API_KEY", reason="tracing credential", value=None)
    monkeypatch.setattr(rvr_server, "STARTUP_TRACING_ISSUES", [issue])
    with pytest.raises(SystemExit) as exit_info:
        create_app(settings_of())
    assert exit_info.value.code == 1
    assert [e["variable"] for e in stderr_events(capsys)] == ["LANGSMITH_API_KEY"]


def test_invalid_environment_exits_with_status_1(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("LATENCY_BUDGET_MS", "1")
    with pytest.raises(SystemExit) as exit_info:
        create_app()
    assert exit_info.value.code == 1


def test_create_app_from_environment_feeds_the_contracts_cli(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    for name in ("RESTORATION_PROVIDER", "REPLICATE_API_TOKEN", "ALLOWED_ORIGINS"):
        monkeypatch.delenv(name, raising=False)
    assert contracts.main(["--out", str(tmp_path)]) == 0
    openapi = (tmp_path / contracts.OPENAPI_FILE).read_text(encoding="utf-8")
    assert "/restore/frame" in openapi and "/healthz" in openapi


@pytest.mark.property
@given(st.sampled_from(["/healthz", "/ice", "/restore/config"]))
def test_every_http_response_carries_security_headers(path: str) -> None:
    query = "participantId=a" if path == "/ice" else ""
    resp = asyncio.run(http_request(make_app(), "GET", path, query=query))
    assert resp.header("x-content-type-options") == "nosniff"
    assert resp.header("x-frame-options") == "DENY"


def test_uvicorn_options(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("PORT", "9123")
    options = uvicorn_options()
    assert options["factory"] is True
    assert options["workers"] == 1
    assert options["log_config"] is None
    assert options["ws"] == "websockets-sansio"
    assert options["ws_max_size"] == MAX_WS_MESSAGE_BYTES
    assert options["port"] == 9123 and options["host"] == "127.0.0.1"
    monkeypatch.setenv("PORT", "not-a-port")
    assert uvicorn_options()["port"] == 8080


def test_main_keeps_explicit_app_env(monkeypatch: pytest.MonkeyPatch) -> None:
    import rvr_server.__main__ as entry

    monkeypatch.setattr("uvicorn.run", lambda *a, **k: None)
    monkeypatch.setenv("APP_ENV", "production")
    entry.main()
    assert os.environ["APP_ENV"] == "production"
    uvicorn_options()
    assert os.environ["APP_ENV"] == "production"
    monkeypatch.delenv("APP_ENV")
    entry.main()
    assert os.environ["APP_ENV"] == "development"
    monkeypatch.delenv("APP_ENV")


async def test_docs_paths_404_in_production_and_served_in_development() -> None:
    prod = make_app(app_env="production")
    dev = make_app(app_env="development")
    for path in ("/docs", "/redoc", "/openapi.json"):
        assert (await http_request(prod, "GET", path)).status == 404
        assert (await http_request(dev, "GET", path)).status == 200


async def test_real_uvicorn_server(monkeypatch: pytest.MonkeyPatch) -> None:
    import uvicorn

    with socket.socket() as probe:
        probe.bind(("127.0.0.1", 0))
        port = probe.getsockname()[1]
    monkeypatch.setenv("PORT", str(port))
    monkeypatch.setenv("ALLOWED_ORIGINS", TEST_ORIGIN)
    for name in ("RESTORATION_PROVIDER", "REPLICATE_API_TOKEN"):
        monkeypatch.delenv(name, raising=False)
    options = uvicorn_options()
    target = "rvr_server.app:create_app"
    options.pop("reload")
    options.pop("workers")
    server = uvicorn.Server(uvicorn.Config(target, log_level="warning", **options))
    task = asyncio.create_task(server.serve())
    base = f"127.0.0.1:{port}"
    try:
        while not server.started:
            assert not task.done()
            await asyncio.sleep(0.01)
        async with aiohttp.ClientSession() as http:
            async with http.get(f"http://{base}/healthz") as r:
                assert (r.status, await r.json()) == (200, {"status": "ok"})
                assert r.headers["X-Content-Type-Options"] == "nosniff"
            async with http.get(f"http://{base}/ice", params={"participantId": "a"}) as r:
                assert (r.status, await r.json()) == (
                    401,
                    {"detail": "invalid or expired session token"},
                )
            async with websockets.connect(
                f"ws://{base}/signal?participantId=a",
                origin=TEST_ORIGIN,  # type: ignore[arg-type]
            ) as ws:
                token = json.loads(await asyncio.wait_for(ws.recv(), 2.0))["token"]
                async with http.get(
                    f"http://{base}/ice",
                    params={"participantId": "a"},
                    headers={"Authorization": f"Bearer {token}"},
                ) as r:
                    assert (r.status, await r.json()) == (200, {"iceServers": []})
        async with websockets.connect(f"ws://{base}/signal?participantId=a", origin=TEST_ORIGIN):  # type: ignore[arg-type]
            pass
        with pytest.raises((InvalidStatus, ConnectionClosed)):
            async with websockets.connect(
                f"ws://{base}/signal?participantId=b",
                origin="http://evil.test",  # type: ignore[arg-type]
            ) as ws:
                await ws.recv()
    finally:
        server.should_exit = True
        await task


def test_state_limits_and_caps_come_from_settings() -> None:
    clock = ManualClock()
    app = make_app(
        clock=clock,
        ice_rate_limit_per_min=3,
        ice_rate_limit_window_s=60,
        ice_rate_limit_burst=2,
        ice_rate_limit_burst_window_s=10,
        message_rate_limit_burst=2,
        message_rate_limit_per_s=1,
        connection_cap_per_ip=1,
        connection_cap_global=2,
        trusted_proxy=True,
    )
    state = state_of(app)
    assert state.trusted_proxy is True
    assert state.connection_caps.try_acquire("1.1.1.1")
    assert not state.connection_caps.try_acquire("1.1.1.1")
    assert state.connection_caps.try_acquire("2.2.2.2")
    assert not state.connection_caps.try_acquire("3.3.3.3")
    assert [type(state.ice_limiter.try_acquire("ip")).__name__ for _ in range(3)] == [
        "Allowed",
        "Allowed",
        "Rejected",
    ]
    clock.advance(10_001)  # burst window slid, but sustained (3 per 60 s) is now full
    assert type(state.ice_limiter.try_acquire("ip")).__name__ == "Rejected"
    clock.advance(60_001)
    assert type(state.ice_limiter.try_acquire("ip")).__name__ == "Allowed"
    bucket = state.message_limiter_factory()
    assert [bucket.try_take() for _ in range(3)] == [True, True, False]
    assert state.message_limiter_factory() is not bucket
    clock.advance(1000)
    assert bucket.try_take()


def test_token_signer_verifies_its_own_tokens_and_hides_the_secret() -> None:
    app = make_app(token_lifetime_seconds=60)
    state = state_of(app)
    payload, token = state.token_signer.issue_and_encode("alice", 1000.0)
    assert payload.expires_at == 1060
    assert state.token_signer.verify(token, "alice", 1000.0) == payload
    assert state.token_signer.verify(token, "bob", 1000.0) is None
    assert state.token_signer.verify(token, "alice", 1060.0) is None
    assert "test-signing-secret" not in repr(state.token_signer.__dict__)


def test_development_without_secret_gets_a_working_ephemeral_signer() -> None:
    first = state_of(make_app(app_env="development", signing_secret=None))
    second = state_of(make_app(app_env="development", signing_secret=None))
    _, token = first.token_signer.issue_and_encode("alice", 0.0)
    assert first.token_signer.verify(token, "alice", 1.0) is not None
    assert second.token_signer.verify(token, "alice", 1.0) is None
    assert first.settings.signing_secret is not None
    assert first.settings.signing_secret.get_secret_value() in first.secrets()


def test_production_without_secret_fails_closed() -> None:
    with pytest.raises(RuntimeError, match="SIGNING_SECRET"):
        make_app(app_env="production", signing_secret=None)
