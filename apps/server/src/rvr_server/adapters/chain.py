"""Restoration chain factory and proxy error mapping.

Public API (used by the proxy router):

- ``build_restoration_chain(settings, session, clock)`` returns a ``Runnable[RestorationRequest,
  RestorationResult]`` for the usable Provider_Chain (``settings.usable_chain()``). Each leg is a
  ``GuardedRunnable`` inside ``with_retry`` (``TransientProviderError`` only, no sleep), and legs
  are joined with ``with_fallbacks`` on ``ProviderError``. One ``anyio.CapacityLimiter`` sized by
  ``PROVIDER_MAX_CONCURRENCY`` is shared by all legs. Raises ``ValueError`` when no provider
  is usable.
- ``RESTORATION_CONFIG`` is the config to pass to ``ainvoke``: no callbacks, tags, or metadata.
  Never pass ``max_concurrency`` or ``configurable``.
- ``map_restoration_error(exc)`` returns ``(ProxyErrorCode, http_status)``:
  ``BudgetExhausted``/``TimeoutError`` -> 504, ``ProviderError`` -> 502, anything else
  (including ``LangChainException``) -> 500 with ``INTERNAL_ERROR_MESSAGE``.
"""

from __future__ import annotations

import aiohttp
import anyio
from langchain_core.runnables import Runnable, RunnableConfig

from rvr_server.adapters.base import (
    BudgetExhausted,
    ProviderError,
    RestorationRequest,
    RestorationResult,
    TransientProviderError,
)
from rvr_server.adapters.guard import GuardedRunnable
from rvr_server.adapters.registry import MODEL_REGISTRY
from rvr_server.clock import Clock
from rvr_server.models.restoration import ProxyErrorCode
from rvr_server.settings import Settings

INTERNAL_ERROR_MESSAGE = "Internal error."

RESTORATION_CONFIG: RunnableConfig = {"callbacks": [], "tags": [], "metadata": {}}


def build_restoration_chain(
    settings: Settings, session: aiohttp.ClientSession, clock: Clock
) -> Runnable[RestorationRequest, RestorationResult]:
    providers, _dropped = settings.usable_chain()
    if not providers:
        raise ValueError("no usable restoration provider is configured")
    slots = anyio.CapacityLimiter(settings.provider_max_concurrency)
    legs: list[Runnable[RestorationRequest, RestorationResult]] = []
    for provider in providers:
        leaf = MODEL_REGISTRY[provider].factory(settings, session, clock)
        guarded = GuardedRunnable(leaf, clock, slots)
        legs.append(
            guarded.with_retry(
                retry_if_exception_type=(TransientProviderError,),
                wait_exponential_jitter=False,
                stop_after_attempt=settings.provider_max_attempts,
            )
        )
    if len(legs) == 1:
        return legs[0]
    return legs[0].with_fallbacks(legs[1:], exceptions_to_handle=(ProviderError,))


def map_restoration_error(exc: BaseException) -> tuple[ProxyErrorCode, int]:
    """Proxy code and HTTP status for an exception raised by the chain."""
    if isinstance(exc, BudgetExhausted | TimeoutError):
        return ProxyErrorCode.PROVIDER_TIMEOUT, 504
    if isinstance(exc, ProviderError):
        return ProxyErrorCode.PROVIDER_ERROR, 502
    return ProxyErrorCode.INTERNAL_ERROR, 500
