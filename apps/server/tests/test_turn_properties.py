"""Property 43: TURN credential minting (requirement 22.5)."""

from __future__ import annotations

import base64
import hashlib
import hmac

import pytest
from hypothesis import assume, given
from hypothesis import strategies as st
from pydantic import SecretStr

from rvr_server.turn import (
    HmacTurnProvider,
    NoTurnProvider,
    StaticTurnProvider,
    build_turn_provider,
)
from tests.support.asgi import http_request
from tests.test_security_ice import _settings, auth, make_app

# The fixed prefix keeps a secret from matching incidentally inside reprs or base64 output.
secrets_st = st.text(
    alphabet=st.characters(min_codepoint=33, max_codepoint=126), min_size=1, max_size=48
).map("SECRET::".__add__)
pid_st = st.from_regex(r"[A-Za-z0-9._:-]{1,64}", fullmatch=True)
now_st = st.floats(0, 4e9, allow_nan=False)
ttl_st = st.integers(60, 7 * 24 * 3600)
urls_st = st.lists(
    st.sampled_from(["turn:a:3478", "turns:b:5349", "turn:c"]), min_size=1, max_size=3
)


def _expected(secret: str, username: str) -> str:
    digest = hmac.new(secret.encode(), username.encode(), hashlib.sha1).digest()
    return base64.b64encode(digest).decode()


@pytest.mark.property(43)
@given(secret=secrets_st, other=secrets_st, pid=pid_st, now=now_st, ttl=ttl_st, urls=urls_st)
def test_property_43_hmac_credentials(
    secret: str, other: str, pid: str, now: float, ttl: int, urls: list[str]
) -> None:
    """Feature: retro-videophone-resurrection, Property 43: TURN credential minting.

    **Validates: Requirements 22.5**
    """
    assume(secret != other)
    provider = HmacTurnProvider(urls, SecretStr(secret), ttl)
    [server] = provider.ice_servers(pid, now)
    username = f"{int(now) + ttl}:{pid}"
    assert server.username == username
    assert server.credential == _expected(secret, username)
    assert server.urls == urls
    [alt] = HmacTurnProvider(urls, SecretStr(other), ttl).ice_servers(pid, now)
    assert alt.username == server.username
    assert alt.credential != server.credential
    assert secret not in repr(provider)


@pytest.mark.property(43)
@given(secret=secrets_st, pid=pid_st, now=now_st, ttl=ttl_st)
async def test_property_43_secret_absent_from_ice_response(
    secret: str, pid: str, now: float, ttl: int
) -> None:
    """Feature: retro-videophone-resurrection, Property 43: TURN credential minting.

    **Validates: Requirements 22.5**
    """
    provider = HmacTurnProvider(["turn:t.example:3478"], SecretStr(secret), ttl)
    app = make_app(provider)
    res = await http_request(
        app, "GET", "/ice", query=f"participantId={pid}", headers=auth(app, pid)
    )
    assert res.status == 200
    # The router fixes now at 1000.0; the shared secret itself must never be returned.
    assert res.json()["iceServers"][0]["username"] == f"{1000 + ttl}:{pid}"
    assert res.json()["iceServers"][0]["credential"] == _expected(secret, f"{1000 + ttl}:{pid}")
    assert secret not in res.body.decode()


@pytest.mark.property(43)
@given(
    urls=st.lists(st.sampled_from(["turn:a", "turn:b"]), min_size=1, max_size=2, unique=True),
    secret=secrets_st.filter(lambda s: "," not in s),
    username=st.text(alphabet="abcdef", min_size=1, max_size=8),
    credential=secrets_st.filter(lambda s: "," not in s),
    with_secret=st.booleans(),
    with_static=st.booleans(),
    with_urls=st.booleans(),
)
def test_property_43_provider_selection(
    urls: list[str],
    secret: str,
    username: str,
    credential: str,
    with_secret: bool,
    with_static: bool,
    with_urls: bool,
) -> None:
    """Feature: retro-videophone-resurrection, Property 43: TURN credential minting.

    **Validates: Requirements 22.5**
    """
    env: dict[str, str] = {}
    if with_urls:
        env["TURN_URLS"] = ",".join(urls)
    if with_secret:
        env["TURN_SHARED_SECRET"] = secret
    if with_static:
        env["TURN_USERNAME"] = username
        env["TURN_CREDENTIAL"] = credential
    provider = build_turn_provider(_settings(**env))
    if with_urls and with_secret:
        assert isinstance(provider, HmacTurnProvider)
        assert secret not in repr(provider)
    elif with_urls and with_static:
        assert isinstance(provider, StaticTurnProvider)
        [server] = provider.ice_servers("p", 0.0)
        assert (server.username, server.credential) == (username, credential)
        assert credential not in repr(provider)
    else:
        assert isinstance(provider, NoTurnProvider)
        assert provider.ice_servers("p", 0.0) == []
