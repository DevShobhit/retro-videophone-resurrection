"""Contract_Artifacts committed under ``packages/contracts`` match a fresh export (Req 28)."""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any

import pytest

from rvr_server import contracts
from rvr_server.models.restoration import ProxyErrorCode
from tests.support.apps import make_app

CONTRACTS_DIR = Path(__file__).resolve().parents[3] / "packages" / "contracts"
ARTIFACTS = [
    "openapi.json",
    "signaling.schema.json",
    "vectors/signaling-valid.json",
    "vectors/signaling-invalid.json",
]


@pytest.fixture(scope="module")
def fresh(tmp_path_factory: pytest.TempPathFactory) -> Path:
    out = tmp_path_factory.mktemp("fresh")
    contracts.export_contracts(out, make_app())
    return out


@pytest.mark.parametrize("name", ARTIFACTS)
def test_committed_artifact_equals_fresh_export(fresh: Path, name: str) -> None:
    committed = (CONTRACTS_DIR / name).read_text(encoding="utf-8")
    assert committed == (fresh / name).read_text(encoding="utf-8"), (
        f"{name} is stale; run `pnpm turbo run gen:contracts`"
    )


def test_generation_is_deterministic(fresh: Path, tmp_path: Path) -> None:
    contracts.export_contracts(tmp_path, make_app())
    for name in ARTIFACTS:
        assert (tmp_path / name).read_bytes() == (fresh / name).read_bytes()


def test_committed_openapi_lists_routes_and_schemas() -> None:
    doc: dict[str, Any] = json.loads((CONTRACTS_DIR / "openapi.json").read_text(encoding="utf-8"))
    paths = set(doc["paths"])
    assert {"/healthz", "/ice"} <= paths
    assert {
        "/restore/config",
        "/restore/frame",
        "/restore/audio",
        "/restore/health",
    } <= paths
    schemas = doc["components"]["schemas"]
    assert {"SignalMessage", "SignalError", "TokenMessage", "SignalType", "ProxyErrorBody"} <= set(
        schemas
    )
    assert set(schemas["ProxyErrorCode"]["enum"]) == {code.value for code in ProxyErrorCode}
