import type { ColorMode, CompressionProfile, Frame } from './types';

export const DEFAULT_COLOR_MODE: ColorMode = 'Grayscale_4bit';
export const DEFAULT_PROFILE: CompressionProfile = 'Standard';

export const RESOLUTION: Record<CompressionProfile, { w: number; h: number }> = {
  Standard: { w: 160, h: 120 },
  High_Res: { w: 320, h: 240 },
};

/** Maps a color to one of 16 gray levels (`level * 17`), using luma weights. */
export function quantizeGray16(r: number, g: number, b: number): [number, number, number] {
  const y = Math.round(0.299 * r + 0.587 * g + 0.114 * b);
  const level = Math.min(15, Math.floor(y / 16));
  const v = level * 17;
  return [v, v, v];
}

/** Bilinear resize of an RGBA frame. Returns a copy when the size is unchanged. */
export function resize(f: Frame, w: number, h: number): Frame {
  const out = new Uint8ClampedArray(w * h * 4);
  const sx = f.width / w;
  const sy = f.height / h;
  for (let y = 0; y < h; y++) {
    const fy = Math.min(Math.max((y + 0.5) * sy - 0.5, 0), f.height - 1);
    const y0 = Math.floor(fy);
    const y1 = Math.min(y0 + 1, f.height - 1);
    const wy = fy - y0;
    for (let x = 0; x < w; x++) {
      const fx = Math.min(Math.max((x + 0.5) * sx - 0.5, 0), f.width - 1);
      const x0 = Math.floor(fx);
      const x1 = Math.min(x0 + 1, f.width - 1);
      const wx = fx - x0;
      const o = (y * w + x) * 4;
      for (let c = 0; c < 4; c++) {
        const p = (yy: number, xx: number): number => f.pixels[(yy * f.width + xx) * 4 + c] ?? 0;
        const top = p(y0, x0) * (1 - wx) + p(y0, x1) * wx;
        const bot = p(y1, x0) * (1 - wx) + p(y1, x1) * wx;
        out[o + c] = Math.round(top * (1 - wy) + bot * wy);
      }
    }
  }
  return { ...f, width: w, height: h, pixels: out };
}

/**
 * Resizes to the profile resolution (160x120 or 320x240) and, in
 * Grayscale_4bit, quantizes every pixel to 16 gray levels. Color_24bit keeps
 * 8 bits per channel. Alpha is preserved.
 */
export function encodeFrame(
  f: Frame,
  mode: ColorMode = DEFAULT_COLOR_MODE,
  profile: CompressionProfile = DEFAULT_PROFILE,
): Frame {
  const { w, h } = RESOLUTION[profile];
  const scaled = resize(f, w, h);
  if (mode === 'Grayscale_4bit') {
    const px = scaled.pixels;
    for (let i = 0; i < px.length; i += 4) {
      const [v] = quantizeGray16(px[i] ?? 0, px[i + 1] ?? 0, px[i + 2] ?? 0);
      px[i] = v;
      px[i + 1] = v;
      px[i + 2] = v;
    }
  }
  return scaled;
}

/** Largest size with the source aspect ratio that fits in the box. */
export function fitAspect(
  srcW: number,
  srcH: number,
  boxW: number,
  boxH: number,
): { w: number; h: number } {
  const scale = Math.min(boxW / srcW, boxH / srcH);
  return { w: Math.floor(srcW * scale), h: Math.floor(srcH * scale) };
}
