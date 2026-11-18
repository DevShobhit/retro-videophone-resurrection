import { readFileSync, writeFileSync } from 'node:fs';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { DEFAULT_COLOR_MODE, DEFAULT_PROFILE, encodeFrame, fitAspect, quantizeGray16 } from './frame';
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
            for (let i = 0; i < out.pixels.length; i += 4) {
              const v = out.pixels[i]!;
              expect(out.pixels[i + 1]).toBe(v);
              expect(out.pixels[i + 2]).toBe(v);
              expect(v % 17).toBe(0);
            }
          }
        },
      ),
      { ...fcOptions, numRuns: 20 },
    );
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
