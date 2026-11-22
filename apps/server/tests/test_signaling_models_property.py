"""Property 44: Signaling message round trip and validation (requirements 2.2, 28.2, 28.5)."""

from __future__ import annotations

import json
import re
from typing import Any

import pytest
from hypothesis import given
from hypothesis import strategies as st
from pydantic import ValidationError

from rvr_server.models.signaling import SignalMessage, SignalType

MAX_PAYLOAD = 65_536
ID_RE = re.compile(r"[A-Za-z0-9._:-]+")

id_st = st.from_regex(r"[A-Za-z0-9._:-]{1,64}", fullmatch=True)
# Any code point except surrogates (Hypothesis excludes them by default), astral included.
text_st = st.text(max_size=200)
name_st = st.none() | st.text(max_size=64)


def _bad_id(s: str) -> bool:
    return len(s) > 64 or ID_RE.fullmatch(s) is None


bad_id_st = st.one_of(
    st.just(""),
    st.text(max_size=80).filter(_bad_id),
    id_st.map(lambda s: s + "\n"),
    id_st.map(lambda s: s + "\U0001f47b"),
    st.just("a" * 65),
)


@st.composite
def valid_wire(draw: st.DrawFn) -> dict[str, Any]:
    wire: dict[str, Any] = {
        "type": draw(st.sampled_from([t.value for t in SignalType])),
        "sessionId": draw(id_st),
        "fromParticipant": draw(id_st),
        "toParticipant": draw(id_st),
        "payload": draw(text_st),
    }
    name = draw(name_st)
    if name is not None or draw(st.booleans()):
        wire["displayName"] = name
    return wire


def _rejects(value: Any) -> None:
    with pytest.raises(ValidationError):
        SignalMessage.model_validate_json(json.dumps(value))


@pytest.mark.property(44)
@given(wire=valid_wire())
def test_property_44_round_trip(wire: dict[str, Any]) -> None:
    """Feature: retro-videophone-resurrection, Property 44: Signaling message round trip
    and validation.
    **Validates: Requirements 2.2, 28.2, 28.5**
    """
    msg = SignalMessage.model_validate_json(json.dumps(wire))
    dumped = msg.model_dump_json(by_alias=True)
    assert SignalMessage.model_validate_json(dumped) == msg
    keys = set(json.loads(dumped))
    assert all(k == k.lower() or "_" not in k for k in keys)  # camelCase only
    assert {"sessionId", "fromParticipant", "toParticipant", "type", "payload"} <= keys


@pytest.mark.property(44)
@given(wire=valid_wire(), data=st.data())
def test_property_44_missing_field_rejected(wire: dict[str, Any], data: st.DataObject) -> None:
    """Feature: retro-videophone-resurrection, Property 44: Signaling message round trip
    and validation.
    **Validates: Requirements 2.2, 28.2, 28.5**
    """
    required = ["type", "sessionId", "fromParticipant", "toParticipant", "payload"]
    del wire[data.draw(st.sampled_from(required))]
    _rejects(wire)


@pytest.mark.property(44)
@given(
    wire=valid_wire(),
    key=st.text(min_size=1, max_size=20).filter(
        lambda k: (
            k
            not in {
                "type",
                "sessionId",
                "fromParticipant",
                "toParticipant",
                "payload",
                "displayName",
            }
        )
    ),
    value=st.one_of(st.none(), st.integers(), st.text(max_size=10)),
)
def test_property_44_extra_field_rejected(wire: dict[str, Any], key: str, value: Any) -> None:
    """Feature: retro-videophone-resurrection, Property 44: Signaling message round trip
    and validation.
    **Validates: Requirements 2.2, 28.2, 28.5**
    """
    _rejects({**wire, key: value})


@pytest.mark.property(44)
@given(
    wire=valid_wire(),
    bad_type=st.one_of(
        st.text(max_size=12).filter(lambda t: t not in {s.value for s in SignalType}),
        st.integers(),
        st.none(),
        st.lists(st.text(max_size=3), max_size=2),
    ),
)
def test_property_44_wrong_type_rejected(wire: dict[str, Any], bad_type: Any) -> None:
    """Feature: retro-videophone-resurrection, Property 44: Signaling message round trip
    and validation.
    **Validates: Requirements 2.2, 28.2, 28.5**
    """
    _rejects({**wire, "type": bad_type})


@pytest.mark.property(44)
@given(
    wire=valid_wire(),
    field=st.sampled_from(["sessionId", "fromParticipant", "toParticipant"]),
    bad=st.one_of(bad_id_st, st.integers(), st.none(), st.lists(st.text(max_size=3), max_size=2)),
)
def test_property_44_bad_id_rejected(wire: dict[str, Any], field: str, bad: Any) -> None:
    """Feature: retro-videophone-resurrection, Property 44: Signaling message round trip
    and validation.
    **Validates: Requirements 2.2, 28.2, 28.5**
    """
    _rejects({**wire, field: bad})


@pytest.mark.property(44)
@given(
    wire=valid_wire(),
    prefix=st.text(alphabet=st.sampled_from(["a", "\u00e9", "\u4e2d", "\U0001f47b"]), max_size=20),
    fill=st.sampled_from(["x", "\u00e9", "\U0001f47b", "\U0001d11e"]),
)
def test_property_44_payload_limit_in_code_points(
    wire: dict[str, Any], prefix: str, fill: str
) -> None:
    """Feature: retro-videophone-resurrection, Property 44: Signaling message round trip
    and validation.
    **Validates: Requirements 2.2, 28.2, 28.5**
    """
    at_limit = prefix + fill * (MAX_PAYLOAD - len(prefix))
    assert len(at_limit) == MAX_PAYLOAD
    ok = SignalMessage.model_validate_json(json.dumps({**wire, "payload": at_limit}))
    assert len(ok.payload) == MAX_PAYLOAD
    _rejects({**wire, "payload": at_limit + fill})
    _rejects({**wire, "payload": at_limit + "\U0001f47b"})
