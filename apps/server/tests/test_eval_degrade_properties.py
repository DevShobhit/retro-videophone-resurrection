"""Property 15 (Python counterpart): encoded frame format of the harness degrade function.

``test_eval_degrade.py`` checks the shared ``quantize.json`` vectors and a 16-level property.
This file adds output dimensions and dtype for arbitrary input sizes, equal channels on the
16-level grid, Color_24bit passthrough apart from resizing, idempotence and luma monotonicity.
"""

from __future__ import annotations

import numpy as np
import pytest
from hypothesis import given
from hypothesis import strategies as st
from hypothesis.extra import numpy as hnp

from rvr_eval.degrade import RESOLUTION, CompressionProfile, encode_frame, quantize_gray16
from rvr_eval.imageio import resize_to

LEVELS = {i * 17 for i in range(16)}

_frames = hnp.arrays(
    np.uint8,
    st.tuples(st.integers(1, 12), st.integers(1, 12), st.just(3)),
)
_profiles = st.sampled_from(["Standard", "High_Res"])


def _luma(px: tuple[int, int, int]) -> int:
    return (299 * px[0] + 587 * px[1] + 114 * px[2] + 500) // 1000


@pytest.mark.property(15)
@given(_frames, _profiles)
def test_encode_frame_grayscale_format(rgb: np.ndarray, profile: CompressionProfile) -> None:
    """Feature: retro-videophone-resurrection, Property 15: Encoded frame format.

    **Validates: Requirements 10.2, 10.3, 11.2, 11.3**
    """
    width, height = RESOLUTION[profile]
    out = encode_frame(rgb, "Grayscale_4bit", profile)
    assert out.shape == (height, width, 3)
    assert out.dtype == np.uint8
    assert np.array_equal(out[..., 0], out[..., 1])
    assert np.array_equal(out[..., 1], out[..., 2])
    assert set(np.unique(out).tolist()) <= LEVELS


@pytest.mark.property(15)
@given(_frames, _profiles)
def test_encode_frame_color_only_resizes(rgb: np.ndarray, profile: CompressionProfile) -> None:
    """Feature: retro-videophone-resurrection, Property 15: Encoded frame format.

    **Validates: Requirements 10.2, 10.3, 11.2, 11.3**
    """
    width, height = RESOLUTION[profile]
    out = encode_frame(rgb, "Color_24bit", profile)
    assert out.shape == (height, width, 3)
    assert out.dtype == np.uint8
    assert np.array_equal(out, resize_to(rgb, width, height))


@pytest.mark.property(15)
@given(_frames, _profiles)
def test_grayscale_is_quantized_resize(rgb: np.ndarray, profile: CompressionProfile) -> None:
    """Feature: retro-videophone-resurrection, Property 15: Encoded frame format.

    **Validates: Requirements 10.2, 10.3, 11.2, 11.3**
    """
    width, height = RESOLUTION[profile]
    expected = quantize_gray16(resize_to(rgb, width, height))
    assert np.array_equal(encode_frame(rgb, "Grayscale_4bit", profile), expected)


@pytest.mark.property(15)
@given(_frames)
def test_quantize_is_idempotent(rgb: np.ndarray) -> None:
    """Feature: retro-videophone-resurrection, Property 15: Encoded frame format.

    **Validates: Requirements 11.2, 11.3**
    """
    once = quantize_gray16(rgb)
    assert once.dtype == np.uint8
    assert np.array_equal(quantize_gray16(once), once)


@pytest.mark.property(15)
@given(
    st.tuples(*[st.integers(0, 255)] * 3),
    st.tuples(*[st.integers(0, 255)] * 3),
)
def test_quantize_is_monotonic_in_luma(a: tuple[int, int, int], b: tuple[int, int, int]) -> None:
    """Feature: retro-videophone-resurrection, Property 15: Encoded frame format.

    **Validates: Requirements 11.2, 11.3**
    """
    if _luma(a) > _luma(b):
        a, b = b, a
    pair = np.array([[a, b]], dtype=np.uint8)
    out = quantize_gray16(pair)
    assert int(out[0, 0, 0]) <= int(out[0, 1, 0])
