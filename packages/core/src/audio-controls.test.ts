import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { AudioControls, applyGain } from './audio-controls';
import { encode } from './lpc10';
import { fcOptions } from './testing';

const bufferArb = fc.float32Array({ minLength: 0, maxLength: 2000, noNaN: true, min: -1, max: 1 });

describe('AudioControls', () => {
  it('produces no frames while muted and resumes when unmuted', () => {
    const c = new AudioControls();
    const input = Float32Array.from({ length: 800 }, (_, i) => 0.5 * Math.sin(i / 5));
    c.setMuted(true);
    expect(c.encodeMicrophone(input, 8000)).toEqual([]);
    c.setMuted(false);
    expect(c.encodeMicrophone(input, 8000)).toEqual(encode(input, 8000));
  });

  it('scales and clamps playback', () => {
    const out = applyGain(Float32Array.from([0.25, -0.5, 0.9, -0.9]), 2);
    expect(Array.from(out)).toEqual([0.5, -1, 1, -1]);
  });

  it('rejects invalid volume', () => {
    const c = new AudioControls();
    expect(() => c.setVolume(-1)).toThrow(RangeError);
    expect(() => c.setVolume(Number.NaN)).toThrow(RangeError);
  });

  it('muted state never yields frames (property)', () => {
    fc.assert(
      fc.property(bufferArb, (buf) => {
        const c = new AudioControls();
        c.setMuted(true);
        return c.encodeMicrophone(buf, 8000).length === 0;
      }),
    );
  });

  it('playback equals clamp(in * gain) (property)', () => {
    fc.assert(
      fc.property(bufferArb, fc.double({ min: 0, max: 8, noNaN: true }), (buf, gain) => {
        const out = applyGain(buf, gain);
        return out.every((v, i) => v === Math.fround(Math.max(-1, Math.min(1, (buf[i] as number) * gain))));
      }),
    );
  });
});

describe('mute and volume, full statement', () => {
  const anySampleArb = fc.float32Array({ minLength: 0, maxLength: 600 });
  const smallBufArb = fc.float32Array({ minLength: 0, maxLength: 400, noNaN: true, min: -1, max: 1 });
  const rateArb = fc.constantFrom(8000, 16000, 44100, 48000);
  const gainArb = fc.oneof(
    fc.constant(0),
    fc.double({ min: 0, max: 8, noNaN: true }),
    fc.double({ min: 0, max: 1e300, noNaN: true }),
  );
  const ref = (v: number, gain: number): number => {
    const p = v * gain;
    return Number.isNaN(p) ? 0 : Math.fround(Math.max(-1, Math.min(1, p)));
  };

  // Feature: retro-videophone-resurrection, Property 9: Mute and volume
  it('**Validates: Requirements 5.2, 5.3** muted produces no frames for any input and rate, unmuting restores encode output', () => {
    fc.assert(
      fc.property(smallBufArb, rateArb, fc.double(), (buf, rate, anyRate) => {
        const c = new AudioControls();
        c.setMuted(true);
        expect(c.encodeMicrophone(buf, rate)).toEqual([]);
        expect(c.encodeMicrophone(buf, anyRate)).toEqual([]);
        c.setMuted(false);
        expect(c.encodeMicrophone(buf, rate)).toEqual(encode(buf, rate));
      }),
      fcOptions,
    );
  });

  // Feature: retro-videophone-resurrection, Property 9: Mute and volume
  it('**Validates: Requirements 5.2, 5.3** playback equals the clamped scaled input, finite and within [-1, 1]', () => {
    fc.assert(
      fc.property(anySampleArb, gainArb, (buf, gain) => {
        const c = new AudioControls();
        c.setVolume(gain);
        const out = c.playback(buf);
        expect(out.length).toBe(buf.length);
        for (let i = 0; i < buf.length; i++) {
          expect(out[i]).toBe(ref(buf[i] as number, gain));
          expect(Number.isFinite(out[i])).toBe(true);
          expect(Math.abs(out[i] as number)).toBeLessThanOrEqual(1);
        }
      }),
      fcOptions,
    );
  });

  // Feature: retro-videophone-resurrection, Property 9: Mute and volume
  it('**Validates: Requirements 5.2, 5.3** volume never affects the microphone path', () => {
    fc.assert(
      fc.property(smallBufArb, rateArb, gainArb, fc.boolean(), (buf, rate, gain, muted) => {
        const c = new AudioControls();
        c.setMuted(muted);
        c.setVolume(gain);
        expect(c.encodeMicrophone(buf, rate)).toEqual(muted ? [] : encode(buf, rate));
      }),
      fcOptions,
    );
  });
});
