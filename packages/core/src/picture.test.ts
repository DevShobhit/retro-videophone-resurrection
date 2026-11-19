import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { DEFAULT_PICTURE, isSaturationEnabled, resetPicture, setPicture } from './picture';
import type { PictureSettings } from './picture';
import { bandwidthWarning, validateTransmission } from './transmission';
import { numRuns } from './testing';
import type { ColorMode } from './types';

const mode = fc.constantFrom<ColorMode>('Grayscale_4bit', 'Color_24bit');
const settings = fc.record({
  brightness: fc.integer({ min: 0, max: 100 }),
  contrast: fc.integer({ min: 0, max: 100 }),
  saturation: fc.integer({ min: 0, max: 100 }),
});
const field = fc.constantFrom<keyof PictureSettings>('brightness', 'contrast', 'saturation');

describe('picture settings', () => {
  it('accepts integers 0..100 and rejects others, except saturation in grayscale', () => {
    fc.assert(
      fc.property(settings, field, fc.oneof(fc.integer({ min: -50, max: 150 }), fc.double()), mode, (s, f, v, m) => {
        const r = setPicture(s, f, v, m);
        const inRange = Number.isInteger(v) && v >= 0 && v <= 100;
        if (!inRange) expect(r).toEqual({ ok: false, error: 'OUT_OF_RANGE' });
        else if (f === 'saturation' && m === 'Grayscale_4bit') expect(r).toEqual({ ok: false, error: 'DISABLED' });
        else expect(r).toEqual({ ok: true, value: { ...s, [f]: v } });
      }),
      { numRuns },
    );
  });
  it('reset returns defaults and saturation is enabled only in color', () => {
    fc.assert(
      fc.property(mode, (m) => {
        expect(isSaturationEnabled(m)).toBe(m === 'Color_24bit');
      }),
      { numRuns },
    );
    expect(resetPicture()).toEqual(DEFAULT_PICTURE);
    expect(resetPicture()).not.toBe(DEFAULT_PICTURE);
  });
});

describe('transmission', () => {
  it('accepts fps 1..30 and kbps 16..2000 only', () => {
    fc.assert(
      fc.property(fc.integer({ min: -5, max: 40 }), fc.integer({ min: 0, max: 2100 }), (fps, kbps) => {
        const r = validateTransmission(fps, kbps);
        const okF = fps >= 1 && fps <= 30;
        const okB = kbps >= 16 && kbps <= 2000;
        if (okF && okB) expect(r).toEqual({ ok: true });
        else expect(r).toEqual({ ok: false, error: okF ? 'BITRATE_RANGE' : 'FPS_RANGE' });
      }),
      { numRuns },
    );
    expect(validateTransmission(1.5, 100)).toEqual({ ok: false, error: 'FPS_RANGE' });
    expect(validateTransmission(15, Number.NaN)).toEqual({ ok: false, error: 'BITRATE_RANGE' });
  });
  it('warns only when available bandwidth is below configured', () => {
    expect(bandwidthWarning(100, 200)).toBe(true);
    expect(bandwidthWarning(200, 200)).toBe(false);
  });
});
