"""Security headers (pure ASGI) and the CORS setup helper."""

from __future__ import annotations

from collections.abc import Iterable
from typing import Any

from starlette.middleware.cors import CORSMiddleware
from starlette.types import ASGIApp, Message, Receive, Scope, Send

CSP = b"default-src 'none'; frame-ancestors 'none'"
_DOCS_PATHS = frozenset({"/docs", "/redoc"})
_NO_STORE_EXACT = frozenset({"/ice"})
_BASE_HEADERS: tuple[tuple[bytes, bytes], ...] = (
    (b"x-content-type-options", b"nosniff"),
    (b"referrer-policy", b"no-referrer"),
    (b"x-frame-options", b"DENY"),
    (b"strict-transport-security", b"max-age=15552000"),
)
CORS_ALLOW_METHODS = ["GET", "POST", "OPTIONS"]
CORS_ALLOW_HEADERS = ["Authorization", "Content-Type", "X-Session-Id", "X-Frame-Seq", "X-Clip-Seq"]
CORS_EXPOSE_HEADERS = ["Retry-After"]


class SecurityHeadersMiddleware:
    """Adds the security headers to every HTTP response."""

    def __init__(self, app: ASGIApp, app_env: str) -> None:
        self.app = app
        self._app_env = app_env

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return
        path: str = scope.get("path", "")
        extra = list(_BASE_HEADERS)
        if not (path in _DOCS_PATHS and self._app_env == "development"):
            extra.append((b"content-security-policy", CSP))
        if path in _NO_STORE_EXACT or path == "/restore" or path.startswith("/restore/"):
            extra.append((b"cache-control", b"no-store"))
        names = {name for name, _ in extra}

        async def send_with_headers(message: Message) -> None:
            if message["type"] == "http.response.start":
                kept = [(k, v) for k, v in message.get("headers", []) if k.lower() not in names]
                message = {**message, "headers": [*kept, *extra]}
            await send(message)

        await self.app(scope, receive, send_with_headers)


def add_cors(app: Any, allowed_origins: Iterable[str]) -> None:
    """Install Starlette ``CORSMiddleware`` limited to ``allowed_origins`` (empty allows none)."""
    app.add_middleware(
        CORSMiddleware,
        allow_origins=list(allowed_origins),
        allow_methods=CORS_ALLOW_METHODS,
        allow_headers=CORS_ALLOW_HEADERS,
        expose_headers=CORS_EXPOSE_HEADERS,
    )


__all__ = ["SecurityHeadersMiddleware", "add_cors"]
