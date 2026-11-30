"""Client_IP resolution, trusted-proxy aware (Requirement 11)."""

from __future__ import annotations

import ipaddress
from collections.abc import Mapping
from typing import Any

from starlette.requests import HTTPConnection


def _normalise(value: str) -> str | None:
    """Return the canonical ``ipaddress`` string form, or ``None`` if not an IP."""
    try:
        return str(ipaddress.ip_address(value.strip()))
    except ValueError:
        return None


def _header_values(headers: Mapping[str, str], name: str) -> list[str]:
    """All values of header ``name`` (case-insensitive), one per repeated header."""
    getlist = getattr(headers, "getlist", None)
    if callable(getlist):  # Starlette Headers keeps repeated headers
        return [str(v) for v in getlist(name)]
    return [v for k, v in headers.items() if k.lower() == name]


def resolve_client_ip(
    peer: str | None, headers: Mapping[str, str], trusted_proxy: bool
) -> str | None:
    """Resolve the Client_IP.

    Untrusted: the socket peer. Trusted: a valid ``Fly-Client-IP``, else the right-most
    valid ``X-Forwarded-For`` entry, else the peer. Valid IPs are returned normalised.
    """
    peer_ip = None if peer is None else (_normalise(peer) or peer)
    if not trusted_proxy:
        return peer_ip
    for value in _header_values(headers, "fly-client-ip"):
        fly = _normalise(value)
        if fly is not None:
            return fly
    entries = [
        part for value in _header_values(headers, "x-forwarded-for") for part in value.split(",")
    ]
    for candidate in reversed(entries):
        xff = _normalise(candidate)
        if xff is not None:
            return xff
    return peer_ip


def client_ip_of(connection: HTTPConnection | Any, trusted_proxy: bool) -> str | None:
    """Resolve the Client_IP of a Starlette ``Request`` or ``WebSocket``."""
    client = connection.client
    peer = client.host if client is not None else None
    return resolve_client_ip(peer, connection.headers, trusted_proxy)
