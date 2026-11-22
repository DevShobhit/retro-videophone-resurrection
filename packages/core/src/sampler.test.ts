import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { mayRequest } from './restoration-controller';
import { createAudioClipper, createSampler } from './sampler';
import { fcOptions, numRuns } from './testing';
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

// Feature: retro-videophone-resurrection, Property 18: Sampling, clipping, and request gating
// **Validates: Requirements 13.1, 13.2, 13.8**
describe('Property 18: sampling, clipping, and request gating (full statement)', () => {
  const gapsArb = fc.array(fc.integer({ min: 0, max: 2500 }), { minLength: 1, maxLength: 60 });
  const rateArb = fc.double({ min: 0.5, max: 2, noNaN: true });

  /** Reference model: select when first or at least the interval after the last selection. */
  const modelSelect = (rate: number, times: number[]): number[] => {
    const out: number[] = [];
    let last: number | null = null;
    times.forEach((t, i) => {
      if (last === null || t - last >= 1000 / rate) {
        out.push(i);
        last = t;
      }
    });
    return out;
  };
  const toTimes = (gaps: number[]): number[] => {
    let t = 0;
    return gaps.map((g) => (t += g));
  };

  it('selects exactly the frames chosen by the reference model', () => {
    fc.assert(
      fc.property(rateArb, gapsArb, (rate, gaps) => {
        const times = toTimes(gaps);
        const s = createSampler(rate);
        const got = times.flatMap((t, i) => (s.offer(frame(i, t)) ? [i] : []));
        expect(got).toEqual(modelSelect(rate, times));
        expect(got[0]).toBe(0);
      }),
      fcOptions,
    );
  });

  it('reset makes the next frame selected regardless of timing', () => {
    fc.assert(
      fc.property(rateArb, gapsArb, fc.integer({ min: 0, max: 500 }), (rate, gaps, extra) => {
        const times = toTimes(gaps);
        const s = createSampler(rate);
        times.forEach((t, i) => s.offer(frame(i, t)));
        const next = (times[times.length - 1] ?? 0) + extra;
        s.reset();
        expect(s.offer(frame(999, next))?.seq).toBe(999);
      }),
      fcOptions,
    );
  });

  it('concatenated clips equal the pushed prefix for arbitrary chunkings', () => {
    fc.assert(
      fc.property(
        fc.double({ min: 0.1, max: 3, noNaN: true }),
        fc.constantFrom(8, 100, 441),
        fc.array(fc.integer({ min: 0, max: 400 }), { maxLength: 25 }),
        (secs, rate, sizes) => {
          const clipLen = Math.max(1, Math.round(secs * rate));
          const c = createAudioClipper(secs, rate);
          let n = 0;
          let pushed = 0;
          const flat: number[] = [];
          let count = 0;
          for (const size of sizes) {
            const chunk = Float32Array.from({ length: size }, () => n++);
            pushed += size;
            for (const clip of c.push(chunk, 1000 + pushed)) {
              expect(clip.samples.length).toBe(clipLen);
              expect(clip.startSeq).toBe(count++);
              flat.push(...clip.samples);
            }
          }
          expect(flat).toEqual(Array.from({ length: flat.length }, (_, i) => i));
          expect(flat.length).toBe(Math.floor(pushed / clipLen) * clipLen);
        },
      ),
      fcOptions,
    );
  });

  it('never allows a request when mayRequest is false, and none when disabled', () => {
    const ctlArb = fc.record({
      state: fc.constantFrom('Active', 'Degraded', 'Unavailable'),
      consecutiveLate: fc.integer({ min: 0, max: 3 }),
      rateLimitedUntil: fc.option(fc.integer({ min: 0, max: 60000 }), { nil: null }),
    });
    fc.assert(
      fc.property(rateArb, gapsArb, ctlArb, fc.boolean(), (rate, gaps, ctl, enabled) => {
        const s = createSampler(rate);
        let requests = 0;
        toTimes(gaps).forEach((t, i) => {
          const sel = s.offer(frame(i, t));
          const allowed = mayRequest(ctl, enabled, t);
          if (sel && allowed) requests++;
          if (!enabled || ctl.state === 'Unavailable') expect(allowed).toBe(false);
          if (ctl.rateLimitedUntil !== null && t < ctl.rateLimitedUntil) expect(allowed).toBe(false);
        });
        if (!enabled || ctl.state === 'Unavailable') expect(requests).toBe(0);
      }),
      fcOptions,
    );
  });
});
