"""Build the application with a manual clock, a fake runnable and test settings."""

from __future__ import annotations

from typing import Any

from fastapi import FastAPI

from rvr_server.adapters.passthrough import PassthroughRunnable
from rvr_server.app import create_app
from rvr_server.clock import ManualClock
from rvr_server.registry import SessionRegistry
from rvr_server.settings import Settings

TEST_ORIGIN = "http://allowed.test"
TEST_KEY = "test-provider-key"

_APP_ARGS = ("adapter", "clock", "registry")


def make_app(**overrides: Any) -> FastAPI:
    """``adapter``, ``clock`` and ``registry`` go to ``create_app``; other keywords override the
    test ``Settings``. The default adapter is a ``PassthroughRunnable`` and the default clock a
    ``ManualClock``. Pass ``adapter=None`` explicitly to use the real chain (built in the lifespan).
    """
    values: dict[str, Any] = {
        "restoration_provider": "replicate",
        "replicate_api_token": TEST_KEY,
        "allowed_origins": [TEST_ORIGIN],
    }
    app_args: dict[str, Any] = {
        "adapter": PassthroughRunnable(),
        "clock": ManualClock(),
        "registry": SessionRegistry(),
    }
    for name, value in overrides.items():
        (app_args if name in _APP_ARGS else values)[name] = value
    return create_app(Settings(**values), **app_args)
