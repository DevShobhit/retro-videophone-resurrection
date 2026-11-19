"""Degrade function matching the browser's ``quantizeGray16`` and ``encodeFrame``.

Requirements 10.2, 10.3, 11.2, 11.3, 25.1.
"""

from __future__ import annotations

from typing import Final, Literal

import numpy as np
import numpy.typing as npt

from rvr_eval.imageio import resize_to

ColorMode = Literal["Grayscale_4bit", "Color_24bit"]
CompressionProfile = Literal["Standard", "High_Res"]

RESOLUTION: Final[dict[CompressionProfile, tuple[int, int]]] = {
    "Standard": (160, 120),
    "High_Res": (320, 240),
}

Rgb = npt.NDArray[np.uint8]


def quantize_gray16(rgb: Rgb) -> Rgb:
    """Map each pixel to one of 16 gray levels, output ``level * 17`` in all three channels.

    Luma is ``round(0.299 R + 0.587 G + 0.114 B)`` rounded half up in integer arithmetic, and
    ``level = min(15, y // 16)``, as on the TypeScript side.
    """
    if rgb.ndim != 3 or rgb.shape[2] < 3:
        raise ValueError(f"expected an H x W x 3 array, got shape {rgb.shape}")
    px = rgb[..., :3].astype(np.int64)
    luma = (299 * px[..., 0] + 587 * px[..., 1] + 114 * px[..., 2] + 500) // 1000
    level = np.minimum(15, luma // 16)
    gray = (level * 17).astype(np.uint8)
    return np.repeat(gray[..., np.newaxis], 3, axis=2)


def encode_frame(rgb: Rgb, mode: ColorMode, profile: CompressionProfile) -> Rgb:
    """Resize to the profile resolution, then quantize to 16 grays in Grayscale_4bit mode."""
    width, height = RESOLUTION[profile]
    scaled = resize_to(rgb, width, height)
    if mode == "Grayscale_4bit":
        return quantize_gray16(scaled)
    return scaled
