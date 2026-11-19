"""PSNR and SSIM on 8-bit luma, computed with scikit-image (Requirements 25.2, 25.4, 25.10)."""

from __future__ import annotations

from collections.abc import Sequence

import numpy as np
import numpy.typing as npt
from skimage.metrics import peak_signal_noise_ratio, structural_similarity

Luma = npt.NDArray[np.uint8]

SSIM_WIN_SIZE = 11
PSNR_CAP_DB = 100.0


def to_luma(rgb: npt.NDArray[np.uint8]) -> Luma:
    """Return ``round(0.299 R + 0.587 G + 0.114 B)`` as a 2-D uint8 array.

    Integer arithmetic keeps the result exact, and the rounding is half up.
    """
    if rgb.ndim != 3 or rgb.shape[2] < 3:
        raise ValueError(f"expected an H x W x 3 array, got shape {rgb.shape}")
    px = rgb[..., :3].astype(np.int64)
    total = 299 * px[..., 0] + 587 * px[..., 1] + 114 * px[..., 2]
    return ((total + 500) // 1000).astype(np.uint8)


def _require_same_shape(a: Luma, b: Luma) -> None:
    if a.ndim != 2 or b.ndim != 2:
        raise ValueError(f"expected 2-D luma images, got {a.shape} and {b.shape}")
    if a.shape != b.shape:
        raise ValueError(f"shape mismatch: {a.shape} vs {b.shape}")


def psnr(a: Luma, b: Luma) -> float:
    """PSNR in dB with data range 255. ``inf`` when the images are identical."""
    _require_same_shape(a, b)
    if np.array_equal(a, b):
        return float("inf")
    return float(peak_signal_noise_ratio(a, b, data_range=255))  # type: ignore[no-untyped-call]


def cap_psnr(db: float) -> float:
    """Cap PSNR at 100 dB so reports never contain ``Infinity``."""
    return min(db, PSNR_CAP_DB)


def ssim(a: Luma, b: Luma) -> float:
    """Mean SSIM with the Wang et al. 2004 parameters."""
    _require_same_shape(a, b)
    if min(a.shape) < SSIM_WIN_SIZE:
        raise ValueError(f"image {a.shape} is smaller than {SSIM_WIN_SIZE}x{SSIM_WIN_SIZE}")
    return float(
        structural_similarity(  # type: ignore[no-untyped-call]
            a,
            b,
            data_range=255,
            win_size=SSIM_WIN_SIZE,
            gaussian_weights=True,
            sigma=1.5,
            use_sample_covariance=False,
            K1=0.01,
            K2=0.03,
        )
    )


def percentile95(xs: Sequence[float]) -> float:
    """95th percentile by the nearest-rank method."""
    if not xs:
        raise ValueError("percentile95 of an empty sequence")
    ordered = sorted(xs)
    rank = (95 * len(ordered) + 99) // 100  # ceil(0.95 * n), exact in integers
    return float(ordered[rank - 1])
