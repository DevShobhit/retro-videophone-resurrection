"""Image IO for the harness: PNG and JPEG decode, PNG encode, LANCZOS resize.

Requirements 25.1, 25.9.

``Image.MAX_IMAGE_PIXELS`` is left at its default, so decompression-bomb images raise an error.
"""

from __future__ import annotations

import io
from pathlib import Path

import numpy as np
import numpy.typing as npt
from PIL import Image

Rgb = npt.NDArray[np.uint8]


def _to_rgb_array(image: Image.Image) -> Rgb:
    return np.asarray(image.convert("RGB"), dtype=np.uint8).copy()


def decode_png(data: bytes) -> Rgb:
    """Decode PNG or JPEG bytes into an H x W x 3 uint8 array."""
    with Image.open(io.BytesIO(data)) as image:
        return _to_rgb_array(image)


def load_frame(path: Path | str) -> Rgb:
    """Load an image file into an H x W x 3 uint8 array."""
    with Image.open(path) as image:
        return _to_rgb_array(image)


def encode_png(rgb: Rgb) -> bytes:
    """Encode an H x W x 3 uint8 array as PNG bytes."""
    if rgb.ndim != 3 or rgb.shape[2] != 3 or rgb.dtype != np.uint8:
        raise ValueError(f"expected an H x W x 3 uint8 array, got {rgb.dtype} {rgb.shape}")
    out = io.BytesIO()
    Image.fromarray(rgb, mode="RGB").save(out, format="PNG")
    return out.getvalue()


def resize_to(rgb: Rgb, width: int, height: int) -> Rgb:
    """Resize to ``width`` x ``height`` with LANCZOS (a copy when the size already matches)."""
    if width < 1 or height < 1:
        raise ValueError(f"target size must be positive, got {width}x{height}")
    if rgb.ndim != 3 or rgb.shape[2] != 3:
        raise ValueError(f"expected an H x W x 3 array, got shape {rgb.shape}")
    if rgb.shape[1] == width and rgb.shape[0] == height:
        return rgb.copy()
    resized = Image.fromarray(rgb, mode="RGB").resize((width, height), Image.Resampling.LANCZOS)
    return np.asarray(resized, dtype=np.uint8).copy()
