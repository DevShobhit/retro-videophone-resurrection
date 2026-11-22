"""Property 29: request validation without provider call (requirements 14.6, 14.7).

Requests to ``POST /restore/frame`` and ``POST /restore/audio`` are generated with any combination
of defects. The first failing gate in the documented order decides the response: availability (503),
payload size (413), headers, content type and magic bytes (400), session (404), rate limit (429).
A counting runnable stands in for the Restoration_Adapter. Defective requests make zero calls to it
and a valid request makes exactly one. Rejected responses never echo header values or body bytes.
The in-house ASGI driver is used, so no server and no HTTP client library is involved.
"""

from __future__ import annotations

import asyncio
from dataclasses import dataclass
from typing import Any

import pytest
from hypothesis import given
from hypothesis import strategies as st
from langchain_core.runnables import RunnableConfig

from rvr_server.adapters.base import RestorationRequest, RestorationResult
from rvr_server.adapters.passthrough import PassthroughRunnable
from rvr_server.registry import SessionRegistry
from tests.support.apps import make_app
from tests.support.asgi import http_request

LIMIT = 256
ACTIVE = "sess-active"
PNG_MAGIC = b"\x89PNG\r\n\x1a\n"
CODES = {
    503: "RESTORATION_UNAVAILABLE",
    413: "PAYLOAD_TOO_LARGE",
    400: "MALFORMED_REQUEST",
    404: "UNKNOWN_SESSION",
    429: "RATE_LIMITED",
}
CONTENT_TYPE = {"frame": "image/png", "audio": "audio/wav"}
SEQ_HEADER = {"frame": "x-frame-seq", "audio": "x-clip-seq"}


class CountingRunnable(PassthroughRunnable):
    def __init__(self) -> None:
        super().__init__()
        self.calls = 0

    async def ainvoke(
        self, input: RestorationRequest, config: RunnableConfig | None = None, **kwargs: Any
    ) -> RestorationResult:
        self.calls += 1
        return await super().ainvoke(input, config, **kwargs)


@dataclass
class Case:
    kind: str
    unavailable: bool
    limited: bool  # the limiter (1 per minute) already holds one accepted request
    size: str  # "ok", "declared", "streamed"
    session: str  # "ok", "missing", "empty", "unknown"
    seq: str  # "ok", "missing", "negative", "non_integer"
    content_type: str  # "ok", "missing", "wrong"
    magic: bool  # body has the right magic bytes
    unknown_id: str
    seq_value: str
    wrong_type: str
    padding: bytes
    extra: int


@st.composite
def cases(draw: st.DrawFn) -> Case:
    return Case(
        kind=draw(st.sampled_from(["frame", "audio"])),
        unavailable=draw(st.booleans().map(lambda b: b and draw(st.booleans()))),
        limited=draw(st.booleans()),
        size=draw(st.sampled_from(["ok", "ok", "declared", "streamed"])),
        session=draw(st.sampled_from(["ok", "ok", "missing", "empty", "unknown"])),
        seq=draw(st.sampled_from(["ok", "ok", "missing", "negative", "non_integer"])),
        content_type=draw(st.sampled_from(["ok", "ok", "missing", "wrong"])),
        magic=draw(st.booleans()),
        unknown_id="SID::" + draw(st.text("abcdefghijklmnopqrstuvwxyz0123456789", max_size=12)),
        seq_value=draw(
            st.one_of(
                st.text("abc-+.x", max_size=8).map("SEQ::".__add__),
                st.integers(100_000, 10**9).map(lambda n: f"-{n}"),
            )
        ),
        wrong_type=draw(
            st.sampled_from(["text/plain", "application/json", "image/jpeg", "audio/mpeg", "x/y"])
        ),
        padding=draw(st.binary(max_size=LIMIT - 20)),
        extra=draw(st.integers(1, 64)),
    )


def build_body(c: Case) -> bytes:
    if not c.magic:
        head = b"BODY::"
    elif c.kind == "frame":
        head = PNG_MAGIC
    else:
        head = b"RIFF\x00\x00\x00\x00WAVE"
    body = head + c.padding
    if c.size == "streamed":
        body += b"\x00" * max(0, LIMIT + c.extra - len(body))
    return body[:LIMIT] if c.size != "streamed" else body


def expected_status(c: Case) -> int:
    if c.unavailable:
        return 503
    if c.size != "ok":
        return 413
    if (
        c.session in ("missing", "empty")
        or c.seq in ("missing", "negative", "non_integer")
        or c.content_type != "ok"
        or not c.magic
    ):
        return 400
    if c.session == "unknown":
        return 404
    return 429 if c.limited else 200


def build_headers(c: Case, body: bytes) -> list[tuple[str, str]]:
    headers: list[tuple[str, str]] = []
    if c.session == "ok":
        headers.append(("x-session-id", ACTIVE))
    elif c.session == "empty":
        headers.append(("x-session-id", ""))
    elif c.session == "unknown":
        headers.append(("x-session-id", c.unknown_id))
    seq_name = SEQ_HEADER[c.kind]
    if c.seq == "ok":
        headers.append((seq_name, "7"))
    elif c.seq in ("negative", "non_integer"):
        headers.append((seq_name, c.seq_value))
    if c.content_type == "ok":
        headers.append(("content-type", CONTENT_TYPE[c.kind]))
    elif c.content_type == "wrong":
        headers.append(("content-type", c.wrong_type))
    if c.size == "declared":
        headers.append(("content-length", str(LIMIT + c.extra)))
    return headers


def valid_request(kind: str) -> tuple[list[tuple[str, str]], bytes]:
    body = PNG_MAGIC + b"x" if kind == "frame" else b"RIFF\x00\x00\x00\x00WAVEx"
    return (
        [
            ("x-session-id", ACTIVE),
            (SEQ_HEADER[kind], "1"),
            ("content-type", CONTENT_TYPE[kind]),
        ],
        body,
    )


@pytest.mark.property(29)
@given(case=cases())
def test_property_29_request_validation_without_provider_call(case: Case) -> None:
    """Feature: retro-videophone-resurrection,
    Property 29: Request validation without provider call.


    **Validates: Requirements 14.6, 14.7**
    """

    async def run() -> None:
        registry = SessionRegistry()
        registry.open(ACTIVE, ("a", "b"))
        adapter = CountingRunnable()
        overrides: dict[str, Any] = {
            "adapter": adapter,
            "registry": registry,
            "max_payload_bytes": LIMIT,
            "rate_limit_per_min": 1 if case.limited else 1000,
        }
        if case.unavailable:
            overrides["restoration_provider"] = None
        app = make_app(**overrides)
        path = f"/restore/{case.kind}"

        if case.limited and not case.unavailable:
            headers, body = valid_request(case.kind)
            warm = await http_request(app, "POST", path, headers=headers, body=body)
            assert warm.status == 200
            assert adapter.calls == 1
        before = adapter.calls

        body = build_body(case)
        res = await http_request(app, "POST", path, headers=build_headers(case, body), body=body)
        status = expected_status(case)
        assert res.status == status
        if status == 200:
            assert adapter.calls == before + 1
            return
        assert adapter.calls == before
        error = res.json()
        assert error["code"] == CODES[status]
        text = res.body.decode()
        for echoed in (case.unknown_id, case.seq_value, "BODY::", "SEQ::", ACTIVE):
            assert echoed not in text

    asyncio.run(run())
