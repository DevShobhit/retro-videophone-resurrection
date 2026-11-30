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
TEST_SIGNING_SECRET = "test-signing-secret-0123456789abcdef"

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
        "app_env": "production",
        "signing_secret": TEST_SIGNING_SECRET,
        "trusted_proxy": False,
        # Test-friendly limits, large enough not to trip unrelated tests.
        "ice_rate_limit_per_min": 1000,
        "ice_rate_limit_burst": 1000,
        "message_rate_limit_per_s": 1000,
        "message_rate_limit_burst": 1000,
        "connection_cap_per_ip": 100,
        "connection_cap_global": 1000,
    }
    app_args: dict[str, Any] = {
        "adapter": PassthroughRunnable(),
        "clock": ManualClock(),
        "registry": SessionRegistry(),
    }
    for name, value in overrides.items():
        (app_args if name in _APP_ARGS else values)[name] = value
    return create_app(Settings(**values), **app_args)
