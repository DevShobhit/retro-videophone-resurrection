import { resize } from './frame';
import type { Frame } from './types';

/** Weights of the 3x3 blur that the unsharp step subtracts (sum 16). */
const BLUR = [1, 2, 1, 2, 4, 2, 1, 2, 1] as const;
/** Unsharp strength: out = c + AMOUNT * (c - blur(c)). */
const AMOUNT = 1;

/**
 * Local stand-in for a restoration provider in Demo Mode (Requirement 30.17). Upscales the degraded
 * frame to twice the width and height with bilinear smoothing, then applies a 3x3 unsharp (sharpen)
 * convolution with edge clamping and clamps every channel to 0..255. Alpha is kept. Pure: the output
 * depends only on the input, and the input is not modified.
 */
export function restoreFilter(frame: Frame): Frame {
  const up = resize(frame, frame.width * 2, frame.height * 2);
  const { width: w, height: h } = up;
  const src = up.pixels;
  const out = new Uint8ClampedArray(src.length);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const o = (y * w + x) * 4;
      for (let c = 0; c < 3; c++) {
        let blur = 0;
        for (let k = 0; k < 9; k++) {
          const xx = Math.min(w - 1, Math.max(0, x + (k % 3) - 1));
          const yy = Math.min(h - 1, Math.max(0, y + Math.floor(k / 3) - 1));
          blur += (src[(yy * w + xx) * 4 + c] ?? 0) * (BLUR[k] as number);
        }
        const centre = src[o + c] ?? 0;
        out[o + c] = Math.round(centre + AMOUNT * (centre - blur / 16));
      }
      out[o + 3] = src[o + 3] ?? 255;
    }
  }
  return { ...frame, width: w, height: h, pixels: out };
}
