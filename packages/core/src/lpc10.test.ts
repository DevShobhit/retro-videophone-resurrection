import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  FRAME_BITS,
  FRAME_BYTES,
  FRAME_MS,
  FRAME_SAMPLES,
  SAMPLE_RATE,
  decode,
  encode,
  isCorrupt,
  resampleTo8k,
  type LpcInput,
} from './lpc10';
import { fcOptions } from './testing';

const rateArb = fc.constantFrom(8000, 16000, 22050, 44100, 48000);

function tone(n: number, rate: number): Float32Array {
  return Float32Array.from({ length: n }, (_, i) => 0.5 * Math.sin((2 * Math.PI * 150 * i) / rate));
}

describe('lpc10 unit', () => {
  it('uses 54-bit frames at 2400 bps', () => {
    expect(FRAME_BITS / (FRAME_MS / 1000)).toBe(2400);
    const frames = encode(tone(1800, 8000), 8000);
    expect(frames).toHaveLength(10);
    for (const f of frames) {
      expect(f.length).toBe(FRAME_BYTES);
      expect(isCorrupt(f)).toBe(false);
    }
  });

  it('resamples to 8 kHz', () => {
    expect(resampleTo8k(new Float32Array(48000), 48000)).toHaveLength(8000);
    expect(() => resampleTo8k(new Float32Array(1), 0)).toThrow(RangeError);
  });

  it('decodes silence for empty input and produces audible voiced output', () => {
    expect(encode(new Float32Array(0), 8000)).toHaveLength(0);
    const out = decode(encode(tone(1800, 8000), 8000));
    expect(out.some((v) => Math.abs(v) > 0.05)).toBe(true);
    expect(out.every((v) => Math.abs(v) <= 1 && Number.isFinite(v))).toBe(true);
  });

  it('treats malformed frames as corrupt', () => {
    expect(isCorrupt(new Uint8Array(3))).toBe(true);
    expect(isCorrupt(new Uint8Array(FRAME_BYTES))).toBe(true);
  });
});

describe('Property 16: LPC-10 frame rate and duration round trip', () => {
  // Feature: retro-videophone-resurrection, Property 16: LPC-10 frame rate and duration round trip
  const anyRateArb = fc.oneof(
    rateArb,
    fc.constantFrom(8001, 11025, 12345, 32000, 96000, 192000),
    fc.integer({ min: 4000, max: 192000 }),
  );
  const lengthArb = fc.oneof(
    fc.integer({ min: 0, max: 8 }),
    fc.integer({ min: 0, max: 3000 }),
  );
  const inputArb = lengthArb.chain((n) =>
    fc.array(fc.float({ min: -1, max: 1, noNaN: true, noDefaultInfinity: true }), {
      minLength: n,
      maxLength: n,
    }).map((a) => new Float32Array(a)),
  );

  it('**Validates: Requirements 12.1, 12.2, 12.3, 12.5**', () => {
    fc.assert(
      fc.property(inputArb, anyRateArb, (samples, rate) => {
        const frames = encode(samples, rate);
        const resampledLen = resampleTo8k(samples, rate).length;
        expect(frames).toHaveLength(Math.ceil(resampledLen / FRAME_SAMPLES));
        for (const f of frames) {
          expect(f.length).toBe(FRAME_BYTES);
          expect(isCorrupt(f)).toBe(false);
        }
        const out = decode(frames);
        expect(out.length).toBe(frames.length * FRAME_SAMPLES);
        const inMs = (samples.length / rate) * 1000;
        const outMs = (out.length / SAMPLE_RATE) * 1000;
        expect(Math.abs(outMs - inMs)).toBeLessThanOrEqual(FRAME_MS);
      }),
      fcOptions,
    );
  });

  it('keeps 54-bit frames at 22.5 ms (2400 bps) and handles short and fractional-ratio inputs', () => {
    expect(FRAME_SAMPLES).toBe(180);
    expect(FRAME_SAMPLES / SAMPLE_RATE).toBeCloseTo(FRAME_MS / 1000, 12);
    expect(FRAME_BITS).toBe(54);
    expect(encode(new Float32Array(1), 48000)).toHaveLength(0);
    expect(encode(new Float32Array(1), 8000)).toHaveLength(1);
    expect(encode(new Float32Array(181), 8000)).toHaveLength(2);
    expect(encode(new Float32Array(1000), 11025)).toHaveLength(Math.ceil(Math.round(725.2) / 180));
    expect(decode(encode(new Float32Array(100), 192000))).toHaveLength(FRAME_SAMPLES);
  });
});
describe('Property 17: LPC-10 loss concealment', () => {
  it('**Validates: Requirements 12.4**', () => {
    fc.assert(
      fc.property(
        fc
          .array(fc.float({ min: -1, max: 1, noNaN: true, noDefaultInfinity: true }), {
            minLength: 2 * FRAME_SAMPLES,
            maxLength: 6 * FRAME_SAMPLES,
          })
          .map((a) => new Float32Array(a)),
        fc.nat(),
        fc.constantFrom('lost', 'corrupt', 'short'),
        (samples, pick, kind) => {
          const frames = encode(samples, 8000);
          const k = 1 + (pick % (frames.length - 1));
          const bad: LpcInput =
            kind === 'lost' ? 'LOST' : kind === 'short' ? new Uint8Array(3) : new Uint8Array(FRAME_BYTES);
          const withLoss = frames.map((f, i): LpcInput => (i === k ? bad : f));
          const repeated = frames.map((f, i) => (i === k ? (frames[k - 1] as Uint8Array) : f));
          expect(decode(withLoss)).toEqual(decode(repeated));
        },
      ),
      fcOptions,
    );
  });
});
