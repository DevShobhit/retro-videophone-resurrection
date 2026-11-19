from __future__ import annotations

from typing import Any

import pytest
from hypothesis import given
from hypothesis import strategies as st

from rvr_eval.dataset import (
    ALLOWED_LICENSES,
    DatasetManifest,
    SampleMeta,
    SampleRejection,
    check_split,
    load_manifest,
    validate_sample,
)

GOOD: dict[str, Any] = {
    "id": "a",
    "source": "nasa-images",
    "source_url": "https://images.nasa.gov/details/a",
    "license": "public-domain",
    "attribution_text": "Courtesy of NASA",
    "capture_year": 1969,
    "media_type": "Video",
    "duration_sec": 12.5,
}


def test_valid_sample_accepted() -> None:
    assert isinstance(validate_sample(GOOD, ALLOWED_LICENSES), SampleMeta)


@pytest.mark.parametrize("field", sorted(GOOD))
def test_missing_field_rejected(field: str) -> None:
    raw = {k: v for k, v in GOOD.items() if k != field}
    assert validate_sample(raw, ALLOWED_LICENSES) == SampleRejection("MISSING_FIELD", field)


def test_blank_attribution_rejected() -> None:
    res = validate_sample({**GOOD, "attribution_text": "  "}, ALLOWED_LICENSES)
    assert res == SampleRejection("MISSING_FIELD", "attribution_text")


def test_disallowed_license_rejected() -> None:
    res = validate_sample({**GOOD, "license": "all-rights-reserved"}, ALLOWED_LICENSES)
    assert res == SampleRejection("LICENSE", "license")


def test_invalid_values_rejected() -> None:
    for bad in ({"duration_sec": 0}, {"media_type": "Image"}, {"source": "youtube"}):
        assert isinstance(validate_sample({**GOOD, **bad}, ALLOWED_LICENSES), SampleRejection)


def test_shipped_manifest() -> None:
    m = load_manifest()
    assert check_split(m)
    assert {s.source for s in m.samples} == {"nasa-images", "internet-archive"}
    assert {s.media_type for s in m.samples} == {"Video", "Audio", "AudioVideo"}
    ids = [s.id for s in m.samples]
    assert len(set(ids)) == len(ids)
    assert sorted(m.tuning + m.held_out) == sorted(ids)
    assert all(s.license in ALLOWED_LICENSES for s in m.samples)
    for s in m.samples:
        assert isinstance(validate_sample(s.model_dump(mode="json"), ALLOWED_LICENSES), SampleMeta)


_text = st.text(min_size=1, max_size=8).filter(lambda t: t.strip() != "")
_valid = st.fixed_dictionaries(
    {
        "id": _text,
        "source": st.sampled_from(["nasa-images", "internet-archive"]),
        "source_url": st.just("https://archive.org/details/x"),
        "license": st.sampled_from(["public-domain", "CC0-1.0", "proprietary", "unknown"]),
        "attribution_text": _text,
        "capture_year": st.integers(1800, 2100),
        "media_type": st.sampled_from(["Video", "Audio", "AudioVideo"]),
        "duration_sec": st.floats(min_value=0.001, max_value=1e6),
    }
)
_ALLOWED = frozenset({"public-domain", "CC0-1.0"})


@pytest.mark.property(38)
@given(raw=_valid, drop=st.one_of(st.none(), st.sampled_from(sorted(GOOD))))
def test_property_38_sample_validation(raw: dict[str, Any], drop: str | None) -> None:
    """Feature: retro-videophone-resurrection, Property 38: Sample metadata and split validation

    **Validates: Requirements 24.2, 24.3, 24.4, 24.6**
    """
    candidate = {k: v for k, v in raw.items() if k != drop}
    accepted = isinstance(validate_sample(candidate, _ALLOWED), SampleMeta)
    assert accepted == (drop is None and raw["license"] in _ALLOWED)


_ids = st.lists(st.text(min_size=1, max_size=3), max_size=8)


@pytest.mark.property(38)
@given(tuning=_ids, held_out=_ids)
def test_property_38_split(tuning: list[str], held_out: list[str]) -> None:
    """Feature: retro-videophone-resurrection, Property 38: Sample metadata and split validation

    **Validates: Requirements 24.7**
    """
    m = DatasetManifest(samples=[], tuning=tuning, held_out=held_out)
    assert check_split(m) == (not set(tuning) & set(held_out))
