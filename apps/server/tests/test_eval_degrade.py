from __future__ import annotations

import json
from pathlib import Path
from typing import Any

import numpy as np
import pytest
from hypothesis import given
from hypothesis import strategies as st
from hypothesis.extra import numpy as hnp
from PIL import Image

from rvr_eval.degrade import encode_frame, quantize_gray16
from rvr_eval.imageio import decode_png, encode_png, load_frame, resize_to

VECTORS = (
    Path(__file__).resolve().parents[3] / "packages" / "contracts" / "vectors" / "quantize.json"
)


def _vectors() -> dict[str, Any]:
    data: dict[str, Any] = json.loads(VECTORS.read_text())
    return data


def _check(cases: list[dict[str, list[int]]]) -> None:
    for case in cases:
        px = np.array([[case["input"]]], dtype=np.uint8)
        assert quantize_gray16(px)[0, 0].tolist() == case["output"], case["input"]


def test_quantize_matches_shared_gray_vectors() -> None:
    gray = _vectors()["gray"]
    assert len(gray) == 256
    _check(gray)


def test_quantize_matches_shared_color_vectors() -> None:
    colors = _vectors()["colors"]
    assert len(colors) == 12
    _check(colors)


def test_quantize_rounds_half_up() -> None:
    # Luma is exactly 15.5: half up gives 16 (level 1, output 17); rounding down would give 0.
    px = np.array([[[8, 20, 12]]], dtype=np.uint8)
    assert quantize_gray16(px)[0, 0].tolist() == [17, 17, 17]


@given(hnp.arrays(np.uint8, st.tuples(st.integers(1, 6), st.integers(1, 6), st.just(3))))
def test_quantize_outputs_sixteen_levels(rgb: np.ndarray) -> None:
    out = quantize_gray16(rgb)
    assert out.shape == rgb.shape
    assert set(np.unique(out).tolist()) <= {i * 17 for i in range(16)}
    assert np.array_equal(out[..., 0], out[..., 1])
    assert np.array_equal(out[..., 1], out[..., 2])


@pytest.mark.parametrize(("profile", "size"), [("Standard", (160, 120)), ("High_Res", (320, 240))])
def test_encode_frame_dimensions_and_levels(profile: Any, size: tuple[int, int]) -> None:
    rng = np.random.default_rng(1)
    src = rng.integers(0, 256, size=(97, 131, 3), dtype=np.uint8)
    gray = encode_frame(src, "Grayscale_4bit", profile)
    assert gray.shape == (size[1], size[0], 3)
    assert set(np.unique(gray).tolist()) <= {i * 17 for i in range(16)}
    color = encode_frame(src, "Color_24bit", profile)
    assert color.shape == (size[1], size[0], 3)
    assert len(np.unique(color)) > 16


def test_png_round_trip_and_load_frame(tmp_path: Path) -> None:
    rng = np.random.default_rng(2)
    src = rng.integers(0, 256, size=(12, 20, 3), dtype=np.uint8)
    data = encode_png(src)
    assert np.array_equal(decode_png(data), src)
    path = tmp_path / "a.png"
    path.write_bytes(data)
    assert np.array_equal(load_frame(path), src)


def test_decode_converts_to_rgb(tmp_path: Path) -> None:
    path = tmp_path / "g.png"
    Image.new("L", (5, 4), 100).save(path)
    out = load_frame(path)
    assert out.shape == (4, 5, 3)
    assert (out == 100).all()


def test_resize_to_dimensions_and_validation() -> None:
    src = np.zeros((10, 30, 3), dtype=np.uint8)
    assert resize_to(src, 7, 5).shape == (5, 7, 3)
    assert resize_to(src, 30, 10).shape == src.shape
    with pytest.raises(ValueError, match="positive"):
        resize_to(src, 0, 5)


def test_decode_rejects_garbage() -> None:
    with pytest.raises(Exception, match="cannot identify"):
        decode_png(b"not an image")
