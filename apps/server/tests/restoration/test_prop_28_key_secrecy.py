"""Property 28: provider key secrecy (requirements 14.1, 14.3, 14.4).

The proxy is driven through the in-house ASGI driver. Failures come from scripted runnables inside
``with_retry`` and ``with_fallbacks`` and from the real adapters talking to the fake provider on
loopback. No server is started per example.
"""

from __future__ import annotations

import asyncio
import base64
import contextlib
import io
import json
import logging
import traceback
from collections.abc import Callable, Iterator
from typing import Any
from urllib.parse import quote

import aiohttp
import pytest
import structlog
from hypothesis import given
from hypothesis import strategies as st
from langchain_core.exceptions import LangChainException
from langchain_core.runnables import Runnable, RunnableLambda
from pydantic import SecretStr

from rvr_server.adapters.base import (
    BudgetExhausted,
    ProviderError,
    RestorationKind,
    RestorationRequest,
    RestorationResult,
    TransientProviderError,
)
from rvr_server.adapters.chain import INTERNAL_ERROR_MESSAGE
from rvr_server.adapters.huggingface import HuggingFaceEndpointRunnable
from rvr_server.adapters.replicate import ReplicateRunnable
from rvr_server.clock import ManualClock
from rvr_server.registry import SessionRegistry
from rvr_server.routers.restore import HEALTH_PNG
from tests.support.apps import make_app
from tests.support.asgi import HttpResponse, http_request
from tests.support.provider import ProviderServer

SID = "s1"
MEDIA = b"MEDIA-MARKER-0123456789"

# The fixed prefix keeps a key from matching incidentally inside fixed texts or JSON syntax.
key_st = st.text(
    alphabet=st.characters(min_codepoint=33, max_codepoint=126), min_size=1, max_size=40
).map("KEY::".__add__)
form_st = st.sampled_from(["raw", "quoted", "base64", "json"])


def forms(key: str) -> list[str]:
    return [
        key,
        quote(key, safe=""),
        base64.b64encode(key.encode()).decode(),
        base64.urlsafe_b64encode(key.encode()).decode(),
    ]


def echo(key: str, form: str) -> str:
    return {
        "raw": f"bad credentials {key}",
        "quoted": f"url ?token={quote(key, safe='')}",
        "base64": f"basic {base64.b64encode(key.encode()).decode()}",
        "json": json.dumps({"detail": key, "Authorization": f"Bearer {key}"}),
    }[form]


def assert_absent(key: str, *texts: str) -> None:
    for text in texts:
        for form in forms(key):
            assert form not in text, f"key form {form!r} found in {text[:200]!r}"


def assert_clean(key: str, response: HttpResponse) -> None:
    head = "\n".join(f"{k.decode('latin-1')}: {v.decode('latin-1')}" for k, v in response.headers)
    assert_absent(key, response.body.decode("latin-1"), head)


class LogCapture:
    """Second handler that shares the redacting formatter of the application's handler."""

    def __init__(self) -> None:
        self.buffer = io.StringIO()

    def text(self) -> str:
        return self.buffer.getvalue()


@contextlib.contextmanager
def capture_logs() -> Iterator[LogCapture]:
    capture = LogCapture()
    handler = logging.StreamHandler(capture.buffer)
    root = logging.getLogger()
    for existing in root.handlers:
        if isinstance(existing.formatter, structlog.stdlib.ProcessorFormatter):
            handler.setFormatter(existing.formatter)
            break
    else:
        raise AssertionError("create the app (which configures logging) before capturing logs")
    root.addHandler(handler)
    try:
        yield capture
    finally:
        root.removeHandler(handler)


def log_with_key(key: str) -> None:
    """Log the key through structlog and standard-library loggers in every supported shape."""
    structlog.get_logger("rvr_server.test").info(
        f"event {key}", field=key, nested={"a": [key], "password": "x"}, quoted=quote(key, safe="")
    )
    for name in ("langchain_core", "uvicorn.error", "rvr_server.test"):
        std = logging.getLogger(name)
        std.error("message %s and %r", key, key)
        std.error(f"fstring {key}", extra={"detail": key})
    try:
        raise RuntimeError(f"failed with {key}")
    except RuntimeError:
        structlog.get_logger("rvr_server.test").exception("oops")
        logging.getLogger("langchain_core").exception("oops")


def frame_headers(session: str = SID, content_type: str = "image/png") -> list[tuple[str, str]]:
    return [("Content-Type", content_type), ("X-Session-Id", session), ("X-Frame-Seq", "0")]


def new_app(key: str, adapter: Runnable[Any, Any] | None, clock: ManualClock | None = None) -> Any:
    registry = SessionRegistry()
    registry.open(SID, ("a", "b"))
    return make_app(
        replicate_api_token=key,
        adapter=adapter,
        registry=registry,
        clock=clock or ManualClock(),
        rate_limit_per_min=1000,
        max_payload_bytes=256,
    )


async def probe_every_proxy_path(app: Any, key: str) -> list[HttpResponse]:
    """Success-independent request paths that can reflect request data: the key goes into the
    session id, content type, query string, and URL path."""
    out = [
        await http_request(app, "POST", "/restore/frame", headers=frame_headers(), body=HEALTH_PNG),
        await http_request(
            app, "POST", "/restore/frame", headers=frame_headers(key), body=HEALTH_PNG
        ),
        await http_request(
            app, "POST", "/restore/frame", headers=frame_headers(content_type=key), body=HEALTH_PNG
        ),
        await http_request(
            app, "POST", "/restore/frame", headers=frame_headers(), body=key.encode()
        ),
        await http_request(
            app,
            "POST",
            "/restore/frame",
            headers=frame_headers(),
            body=HEALTH_PNG + b"\x00" * 300,
        ),
        await http_request(
            app, "POST", "/restore/frame", headers=[("X-Session-Id", key)], body=b""
        ),
        await http_request(
            app,
            "POST",
            "/restore/frame",
            headers=frame_headers(),
            body=HEALTH_PNG,
            query=f"k={key}",
        ),
        await http_request(app, "POST", f"/restore/{key}", headers=frame_headers(), body=b""),
        await http_request(app, "GET", "/restore/health", headers=[("X-Session-Id", key)]),
        await http_request(app, "GET", "/restore/config"),
        await http_request(app, "GET", "/openapi.json"),
        await http_request(app, "GET", f"/{key}"),
    ]
    return out


def exception_factories(key: str) -> dict[str, Callable[[], BaseException]]:
    def chained() -> BaseException:
        try:
            raise ValueError(f"inner {key}")
        except ValueError as inner:
            err = ProviderError(f"outer {key}")
            err.__cause__ = inner
            return err

    return {
        "provider": lambda: ProviderError(f"HTTP 400: {key}"),
        "transient": lambda: TransientProviderError(f"HTTP 429: {key}"),
        "budget": lambda: BudgetExhausted(f"deadline {key}"),
        "runtime": lambda: RuntimeError(f"Bearer {key}"),
        "langchain": lambda: LangChainException(f"langchain says {quote(key, safe='')}"),
        "timeout": lambda: TimeoutError(key),
        "chained": chained,
    }


def wrap(leaf: Runnable[Any, Any], mode: str) -> Runnable[Any, Any]:
    retry: dict[str, Any] = {
        "retry_if_exception_type": (TransientProviderError,),
        "wait_exponential_jitter": False,
        "stop_after_attempt": 1,
    }
    if mode == "retry":
        return leaf.with_retry(**retry)
    if mode == "fallbacks":
        return leaf.with_fallbacks([leaf], exceptions_to_handle=(ProviderError,))
    if mode == "both":
        return leaf.with_retry(**retry).with_fallbacks(
            [leaf.with_retry(**retry)], exceptions_to_handle=(ProviderError,)
        )
    return leaf


@pytest.mark.property(28)
@given(
    key=key_st,
    kind=st.sampled_from(sorted(exception_factories("k"))),
    mode=st.sampled_from(["plain", "retry", "fallbacks", "both"]),
)
def test_property_28_scripted_chain_failures(key: str, kind: str, mode: str) -> None:
    """Feature: retro-videophone-resurrection, Property 28: Provider key secrecy.

    **Validates: Requirements 14.1, 14.3, 14.4**
    """
    factory = exception_factories(key)[kind]

    async def fail(_req: RestorationRequest) -> RestorationResult:
        raise factory()

    app = new_app(key, wrap(RunnableLambda(lambda _r: None, afunc=fail), mode))

    async def run() -> list[HttpResponse]:
        with capture_logs() as logs:
            responses = await probe_every_proxy_path(app, key)
            log_with_key(key)
            assert_absent(key, logs.text())
            assert "[REDACTED]" in logs.text()
        return responses

    responses = asyncio.run(run())
    for response in responses:
        assert_clean(key, response)
    # The failing request itself gets a fixed message and the mapped status.
    body = responses[0].json()
    assert body["message"] in {
        "The restoration provider failed.",
        "The restoration provider timed out.",
        INTERNAL_ERROR_MESSAGE,
    }
    # The key is in neither the settings repr nor the OpenAPI document.
    assert_absent(key, repr(app.state.rvr.settings), json.dumps(app.openapi()))


def _provider_setup(
    provider: ProviderServer, which: str, key: str, form: str, status: int, replicate_failed: bool
) -> None:
    provider.clear()
    text = echo(key, form)
    if which == "replicate" and replicate_failed:
        provider.server.expect_request("/v1/predictions", method="POST").respond_with_json(
            {"status": "failed", "error": text}
        )
    else:
        path = "/v1/predictions" if which == "replicate" else "/hf-video"
        provider.server.expect_request(path, method="POST").respond_with_data(text, status=status)


@pytest.mark.property(28)
@given(
    key=key_st,
    which=st.sampled_from(["replicate", "huggingface"]),
    form=form_st,
    status=st.sampled_from([400, 401, 403, 404, 422, 429, 500, 502, 503, 504]),
    replicate_failed=st.booleans(),
    fallback=st.booleans(),
)
def test_property_28_real_adapters_against_fake_provider(
    provider_server: ProviderServer,
    key: str,
    which: str,
    form: str,
    status: int,
    replicate_failed: bool,
    fallback: bool,
) -> None:
    """Feature: retro-videophone-resurrection, Property 28: Provider key secrecy.

    **Validates: Requirements 14.1, 14.3, 14.4**
    """
    _provider_setup(provider_server, which, key, form, status, replicate_failed)
    clock = ManualClock()

    async def run() -> None:
        async with aiohttp.ClientSession() as session:
            adapter: Any
            if which == "replicate":
                adapter = ReplicateRunnable(
                    session,
                    clock,
                    SecretStr(key),
                    "video",
                    "audio",
                    base_url=provider_server.url,
                    allowed_hosts=("127.0.0.1",),
                    allowed_schemes=("http",),
                )
            else:
                adapter = HuggingFaceEndpointRunnable(
                    session,
                    clock,
                    SecretStr(key),
                    provider_server.url_for("/hf-video"),
                    provider_server.url_for("/hf-audio"),
                    "video",
                    "audio",
                )
            chain = adapter.with_fallbacks([adapter]) if fallback else adapter
            app = new_app(key, chain, clock)
            request = RestorationRequest(
                kind=RestorationKind.FRAME,
                payload=MEDIA,
                content_type="image/png",
                deadline_ms=clock.now_ms() + 5000,
            )
            assert MEDIA.decode() not in repr(request)
            with capture_logs() as logs:
                # The adapter raises a redacted error from None, and its traceback stays clean.
                with pytest.raises(ProviderError) as info:
                    await adapter.ainvoke(request)
                exc = info.value
                assert exc.__cause__ is None
                assert exc.__suppress_context__ or exc.__context__ is None
                text = "".join(traceback.format_exception(exc))
                assert_absent(key, str(exc), repr(exc), text)
                # Through the proxy: fixed message, no key in the response or in the logs.
                response = await http_request(
                    app, "POST", "/restore/frame", headers=frame_headers(), body=HEALTH_PNG
                )
                assert response.status == 502
                assert response.json() == {
                    "code": "PROVIDER_ERROR",
                    "message": "The restoration provider failed.",
                }
                assert_clean(key, response)
                log_with_key(key)
                assert_absent(key, logs.text())
            assert provider_server.requests, "the fake provider was never called"

    asyncio.run(run())
