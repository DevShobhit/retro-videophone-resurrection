"""Session-scoped fake provider HTTP server that records every request."""

from __future__ import annotations

from collections.abc import Iterator

import pytest
from pytest_httpserver import HTTPServer
from werkzeug.wrappers import Request


class ProviderServer:
    """Wraps a `pytest-httpserver` instance and exposes recorded requests."""

    def __init__(self, server: HTTPServer) -> None:
        self.server = server

    @property
    def url(self) -> str:
        return self.server.url_for("")

    def url_for(self, path: str) -> str:
        return self.server.url_for(path)

    @property
    def requests(self) -> list[Request]:
        return [request for request, _ in self.server.log]

    def clear(self) -> None:
        """Drop recorded requests, registered handlers, and handler errors."""
        self.server.clear()


@pytest.fixture(scope="session")
def provider_server() -> Iterator[ProviderServer]:
    server = HTTPServer(host="127.0.0.1", port=0)
    server.start()
    try:
        yield ProviderServer(server)
    finally:
        server.stop()
