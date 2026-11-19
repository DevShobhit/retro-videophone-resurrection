from __future__ import annotations

import math

import numpy as np
import pytest
from hypothesis import given
from hypothesis import strategies as st

from rvr_eval.metrics import Luma, cap_psnr, percentile95, psnr, ssim, to_luma

C1 = (0.01 * 255) ** 2
C2 = (0.03 * 255) ** 2


def _const(value: int, shape: tuple[int, int] = (16, 16)) -> Luma:
    return np.full(shape, value, dtype=np.uint8)


def _wang_reference(a: Luma, b: Luma) -> float:
    """Direct Wang et al. SSIM: 11x11 gaussian (sigma 1.5), valid region only."""
    ax = np.arange(-5, 6, dtype=np.float64)
    g = np.exp(-(ax**2) / (2 * 1.5**2))
    w = np.outer(g, g)
    w /= w.sum()
    x, y = a.astype(np.float64), b.astype(np.float64)
    h, wd = x.shape
    out = np.empty((h - 10, wd - 10))
    for i in range(h - 10):
        for j in range(wd - 10):
            px, py = x[i : i + 11, j : j + 11], y[i : i + 11, j : j + 11]
            mx, my = (w * px).sum(), (w * py).sum()
            vx = (w * px * px).sum() - mx * mx
            vy = (w * py * py).sum() - my * my
            cov = (w * px * py).sum() - mx * my
            out[i, j] = ((2 * mx * my + C1) * (2 * cov + C2)) / (
                (mx * mx + my * my + C1) * (vx + vy + C2)
            )
    return float(out.mean())


def test_identical_images() -> None:
    rng = np.random.default_rng(0)
    img = rng.integers(0, 256, (32, 40), dtype=np.uint8)
    assert ssim(img, img) == pytest.approx(1.0, abs=1e-12)
    assert psnr(img, img) == math.inf
    assert cap_psnr(psnr(img, img)) == 100.0


def test_constant_images_ssim_formula() -> None:
    c1, c2 = 100, 140
    expected = (2 * c1 * c2 + C1) / (c1**2 + c2**2 + C1)
    assert ssim(_const(c1), _const(c2)) == pytest.approx(expected, abs=1e-9)


def test_constant_offset_psnr() -> None:
    d = 5
    expected = 10 * math.log10(255**2 / d**2)
    assert psnr(_const(100), _const(100 + d)) == pytest.approx(expected, abs=1e-9)


def test_ssim_matches_wang_window() -> None:
    rng = np.random.default_rng(1)
    a = rng.integers(0, 256, (24, 28), dtype=np.uint8)
    noise = rng.integers(-20, 21, a.shape)
    b = np.clip(a.astype(np.int64) + noise, 0, 255).astype(np.uint8)
    assert ssim(a, b) == pytest.approx(_wang_reference(a, b), abs=1e-9)


def test_cap_psnr_keeps_finite_values() -> None:
    assert cap_psnr(42.5) == 42.5
    assert cap_psnr(150.0) == 100.0


def test_shape_errors() -> None:
    with pytest.raises(ValueError):
        ssim(_const(1, (16, 16)), _const(1, (16, 17)))
    with pytest.raises(ValueError):
        psnr(_const(1, (16, 16)), _const(1, (17, 16)))
    with pytest.raises(ValueError):
        ssim(_const(1, (10, 20)), _const(1, (10, 20)))
    with pytest.raises(ValueError):
        ssim(_const(1, (20, 10)), _const(1, (20, 10)))
    ssim(_const(1, (11, 11)), _const(2, (11, 11)))  # exactly 11x11 is allowed


def test_to_luma_known_values() -> None:
    rgb = np.array([[[255, 255, 255], [0, 0, 0], [255, 0, 0], [0, 255, 0], [0, 0, 255]]], np.uint8)
    # 76.245 -> 76, 149.685 -> 150, 29.07 -> 29
    assert to_luma(rgb).tolist() == [[255, 0, 76, 150, 29]]
    # gray input is the identity
    gray = np.arange(256, dtype=np.uint8)
    assert to_luma(np.stack([gray] * 3, axis=-1)[None]).tolist() == [gray.tolist()]


def test_to_luma_rounds_half_up() -> None:
    # 0.114 * 250 = 28.5 exactly; half up gives 29 (banker's rounding would give 28).
    rgb = np.array([[[0, 0, 250]]], np.uint8)
    assert to_luma(rgb).tolist() == [[29]]


def test_percentile95_nearest_rank() -> None:
    assert percentile95([5.0]) == 5.0
    assert percentile95([float(i) for i in range(1, 21)]) == 19.0  # ceil(19) -> 19th
    assert percentile95([float(i) for i in range(1, 11)]) == 10.0  # ceil(9.5) -> 10th
    assert percentile95([3.0, 1.0, 2.0]) == 3.0
    with pytest.raises(ValueError):
        percentile95([])


@given(st.lists(st.floats(0, 1e6, allow_nan=False), min_size=1, max_size=200))
def test_percentile95_is_member_and_covers_95_percent(xs: list[float]) -> None:
    p = percentile95(xs)
    assert p in xs
    assert sum(1 for x in xs if x <= p) >= 0.95 * len(xs)
