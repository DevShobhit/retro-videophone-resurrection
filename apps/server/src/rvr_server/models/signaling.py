"""Signaling wire models and the shared ``WireModel`` base."""

from __future__ import annotations

from enum import StrEnum
from typing import Annotated, Literal

from pydantic import BaseModel, ConfigDict, StringConstraints
from pydantic.alias_generators import to_camel


class WireModel(BaseModel):
    """Base for every model that crosses the wire: frozen, camelCase aliases, no extra fields."""

    model_config = ConfigDict(
        frozen=True, extra="forbid", alias_generator=to_camel, populate_by_name=True
    )


class SignalType(StrEnum):
    OFFER = "OFFER"
    ANSWER = "ANSWER"
    ICE = "ICE"
    DECLINE = "DECLINE"
    HANGUP = "HANGUP"


Id = Annotated[str, StringConstraints(min_length=1, max_length=64, pattern=r"^[A-Za-z0-9._:-]+$")]


class SignalMessage(WireModel):
    type: SignalType
    session_id: Id
    from_participant: Id
    to_participant: Id
    payload: Annotated[str, StringConstraints(max_length=65_536)]  # SDP or ICE JSON, never media
    display_name: Annotated[str, StringConstraints(max_length=64)] | None = None


class SignalError(WireModel):
    type: Literal["ERROR"] = "ERROR"
    error_code: int
    message: str
    session_id: str | None = None


class TokenMessage(WireModel):
    """Server-to-client Session_Token delivery; never routed through the hub."""

    type: Literal["SESSION_TOKEN"] = "SESSION_TOKEN"
    token: str
    expires_at: int  # unix seconds, ``expiresAt`` on the wire


ERR_UNKNOWN_PARTICIPANT = 4404
ERR_SPOOFED_SENDER = 4403
WS_POLICY_VIOLATION = 1008  # rejected handshake or duplicate participant
REPLACED_REASON = "replaced by a new connection"  # close reason for a taken-over connection
WS_INVALID_PAYLOAD = 1007  # frame that is not a valid SignalMessage
