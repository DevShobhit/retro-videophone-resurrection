"""``GET /ice``: time-limited or static TURN credentials."""

from __future__ import annotations

import time
from collections.abc import Callable
from typing import Annotated

from fastapi import APIRouter, Query

from rvr_server.models.restoration import IceServersResponse
from rvr_server.models.signaling import Id
from rvr_server.turn import TurnProvider


def create_ice_router(
    provider: TurnProvider | Callable[[], TurnProvider],
    now_s: Callable[[], float] = time.time,
) -> APIRouter:
    """Router for ``GET /ice?participantId=...``.

    ``provider`` may be a provider or a zero-argument callable that returns the current one, so
    the app factory can read it from ``AppState`` per request. ``now_s`` returns epoch seconds
    and is injectable for tests.
    """
    router = APIRouter()

    def current() -> TurnProvider:
        return provider() if callable(provider) else provider

    @router.get("/ice", response_model=IceServersResponse, response_model_by_alias=True)
    async def get_ice(
        participant_id: Annotated[Id, Query(alias="participantId")],
    ) -> IceServersResponse:
        return IceServersResponse(ice_servers=current().ice_servers(participant_id, now_s()))

    return router
