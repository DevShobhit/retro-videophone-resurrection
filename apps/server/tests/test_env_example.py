"""``.env.example`` documents every ``Settings`` variable (Requirement 14.2)."""

from __future__ import annotations

import re
from pathlib import Path

from rvr_server.settings import Settings

_EXAMPLE = Path(__file__).resolve().parents[1] / ".env.example"


def test_every_settings_field_is_in_env_example() -> None:
    names = set(re.findall(r"^([A-Z][A-Z0-9_]*)=", _EXAMPLE.read_text(), re.MULTILINE))
    missing = {name.upper() for name in Settings.model_fields} - names
    assert not missing
