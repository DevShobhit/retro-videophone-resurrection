import { readFileSync, writeFileSync } from 'node:fs';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { DEFAULT_COLOR_MODE, DEFAULT_PROFILE, encodeFrame, fitAspect, quantizeGray16, RESOLUTION } from './frame';
import { fcOptions, frameArb, rgbArb } from './testing';

const vectorsUrl = new URL('../../contracts/vectors/quantize.json', import.meta.url);

const sampleColors: [number, number, number][] = [
  [0, 0, 0],
  [255, 255, 255],
  [255, 0, 0],
  [0, 255, 0],
  [0, 0, 255],
  [255, 255, 0],
  [0, 255, 255],
  [255, 0, 255],
  [128, 128, 128],
  [10, 200, 90],
  [200, 100, 50],
  [37, 99, 250],
];

function buildVectors() {
  return {
    description:
      'Expected output of quantizeGray16 (luma 0.299/0.587/0.114, round half up, level = min(15, floor(y/16)), out = level*17). Generated from packages/core/src/frame.ts; set UPDATE_VECTORS=1 to regenerate.',
    gray: Array.from({ length: 256 }, (_, v) => ({
      input: [v, v, v],
      output: quantizeGray16(v, v, v),
    })),
    colors: sampleColors.map((c) => ({ input: c, output: quantizeGray16(...c) })),
  };
}

/** Index of the first pixel whose R, G, B are not equal or not a multiple of 17, or -1. */
function findNonGrayLevelPixel(px: Uint8ClampedArray): number {
  for (let i = 0; i < px.length; i += 4) {
    const v = px[i]!;
    if (px[i + 1] !== v || px[i + 2] !== v || v % 17 !== 0) return i;
  }
  return -1;
}

describe('quantizeGray16', () => {
  it('maps black and white to the extremes', () => {
    expect(quantizeGray16(0, 0, 0)).toEqual([0, 0, 0]);
    expect(quantizeGray16(255, 255, 255)).toEqual([255, 255, 255]);
  });

  it('matches the shared vector file', () => {
    if (process.env.UPDATE_VECTORS === '1') {
      writeFileSync(vectorsUrl, `${JSON.stringify(buildVectors(), null, 2)}\n`);
    }
    const file = JSON.parse(readFileSync(vectorsUrl, 'utf8'));
    expect(file).toEqual(JSON.parse(JSON.stringify(buildVectors())));
    expect(file.gray).toHaveLength(256);
  });
});

describe('encodeFrame', () => {
  it('defaults to Grayscale_4bit and Standard', () => {
    expect(DEFAULT_COLOR_MODE).toBe('Grayscale_4bit');
    expect(DEFAULT_PROFILE).toBe('Standard');
  });

  // Feature: retro-videophone-resurrection, Property 15: Encoded frame format
  // **Validates: Requirements 10.2, 10.3, 11.2, 11.3**
  it('produces profile dimensions, 16 gray levels or full color', () => {
    fc.assert(
      fc.property(
        frameArb({ maxDim: 12 }),
        fc.constantFrom('Grayscale_4bit' as const, 'Color_24bit' as const),
        fc.constantFrom('Standard' as const, 'High_Res' as const),
        (f, mode, profile) => {
          const out = encodeFrame(f, mode, profile);
          const [w, h] = profile === 'Standard' ? [160, 120] : [320, 240];
          expect([out.width, out.height]).toEqual([w, h]);
          expect(out.pixels.length).toBe(w * h * 4);
          if (mode === 'Grayscale_4bit') {
            // Plain loop: an expect() call per pixel (up to 76,800) dominated the run time.
            expect(findNonGrayLevelPixel(out.pixels)).toBe(-1);
          }
        },
      ),
      fcOptions,
    );
  });

  it.each([
    ['Standard', 160, 120],
    ['High_Res', 320, 240],
  ] as const)('encodes a larger 640x480 frame at %s resolution', (profile, w, h) => {
    const pixels = new Uint8ClampedArray(640 * 480 * 4);
    for (let i = 0; i < pixels.length; i++) pixels[i] = (i * 7) % 256;
    const src = { seq: 1, width: 640, height: 480, pixels, receivedAt: 0 };
    const gray = encodeFrame(src, 'Grayscale_4bit', profile);
    expect([gray.width, gray.height]).toEqual([w, h]);
    expect(findNonGrayLevelPixel(gray.pixels)).toBe(-1);
    const color = encodeFrame(src, 'Color_24bit', profile);
    expect([color.width, color.height, color.pixels.length]).toEqual([w, h, w * h * 4]);
  });

  it('keeps a solid color frame unchanged in Color_24bit', () => {
    const pixels = new Uint8ClampedArray(2 * 2 * 4);
    for (let i = 0; i < pixels.length; i += 4) pixels.set([10, 200, 90, 255], i);
    const out = encodeFrame({ seq: 1, width: 2, height: 2, pixels, receivedAt: 0 }, 'Color_24bit');
    expect([...out.pixels.slice(0, 4)]).toEqual([10, 200, 90, 255]);
  });

  it('quantizer output is always a multiple of 17 for any rgb', () => {
    fc.assert(
      fc.property(rgbArb, ({ r, g, b }) => {
        const [v, v2, v3] = quantizeGray16(r, g, b);
        expect(v % 17).toBe(0);
        expect([v2, v3]).toEqual([v, v]);
      }),
      fcOptions,
    );
  });
});

describe('fitAspect', () => {
  // Feature: retro-videophone-resurrection, Property 8: Aspect ratio preserved on resize
  // **Validates: Requirements 4.3**
  it('fits in the box and keeps the ratio within one pixel', () => {
    const dim = fc.integer({ min: 1, max: 4000 });
    fc.assert(
      fc.property(dim, dim, dim, dim, (sw, sh, bw, bh) => {
        const { w, h } = fitAspect(sw, sh, bw, bh);
        expect(w).toBeLessThanOrEqual(bw);
        expect(h).toBeLessThanOrEqual(bh);
        // Rounding error of one pixel in either dimension.
        expect(Math.abs(w * sh - h * sw)).toBeLessThanOrEqual(Math.max(sw, sh));
      }),
      fcOptions,
    );
  });

  it('letterboxes 4:3 into a wide box', () => {
    expect(fitAspect(640, 480, 1000, 300)).toEqual({ w: 400, h: 300 });
  });
});

describe('fitAspect (strengthened)', () => {
  // Feature: retro-videophone-resurrection, Property 8: Aspect ratio preserved on resize
  // **Validates: Requirements 4.3**
  const dim = fc.integer({ min: 1, max: 4000 });
  const extreme = fc.integer({ min: 1, max: 50 });

  it('keeps each dimension within one pixel of its exact scaled value and fills the box on one axis', () => {
    fc.assert(
      fc.property(dim, dim, dim, dim, (sw, sh, bw, bh) => {
        const { w, h } = fitAspect(sw, sh, bw, bh);
        const exactW = (sw * Math.min(bw / sw, bh / sh));
        const exactH = (sh * Math.min(bw / sw, bh / sh));
        expect(w).toBeGreaterThan(exactW - 1 - 1e-6);
        expect(w).toBeLessThanOrEqual(exactW + 1e-6);
        expect(h).toBeGreaterThan(exactH - 1 - 1e-6);
        expect(h).toBeLessThanOrEqual(exactH + 1e-6);
        // The binding axis is filled to within one pixel (largest fit).
        expect(Math.min(bw - w, bh - h)).toBeLessThanOrEqual(1);
      }),
      fcOptions,
    );
  });

  it('returns the box itself when the source already has the box size, in either orientation', () => {
    fc.assert(
      fc.property(dim, dim, (w, h) => {
        expect(fitAspect(w, h, w, h)).toEqual({ w, h });
      }),
      fcOptions,
    );
    for (const { w, h } of Object.values(RESOLUTION)) {
      expect(fitAspect(w, h, w, h)).toEqual({ w, h });
      expect(fitAspect(h, w, h, w)).toEqual({ w: h, h: w });
    }
  });

  it('handles extreme ratios in both orientations', () => {
    fc.assert(
      fc.property(
        extreme,
        fc.integer({ min: 1000, max: 4000 }),
        fc.boolean(),
        fc.integer({ min: 1, max: 4000 }),
        fc.integer({ min: 1, max: 4000 }),
        (short, long, tall, bw, bh) => {
          const [sw, sh] = tall ? [short, long] : [long, short];
          const { w, h } = fitAspect(sw, sh, bw, bh);
          expect(w).toBeLessThanOrEqual(bw);
          expect(h).toBeLessThanOrEqual(bh);
          expect(w).toBeGreaterThanOrEqual(0);
          expect(h).toBeGreaterThanOrEqual(0);
          // Each axis is within one pixel (floor) of its exact scaled value.
          const scale = Math.min(bw / sw, bh / sh);
          expect(w).toBeGreaterThan(sw * scale - 1 - 1e-6);
          expect(h).toBeGreaterThan(sh * scale - 1 - 1e-6);
        },
      ),
      fcOptions,
    );
  });

  it('fits very small sources scaled up into larger boxes', () => {
    fc.assert(
      fc.property(fc.integer({ min: 1, max: 4 }), fc.integer({ min: 1, max: 4 }), dim, dim, (sw, sh, bw, bh) => {
        const { w, h } = fitAspect(sw, sh, bw, bh);
        expect(w).toBeLessThanOrEqual(bw);
        expect(h).toBeLessThanOrEqual(bh);
        expect(Math.abs(w * sh - h * sw)).toBeLessThanOrEqual(Math.max(sw, sh));
      }),
      fcOptions,
    );
  });
});
