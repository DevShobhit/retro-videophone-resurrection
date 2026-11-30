"""Key redaction and structlog configuration (Requirements 14.1, 14.3)."""

from __future__ import annotations

import base64
import logging
import re
import sys
from collections.abc import Callable, Iterable, Mapping
from typing import Any
from urllib.parse import quote, quote_plus

import structlog
from structlog.typing import EventDict, Processor, WrappedLogger

REDACTED = "[REDACTED]"

SENSITIVE_KEYS = frozenset(
    {"authorization", "token", "api_key", "apikey", "credential", "secret", "password"}
)

STDLIB_LOGGERS = (
    "uvicorn",
    "uvicorn.error",
    "uvicorn.access",
    "aiohttp",
    "langchain_core",
    "langsmith",
)

_HANDLER_NAME = "rvr-structlog"

# Session_Token shape (see tokens.encode): <b64url(json)>.<b64url(HMAC-SHA256)>.
# - Signature: exactly 43 chars (32-byte digest, base64url, no padding).
# - Payload: at least 32 chars. The shortest JSON body {"exp":N,"pid":"","v":1} is 24 bytes,
#   which encodes to 32 base64url chars, so every real token matches. Ordinary dotted strings
#   (module paths, versions, hostnames, file names, timestamps) have no 43-char segment.
# - Boundaries: the match may not touch other base64url characters, so it is not carved out of
#   a longer run, but it is found inside URLs, query strings and prose.
TOKEN_SHAPE = re.compile(
    r"(?<![A-Za-z0-9_-])[A-Za-z0-9_-]{32,}\.[A-Za-z0-9_-]{43}(?![A-Za-z0-9_-])"
)


def _forms(secret: str) -> set[str]:
    raw = secret.encode()
    return {
        secret,
        quote(secret, safe=""),
        quote_plus(secret),
        base64.b64encode(raw).decode(),
        base64.urlsafe_b64encode(raw).decode(),
    }


def redact(text: str, secrets: Iterable[str]) -> str:
    """Replace each non-empty secret (with its encoded forms) and any token-shaped string."""
    forms: set[str] = set()
    for secret in secrets:
        if secret:
            forms |= _forms(secret)
    # Longest first so a form that contains another form is replaced whole.
    for form in sorted(forms, key=len, reverse=True):
        if form:
            text = text.replace(form, REDACTED)
    return TOKEN_SHAPE.sub(REDACTED, text)


def _scrub(value: object, secrets: list[str]) -> object:
    if isinstance(value, str):
        return redact(value, secrets)
    if value is None or isinstance(value, bool | int | float):
        return value
    if isinstance(value, Mapping):
        return _scrub_mapping(value, secrets)
    if isinstance(value, list | tuple | set | frozenset):
        return [_scrub(item, secrets) for item in value]
    return redact(str(value), secrets)


def _scrub_mapping(mapping: Mapping[Any, Any], secrets: list[str]) -> dict[Any, Any]:
    out: dict[Any, Any] = {}
    for key, item in mapping.items():
        if isinstance(key, str):
            safe_key = redact(key, secrets)
            out[safe_key] = REDACTED if key.lower() in SENSITIVE_KEYS else _scrub(item, secrets)
        else:
            out[key] = _scrub(item, secrets)
    return out


def redaction_processor(secrets: Callable[[], Iterable[str]]) -> Processor:
    """Redact every string in the event dict, censor sensitive keys, and redact exception text."""

    def processor(logger: WrappedLogger, method_name: str, event_dict: EventDict) -> EventDict:
        current = list(secrets())
        if event_dict.get("exc_info"):
            event_dict = structlog.processors.format_exc_info(logger, method_name, event_dict)
        return _scrub_mapping(event_dict, current)

    return processor


def configure_logging(secrets: Callable[[], Iterable[str]], level: int = logging.INFO) -> None:
    """Install the redaction processor last before rendering, for structlog and stdlib loggers."""
    redactor = redaction_processor(secrets)
    shared: list[Processor] = [
        structlog.contextvars.merge_contextvars,
        structlog.stdlib.add_log_level,
        structlog.stdlib.add_logger_name,
        structlog.processors.TimeStamper(fmt="iso", utc=True),
        structlog.processors.format_exc_info,
    ]
    formatter = structlog.stdlib.ProcessorFormatter(
        foreign_pre_chain=[*shared, structlog.stdlib.ExtraAdder()],
        processors=[
            structlog.stdlib.ProcessorFormatter.remove_processors_meta,
            redactor,
            structlog.processors.JSONRenderer(),
        ],
    )
    handler = logging.StreamHandler(sys.stderr)
    handler.set_name(_HANDLER_NAME)
    handler.setFormatter(formatter)

    root = logging.getLogger()
    for existing in [h for h in root.handlers if h.get_name() == _HANDLER_NAME]:
        root.removeHandler(existing)
    root.addHandler(handler)
    root.setLevel(level)
    for name in STDLIB_LOGGERS:
        lib_logger = logging.getLogger(name)
        lib_logger.handlers.clear()
        lib_logger.propagate = True

    structlog.configure(
        processors=[
            *shared,
            redactor,
            structlog.stdlib.ProcessorFormatter.wrap_for_formatter,
        ],
        logger_factory=structlog.stdlib.LoggerFactory(),
        wrapper_class=structlog.stdlib.BoundLogger,
        cache_logger_on_first_use=False,
    )
