"""Security middleware, TURN credential providers, and the ICE route."""

from __future__ import annotations

import base64
import hashlib
import hmac
from typing import Any

from fastapi import FastAPI
from hypothesis import given
from hypothesis import strategies as st
from pydantic import SecretStr

from rvr_server.app import AppState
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
from tests.support.apps import make_app as make_full_app
from tests.support.asgi import http_request

ORIGIN = "https://app.example"
SECRET = "s3cr3t-shared-value"


def make_app(provider: TurnProvider, origins: list[str] | None = None, **settings: Any) -> FastAPI:
    """The real application state (limiters, signer, clock) with ``provider`` swapped in, served
    by a bare app so the TURN clock is fixed at 1000 s."""
    state: AppState = make_full_app(**settings).state.rvr
    state.turn_provider = provider
    app = FastAPI()
    app.state.rvr = state
    app.include_router(create_ice_router(lambda: state, now_s=lambda: 1000.0))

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


def token_for(app: FastAPI, pid: str, now_s: float = 0.0) -> str:
    state: AppState = app.state.rvr
    return state.token_signer.issue_and_encode(pid, now_s)[1]


def auth(app: FastAPI, pid: str) -> list[tuple[str, str]]:
    return [("authorization", f"Bearer {token_for(app, pid)}")]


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
    app = make_app(hmac_provider())
    res = await http_request(
        app, "GET", "/ice", query="participantId=bob", headers=auth(app, "bob")
    )
    assert res.status == 200
    body = res.json()
    assert body["iceServers"][0]["username"] == "4600:bob"
    assert SECRET not in res.body.decode()
    assert res.header("cache-control") == "no-store"


async def test_ice_route_empty_without_turn_and_validates_participant() -> None:
    app = make_app(NoTurnProvider())
    ok = await http_request(app, "GET", "/ice", query="participantId=bob", headers=auth(app, "bob"))
    assert ok.json() == {"iceServers": []}
    assert (await http_request(app, "GET", "/ice", headers=auth(app, "bob"))).status == 422
    bad = await http_request(
        app, "GET", "/ice", query="participantId=a%20b", headers=auth(app, "bob")
    )
    assert bad.status == 422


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
        app, "GET", "/ice", query="participantId=a", headers=[("origin", ORIGIN), *auth(app, "a")]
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
            (
                "access-control-request-headers",
                "Authorization, X-Session-Id, X-Frame-Seq, X-Clip-Seq",
            ),
        ],
    )
    assert pre.status == 200
    allowed_headers = (pre.header("access-control-allow-headers") or "").lower()
    assert "authorization" in allowed_headers
    none = make_app(NoTurnProvider(), origins=[])
    res = await http_request(
        none, "GET", "/ice", query="participantId=a", headers=[("origin", ORIGIN)]
    )
    assert res.header("access-control-allow-origin") is None


# -- authentication and rate limiting (Requirements 7, 8) ----------------------------------------

FIXED_401 = b'{"detail":"invalid or expired session token"}'


class CountingProvider(NoTurnProvider):
    def __init__(self) -> None:
        self.calls = 0

    def ice_servers(self, participant_id: str, now_s: float) -> list[Any]:
        self.calls += 1
        return super().ice_servers(participant_id, now_s)


async def _get(
    app: FastAPI, pid: str = "alice", headers: list[tuple[str, str]] | None = None
) -> Any:
    return await http_request(app, "GET", "/ice", query=f"participantId={pid}", headers=headers)


async def test_valid_token_returns_200_with_unchanged_shape() -> None:
    app = make_app(hmac_provider())
    res = await _get(app, "alice", auth(app, "alice"))
    assert res.status == 200
    assert res.json() == {
        "iceServers": [
            {
                "urls": ["turn:t.example:3478"],
                "username": "4600:alice",
                "credential": res.json()["iceServers"][0]["credential"],
            }
        ]
    }


async def test_every_401_cause_has_the_identical_body_and_no_provider_call() -> None:
    provider = CountingProvider()
    app = make_app(provider)
    expired = token_for(app, "alice", now_s=-10_000_000.0)
    cases = [
        None,
        [],
        [("authorization", "Bearer")],
        [("authorization", "Bearer ")],
        [("authorization", "Bearer not-a-token")],
        [("authorization", "Basic abc")],
        [("authorization", f"Bearer {expired}")],
        [("authorization", f"Bearer {token_for(app, 'bob')}")],
    ]
    bodies = set()
    for headers in cases:
        res = await _get(app, "alice", headers)
        assert res.status == 401
        assert b"iceServers" not in res.body
        bodies.add(res.body)
    assert bodies == {FIXED_401}
    assert provider.calls == 0


async def test_scheme_is_case_insensitive() -> None:
    app = make_app(NoTurnProvider())
    token = token_for(app, "alice")
    res = await _get(app, "alice", [("authorization", f"bearer {token}")])
    assert res.status == 200


async def test_rate_limit_precedes_auth_with_retry_after_and_no_provider_call() -> None:
    provider = CountingProvider()
    app = make_app(provider, ice_rate_limit_per_min=2, ice_rate_limit_burst=100)
    good = auth(app, "alice")
    assert (await _get(app, "alice", good)).status == 200
    assert (await _get(app, "alice", None)).status == 401  # second request, no token
    assert provider.calls == 1
    for headers in (good, None, [("authorization", "Bearer junk")]):
        res = await _get(app, "alice", headers)
        assert res.status == 429
        assert int(res.header("retry-after") or "0") >= 1
        assert b"iceServers" not in res.body
    assert provider.calls == 1


async def test_limit_is_per_client_ip() -> None:
    app = make_app(NoTurnProvider(), ice_rate_limit_per_min=1, ice_rate_limit_burst=100)
    good = auth(app, "alice")

    async def call(ip: str) -> int:
        res = await http_request(
            app, "GET", "/ice", query="participantId=alice", headers=good, client=(ip, 1)
        )
        return int(res.status)

    assert [await call("10.0.0.1"), await call("10.0.0.1"), await call("10.0.0.2")] == [
        200,
        429,
        200,
    ]


async def test_forged_forwarded_for_is_ignored_unless_trusted_proxy() -> None:
    def forged(n: int) -> list[tuple[str, str]]:
        return [("x-forwarded-for", f"203.0.113.{n}")]

    untrusted = make_app(NoTurnProvider(), ice_rate_limit_per_min=1, ice_rate_limit_burst=100)
    good = auth(untrusted, "alice")
    first = await _get(untrusted, "alice", good + forged(1))
    second = await _get(untrusted, "alice", good + forged(2))
    assert (first.status, second.status) == (200, 429)

    trusted = make_app(
        NoTurnProvider(), ice_rate_limit_per_min=1, ice_rate_limit_burst=100, trusted_proxy=True
    )
    good = auth(trusted, "alice")
    first = await _get(trusted, "alice", good + forged(1))
    second = await _get(trusted, "alice", good + forged(2))
    third = await _get(trusted, "alice", good + forged(1))
    assert (first.status, second.status, third.status) == (200, 200, 429)
