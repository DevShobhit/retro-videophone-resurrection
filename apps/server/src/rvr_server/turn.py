"""TURN credential providers: ``TurnProvider``, ``HmacTurnProvider``, ``StaticTurnProvider``."""

from __future__ import annotations

import base64
import hashlib
import hmac
from typing import Protocol

from pydantic import SecretStr

from rvr_server.models.restoration import IceServer
from rvr_server.settings import Settings


class TurnProvider(Protocol):
    def ice_servers(self, participant_id: str, now_s: float) -> list[IceServer]:
        """ICE server entries for ``participant_id``. ``now_s`` is wall-clock epoch seconds."""
        ...


def split_urls(value: str | None) -> list[str]:
    """Split a comma-separated URL list, dropping blanks."""
    return [item.strip() for item in (value or "").split(",") if item.strip()]


class HmacTurnProvider:
    """TURN REST credentials (coturn use-auth-secret): username ``<expiry>:<participant>``."""

    def __init__(self, urls: list[str], shared_secret: SecretStr, ttl_s: int) -> None:
        self.urls = list(urls)
        self._secret = shared_secret
        self.ttl_s = ttl_s

    def __repr__(self) -> str:
        return f"HmacTurnProvider(urls={self.urls!r}, ttl_s={self.ttl_s})"

    def ice_servers(self, participant_id: str, now_s: float) -> list[IceServer]:
        expiry = int(now_s) + self.ttl_s
        username = f"{expiry}:{participant_id}"
        digest = hmac.new(
            self._secret.get_secret_value().encode(), username.encode(), hashlib.sha1
        ).digest()
        return [
            IceServer(
                urls=self.urls, username=username, credential=base64.b64encode(digest).decode()
            )
        ]


class StaticTurnProvider:
    """Fixed ``TURN_USERNAME`` and ``TURN_CREDENTIAL`` (Metered or Twilio static credentials)."""

    def __init__(self, urls: list[str], username: str, credential: SecretStr) -> None:
        self.urls = list(urls)
        self.username = username
        self._credential = credential

    def __repr__(self) -> str:
        return f"StaticTurnProvider(urls={self.urls!r}, username={self.username!r})"

    def ice_servers(self, participant_id: str, now_s: float) -> list[IceServer]:
        return [
            IceServer(
                urls=self.urls,
                username=self.username,
                credential=self._credential.get_secret_value(),
            )
        ]


class NoTurnProvider:
    """Used when no TURN variables are set: ``/ice`` returns an empty list."""

    def ice_servers(self, participant_id: str, now_s: float) -> list[IceServer]:
        return []


def build_turn_provider(settings: Settings) -> TurnProvider:
    """HMAC when ``TURN_URLS`` and ``TURN_SHARED_SECRET`` are set, else static when
    ``TURN_URLS``, ``TURN_USERNAME`` and ``TURN_CREDENTIAL`` are set, else none."""
    urls = split_urls(settings.turn_urls)
    secret = settings.turn_shared_secret
    credential = settings.turn_credential
    if urls and secret is not None and secret.get_secret_value():
        return HmacTurnProvider(urls, secret, settings.turn_ttl_seconds)
    if urls and settings.turn_username and credential is not None and credential.get_secret_value():
        return StaticTurnProvider(urls, settings.turn_username, credential)
    return NoTurnProvider()
