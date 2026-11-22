import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { DEFAULT_PICTURE, isSaturationEnabled, resetPicture, setPicture } from './picture';
import type { PictureSettings } from './picture';
import { bandwidthWarning, validateTransmission } from './transmission';
import { fcOptions, numRuns } from './testing';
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

// Feature: retro-videophone-resurrection, Property 12: Picture and transmission range validation
describe('Property 12: picture and transmission range validation', () => {
  // **Validates: Requirements 8.2, 9.1, 9.2**
  const anyNumber = fc.oneof(
    fc.integer({ min: -1_000_000, max: 1_000_000 }),
    fc.constantFrom(-1, 0, 1, 99, 100, 101, Number.NaN, Infinity, -Infinity, 50.5),
    fc.double(),
  );

  it('accepts a picture value iff it is an integer in 0..100 (saturation also needs Color_24bit)', () => {
    fc.assert(
      fc.property(settings, field, anyNumber, mode, (s, f, v, m) => {
        const r = setPicture(s, f, v, m);
        const valid = Number.isInteger(v) && v >= 0 && v <= 100;
        const enabled = f !== 'saturation' || m === 'Color_24bit';
        expect(r.ok).toBe(valid && enabled);
      }),
      fcOptions,
    );
  });

  it('a rejected picture value leaves the settings unchanged; an accepted one changes only its field', () => {
    fc.assert(
      fc.property(settings, field, anyNumber, mode, (s, f, v, m) => {
        const before = { ...s };
        const r = setPicture(s, f, v, m);
        expect(s).toEqual(before);
        if (r.ok) expect(r.value).toEqual({ ...before, [f]: v });
        else expect('value' in r).toBe(false);
      }),
      fcOptions,
    );
  });

  it('accepts a transmission pair iff fps is an integer in 1..30 and bitrate an integer in 16..2000', () => {
    fc.assert(
      fc.property(anyNumber, anyNumber, (fps, kbps) => {
        const okF = Number.isInteger(fps) && fps >= 1 && fps <= 30;
        const okB = Number.isInteger(kbps) && kbps >= 16 && kbps <= 2000;
        expect(validateTransmission(fps, kbps).ok).toBe(okF && okB);
      }),
      fcOptions,
    );
  });

  it('accepts every in-range pair and rejects boundary neighbours', () => {
    fc.assert(
      fc.property(fc.integer({ min: 1, max: 30 }), fc.integer({ min: 16, max: 2000 }), (fps, kbps) => {
        expect(validateTransmission(fps, kbps)).toEqual({ ok: true });
      }),
      fcOptions,
    );
    for (const [f, b] of [[0, 100], [31, 100], [15, 15], [15, 2001]] as const) {
      expect(validateTransmission(f, b).ok).toBe(false);
    }
  });
});

// Feature: retro-videophone-resurrection, Property 13: Picture reset and grayscale saturation lock
describe('Property 13: picture reset and grayscale saturation lock', () => {
  // **Validates: Requirements 8.3, 8.4**
  const edit = fc.record({ f: field, v: fc.integer({ min: -20, max: 120 }), m: mode });
  const apply = (s: PictureSettings, e: { f: keyof PictureSettings; v: number; m: ColorMode }) => {
    const r = setPicture(s, e.f, e.v, e.m);
    return r.ok ? r.value : s;
  };

  it('reset after any sequence of edits returns exactly the defaults as a fresh object', () => {
    fc.assert(
      fc.property(settings, fc.array(edit, { maxLength: 20 }), (start, edits) => {
        edits.reduce(apply, start);
        const r = resetPicture();
        expect(r).toEqual({ brightness: 50, contrast: 50, saturation: 50 });
        expect(r).toEqual(DEFAULT_PICTURE);
        expect(r).not.toBe(DEFAULT_PICTURE);
        r.brightness = 7; // mutating the result must not corrupt the defaults
        expect(DEFAULT_PICTURE).toEqual({ brightness: 50, contrast: 50, saturation: 50 });
        expect(resetPicture()).toEqual(DEFAULT_PICTURE);
      }),
      fcOptions,
    );
  });

  it('in Grayscale_4bit every saturation value is DISABLED and changes nothing, while brightness/contrast work', () => {
    fc.assert(
      fc.property(settings, fc.integer({ min: 0, max: 100 }), fc.constantFrom<keyof PictureSettings>('brightness', 'contrast'), (s, v, other) => {
        const before = { ...s };
        expect(setPicture(s, 'saturation', v, 'Grayscale_4bit')).toEqual({ ok: false, error: 'DISABLED' });
        expect(s).toEqual(before);
        expect(setPicture(s, other, v, 'Grayscale_4bit')).toEqual({ ok: true, value: { ...before, [other]: v } });
      }),
      fcOptions,
    );
  });

  it('saturation is enabled iff Color_24bit, and switching grayscale to color re-enables it', () => {
    fc.assert(
      fc.property(settings, fc.integer({ min: 0, max: 100 }), (s, v) => {
        expect(isSaturationEnabled('Grayscale_4bit')).toBe(false);
        expect(isSaturationEnabled('Color_24bit')).toBe(true);
        expect(setPicture(s, 'saturation', v, 'Grayscale_4bit').ok).toBe(false);
        expect(setPicture(s, 'saturation', v, 'Color_24bit')).toEqual({ ok: true, value: { ...s, saturation: v } });
      }),
      fcOptions,
    );
  });
});

// Feature: retro-videophone-resurrection, Property 14: Bandwidth warning
describe('Property 14: bandwidth warning', () => {
  const kbps = fc.double({ min: 0, max: 1e6, noNaN: true });

  it('is true iff available < configured (including equal and fractional values)', () => {
    // **Validates: Requirements 9.5**
    fc.assert(
      fc.property(kbps, kbps, (available, configured) => {
        expect(bandwidthWarning(available, configured)).toBe(available < configured);
      }),
      fcOptions,
    );
  });

  it('is false when available equals configured and true for a fractional shortfall', () => {
    // **Validates: Requirements 9.5**
    fc.assert(
      fc.property(fc.integer({ min: 1, max: 100_000 }), (configured) => {
        expect(bandwidthWarning(configured, configured)).toBe(false);
        expect(bandwidthWarning(configured - 0.5, configured)).toBe(true);
        expect(bandwidthWarning(configured + 0.5, configured)).toBe(false);
      }),
      fcOptions,
    );
  });

  it('is monotonic: a warning stays on as available drops or configured rises', () => {
    // **Validates: Requirements 9.5**
    fc.assert(
      fc.property(kbps, kbps, kbps, (available, configured, delta) => {
        if (bandwidthWarning(available, configured)) {
          expect(bandwidthWarning(Math.max(0, available - delta), configured)).toBe(true);
          expect(bandwidthWarning(available, configured + delta)).toBe(true);
        } else {
          expect(bandwidthWarning(available + delta, configured)).toBe(false);
          expect(bandwidthWarning(available, Math.max(0, configured - delta))).toBe(false);
        }
      }),
      fcOptions,
    );
  });

  it('treats zero measured bandwidth as below any positive configured bitrate', () => {
    // **Validates: Requirements 9.5**
    fc.assert(
      fc.property(fc.double({ min: 1e-9, max: 1e6, noNaN: true }), (configured) => {
        expect(bandwidthWarning(0, configured)).toBe(true);
      }),
      fcOptions,
    );
  });

  // NaN and Infinity measurements are out of scope: Requirement 9.5 only speaks of a measured
  // bandwidth falling below the configured bitrate and defines no handling for non-finite values.
});
