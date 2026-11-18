import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { audioClipArb, frameArb, numRuns, rgbArb, timestampSequenceArb } from './testing';

describe('shared arbitraries', () => {
  it('defaults to 100 runs', () => {
    expect(numRuns).toBe(100);
  });

  it('generates frames whose pixel buffer matches the dimensions', () => {
    fc.assert(
      fc.property(frameArb(), (f) => f.pixels.length === f.width * f.height * 4),
      { numRuns },
    );
  });

  it('generates audio clips with samples in range and rgb in bytes', () => {
    fc.assert(
      fc.property(audioClipArb(), rgbArb, (a, c) => {
        expect(a.samples.every((s) => s >= -1 && s <= 1)).toBe(true);
        expect(c.r).toBeLessThanOrEqual(255);
      }),
      { numRuns },
    );
  });

  it('generates non-decreasing timestamps', () => {
    fc.assert(
      fc.property(timestampSequenceArb(), (ts) =>
        ts.every((t, i) => i === 0 || t >= (ts[i - 1] as number)),
      ),
      { numRuns },
    );
  });
});
