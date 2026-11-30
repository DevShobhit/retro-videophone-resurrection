"""``GET /ice``: time-limited or static TURN credentials, behind rate limit and Session_Token.

Order (Requirements 7, 8): resolve the Client_IP, apply the ICE rate limit (429 with
``Retry-After``), then verify ``Authorization: Bearer <token>`` bound to ``participantId`` (401,
one fixed body for every cause), then ask the TURN provider. A rejection never reaches the
provider and never carries ``iceServers``. Neither the token nor a TURN credential is logged.
"""

from __future__ import annotations

import time
from collections.abc import Callable
from typing import TYPE_CHECKING, Annotated, Any

from fastapi import APIRouter, Header, Query, Request
from fastapi.responses import JSONResponse
from pydantic import BaseModel

from rvr_server.clientip import client_ip_of
from rvr_server.models.restoration import IceServersResponse
from rvr_server.models.signaling import Id
from rvr_server.ratelimit import Rejected

if TYPE_CHECKING:
    from rvr_server.app import AppState

UNAUTHORIZED_DETAIL = "invalid or expired session token"
RATE_LIMITED_DETAIL = "rate limit exceeded"
_BEARER = "bearer "


class IceErrorBody(BaseModel):
    """Body of the 401 and 429 responses."""

    detail: str


def _bearer_token(authorization: str | None) -> str | None:
    if authorization is None or authorization[: len(_BEARER)].lower() != _BEARER:
        return None
    token = authorization[len(_BEARER) :].strip()
    return token or None


def create_ice_router(
    state_of: Callable[[], AppState],
    now_s: Callable[[], float] = time.time,
) -> APIRouter:
    """Router for ``GET /ice?participantId=...``.

    ``state_of`` returns the current ``AppState`` per request (limiter, signer, TURN provider,
    clock, ``trusted_proxy``). ``now_s`` is the wall clock for TURN credential expiry and is
    injectable for tests; token expiry uses ``AppState.clock``, as the signaling route does.
    """
    router = APIRouter()
    responses: dict[int | str, dict[str, Any]] = {
        401: {"model": IceErrorBody, "description": "Missing, malformed, expired or wrong token"},
        429: {"model": IceErrorBody, "description": "Rate limited, with a Retry-After header"},
    }

    @router.get(
        "/ice",
        response_model=IceServersResponse,
        response_model_by_alias=True,
        responses=responses,
    )
    async def get_ice(
        request: Request,
        participant_id: Annotated[Id, Query(alias="participantId")],
        authorization: Annotated[str | None, Header()] = None,
    ) -> IceServersResponse | JSONResponse:
        state = state_of()
        client_ip = client_ip_of(request, state.trusted_proxy) or "unknown"
        acquired = state.ice_limiter.try_acquire(client_ip)
        if isinstance(acquired, Rejected):
            return JSONResponse(
                {"detail": RATE_LIMITED_DETAIL},
                status_code=429,
                headers={"Retry-After": str(acquired.retry_after_sec)},
            )
        token = _bearer_token(authorization)
        if token is None or (
            state.token_signer.verify(token, participant_id, state.clock.now_ms() / 1000.0) is None
        ):
            return JSONResponse({"detail": UNAUTHORIZED_DETAIL}, status_code=401)
        return IceServersResponse(
            ice_servers=state.turn_provider.ice_servers(participant_id, now_s())
        )

    return router
