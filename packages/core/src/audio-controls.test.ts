import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { AudioControls, applyGain } from './audio-controls';
import { encode } from './lpc10';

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
