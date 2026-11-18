"""Tests for key redaction and logging configuration (Requirements 14.1, 14.3)."""

from __future__ import annotations

import base64
import logging
import sys
from typing import Any, cast
from urllib.parse import quote

import pytest
import structlog
from hypothesis import given
from hypothesis import strategies as st

from rvr_server.logging import REDACTED, configure_logging, redact, redaction_processor

secret_st = st.text(
    alphabet=st.characters(min_codepoint=33, max_codepoint=126), min_size=6, max_size=40
)


@pytest.mark.property
@given(secret=secret_st, prefix=st.text(max_size=10), suffix=st.text(max_size=10))
def test_redact_removes_all_forms(secret: str, prefix: str, suffix: str) -> None:
    """**Validates: Requirements 14.1, 14.3**"""
    for form in (secret, quote(secret, safe=""), base64.b64encode(secret.encode()).decode()):
        out = redact(f"{prefix}{form}{suffix}", [secret])
        assert form not in out


def test_redact_ignores_empty_secret() -> None:
    assert redact("hello", [""]) == "hello"


def test_processor_censors_keys_recursively_and_redacts_exceptions() -> None:
    proc = redaction_processor(lambda: ["s3cr3t-value"])
    try:
        raise RuntimeError("boom s3cr3t-value")
    except RuntimeError:
        exc = sys.exc_info()
    out = cast(
        dict[str, Any],
        proc(
            None,
            "info",
            {
                "event": "x s3cr3t-value",
                "Authorization": "Bearer abc",
                "nested": {"password": "p", "items": [{"api_key": "k", "ok": "s3cr3t-value"}]},
                "exc_info": exc,
            },
        ),
    )
    assert out["Authorization"] == REDACTED
    assert out["nested"]["password"] == REDACTED
    assert out["nested"]["items"][0] == {"api_key": REDACTED, "ok": REDACTED}
    assert "s3cr3t-value" not in str(out)
    assert "RuntimeError" in out["exception"]


def test_configure_logging_redacts_structlog_and_stdlib(capsys: pytest.CaptureFixture[str]) -> None:
    secret = "tok-1234567890"
    configure_logging(lambda: [secret])
    structlog.get_logger("t").info("hello", detail=f"url?k={quote(secret)}")
    logging.getLogger("uvicorn.access").warning("GET /?t=%s", secret)
    try:
        raise ValueError(secret)
    except ValueError:
        logging.getLogger("aiohttp").exception("failed")
    err = capsys.readouterr().err
    assert "hello" in err and "uvicorn.access" in err and "failed" in err
    assert secret not in err
    assert REDACTED in err
