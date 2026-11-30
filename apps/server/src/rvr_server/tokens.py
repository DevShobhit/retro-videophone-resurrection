"""Session_Token signing and verification (HMAC-SHA256, standard library only).

Wire format: ``<b64url(json)>.<b64url(hmac_sha256(secret, b64url(json)))>`` where the JSON is
``{"exp": <unix seconds>, "pid": "<participant id>", "v": 1}`` with sorted keys, no whitespace.
"""

from __future__ import annotations

import base64
import hashlib
import hmac
import json
from dataclasses import dataclass

from pydantic import SecretStr

TOKEN_VERSION = 1


@dataclass(frozen=True)
class TokenPayload:
    participant_id: str
    expires_at: int  # unix seconds


def _b64url_encode(data: bytes) -> str:
    return base64.urlsafe_b64encode(data).decode().rstrip("=")


def _b64url_decode(text: str) -> bytes:
    pad = "=" * (-len(text) % 4)
    return base64.urlsafe_b64decode(text + pad)


def _sign(secret: SecretStr, signed_part: str) -> str:
    digest = hmac.new(
        secret.get_secret_value().encode(), signed_part.encode(), hashlib.sha256
    ).digest()
    return _b64url_encode(digest)


def issue(secret: SecretStr, participant_id: str, now_s: float, lifetime_s: int) -> TokenPayload:
    """Return the payload; callers needing the wire string use ``encode``."""
    return TokenPayload(participant_id=participant_id, expires_at=int(now_s) + lifetime_s)


def encode(secret: SecretStr, payload: TokenPayload) -> str:
    body = json.dumps(
        {"pid": payload.participant_id, "exp": payload.expires_at, "v": TOKEN_VERSION},
        sort_keys=True,
        separators=(",", ":"),
    )
    signed_part = _b64url_encode(body.encode())
    return f"{signed_part}.{_sign(secret, signed_part)}"


def verify(secret: SecretStr, token: str, participant_id: str, now_s: float) -> TokenPayload | None:
    """None for every failure (malformed, bad signature, expired, wrong id); never raises."""
    try:
        signed_part, presented_sig = token.split(".", 1)
        expected_sig = _sign(secret, signed_part)
        if not hmac.compare_digest(expected_sig.encode(), presented_sig.encode()):
            return None
        data = json.loads(_b64url_decode(signed_part))
        if data.get("v") != TOKEN_VERSION:
            return None
        pid, exp = data["pid"], data["exp"]
        if not isinstance(pid, str) or isinstance(exp, bool) or not isinstance(exp, int):
            return None
    except (ValueError, KeyError, UnicodeError, TypeError, AttributeError):
        return None
    if pid != participant_id or exp <= int(now_s):
        return None
    return TokenPayload(participant_id=pid, expires_at=exp)


class TokenSigner:
    """Binds the signing secret and lifetime so routers never unwrap ``SecretStr``."""

    def __init__(self, secret: SecretStr, lifetime_s: int) -> None:
        self._secret = secret
        self._lifetime_s = lifetime_s

    def issue_and_encode(self, participant_id: str, now_s: float) -> tuple[TokenPayload, str]:
        payload = issue(self._secret, participant_id, now_s, self._lifetime_s)
        return payload, encode(self._secret, payload)

    def verify(self, token: str, participant_id: str, now_s: float) -> TokenPayload | None:
        return verify(self._secret, token, participant_id, now_s)
