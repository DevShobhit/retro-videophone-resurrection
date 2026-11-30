"""Export of the Contract_Artifacts: ``python -m rvr_server.contracts --out <dir>``.

Writes ``openapi.json``, ``signaling.schema.json``, ``vectors/signaling-valid.json`` and
``vectors/signaling-invalid.json`` with sorted keys and 2-space indentation, so the output is
deterministic and CI can detect stale committed files with ``git diff --exit-code``.
"""

from __future__ import annotations

import argparse
import importlib
import json
import os
from collections.abc import Callable, Sequence
from pathlib import Path
from typing import Any, Final, cast

from fastapi import FastAPI
from fastapi.openapi.utils import get_openapi
from pydantic import TypeAdapter, ValidationError
from pydantic.json_schema import models_json_schema

from rvr_server.models.signaling import SignalError, SignalMessage, TokenMessage

OPENAPI_FILE: Final = "openapi.json"
SIGNALING_SCHEMA_FILE: Final = "signaling.schema.json"
VALID_VECTORS_FILE: Final = "vectors/signaling-valid.json"
INVALID_VECTORS_FILE: Final = "vectors/signaling-invalid.json"
_COMPONENT_REF: Final = "#/components/schemas/{model}"


def signaling_json_schema() -> dict[str, Any]:
    """JSON Schema of the browser-bound signaling message union entry point."""
    return TypeAdapter(SignalMessage).json_schema()


def signaling_components() -> dict[str, Any]:
    """Schemas of the signaling models, with refs rewritten to ``#/components/schemas/*``."""
    _, definitions = models_json_schema(
        [(SignalMessage, "validation"), (SignalError, "validation"), (TokenMessage, "validation")],
        ref_template=_COMPONENT_REF,
    )
    return cast(dict[str, Any], definitions.get("$defs", {}))


def merge_signaling_schemas(schema: dict[str, Any]) -> dict[str, Any]:
    """Add the signaling schemas to ``components.schemas`` of an OpenAPI document (in place)."""
    schemas = schema.setdefault("components", {}).setdefault("schemas", {})
    for name, definition in signaling_components().items():
        if name in schemas and schemas[name] != definition:
            raise ValueError(f"OpenAPI component {name!r} conflicts with the signaling model")
        schemas[name] = definition
    return schema


def install_signaling_schemas(app: FastAPI) -> FastAPI:
    """Replace ``app.openapi`` with a function that also publishes the signaling models.

    WebSocket routes are not part of OpenAPI, so the models are merged by hand.
    """

    def openapi() -> dict[str, Any]:
        if app.openapi_schema is None:
            schema = get_openapi(
                title=app.title,
                version=app.version,
                openapi_version=app.openapi_version,
                description=app.description,
                routes=app.routes,
            )
            app.openapi_schema = merge_signaling_schemas(schema)
        return app.openapi_schema

    app.openapi = openapi  # type: ignore[method-assign]
    return app


_VALID_BASE: Final[dict[str, Any]] = {
    "type": "OFFER",
    "sessionId": "session-1",
    "fromParticipant": "alice",
    "toParticipant": "bob",
    "payload": "v=0",
}


def _valid_vectors() -> list[dict[str, Any]]:
    vectors: list[dict[str, Any]] = [
        {
            "name": f"{t.lower()} message",
            "schema": "SignalMessage",
            "value": {**_VALID_BASE, "type": t},
        }
        for t in ("OFFER", "ANSWER", "ICE", "DECLINE", "HANGUP")
    ]
    vectors += [
        {
            "name": "message with display name",
            "schema": "SignalMessage",
            "value": {**_VALID_BASE, "displayName": "Alice"},
        },
        {
            "name": "message with null display name",
            "schema": "SignalMessage",
            "value": {**_VALID_BASE, "displayName": None},
        },
        {
            "name": "message with empty payload",
            "schema": "SignalMessage",
            "value": {**_VALID_BASE, "type": "HANGUP", "payload": ""},
        },
        {
            "name": "message with maximum length payload",
            "schema": "SignalMessage",
            "value": {**_VALID_BASE, "payload": "x" * 65_536},
        },
        {
            "name": "error without session",
            "schema": "SignalError",
            "value": {"type": "ERROR", "errorCode": 4404, "message": "unknown participant"},
        },
        {
            "name": "error with session",
            "schema": "SignalError",
            "value": {
                "type": "ERROR",
                "errorCode": 4403,
                "message": "spoofed sender",
                "sessionId": "session-1",
            },
        },
        {
            "name": "session token message",
            "schema": "TokenMessage",
            "value": {"type": "SESSION_TOKEN", "token": "abc.def", "expiresAt": 1_700_000_300},
        },
    ]
    return vectors


def _invalid_vectors() -> list[dict[str, Any]]:
    def message(name: str, value: Any) -> dict[str, Any]:
        return {"name": name, "schema": "SignalMessage", "value": value}

    without = {k: v for k, v in _VALID_BASE.items() if k != "payload"}
    return [
        message("not an object", "OFFER"),
        message("null", None),
        message("missing payload", without),
        message("unknown type", {**_VALID_BASE, "type": "CHAT"}),
        message("lowercase type", {**_VALID_BASE, "type": "offer"}),
        message("extra field", {**_VALID_BASE, "extra": 1}),
        message("snake case field", {**without, "session_id": "s", "payload": "v=0"}),
        message("empty session id", {**_VALID_BASE, "sessionId": ""}),
        message("session id with space", {**_VALID_BASE, "sessionId": "a b"}),
        message("session id too long", {**_VALID_BASE, "sessionId": "a" * 65}),
        message("payload not a string", {**_VALID_BASE, "payload": 1}),
        message("payload too long", {**_VALID_BASE, "payload": "x" * 65_537}),
        message("display name too long", {**_VALID_BASE, "displayName": "n" * 65}),
        {
            "name": "error with wrong type literal",
            "schema": "SignalError",
            "value": {"type": "WARN", "errorCode": 1, "message": "m"},
        },
        {
            "name": "error code not an integer",
            "schema": "SignalError",
            "value": {"type": "ERROR", "errorCode": "abc", "message": "m"},
        },
        {
            "name": "error without message",
            "schema": "SignalError",
            "value": {"type": "ERROR", "errorCode": 4404},
        },
        {
            "name": "token expiresAt not an integer",
            "schema": "TokenMessage",
            "value": {"type": "SESSION_TOKEN", "token": "t", "expiresAt": "soon"},
        },
        {
            "name": "token with wrong type literal",
            "schema": "TokenMessage",
            "value": {"type": "TOKEN", "token": "t", "expiresAt": 1},
        },
    ]


_MODELS: Final[dict[str, type[SignalMessage] | type[SignalError] | type[TokenMessage]]] = {
    "SignalMessage": SignalMessage,
    "SignalError": SignalError,
    "TokenMessage": TokenMessage,
}


def _accepts(schema: str, value: Any) -> bool:
    try:
        _MODELS[schema].model_validate(value)
    except ValidationError:
        return False
    return True


def signaling_vectors() -> tuple[list[dict[str, Any]], list[dict[str, Any]]]:
    """Return ``(valid, invalid)`` fixtures, checked against the pydantic models."""
    valid, invalid = _valid_vectors(), _invalid_vectors()
    for v in valid:
        if not _accepts(v["schema"], v["value"]):
            raise AssertionError(f"valid vector rejected by the model: {v['name']}")
    for v in invalid:
        if _accepts(v["schema"], v["value"]):
            raise AssertionError(f"invalid vector accepted by the model: {v['name']}")
    return valid, invalid


def dump_json(data: Any) -> str:
    """Deterministic JSON text: sorted keys, 2-space indentation, trailing newline."""
    return json.dumps(data, indent=2, sort_keys=True, ensure_ascii=False) + "\n"


def render_artifacts(app: FastAPI) -> dict[str, str]:
    """Relative file name to file text for every Contract_Artifact the server generates."""
    valid, invalid = signaling_vectors()
    return {
        OPENAPI_FILE: dump_json(install_signaling_schemas(app).openapi()),
        SIGNALING_SCHEMA_FILE: dump_json(signaling_json_schema()),
        VALID_VECTORS_FILE: dump_json(valid),
        INVALID_VECTORS_FILE: dump_json(invalid),
    }


def export_contracts(out: Path, app: FastAPI) -> list[Path]:
    """Write the artifacts below ``out`` and return the written paths."""
    written: list[Path] = []
    for name, text in render_artifacts(app).items():
        path = out / name
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(text, encoding="utf-8", newline="\n")
        written.append(path)
    return written


def _default_app() -> FastAPI:
    """Build the application with default settings (needs ``rvr_server.app``, task 4.3)."""
    try:
        module = importlib.import_module("rvr_server.app")
    except ModuleNotFoundError as exc:
        if exc.name != "rvr_server.app":
            raise
        raise SystemExit(
            "rvr_server.app does not exist yet; cannot build the application"
        ) from None
    os.environ.setdefault("APP_ENV", "development")
    factory = cast(Callable[[], FastAPI], module.create_app)
    return factory()


def main(argv: Sequence[str] | None = None, *, app: FastAPI | None = None) -> int:
    parser = argparse.ArgumentParser(prog="python -m rvr_server.contracts")
    parser.add_argument("--out", type=Path, required=True, help="packages/contracts directory")
    args = parser.parse_args(argv)
    for path in export_contracts(args.out, app if app is not None else _default_app()):
        print(path)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
