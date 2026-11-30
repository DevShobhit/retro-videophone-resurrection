from __future__ import annotations

import ipaddress
import socket
from collections.abc import Iterator
from typing import Any

import pytest
from hypothesis import HealthCheck, settings

from tests.support.provider import ProviderServer, provider_server

__all__ = ["ProviderServer", "provider_server"]

settings.register_profile(
    "rvr",
    max_examples=100,
    deadline=None,
    suppress_health_check=[HealthCheck.function_scoped_fixture],
)
settings.load_profile("rvr")


def _is_loopback(address: Any) -> bool:
    if isinstance(address, str):  # AF_UNIX path
        return True
    host = address[0]
    if isinstance(host, bytes):
        host = host.decode()
    if host in ("localhost", ""):
        return True
    try:
        return ipaddress.ip_address(host.split("%")[0]).is_loopback
    except ValueError:
        return False


@pytest.fixture(autouse=True)
def no_external_network(
    request: pytest.FixtureRequest, monkeypatch: pytest.MonkeyPatch
) -> Iterator[list[Any]]:
    """Record every socket connection attempt and fail on a non-loopback host."""
    attempts: list[Any] = []
    if request.node.get_closest_marker("live") is not None:
        yield attempts
        return

    real_connect = socket.socket.connect
    real_connect_ex = socket.socket.connect_ex

    def guard(address: Any) -> None:
        attempts.append(address)
        if not _is_loopback(address):
            raise AssertionError(f"test contacted a non-loopback host: {address!r}")

    def connect(self: socket.socket, address: Any) -> None:
        guard(address)
        real_connect(self, address)

    def connect_ex(self: socket.socket, address: Any) -> int:
        guard(address)
        return real_connect_ex(self, address)

    monkeypatch.setattr(socket.socket, "connect", connect)
    monkeypatch.setattr(socket.socket, "connect_ex", connect_ex)
    yield attempts
    external = [a for a in attempts if not _is_loopback(a)]
    assert not external, f"non-loopback connections: {external!r}"


@pytest.fixture(autouse=True)
def development_environment(monkeypatch: pytest.MonkeyPatch) -> None:
    """Default tests to development so `create_app()` and `startup()` need no signing secret.
    Tests that exercise production pass `APP_ENV=production` and a test secret explicitly."""
    monkeypatch.setenv("APP_ENV", "development")
