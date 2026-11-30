"""Unit tests for Session_Token issue/verify (Requirements 4.2, 4.3, 5.1-5.6)."""

from __future__ import annotations

import hmac
import json

import pytest
from pydantic import SecretStr

from rvr_server import tokens
from rvr_server.tokens import TokenPayload, TokenSigner, encode, issue, verify

SECRET = SecretStr("a" * 32)
NOW = 1_000_000.0


def _token(pid: str = "alice", lifetime: int = 300) -> str:
    return encode(SECRET, issue(SECRET, pid, NOW, lifetime))


def _forge(payload: dict[str, object], secret: SecretStr = SECRET) -> str:
    body = json.dumps(payload, sort_keys=True, separators=(",", ":"))
    signed = tokens._b64url_encode(body.encode())
    return f"{signed}.{tokens._sign(secret, signed)}"


def test_round_trip_and_wire_shape() -> None:
    token = _token()
    assert token.count(".") == 1
    assert verify(SECRET, token, "alice", NOW + 10) == TokenPayload("alice", int(NOW) + 300)
    body = tokens._b64url_decode(token.split(".")[0])
    assert body == b'{"exp":1000300,"pid":"alice","v":1}'


def test_expiry_boundary() -> None:
    token = _token(lifetime=300)
    exp = int(NOW) + 300
    assert verify(SECRET, token, "alice", exp - 1) is not None
    assert verify(SECRET, token, "alice", exp) is None
    assert verify(SECRET, token, "alice", exp + 1) is None


def test_wrong_participant_rejected() -> None:
    assert verify(SECRET, _token("alice"), "bob", NOW) is None


def test_tampered_signature_and_payload_rejected() -> None:
    payload, sig = _token().split(".")
    flipped = ("A" if sig[0] != "A" else "B") + sig[1:]
    assert verify(SECRET, f"{payload}.{flipped}", "alice", NOW) is None
    other = _token("bob").split(".")[0]
    assert verify(SECRET, f"{other}.{sig}", "bob", NOW) is None


def test_wrong_secret_rejected() -> None:
    assert verify(SecretStr("b" * 32), _token(), "alice", NOW) is None


@pytest.mark.parametrize(
    "bad",
    [
        "",
        ".",
        "abc",
        "a.b.c",
        "....",
        "\u00e9.\u00e9",
        "!!!.???",
        _forge({"pid": "alice", "exp": NOW + 99, "v": 2}),
        _forge({"pid": "alice", "exp": "9999999999", "v": 1}),
        _forge({"pid": "alice", "exp": True, "v": 1}),
        _forge({"pid": 5, "exp": 9999999999, "v": 1}),
        _forge({"exp": 9999999999, "v": 1}),
        _forge({"pid": "alice", "exp": 1.5e10, "v": 1}),
    ],
)
def test_malformed_inputs_return_none(bad: str) -> None:
    assert verify(SECRET, bad, "alice", NOW) is None


def test_validly_signed_non_object_payload_returns_none() -> None:
    signed = tokens._b64url_encode(b"[1,2]")
    token = f"{signed}.{tokens._sign(SECRET, signed)}"
    assert verify(SECRET, token, "alice", NOW) is None


def test_compare_digest_is_used(monkeypatch: pytest.MonkeyPatch) -> None:
    calls: list[tuple[object, object]] = []
    real = hmac.compare_digest

    def spy(a: bytes, b: bytes) -> bool:
        calls.append((a, b))
        return real(a, b)

    monkeypatch.setattr(hmac, "compare_digest", spy)
    assert verify(SECRET, _token(), "alice", NOW) is not None
    assert len(calls) == 1


def test_token_signer_wraps_issue_and_verify() -> None:
    signer = TokenSigner(SECRET, 60)
    payload, token = signer.issue_and_encode("alice", NOW)
    assert payload == TokenPayload("alice", int(NOW) + 60)
    assert signer.verify(token, "alice", NOW) == payload
    assert signer.verify(token, "bob", NOW) is None
    assert signer.verify(token, "alice", NOW + 60) is None
