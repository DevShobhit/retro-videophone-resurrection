"""Optional ``.env`` and ``.env.local`` loading for server settings."""

from __future__ import annotations

from pathlib import Path

from rvr_server.settings import environment_with_dotenv, read_dotenv


def test_no_files_gives_empty_values(tmp_path: Path) -> None:
    assert read_dotenv(tmp_path) == {}


def test_env_local_overrides_env_and_process_env_wins(tmp_path: Path) -> None:
    (tmp_path / ".env").write_text("PORT=9000\nSTUN_URLS=stun:a.example:3478\n")
    (tmp_path / ".env.local").write_text("PORT=9001\n")

    merged = environment_with_dotenv({"PORT": "9002"}, tmp_path)

    assert merged["PORT"] == "9002"
    assert merged["STUN_URLS"] == "stun:a.example:3478"


def test_env_local_alone_is_read(tmp_path: Path) -> None:
    (tmp_path / ".env.local").write_text("PORT=9001\n")

    assert environment_with_dotenv({}, tmp_path) == {"PORT": "9001"}


def test_empty_values_are_treated_as_unset(tmp_path: Path) -> None:
    (tmp_path / ".env.local").write_text("HF_AUDIO_ENDPOINT_URL=\nPORT=9001\n")

    assert environment_with_dotenv({}, tmp_path) == {"PORT": "9001"}
