"""Property 38 completion: sample metadata and split validation (task 16.6).

Complements the two Property 38 tests in test_eval_dataset.py with per-field, license,
bounds, and split-structure coverage.
"""

from __future__ import annotations

import math
from typing import Any

import pytest
from hypothesis import assume, given
from hypothesis import strategies as st

from rvr_eval.dataset import (
    ALLOWED_LICENSES,
    DatasetManifest,
    SampleMeta,
    SampleRejection,
    check_split,
    validate_sample,
)

REQUIRED = (
    "source",
    "source_url",
    "license",
    "attribution_text",
    "capture_year",
    "media_type",
    "duration_sec",
)
TEXT_FIELDS = ("id", "license", "attribution_text")

_text = st.text(min_size=1, max_size=8).filter(lambda t: t.strip() != "")
_valid = st.fixed_dictionaries(
    {
        "id": _text,
        "source": st.sampled_from(["nasa-images", "internet-archive"]),
        "source_url": st.sampled_from(
            ["https://images.nasa.gov/details/a", "https://archive.org/details/x"]
        ),
        "license": st.sampled_from(sorted(ALLOWED_LICENSES)),
        "attribution_text": _text,
        "capture_year": st.integers(1800, 2100),
        "media_type": st.sampled_from(["Video", "Audio", "AudioVideo"]),
        "duration_sec": st.floats(min_value=0.001, max_value=1e6),
    }
)
_ALL_FIELDS = ("id", *REQUIRED)


@pytest.mark.property(38)
@given(raw=_valid)
def test_property_38_valid_sample_accepted(raw: dict[str, Any]) -> None:
    """Feature: retro-videophone-resurrection, Property 38: Sample metadata and split validation
    **Validates: Requirements 24.2, 24.3, 24.4, 24.6**
    """
    assert isinstance(validate_sample(raw), SampleMeta)


@pytest.mark.property(38)
@given(raw=_valid, field=st.sampled_from(_ALL_FIELDS))
def test_property_38_missing_field_rejected(raw: dict[str, Any], field: str) -> None:
    """Feature: retro-videophone-resurrection, Property 38: Sample metadata and split validation
    **Validates: Requirements 24.3, 24.4, 24.6**
    """
    candidate = {k: v for k, v in raw.items() if k != field}
    assert validate_sample(candidate) == SampleRejection("MISSING_FIELD", field)


@pytest.mark.property(38)
@given(
    raw=_valid,
    field=st.sampled_from(TEXT_FIELDS),
    blank=st.text(alphabet=" \t\n", max_size=5),
)
def test_property_38_blank_text_field_rejected(raw: dict[str, Any], field: str, blank: str) -> None:
    """Feature: retro-videophone-resurrection, Property 38: Sample metadata and split validation
    **Validates: Requirements 24.3, 24.6**
    """
    res = validate_sample({**raw, field: blank})
    assert isinstance(res, SampleRejection)
    assert res.field == field


@pytest.mark.property(38)
@given(
    raw=_valid,
    license_=st.text(max_size=12).filter(lambda t: t not in ALLOWED_LICENSES and t.strip() != ""),
)
def test_property_38_license_outside_allowed_set_rejected(
    raw: dict[str, Any], license_: str
) -> None:
    """Feature: retro-videophone-resurrection, Property 38: Sample metadata and split validation
    **Validates: Requirements 24.2, 24.6**
    """
    assert validate_sample({**raw, "license": license_}) == SampleRejection("LICENSE", "license")


@pytest.mark.property(38)
@given(raw=_valid, allowed=st.frozensets(_text, max_size=4))
def test_property_38_license_membership_uses_given_set(
    raw: dict[str, Any], allowed: frozenset[str]
) -> None:
    """Feature: retro-videophone-resurrection, Property 38: Sample metadata and split validation
    **Validates: Requirements 24.2**
    """
    res = validate_sample(raw, allowed)
    assert isinstance(res, SampleMeta) == (raw["license"].strip() in allowed)


@pytest.mark.property(38)
@given(raw=_valid, year=st.integers(-5000, 6000))
def test_property_38_capture_year_bounds(raw: dict[str, Any], year: int) -> None:
    """Feature: retro-videophone-resurrection, Property 38: Sample metadata and split validation
    **Validates: Requirements 24.4, 24.6**
    """
    res = validate_sample({**raw, "capture_year": year})
    if 1800 <= year <= 2100:
        assert isinstance(res, SampleMeta)
    else:
        assert res == SampleRejection("INVALID_FIELD", "capture_year")


@pytest.mark.property(38)
@given(
    raw=_valid,
    duration=st.floats(allow_nan=True, allow_infinity=True, min_value=None, max_value=None),
)
def test_property_38_duration_must_be_positive_finite(raw: dict[str, Any], duration: float) -> None:
    """Feature: retro-videophone-resurrection, Property 38: Sample metadata and split validation
    **Validates: Requirements 24.4, 24.6**
    """
    res = validate_sample({**raw, "duration_sec": duration})
    if math.isfinite(duration) and duration > 0:
        assert isinstance(res, SampleMeta)
    else:
        assert res == SampleRejection("INVALID_FIELD", "duration_sec")


@pytest.mark.property(38)
@given(
    raw=_valid,
    field=st.sampled_from(["source", "media_type", "source_url"]),
    bad=st.text(max_size=10).filter(
        lambda t: t not in {"nasa-images", "internet-archive", "Video", "Audio", "AudioVideo"}
    ),
)
def test_property_38_invalid_enum_or_url_rejected(
    raw: dict[str, Any], field: str, bad: str
) -> None:
    """Feature: retro-videophone-resurrection, Property 38: Sample metadata and split validation
    **Validates: Requirements 24.1, 24.3, 24.4, 24.6**
    """
    assume(not bad.startswith(("http://", "https://")))
    assert validate_sample({**raw, field: bad}) == SampleRejection("INVALID_FIELD", field)


@st.composite
def _partitioned(draw: st.DrawFn) -> tuple[list[str], list[str], list[str]]:
    ids = draw(
        st.lists(st.text(alphabet="abcxyz019-", min_size=1, max_size=4), unique=True, max_size=12)
    )
    side = draw(st.lists(st.booleans(), min_size=len(ids), max_size=len(ids)))
    tuning = [i for i, s in zip(ids, side, strict=True) if s]
    held = [i for i, s in zip(ids, side, strict=True) if not s]
    return ids, tuning, held


def _manifest(ids: list[str], tuning: list[str], held: list[str]) -> DatasetManifest:
    samples = [SampleMeta.model_validate({**_BASE, "id": i}) for i in ids]
    return DatasetManifest(samples=samples, tuning=tuning, held_out=held)


_BASE: dict[str, Any] = {
    "source": "nasa-images",
    "source_url": "https://images.nasa.gov/details/a",
    "license": "public-domain",
    "attribution_text": "Courtesy of NASA",
    "capture_year": 1969,
    "media_type": "Video",
    "duration_sec": 1.0,
}


@pytest.mark.property(38)
@given(parts=_partitioned())
def test_property_38_partition_is_valid_split(
    parts: tuple[list[str], list[str], list[str]],
) -> None:
    """Feature: retro-videophone-resurrection, Property 38: Sample metadata and split validation
    **Validates: Requirements 24.7**
    """
    ids, tuning, held = parts
    m = _manifest(ids, tuning, held)
    assert check_split(m)
    assert sorted(m.tuning + m.held_out) == sorted(s.id for s in m.samples)


@pytest.mark.property(38)
@given(parts=_partitioned(), data=st.data())
def test_property_38_shared_sample_invalidates_split(
    parts: tuple[list[str], list[str], list[str]], data: st.DataObject
) -> None:
    """Feature: retro-videophone-resurrection, Property 38: Sample metadata and split validation
    **Validates: Requirements 24.7**
    """
    ids, tuning, held = parts
    assume(ids)
    shared = data.draw(st.sampled_from(ids))
    m = _manifest(
        ids,
        [*tuning, shared] if shared not in tuning else tuning,
        [*held, shared] if shared not in held else held,
    )
    assert not check_split(m)


@pytest.mark.property(38)
@given(
    tuning=st.lists(st.text(min_size=1, max_size=3), max_size=8),
    held=st.lists(st.text(min_size=1, max_size=3), max_size=8),
)
def test_property_38_split_symmetric(tuning: list[str], held: list[str]) -> None:
    """Feature: retro-videophone-resurrection, Property 38: Sample metadata and split validation
    **Validates: Requirements 24.7**
    """
    a = DatasetManifest(samples=[], tuning=tuning, held_out=held)
    b = DatasetManifest(samples=[], tuning=held, held_out=tuning)
    assert check_split(a) == check_split(b) == set(tuning).isdisjoint(held)
