"""In-house ASGI driver for HTTP and WebSocket scopes. No httpx or Starlette TestClient."""

from __future__ import annotations

import asyncio
import contextlib
from collections.abc import AsyncIterator, Iterable, MutableMapping
from dataclasses import dataclass, field
from typing import Any

Scope = MutableMapping[str, Any]
Message = MutableMapping[str, Any]


@dataclass
class HttpResponse:
    status: int
    headers: list[tuple[bytes, bytes]]
    body: bytes

    def header(self, name: str) -> str | None:
        key = name.lower().encode()
        for k, v in self.headers:
            if k.lower() == key:
                return v.decode("latin-1")
        return None

    def json(self) -> Any:
        import json

        return json.loads(self.body)


def _headers(headers: Iterable[tuple[str, str]] | None) -> list[tuple[bytes, bytes]]:
    return [(k.lower().encode("latin-1"), v.encode("latin-1")) for k, v in headers or ()]


async def http_request(
    app: Any,
    method: str,
    path: str,
    *,
    headers: Iterable[tuple[str, str]] | None = None,
    body: bytes = b"",
    query: str = "",
    client: tuple[str, int] = ("127.0.0.1", 50000),
) -> HttpResponse:
    scope: Scope = {
        "type": "http",
        "asgi": {"version": "3.0"},
        "http_version": "1.1",
        "method": method.upper(),
        "scheme": "http",
        "path": path,
        "raw_path": path.encode(),
        "query_string": query.encode(),
        "root_path": "",
        "headers": _headers(headers),
        "client": client,
        "server": ("testserver", 80),
    }
    sent = False

    async def receive() -> Message:
        nonlocal sent
        if not sent:
            sent = True
            return {"type": "http.request", "body": body, "more_body": False}
        await asyncio.Event().wait()
        raise AssertionError("unreachable")

    status = 0
    resp_headers: list[tuple[bytes, bytes]] = []
    chunks: list[bytes] = []

    async def send(message: Message) -> None:
        nonlocal status, resp_headers
        if message["type"] == "http.response.start":
            status = message["status"]
            resp_headers = list(message.get("headers", []))
        elif message["type"] == "http.response.body":
            chunks.append(message.get("body", b""))

    await app(scope, receive, send)
    return HttpResponse(status, resp_headers, b"".join(chunks))


class WebSocketClosed(Exception):  # noqa: N818
    def __init__(self, code: int, reason: str = "") -> None:
        super().__init__(f"websocket closed with code {code}")
        self.code = code
        self.reason = reason


@dataclass
class WebSocketSession:
    """Client side of an in-memory WebSocket connection to an ASGI app."""

    _to_app: asyncio.Queue[Message] = field(default_factory=asyncio.Queue)
    _from_app: asyncio.Queue[Message] = field(default_factory=asyncio.Queue)
    _task: asyncio.Task[None] | None = None
    accepted: bool = False
    close_code: int | None = None

    async def send_text(self, text: str) -> None:
        await self._to_app.put({"type": "websocket.receive", "text": text})

    async def send_bytes(self, data: bytes) -> None:
        await self._to_app.put({"type": "websocket.receive", "bytes": data})

    async def receive(self, timeout: float = 5.0) -> Message:
        message = await asyncio.wait_for(self._from_app.get(), timeout)
        if message["type"] == "websocket.close":
            self.close_code = message.get("code", 1000)
            raise WebSocketClosed(self.close_code, message.get("reason") or "")
        return message

    async def receive_text(self, timeout: float = 5.0) -> str:
        message = await self.receive(timeout)
        text = message.get("text")
        if text is None:
            raise AssertionError(f"expected a text frame, got {message!r}")
        return str(text)

    async def close(self, code: int = 1000) -> None:
        await self._to_app.put({"type": "websocket.disconnect", "code": code})


@contextlib.asynccontextmanager
async def websocket_connect(
    app: Any,
    path: str,
    *,
    headers: Iterable[tuple[str, str]] | None = None,
    query: str = "",
    client: tuple[str, int] = ("127.0.0.1", 50000),
) -> AsyncIterator[WebSocketSession]:
    session = WebSocketSession()
    scope: Scope = {
        "type": "websocket",
        "asgi": {"version": "3.0"},
        "http_version": "1.1",
        "scheme": "ws",
        "path": path,
        "raw_path": path.encode(),
        "query_string": query.encode(),
        "root_path": "",
        "headers": _headers(headers),
        "client": client,
        "server": ("testserver", 80),
        "subprotocols": [],
    }

    async def receive() -> Message:
        return await session._to_app.get()

    async def send(message: Message) -> None:
        if message["type"] == "websocket.accept":
            session.accepted = True
        else:
            await session._from_app.put(message)

    async def run() -> None:
        await app(scope, receive, send)

    session._task = asyncio.create_task(run())
    await session._to_app.put({"type": "websocket.connect"})
    try:
        yield session
    finally:
        await session.close()
        task = session._task
        try:
            await asyncio.wait_for(task, 5.0)
        except (TimeoutError, asyncio.CancelledError):
            task.cancel()
            with contextlib.suppress(asyncio.CancelledError, Exception):
                await task
