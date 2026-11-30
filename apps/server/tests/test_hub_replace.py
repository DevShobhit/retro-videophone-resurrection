"""Smoke tests for ``SignalingHub.replace`` (held-id takeover)."""

from __future__ import annotations

from rvr_server.hub import SignalingHub
from rvr_server.registry import SessionRegistry


def test_replace_unheld_returns_none() -> None:
    hub = SignalingHub(SessionRegistry())
    assert hub.replace("a") is None


def test_replace_swaps_registration_and_keeps_one_connection() -> None:
    hub = SignalingHub(SessionRegistry())
    old = hub.try_register("a")
    assert old is not None
    result = hub.replace("a")
    assert result is not None
    new, returned_old = result
    assert returned_old is old and old.replaced and not new.replaced
    assert hub.get("a") is new
    assert hub.try_register("a") is None
    hub.unregister(old)
    assert hub.get("a") is new
