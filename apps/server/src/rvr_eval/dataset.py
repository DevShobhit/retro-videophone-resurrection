"""Dataset metadata models, sample validation, and the tuning/held-out split check.

Requirements 24.1 to 24.7. Each sample carries an Attribution_Record (source, source URL,
license, attribution text) plus capture year, media type, and duration.
"""

from __future__ import annotations

import json
from collections.abc import Mapping
from dataclasses import dataclass
from pathlib import Path
from typing import Annotated, Literal

from pydantic import (
    AnyHttpUrl,
    BaseModel,
    ConfigDict,
    Field,
    StringConstraints,
    ValidationError,
)

NonEmptyStr = Annotated[str, StringConstraints(min_length=1, strip_whitespace=True)]

#: Licenses that permit redistribution or research use (24.2).
ALLOWED_LICENSES: frozenset[str] = frozenset(
    {"public-domain", "CC0-1.0", "CC-BY-4.0", "CC-BY-SA-4.0"}
)

DEFAULT_MANIFEST_PATH = Path(__file__).resolve().parents[2] / "eval" / "manifest.json"


class SampleMeta(BaseModel):
    """Metadata and Attribution_Record of one sample. Every field is required."""

    model_config = ConfigDict(extra="forbid", frozen=True)

    id: NonEmptyStr
    source: Literal["nasa-images", "internet-archive"]
    source_url: AnyHttpUrl
    license: NonEmptyStr
    attribution_text: NonEmptyStr
    capture_year: Annotated[int, Field(strict=True, ge=1800, le=2100)]
    media_type: Literal["Video", "Audio", "AudioVideo"]
    duration_sec: Annotated[float, Field(gt=0, allow_inf_nan=False)]


class DatasetManifest(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)

    samples: list[SampleMeta]
    tuning: list[str]
    held_out: list[str]


@dataclass(frozen=True)
class SampleRejection:
    """Why a sample was rejected. `field` is the offending field name when known."""

    reason: Literal["MISSING_FIELD", "INVALID_FIELD", "LICENSE"]
    field: str


def validate_sample(
    raw: Mapping[str, object], allowed_licenses: frozenset[str] = ALLOWED_LICENSES
) -> SampleMeta | SampleRejection:
    """Accept a sample only if all fields are present and valid and the license is allowed."""
    try:
        meta = SampleMeta.model_validate(dict(raw))
    except ValidationError as exc:
        err = exc.errors()[0]
        field = str(err["loc"][0]) if err["loc"] else ""
        missing = err["type"] in {"missing", "string_too_short"}
        return SampleRejection("MISSING_FIELD" if missing else "INVALID_FIELD", field)
    if meta.license not in allowed_licenses:
        return SampleRejection("LICENSE", "license")
    return meta


def check_split(manifest: DatasetManifest) -> bool:
    """True when the tuning and held-out sets share no sample (24.7)."""
    return set(manifest.tuning).isdisjoint(manifest.held_out)


def load_manifest(path: Path = DEFAULT_MANIFEST_PATH) -> DatasetManifest:
    return DatasetManifest.model_validate(json.loads(path.read_text(encoding="utf-8")))
