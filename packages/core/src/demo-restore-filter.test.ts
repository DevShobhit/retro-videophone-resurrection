import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { restoreFilter } from './demo-restore-filter';
import type { Frame } from './types';

const frame = (w: number, h: number, fill: (i: number) => number): Frame => {
  const pixels = new Uint8ClampedArray(w * h * 4);
  for (let i = 0; i < pixels.length; i++) pixels[i] = i % 4 === 3 ? 255 : fill(i);
  return { seq: 1, width: w, height: h, pixels, receivedAt: 0 };
};

describe('restoreFilter', () => {
  it('doubles the size and keeps a flat picture flat', () => {
    const out = restoreFilter(frame(4, 3, () => 100));
    expect([out.width, out.height, out.pixels.length]).toEqual([8, 6, 8 * 6 * 4]);
    expect(new Set(out.pixels)).toEqual(new Set([100, 255]));
  });
  it('sharpens an edge: overshoot on both sides of a step', () => {
    const f = frame(8, 1, (i) => (Math.floor(i / 4) < 4 ? 80 : 160));
    const row = restoreFilter(f).pixels;
    const at = (x: number): number => row[x * 4] as number;
    expect(Math.min(...Array.from({ length: 16 }, (_, x) => at(x)))).toBeLessThan(80);
    expect(Math.max(...Array.from({ length: 16 }, (_, x) => at(x)))).toBeGreaterThan(160);
  });
  it('is pure and deterministic (Property 63)', () => {
    // **Validates: Requirements 30.17**
    fc.assert(
      fc.property(
        fc.integer({ min: 1, max: 12 }),
        fc.integer({ min: 1, max: 12 }),
        fc.integer({ min: 0, max: 2 ** 31 }),
        (w, h, seed) => {
          const f = frame(w, h, (i) => (i * 2654435761 + seed) % 256);
          const before = Array.from(f.pixels);
          const a = restoreFilter(f);
          const b = restoreFilter(f);
          expect([a.width, a.height]).toEqual([2 * w, 2 * h]);
          expect(a.pixels).toEqual(b.pixels);
          expect(Array.from(f.pixels)).toEqual(before);
        },
      ),
      { numRuns: 100 },
    );
  });
});
