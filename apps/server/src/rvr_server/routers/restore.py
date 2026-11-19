"""The ``/restore/*`` routes of the Restoration_Proxy.

``create_restore_router`` takes its dependencies explicitly. ``register_restore_exception_handlers``
installs the app-level handlers that turn ``ProxyFailure``, request validation errors, and
unexpected exceptions into ``ProxyErrorBody`` responses. Neither builds the app (task 4.3 does).

Each endpoint has one gate dependency that runs the checks in a fixed order, so the order does not
depend on how FastAPI validates parameters: availability (503), content length and streamed body
limit (413), headers, content type and magic bytes (400), session (404), rate limit (429). The
limiter is called once per request here and never inside the chain, so retries and fallbacks do
not change the count. Request bodies, header values, and keys are never echoed in a response.
"""

import base64
from collections.abc import AsyncIterator, Awaitable, Callable
from dataclasses import dataclass
from typing import Annotated, Any, Literal

import anyio
import structlog
from fastapi import APIRouter, Depends, FastAPI, Header, Request, Response
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from langchain_core.runnables import Runnable
from pydantic import ValidationError

from rvr_server.adapters.base import (
    PROVIDER_GRACE_MS,
    ContentType,
    RestorationKind,
    RestorationRequest,
    RestorationResult,
)
from rvr_server.adapters.chain import (
    INTERNAL_ERROR_MESSAGE,
    RESTORATION_CONFIG,
    map_restoration_error,
)
from rvr_server.clock import Clock
from rvr_server.cost import CostLedger
from rvr_server.logging import redact
from rvr_server.models.restoration import (
    ProxyErrorBody,
    ProxyErrorCode,
    PublicRestorationConfig,
    RestoreHeaders,
)
from rvr_server.ratelimit import Rejected, SlidingWindowRateLimiter
from rvr_server.registry import SessionRegistry
from rvr_server.settings import Settings

_log = structlog.get_logger("rvr_server.restore")

MALFORMED_MESSAGE = "Malformed request."
_MESSAGES: dict[ProxyErrorCode, str] = {
    ProxyErrorCode.MALFORMED_REQUEST: MALFORMED_MESSAGE,
    ProxyErrorCode.PAYLOAD_TOO_LARGE: "Payload too large.",
    ProxyErrorCode.UNKNOWN_SESSION: "Unknown session.",
    ProxyErrorCode.RATE_LIMITED: "Rate limit exceeded.",
    ProxyErrorCode.RESTORATION_UNAVAILABLE: "Restoration is unavailable.",
    ProxyErrorCode.PROVIDER_ERROR: "The restoration provider failed.",
    ProxyErrorCode.PROVIDER_TIMEOUT: "The restoration provider timed out.",
    ProxyErrorCode.INTERNAL_ERROR: INTERNAL_ERROR_MESSAGE,
}

_PNG_MAGIC = b"\x89PNG\r\n\x1a\n"
# 1x1 transparent PNG sent by ``GET /restore/health``.
HEALTH_PNG = base64.b64decode(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg=="
)


class ProxyFailure(Exception):  # noqa: N818
    """Raised by the gate and the handlers. One exception handler maps it to ``ProxyErrorBody``."""

    def __init__(
        self,
        code: ProxyErrorCode,
        status: int,
        message: str | None = None,
        retry_after_sec: int | None = None,
    ) -> None:
        self.code = code
        self.status = status
        self.message = message if message is not None else _MESSAGES[code]
        self.retry_after_sec = retry_after_sec
        super().__init__(code.value)


def _error_responses() -> dict[int | str, dict[str, Any]]:
    descriptions = {
        400: "MALFORMED_REQUEST",
        404: "UNKNOWN_SESSION",
        413: "PAYLOAD_TOO_LARGE",
        429: "RATE_LIMITED, with a Retry-After header",
        500: "INTERNAL_ERROR",
        502: "PROVIDER_ERROR",
        503: "RESTORATION_UNAVAILABLE",
        504: "PROVIDER_TIMEOUT",
    }
    return {
        status: {"model": ProxyErrorBody, "description": text}
        for status, text in descriptions.items()
    }


def _failure_response(failure: ProxyFailure, secrets: list[str]) -> JSONResponse:
    body = ProxyErrorBody(
        code=failure.code,
        message=redact(failure.message, secrets),
        retry_after_sec=failure.retry_after_sec,
    )
    headers = (
        {"Retry-After": str(failure.retry_after_sec)}
        if failure.retry_after_sec is not None
        else None
    )
    return JSONResponse(
        body.model_dump(mode="json", by_alias=True, exclude_none=True),
        status_code=failure.status,
        headers=headers,
    )


def register_restore_exception_handlers(
    app: FastAPI, secrets: Callable[[], list[str]] | list[str] = lambda: []
) -> None:
    """Install the three handlers. ``secrets`` is a list or a callable returning one."""

    def current() -> list[str]:
        return secrets() if callable(secrets) else secrets

    async def on_failure(_request: Request, exc: Exception) -> Response:
        assert isinstance(exc, ProxyFailure)
        return _failure_response(exc, current())

    async def on_validation(_request: Request, _exc: Exception) -> Response:
        return _failure_response(
            ProxyFailure(ProxyErrorCode.MALFORMED_REQUEST, 400, MALFORMED_MESSAGE), current()
        )

    async def on_unexpected(_request: Request, exc: Exception) -> Response:
        _log.error("unexpected error", error_type=type(exc).__name__)
        return _failure_response(
            ProxyFailure(ProxyErrorCode.INTERNAL_ERROR, 500, INTERNAL_ERROR_MESSAGE), current()
        )

    app.add_exception_handler(ProxyFailure, on_failure)
    app.add_exception_handler(RequestValidationError, on_validation)
    app.add_exception_handler(Exception, on_unexpected)


@dataclass(frozen=True)
class GateResult:
    headers: RestoreHeaders
    body: bytes


Kind = Literal["frame", "audio", "health"]
_TYPES: dict[str, ContentType] = {"frame": "image/png", "audio": "audio/wav", "health": "image/png"}


def _valid_magic(kind: str, body: bytes) -> bool:
    if kind == "audio":
        return len(body) >= 12 and body[:4] == b"RIFF" and body[8:12] == b"WAVE"
    return body.startswith(_PNG_MAGIC)


async def _read_limited(stream: AsyncIterator[bytes], limit: int) -> bytes:
    chunks: list[bytes] = []
    total = 0
    async for chunk in stream:
        total += len(chunk)
        if total > limit:
            raise ProxyFailure(ProxyErrorCode.PAYLOAD_TOO_LARGE, 413)
        chunks.append(chunk)
    return b"".join(chunks)


def create_restore_router(
    *,
    chain: Runnable[RestorationRequest, RestorationResult] | None,
    limiter: SlidingWindowRateLimiter,
    registry: SessionRegistry,
    ledger: CostLedger,
    clock: Clock,
    settings: Settings,
) -> APIRouter:
    """Router for ``/restore/{config,frame,audio,health}``.

    ``chain`` is the Restoration_Adapter (``build_restoration_chain``) or ``None`` in
    Unavailable mode. The proxy is also unavailable when ``settings`` reports no usable key.
    """
    router = APIRouter(prefix="/restore")
    public = settings.to_public()
    budget_ms = settings.latency_budget_ms
    limit = settings.max_payload_bytes

    def gate_for(kind: Kind) -> Callable[..., Awaitable[GateResult]]:
        async def gate(request: Request) -> GateResult:
            if chain is None or not public.available:
                raise ProxyFailure(ProxyErrorCode.RESTORATION_UNAVAILABLE, 503)
            declared = request.headers.get("content-length", "")
            if declared.isascii() and declared.isdigit() and int(declared) > limit:
                raise ProxyFailure(ProxyErrorCode.PAYLOAD_TOO_LARGE, 413)
            body = b"" if kind == "health" else await _read_limited(request.stream(), limit)
            try:
                if kind == "health":
                    sid = request.headers.get("x-session-id", "")
                    headers = RestoreHeaders.model_validate({"sessionId": sid, "seq": 0})
                else:
                    headers = RestoreHeaders.parse(request.headers, kind)
            except ValidationError:
                raise ProxyFailure(ProxyErrorCode.MALFORMED_REQUEST, 400) from None
            if kind == "health":
                body = HEALTH_PNG
            else:
                media_type = request.headers.get("content-type", "").split(";")[0].strip().lower()
                if media_type != _TYPES[kind] or not _valid_magic(kind, body):
                    raise ProxyFailure(ProxyErrorCode.MALFORMED_REQUEST, 400)
            if not registry.is_active(headers.session_id):
                raise ProxyFailure(ProxyErrorCode.UNKNOWN_SESSION, 404)
            decision = limiter.try_acquire(headers.session_id)
            if isinstance(decision, Rejected):
                raise ProxyFailure(
                    ProxyErrorCode.RATE_LIMITED, 429, retry_after_sec=decision.retry_after_sec
                )
            ledger.start_session(headers.session_id)
            return GateResult(headers, body)

        return gate

    async def restore(kind: RestorationKind, content_type: ContentType, g: GateResult) -> Response:
        assert chain is not None
        req = RestorationRequest(
            kind=kind,
            payload=g.body,
            content_type=content_type,
            deadline_ms=clock.now_ms() + budget_ms,
        )
        try:
            with anyio.fail_after((budget_ms + PROVIDER_GRACE_MS) / 1000.0):
                result = await chain.ainvoke(req, RESTORATION_CONFIG)
        except Exception as exc:
            code, status = map_restoration_error(exc)
            _log.warning("restoration failed", code=code.value, error_type=type(exc).__name__)
            raise ProxyFailure(code, status) from None
        return Response(content=result.payload, media_type=result.content_type)

    responses = _error_responses()
    session_header = Header(alias="X-Session-Id", description="Active session id.")

    @router.get("/config", response_model=PublicRestorationConfig, response_model_by_alias=True)
    async def get_config() -> PublicRestorationConfig:
        return public

    @router.post(
        "/frame",
        responses={200: {"content": {"image/png": {}}}, **responses},
        openapi_extra={
            "requestBody": {
                "required": True,
                "content": {"image/png": {"schema": {"type": "string", "format": "binary"}}},
            }
        },
    )
    async def post_frame(
        g: Annotated[GateResult, Depends(gate_for("frame"))],
        x_session_id: Annotated[str | None, session_header] = None,
        x_frame_seq: Annotated[str | None, Header(alias="X-Frame-Seq")] = None,
    ) -> Response:
        return await restore(RestorationKind.FRAME, "image/png", g)

    @router.post(
        "/audio",
        responses={200: {"content": {"audio/wav": {}}}, **responses},
        openapi_extra={
            "requestBody": {
                "required": True,
                "content": {"audio/wav": {"schema": {"type": "string", "format": "binary"}}},
            }
        },
    )
    async def post_audio(
        g: Annotated[GateResult, Depends(gate_for("audio"))],
        x_session_id: Annotated[str | None, session_header] = None,
        x_clip_seq: Annotated[str | None, Header(alias="X-Clip-Seq")] = None,
    ) -> Response:
        return await restore(RestorationKind.AUDIO, "audio/wav", g)

    @router.get("/health", responses={200: {"description": "Restoration path works."}, **responses})
    async def get_health(
        g: Annotated[GateResult, Depends(gate_for("health"))],
        x_session_id: Annotated[str | None, session_header] = None,
    ) -> Response:
        await restore(RestorationKind.FRAME, "image/png", g)
        return JSONResponse({"status": "ok"})

    return router
