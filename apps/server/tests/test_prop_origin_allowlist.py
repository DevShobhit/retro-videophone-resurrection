"""Property 37: WebSocket origin allowlist (requirement 23.4).

Matching rule (design.md ``origin_allowed``): the handshake is accepted iff the ``Origin``
header is present and is byte-for-byte equal to one of the configured entries. There is no
normalization: scheme and host case, trailing slashes, paths, ports, scheme and subdomains all
matter, and ``"null"`` is accepted only if it is itself listed. The reference model below is a
plain string comparison written independently of ``origin_allowed``.
"""

from __future__ import annotations

import asyncio
from typing import cast

import pytest
from fastapi import FastAPI
from hypothesis import HealthCheck, given, settings
from hypothesis import strategies as st

from rvr_server.app import AppState
from rvr_server.hub import origin_allowed
from rvr_server.models.signaling import WS_POLICY_VIOLATION
from rvr_server.routers.signaling import create_signaling_router
from tests.support.apps import make_app
from tests.support.asgi import WebSocketClosed, websocket_connect

LABEL = st.text(alphabet="abcdefghijklmnopqrstuvwxyz", min_size=1, max_size=6)
host_st = st.builds(
    lambda labels, tld: ".".join([*labels, tld]),
    st.lists(LABEL, min_size=1, max_size=2),
    st.sampled_from(["example", "test", "com"]),
)
port_st = st.one_of(st.none(), st.integers(min_value=1, max_value=65535))
scheme_st = st.sampled_from(["http", "https"])


def render(scheme: str, host: str, port: int | None) -> str:
    return f"{scheme}://{host}" + ("" if port is None else f":{port}")


origin_st = st.builds(render, scheme_st, host_st, port_st)
allowlist_st = st.lists(origin_st, min_size=0, max_size=4)


@st.composite
def case_st(draw: st.DrawFn) -> tuple[list[str], str | None]:
    allowed = draw(allowlist_st)
    base = draw(st.sampled_from(allowed)) if allowed else draw(origin_st)
    scheme, rest = base.split("://", 1)
    host, _, port = rest.partition(":")
    other = draw(origin_st)
    candidates: list[str | None] = [
        base,  # exact match
        scheme.upper() + "://" + rest,  # scheme case
        scheme + "://" + host.upper() + (":" + port if port else ""),  # host case
        base + "/",  # trailing slash
        base + draw(st.sampled_from(["/path", "/a/b", "?q=1", "#f"])),  # extra path
        render(scheme, host, draw(port_st)),  # maybe a different port
        render("https" if scheme == "http" else "http", host, int(port) if port else None),
        scheme + "://" + draw(LABEL) + "." + rest,  # subdomain
        other,  # unrelated origin
        "null",
        None,
        "",
    ]
    return allowed, draw(st.sampled_from(candidates))


def reference_accepts(origin: str | None, allowed: list[str]) -> bool:
    """Independent model: present and exactly equal to some entry."""
    if origin is None:
        return False
    return any(origin == entry for entry in allowed)


@pytest.mark.property(37)
@settings(suppress_health_check=[HealthCheck.too_slow])
@given(case=case_st())
def test_property_37_origin_allowed_matches_reference(case: tuple[list[str], str | None]) -> None:
    """Feature: retro-videophone-resurrection, Property 37: WebSocket origin allowlist.

    **Validates: Requirements 23.4**
    """
    allowed, origin = case
    assert origin_allowed(origin, allowed) is reference_accepts(origin, allowed)
    assert origin_allowed(origin, set(allowed)) is reference_accepts(origin, allowed)


async def _handshake(allowed: list[str], origin: str | None) -> tuple[bool, int | None, bool]:
    """Return (accepted, close code if refused, participant registered after the handshake)."""
    state = cast(AppState, make_app().state.rvr)
    hub = state.hub
    app = FastAPI()
    app.include_router(create_signaling_router(lambda: state, allowed))
    headers = [] if origin is None else [("origin", origin)]
    code: int | None = None
    async with websocket_connect(
        app, "/signal", headers=headers, query="participantId=alice"
    ) as ws:
        for _ in range(10):
            await asyncio.sleep(0)
        if not ws.accepted:
            try:
                await ws.receive(timeout=1.0)
            except WebSocketClosed as exc:
                code = exc.code
        registered = hub.is_connected("alice")
        accepted = ws.accepted
    return accepted, code, registered


@pytest.mark.property(37)
@settings(max_examples=100, suppress_health_check=[HealthCheck.too_slow])
@given(case=case_st())
def test_property_37_websocket_route_accepts_iff_origin_listed(
    case: tuple[list[str], str | None],
) -> None:
    """Feature: retro-videophone-resurrection, Property 37: WebSocket origin allowlist.

    **Validates: Requirements 23.4**
    """
    allowed, origin = case
    accepted, code, registered = asyncio.run(_handshake(allowed, origin))
    expected = reference_accepts(origin, allowed)
    assert accepted is expected
    assert registered is expected
    if not expected:
        assert code == WS_POLICY_VIOLATION
