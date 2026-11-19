import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { createAudioClipper, createSampler } from './sampler';
import { numRuns } from './testing';
import type { Frame } from './types';

const frame = (seq: number, receivedAt: number): Frame => ({
  seq,
  width: 1,
  height: 1,
  pixels: new Uint8ClampedArray(4),
  receivedAt,
});

describe('Sampler', () => {
  it('selects the first frame and drops frames inside the interval', () => {
    const s = createSampler(1);
    expect(s.offer(frame(0, 0))).not.toBeNull();
    expect(s.offer(frame(1, 999))).toBeNull();
    expect(s.offer(frame(2, 1000))?.seq).toBe(2);
    s.reset();
    expect(s.offer(frame(3, 1001))?.seq).toBe(3);
  });

  it('rejects non-positive rates', () => {
    expect(() => createSampler(0)).toThrow(RangeError);
    expect(() => createSampler(Number.NaN)).toThrow(RangeError);
  });

  // Feature: retro-videophone-resurrection, Property 18: Sampling and request gating (sampler part)
  // **Validates: Requirements 13.1, 13.10**
  it('spaces selections >= 1000/rate and never skips an eligible frame', () => {
    fc.assert(
      fc.property(
        fc.double({ min: 0.5, max: 2, noNaN: true }),
        fc.array(fc.integer({ min: 0, max: 700 }), { minLength: 1, maxLength: 80 }),
        (rate, gaps) => {
          const interval = 1000 / rate;
          const s = createSampler(rate);
          let t = 0;
          let last: number | null = null;
          gaps.forEach((g, i) => {
            t += g;
            const out = s.offer(frame(i, t));
            if (out) {
              if (last !== null) expect(t - last).toBeGreaterThanOrEqual(interval);
              last = t;
            } else {
              expect(last).not.toBeNull();
              expect(t - (last as number)).toBeLessThan(interval);
            }
          });
        },
      ),
      { numRuns },
    );
  });
});

describe('AudioClipper', () => {
  it('emits exact-length clips and carries the remainder', () => {
    const c = createAudioClipper(2, 4);
    expect(c.push(new Float32Array([1, 2, 3, 4, 5]), 1000)).toHaveLength(0);
    const out = c.push(new Float32Array([6, 7, 8, 9, 10, 11]), 2000);
    expect(out.map((x) => [x.startSeq, Array.from(x.samples)])).toEqual([
      [0, [1, 2, 3, 4, 5, 6, 7, 8]],
    ]);
    expect(out[0]?.receivedAt).toBe(2000 - (3 / 4) * 1000);
    const next = c.push(new Float32Array([12, 13, 14, 15, 16]), 3000);
    expect(next[0]?.startSeq).toBe(1);
    expect(Array.from(next[0]?.samples ?? [])).toEqual([9, 10, 11, 12, 13, 14, 15, 16]);
  });

  it('rejects invalid parameters', () => {
    expect(() => createAudioClipper(0, 8000)).toThrow(RangeError);
    expect(() => createAudioClipper(2, 0)).toThrow(RangeError);
  });

  // Feature: retro-videophone-resurrection, Property 18: Sampling and request gating (clipper part)
  // **Validates: Requirements 13.2**
  it('produces contiguous clips of the configured duration', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 1, max: 4 }),
        fc.constantFrom(8, 100),
        fc.array(fc.integer({ min: 0, max: 300 }), { maxLength: 20 }),
        (secs, rate, sizes) => {
          const c = createAudioClipper(secs, rate);
          let n = 0;
          const input: number[] = [];
          const clips: Float32Array[] = [];
          const seqs: number[] = [];
          for (const size of sizes) {
            const chunk = Float32Array.from({ length: size }, () => n++);
            input.push(...chunk);
            for (const clip of c.push(chunk, 0)) {
              clips.push(clip.samples);
              seqs.push(clip.startSeq);
              expect(clip.sampleRate).toBe(rate);
            }
          }
          clips.forEach((cl) => expect(cl.length).toBe(secs * rate));
          expect(seqs).toEqual(clips.map((_, i) => i));
          const flat = clips.flatMap((cl) => Array.from(cl));
          expect(flat).toEqual(input.slice(0, flat.length));
          expect(input.length - flat.length).toBeLessThan(secs * rate);
        },
      ),
      { numRuns },
    );
  });
});
