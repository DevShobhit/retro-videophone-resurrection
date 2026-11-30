"""Unit tests for Client_IP resolution (Requirement 11)."""

from __future__ import annotations

import pytest
from starlette.requests import Request

from rvr_server.clientip import client_ip_of, resolve_client_ip

PEER = "10.0.0.1"


def test_untrusted_ignores_headers() -> None:
    headers = {"fly-client-ip": "1.2.3.4", "x-forwarded-for": "5.6.7.8"}
    assert resolve_client_ip(PEER, headers, False) == PEER
    assert resolve_client_ip(None, headers, False) is None


def test_fly_client_ip_preferred() -> None:
    headers = {"Fly-Client-IP": "1.2.3.4", "X-Forwarded-For": "5.6.7.8"}
    assert resolve_client_ip(PEER, headers, True) == "1.2.3.4"


def test_xff_rightmost_valid_wins() -> None:
    headers = {"x-forwarded-for": "1.1.1.1,  2.2.2.2 , 3.3.3.3"}
    assert resolve_client_ip(PEER, headers, True) == "3.3.3.3"


def test_malformed_entries_skipped() -> None:
    assert resolve_client_ip(PEER, {"x-forwarded-for": "1.1.1.1, bogus, "}, True) == "1.1.1.1"
    headers = {"fly-client-ip": "nope", "x-forwarded-for": "2.2.2.2"}
    assert resolve_client_ip(PEER, headers, True) == "2.2.2.2"


def test_falls_back_to_peer() -> None:
    assert resolve_client_ip(PEER, {}, True) == PEER
    assert resolve_client_ip(PEER, {"x-forwarded-for": "a, b"}, True) == PEER
    assert resolve_client_ip(None, {}, True) is None


def test_normalises_ipv6() -> None:
    headers = {"fly-client-ip": "2001:DB8:0:0:0:0:0:1"}
    assert resolve_client_ip(PEER, headers, True) == "2001:db8::1"
    assert resolve_client_ip("::FFFF:0102:0304", {}, False) == "::ffff:1.2.3.4"


def test_starlette_request_multiple_headers() -> None:
    scope = {
        "type": "http",
        "client": ("9.9.9.9", 1234),
        "headers": [
            (b"x-forwarded-for", b"1.1.1.1, 2.2.2.2"),
            (b"x-forwarded-for", b"bad, 3.3.3.3"),
        ],
    }
    request = Request(scope)
    assert client_ip_of(request, True) == "3.3.3.3"
    assert client_ip_of(request, False) == "9.9.9.9"


@pytest.mark.parametrize("client", [None])
def test_missing_client(client: None) -> None:
    request = Request({"type": "http", "client": client, "headers": []})
    assert client_ip_of(request, True) is None
