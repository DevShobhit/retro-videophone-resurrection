"""Restoration proxy wire models."""

from __future__ import annotations

from collections.abc import Mapping
from enum import StrEnum
from typing import Annotated, Literal, Self

from pydantic import Field, StringConstraints

from rvr_server.models.signaling import WireModel


class ProxyErrorCode(StrEnum):
    MALFORMED_REQUEST = "MALFORMED_REQUEST"  # 400
    PAYLOAD_TOO_LARGE = "PAYLOAD_TOO_LARGE"  # 413
    UNKNOWN_SESSION = "UNKNOWN_SESSION"  # 404
    RATE_LIMITED = "RATE_LIMITED"  # 429, with Retry-After
    RESTORATION_UNAVAILABLE = "RESTORATION_UNAVAILABLE"  # 503
    PROVIDER_ERROR = "PROVIDER_ERROR"  # 502
    PROVIDER_TIMEOUT = "PROVIDER_TIMEOUT"  # 504
    INTERNAL_ERROR = "INTERNAL_ERROR"  # 500


class ProxyErrorBody(WireModel):
    code: ProxyErrorCode
    message: str
    retry_after_sec: int | None = None


class PublicRestorationConfig(WireModel):
    """The only configuration object served to the browser. Holds no secrets."""

    latency_budget_ms: float
    sampling_rate_fps: float
    rate_limit_per_min: int
    audio_clip_seconds: float
    available: bool


class RestoreHeaders(WireModel):
    """Validated ``X-Session-Id`` and ``X-Frame-Seq`` / ``X-Clip-Seq`` request headers."""

    session_id: Annotated[str, StringConstraints(min_length=1)]
    seq: Annotated[int, Field(ge=0, strict=True)]

    @classmethod
    def parse(cls, headers: Mapping[str, str], kind: Literal["frame", "audio"]) -> Self:
        """Build from request headers. Raises ``ValidationError`` on any bad value."""
        seq_name = "X-Frame-Seq" if kind == "frame" else "X-Clip-Seq"
        lowered = {k.lower(): v for k, v in headers.items()}
        raw_seq = lowered.get(seq_name.lower(), "")
        seq: int | str = (
            int(raw_seq) if raw_seq.strip().isascii() and raw_seq.strip().isdigit() else raw_seq
        )
        return cls.model_validate({"sessionId": lowered.get("x-session-id", ""), "seq": seq})


class IceServer(WireModel):
    urls: list[str]
    username: str | None = None
    credential: str | None = None


class IceServersResponse(WireModel):
    ice_servers: list[IceServer]
