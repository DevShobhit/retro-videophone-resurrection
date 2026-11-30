"""Security middleware, TURN credential providers, and the ICE route."""

from __future__ import annotations

import base64
import hashlib
import hmac

from fastapi import FastAPI
from hypothesis import given
from hypothesis import strategies as st
from pydantic import SecretStr

from rvr_server.middleware import SecurityHeadersMiddleware, add_cors
from rvr_server.routers.ice import create_ice_router
from rvr_server.settings import Settings, load_settings
from rvr_server.turn import (
    HmacTurnProvider,
    NoTurnProvider,
    StaticTurnProvider,
    TurnProvider,
    build_turn_provider,
)
from tests.support.asgi import http_request

ORIGIN = "https://app.example"
SECRET = "s3cr3t-shared-value"


def make_app(provider: TurnProvider, origins: list[str] | None = None) -> FastAPI:
    app = FastAPI()
    app.include_router(create_ice_router(provider, now_s=lambda: 1000.0))

    @app.get("/restore/x")
    async def restore() -> dict[str, str]:
        return {"ok": "1"}

    @app.get("/docs-like")
    async def other() -> dict[str, str]:
        return {"ok": "1"}

    # added first, so inner to CORS here
    app.add_middleware(SecurityHeadersMiddleware, app_env="production")
    add_cors(app, origins if origins is not None else [ORIGIN])
    return app


def hmac_provider() -> HmacTurnProvider:
    return HmacTurnProvider(["turn:t.example:3478"], SecretStr(SECRET), 3600)


def test_hmac_credentials_follow_turn_rest_format() -> None:
    [server] = hmac_provider().ice_servers("alice", 1000.4)
    assert server.username == "4600:alice"
    digest = hmac.new(SECRET.encode(), b"4600:alice", hashlib.sha1).digest()
    assert server.credential == base64.b64encode(digest).decode()
    assert server.urls == ["turn:t.example:3478"]


@given(now=st.floats(0, 4e9), pid=st.from_regex(r"[A-Za-z0-9._:-]{1,64}", fullmatch=True))
def test_hmac_expiry_is_now_plus_ttl(now: float, pid: str) -> None:
    [server] = hmac_provider().ice_servers(pid, now)
    assert server.username == f"{int(now) + 3600}:{pid}"


def test_static_provider_returns_fixed_credentials() -> None:
    p = StaticTurnProvider(["turn:a"], "user", SecretStr("pw"))
    [server] = p.ice_servers("x", 5.0)
    assert (server.username, server.credential) == ("user", "pw")
    assert "pw" not in repr(p)


def test_hmac_repr_hides_secret() -> None:
    assert SECRET not in repr(hmac_provider())


def _settings(**env: str) -> Settings:
    settings, issues = load_settings(env)
    assert settings is not None, issues
    return settings


def test_build_turn_provider_selection() -> None:
    urls = "turn:a, turn:b"
    hm = build_turn_provider(_settings(TURN_URLS=urls, TURN_SHARED_SECRET="k"))
    assert isinstance(hm, HmacTurnProvider) and hm.urls == ["turn:a", "turn:b"]
    static = build_turn_provider(_settings(TURN_URLS=urls, TURN_USERNAME="u", TURN_CREDENTIAL="c"))
    assert isinstance(static, StaticTurnProvider)
    assert isinstance(build_turn_provider(_settings()), NoTurnProvider)
    assert isinstance(build_turn_provider(_settings(TURN_SHARED_SECRET="k")), NoTurnProvider)


async def test_ice_route_returns_camel_case_response() -> None:
    res = await http_request(make_app(hmac_provider()), "GET", "/ice", query="participantId=bob")
    assert res.status == 200
    body = res.json()
    assert body["iceServers"][0]["username"] == "4600:bob"
    assert SECRET not in res.body.decode()
    assert res.header("cache-control") == "no-store"


async def test_ice_route_empty_without_turn_and_validates_participant() -> None:
    app = make_app(NoTurnProvider())
    ok = await http_request(app, "GET", "/ice", query="participantId=bob")
    assert ok.json() == {"iceServers": []}
    assert (await http_request(app, "GET", "/ice")).status == 422
    assert (await http_request(app, "GET", "/ice", query="participantId=a%20b")).status == 422


async def test_security_headers_on_every_response() -> None:
    app = make_app(NoTurnProvider())
    res = await http_request(app, "GET", "/docs-like")
    assert res.header("x-content-type-options") == "nosniff"
    assert res.header("referrer-policy") == "no-referrer"
    assert res.header("x-frame-options") == "DENY"
    assert res.header("strict-transport-security") == "max-age=15552000"
    assert res.header("content-security-policy") == "default-src 'none'; frame-ancestors 'none'"
    assert res.header("cache-control") is None
    restore = await http_request(app, "GET", "/restore/x")
    assert restore.header("cache-control") == "no-store"
    missing = await http_request(app, "GET", "/nope")
    assert missing.status == 404 and missing.header("x-frame-options") == "DENY"


async def test_docs_paths_omit_csp() -> None:
    app = FastAPI()
    app.add_middleware(SecurityHeadersMiddleware, app_env="development")
    res = await http_request(app, "GET", "/docs")
    assert res.status == 200
    assert res.header("content-security-policy") is None
    assert res.header("x-frame-options") == "DENY"


async def test_docs_paths_keep_csp_in_production() -> None:
    app = FastAPI()
    # added first, so inner to CORS here
    app.add_middleware(SecurityHeadersMiddleware, app_env="production")
    res = await http_request(app, "GET", "/docs")
    assert res.header("content-security-policy") is not None


async def test_cors_allows_only_listed_origins_and_exposes_retry_after() -> None:
    app = make_app(NoTurnProvider())
    allowed = await http_request(
        app, "GET", "/ice", query="participantId=a", headers=[("origin", ORIGIN)]
    )
    assert allowed.header("access-control-allow-origin") == ORIGIN
    assert allowed.header("access-control-expose-headers") == "Retry-After"
    denied = await http_request(
        app, "GET", "/ice", query="participantId=a", headers=[("origin", "https://evil.example")]
    )
    assert denied.header("access-control-allow-origin") is None
    pre = await http_request(
        app,
        "OPTIONS",
        "/ice",
        headers=[
            ("origin", ORIGIN),
            ("access-control-request-method", "GET"),
            ("access-control-request-headers", "X-Session-Id, X-Frame-Seq, X-Clip-Seq"),
        ],
    )
    assert pre.status == 200
    none = make_app(NoTurnProvider(), origins=[])
    res = await http_request(
        none, "GET", "/ice", query="participantId=a", headers=[("origin", ORIGIN)]
    )
    assert res.header("access-control-allow-origin") is None
