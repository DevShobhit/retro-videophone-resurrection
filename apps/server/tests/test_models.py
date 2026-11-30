import json

import pytest
from pydantic import ValidationError

from rvr_server.models.restoration import (
    IceServer,
    IceServersResponse,
    ProxyErrorBody,
    ProxyErrorCode,
    RestoreHeaders,
)
from rvr_server.models.signaling import (
    ERR_SPOOFED_SENDER,
    ERR_UNKNOWN_PARTICIPANT,
    SignalError,
    SignalMessage,
    SignalType,
    TokenMessage,
)

VALID = {
    "type": "OFFER",
    "sessionId": "s1",
    "fromParticipant": "a",
    "toParticipant": "b",
    "payload": "sdp",
}


def test_signal_message_round_trip_camel_case() -> None:
    msg = SignalMessage.model_validate(VALID)
    assert msg.type is SignalType.OFFER
    dumped = msg.model_dump(by_alias=True, mode="json")
    assert dumped["fromParticipant"] == "a"
    assert SignalMessage.model_validate_json(msg.model_dump_json(by_alias=True)) == msg


@pytest.mark.parametrize(
    "patch",
    [
        {"type": "BYE"},
        {"extra": 1},
        {"sessionId": ""},
        {"sessionId": "bad id"},
        {"fromParticipant": "x" * 65},
        {"payload": "x" * 65_537},
        {"toParticipant": 5},
    ],
)
def test_signal_message_rejects_invalid(patch: dict[str, object]) -> None:
    with pytest.raises(ValidationError):
        SignalMessage.model_validate({**VALID, **patch})


def test_signal_message_is_frozen() -> None:
    msg = SignalMessage.model_validate(VALID)
    with pytest.raises(ValidationError):
        msg.payload = "x"


def test_signal_error_and_codes() -> None:
    err = SignalError(error_code=ERR_UNKNOWN_PARTICIPANT, message="no")
    assert err.model_dump(by_alias=True)["errorCode"] == 4404
    assert ERR_SPOOFED_SENDER == 4403


def test_token_message_round_trip_and_wire_names() -> None:
    msg = TokenMessage(token="t", expires_at=123)
    wire = json.loads(msg.model_dump_json(by_alias=True))
    assert wire == {"type": "SESSION_TOKEN", "token": "t", "expiresAt": 123}
    assert TokenMessage.model_validate(wire) == msg
    with pytest.raises(ValidationError):
        TokenMessage.model_validate({**wire, "expiresAt": "x"})
    with pytest.raises(ValidationError):
        SignalMessage.model_validate({**VALID, "type": "SESSION_TOKEN"})


def test_proxy_error_body_alias() -> None:
    body = ProxyErrorBody(code=ProxyErrorCode.RATE_LIMITED, message="m", retry_after_sec=3)
    assert body.model_dump(by_alias=True, mode="json")["retryAfterSec"] == 3


def test_restore_headers_parse() -> None:
    h = RestoreHeaders.parse({"x-session-id": "s", "X-Frame-Seq": "0"}, "frame")
    assert (h.session_id, h.seq) == ("s", 0)
    assert RestoreHeaders.parse({"X-Session-Id": "s", "X-Clip-Seq": "7"}, "audio").seq == 7


@pytest.mark.parametrize(
    "headers",
    [
        {"X-Frame-Seq": "1"},
        {"X-Session-Id": "", "X-Frame-Seq": "1"},
        {"X-Session-Id": "s"},
        {"X-Session-Id": "s", "X-Frame-Seq": "-1"},
        {"X-Session-Id": "s", "X-Frame-Seq": "1.5"},
        {"X-Session-Id": "s", "X-Clip-Seq": "1"},
    ],
)
def test_restore_headers_reject(headers: dict[str, str]) -> None:
    with pytest.raises(ValidationError):
        RestoreHeaders.parse(headers, "frame")


def test_ice_response_alias() -> None:
    resp = IceServersResponse(
        ice_servers=[IceServer(urls=["turn:x"], username="u", credential="c")]
    )
    assert resp.model_dump(by_alias=True)["iceServers"][0]["urls"] == ["turn:x"]
