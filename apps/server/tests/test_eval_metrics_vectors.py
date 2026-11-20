"""Unit tests (task 16.11): PSNR/SSIM known vectors from closed forms (Requirement 25)."""

from __future__ import annotations

import math

import numpy as np
import pytest

from rvr_eval.metrics import Luma, cap_psnr, percentile95, psnr, ssim, to_luma

C1 = (0.01 * 255) ** 2
C2 = (0.03 * 255) ** 2


def _const(value: int, shape: tuple[int, int] = (16, 16)) -> Luma:
    return np.full(shape, value, dtype=np.uint8)


def _stripes(shape: tuple[int, int] = (24, 24), period: int = 4) -> Luma:
    cols = (np.arange(shape[1]) // (period // 2)) % 2
    return np.tile((cols * 200 + 20).astype(np.uint8), (shape[0], 1))


@pytest.mark.parametrize("d", [1, 2, 10, 64, 255])
def test_psnr_constant_offset_closed_form(d: int) -> None:
    # MSE = d^2 so PSNR = 20*log10(255/d)
    expected = 20 * math.log10(255 / d)
    assert psnr(_const(0), _const(d)) == pytest.approx(expected, abs=1e-9)


def test_psnr_full_scale_difference_is_zero_db() -> None:
    # MSE = 255^2 so PSNR = 10*log10(1) = 0; also checks uint8 subtraction does not wrap.
    assert psnr(_const(0), _const(255)) == pytest.approx(0.0, abs=1e-12)


def test_psnr_hand_computed_tiny_image_and_symmetry() -> None:
    a = np.zeros((2, 2), dtype=np.uint8)
    b = np.array([[1, 2], [3, 4]], dtype=np.uint8)
    # MSE = (1 + 4 + 9 + 16) / 4 = 7.5; PSNR = 10*log10(255^2 / 7.5)
    expected = 10 * math.log10(255**2 / 7.5)
    assert psnr(a, b) == pytest.approx(expected, abs=1e-9)
    assert psnr(b, a) == pytest.approx(expected, abs=1e-9)


def test_psnr_one_differing_pixel() -> None:
    a = _const(50, (10, 10))
    b = a.copy()
    b[3, 4] = 60
    # MSE = 10^2 / 100 = 1 so PSNR = 10*log10(255^2) = 20*log10(255)
    assert psnr(a, b) == pytest.approx(20 * math.log10(255), abs=1e-9)


def test_cap_psnr_boundaries() -> None:
    assert cap_psnr(math.inf) == 100.0
    assert cap_psnr(100.0) == 100.0
    assert cap_psnr(0.0) == 0.0


@pytest.mark.parametrize(("c1", "c2"), [(0, 255), (128, 128), (30, 200)])
def test_ssim_constant_vs_constant_closed_form(c1: int, c2: int) -> None:
    # Zero variance and covariance: SSIM = (2*c1*c2 + C1) / (c1^2 + c2^2 + C1)
    expected = (2 * c1 * c2 + C1) / (c1**2 + c2**2 + C1)
    assert ssim(_const(c1), _const(c2)) == pytest.approx(expected, abs=1e-9)


def test_ssim_minimum_size_single_window_closed_form() -> None:
    # An 11x11 image has exactly one window, so the closed form for constants applies.
    c1, c2 = 60, 90
    expected = (2 * c1 * c2 + C1) / (c1**2 + c2**2 + C1)
    assert ssim(_const(c1, (11, 11)), _const(c2, (11, 11))) == pytest.approx(expected, abs=1e-9)
    assert ssim(_const(c1, (11, 13)), _const(c2, (11, 13))) == pytest.approx(expected, abs=1e-9)


def test_ssim_identical_constant_image_is_one() -> None:
    assert ssim(_const(77), _const(77)) == pytest.approx(1.0, abs=1e-12)


def test_ssim_is_symmetric() -> None:
    rng = np.random.default_rng(7)
    a = rng.integers(0, 256, (20, 22), dtype=np.uint8)
    b = rng.integers(0, 256, (20, 22), dtype=np.uint8)
    assert ssim(a, b) == pytest.approx(ssim(b, a), abs=1e-12)


def test_ssim_shifted_pattern_is_below_one() -> None:
    a = _stripes()
    shifted = np.roll(a, 1, axis=1)  # shifting by a quarter period breaks the structure term
    value = ssim(a, shifted)
    assert value < 0.9
    assert value < ssim(a, a)


def test_ssim_inverted_pattern_is_negative() -> None:
    # Perfectly anti-correlated stripes about the same mean give negative covariance.
    a = _stripes(period=8)
    inverted = (220 - (a.astype(np.int64) - 20)).astype(np.uint8)
    assert ssim(a, inverted) < 0.0


def test_size_boundary_errors() -> None:
    with pytest.raises(ValueError):
        ssim(_const(1, (10, 10)), _const(1, (10, 10)))
    with pytest.raises(ValueError):
        psnr(_const(1, (4, 4)), _const(1, (4, 5)))
    with pytest.raises(ValueError):
        psnr(np.zeros((4, 4, 3), np.uint8), np.zeros((4, 4, 3), np.uint8))


def test_to_luma_rejects_non_rgb_shape() -> None:
    with pytest.raises(ValueError):
        to_luma(np.zeros((4, 4), np.uint8))
    with pytest.raises(ValueError):
        to_luma(np.zeros((4, 4, 2), np.uint8))


@pytest.mark.parametrize(
    ("n", "rank"),
    [(1, 1), (2, 2), (10, 10), (20, 19), (21, 20), (100, 95), (101, 96)],
)
def test_percentile95_nearest_rank_vectors(n: int, rank: int) -> None:
    # rank = ceil(0.95 * n), computed by hand; values 1..n so the result equals the rank.
    assert percentile95([float(i) for i in range(1, n + 1)]) == float(rank)


def test_percentile95_unsorted_with_duplicates_and_inputs_untouched() -> None:
    xs = [9.0, 1.0, 9.0, 5.0]
    # sorted [1, 5, 9, 9], rank = ceil(3.8) = 4 -> 9
    assert percentile95(xs) == 9.0
    assert xs == [9.0, 1.0, 9.0, 5.0]
