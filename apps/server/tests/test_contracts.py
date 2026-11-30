import json
from pathlib import Path

from fastapi import FastAPI

from rvr_server import contracts
from rvr_server.models.restoration import ProxyErrorBody, PublicRestorationConfig


def make_app() -> FastAPI:
    app = FastAPI(title="test", version="0")

    @app.get("/restore/config", response_model=PublicRestorationConfig)
    def config() -> PublicRestorationConfig:  # pragma: no cover - never called
        raise NotImplementedError

    @app.post("/restore/frame", responses={400: {"model": ProxyErrorBody}})
    def frame() -> None:  # pragma: no cover - never called
        raise NotImplementedError

    return app


def test_signaling_models_merged_into_components() -> None:
    schemas = contracts.install_signaling_schemas(make_app()).openapi()["components"]["schemas"]
    assert {"SignalMessage", "SignalError", "TokenMessage", "SignalType", "ProxyErrorBody"} <= set(
        schemas
    )
    ref = schemas["SignalMessage"]["properties"]["type"]["$ref"]
    assert ref == "#/components/schemas/SignalType"


def test_export_writes_deterministic_sorted_files(tmp_path: Path) -> None:
    first = contracts.export_contracts(tmp_path / "a", make_app())
    second = contracts.export_contracts(tmp_path / "b", make_app())
    names = {p.relative_to(tmp_path / "a").as_posix() for p in first}
    assert names == {
        "openapi.json",
        "signaling.schema.json",
        "vectors/signaling-valid.json",
        "vectors/signaling-invalid.json",
    }
    for a, b in zip(first, second, strict=True):
        text = a.read_text(encoding="utf-8")
        assert text == b.read_text(encoding="utf-8")
        assert text == contracts.dump_json(json.loads(text))
        assert text.startswith("{\n  ") or text.startswith("[\n  ")


def test_signaling_schema_describes_signal_message() -> None:
    schema = contracts.signaling_json_schema()
    assert schema["additionalProperties"] is False
    assert set(schema["required"]) == {
        "type",
        "sessionId",
        "fromParticipant",
        "toParticipant",
        "payload",
    }


def test_vectors_agree_with_models() -> None:
    valid, invalid = contracts.signaling_vectors()
    assert valid and invalid


def test_main_exports_with_given_app(tmp_path: Path) -> None:
    assert contracts.main(["--out", str(tmp_path)], app=make_app()) == 0
    assert (tmp_path / "openapi.json").is_file()
