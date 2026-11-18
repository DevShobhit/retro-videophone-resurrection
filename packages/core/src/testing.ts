import fc from 'fast-check';
import type { AudioClip, Frame, Millis, RGB } from './types';

/** Default number of runs for every property test. */
export const numRuns = 100;

export const fcOptions: fc.Parameters<unknown> = { numRuns };

export const rgbArb: fc.Arbitrary<RGB> = fc.record({
  r: fc.integer({ min: 0, max: 255 }),
  g: fc.integer({ min: 0, max: 255 }),
  b: fc.integer({ min: 0, max: 255 }),
});

export interface FrameArbOptions {
  maxDim?: number;
}

/** Small RGBA frames so that property runs stay fast. */
export function frameArb(opts: FrameArbOptions = {}): fc.Arbitrary<Frame> {
  const maxDim = opts.maxDim ?? 16;
  return fc
    .record({
      seq: fc.nat(1_000_000),
      width: fc.integer({ min: 1, max: maxDim }),
      height: fc.integer({ min: 1, max: maxDim }),
      receivedAt: fc.nat(1_000_000),
    })
    .chain(({ width, height, ...rest }) =>
      fc
        .uint8Array({ minLength: width * height * 4, maxLength: width * height * 4 })
        .map((bytes) => ({ ...rest, width, height, pixels: new Uint8ClampedArray(bytes) })),
    );
}

export interface AudioClipArbOptions {
  maxSamples?: number;
}

export function audioClipArb(opts: AudioClipArbOptions = {}): fc.Arbitrary<AudioClip> {
  const maxSamples = opts.maxSamples ?? 256;
  return fc.record({
    startSeq: fc.nat(10_000),
    sampleRate: fc.constantFrom(8000, 16000, 44100, 48000),
    samples: fc
      .array(fc.float({ min: -1, max: 1, noNaN: true, noDefaultInfinity: true }), {
        maxLength: maxSamples,
      })
      .map((a) => new Float32Array(a)),
    receivedAt: fc.nat(1_000_000),
  });
}

/** Raw audio buffer with samples in [-1, 1]. */
export function audioBufferArb(maxSamples = 256): fc.Arbitrary<Float32Array> {
  return fc
    .array(fc.float({ min: -1, max: 1, noNaN: true, noDefaultInfinity: true }), {
      maxLength: maxSamples,
    })
    .map((a) => new Float32Array(a));
}

/** Non-decreasing timestamp sequences. */
export function timestampSequenceArb(
  opts: { maxLength?: number; maxStep?: Millis; start?: Millis } = {},
): fc.Arbitrary<Millis[]> {
  const { maxLength = 50, maxStep = 1000, start = 0 } = opts;
  return fc.array(fc.nat(maxStep), { maxLength }).map((steps) => {
    let t = start;
    return steps.map((s) => (t += s));
  });
}
