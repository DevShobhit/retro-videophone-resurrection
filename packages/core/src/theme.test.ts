import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  DEFAULT_LAYOUT,
  MIN_TEXT_CONTRAST,
  TEXT_PAIRS,
  WINDOW_IDS,
  type WindowLayout,
  contrastRatio,
  loadLayout,
  saveLayout,
} from './theme';

const rectArb = fc.record({
  x: fc.integer({ min: -2000, max: 4000 }),
  y: fc.integer({ min: -2000, max: 4000 }),
  width: fc.integer({ min: 0, max: 4000 }),
  height: fc.integer({ min: 0, max: 4000 }),
});
const layoutArb: fc.Arbitrary<WindowLayout> = fc.record({
  video: rectArb,
  audio: rectArb,
  talk: rectArb,
  local: rectArb,
  picture: rectArb,
  transmission: rectArb,
  phonebook: rectArb,
  whiteboard: rectArb,
});

describe('layout persistence', () => {
  it('defines eight windows', () => {
    expect(WINDOW_IDS).toHaveLength(8);
    expect(Object.keys(DEFAULT_LAYOUT).sort()).toEqual([...WINDOW_IDS].sort());
  });

  it('round-trips any layout', () => {
    fc.assert(
      fc.property(layoutArb, (l) => {
        expect(loadLayout(saveLayout(l))).toEqual(l);
      }),
    );
  });

  it.each([null, '', '{bad', '[]', '42', 'null'])('returns defaults for %j', (s) => {
    expect(loadLayout(s)).toEqual(DEFAULT_LAYOUT);
  });

  it('falls back per window for malformed entries', () => {
    const l = loadLayout(JSON.stringify({ video: { x: 1, y: 2, width: 3, height: 4 }, audio: { x: 'a' } }));
    expect(l.video).toEqual({ x: 1, y: 2, width: 3, height: 4 });
    expect(l.audio).toEqual(DEFAULT_LAYOUT.audio);
  });

  it('does not share state with the defaults', () => {
    const l = loadLayout(null);
    l.video.x = 999;
    expect(loadLayout(null).video.x).toBe(DEFAULT_LAYOUT.video.x);
  });
});

describe('contrast', () => {
  it('computes known ratios', () => {
    const black = { r: 0, g: 0, b: 0 };
    const white = { r: 255, g: 255, b: 255 };
    expect(contrastRatio(black, white)).toBeCloseTo(21, 5);
    expect(contrastRatio(white, white)).toBeCloseTo(1, 5);
  });

  it('every theme text pair meets 4.5:1', () => {
    expect(TEXT_PAIRS.length).toBeGreaterThan(0);
    for (const [fg, bg] of TEXT_PAIRS) {
      expect(contrastRatio(fg, bg)).toBeGreaterThanOrEqual(MIN_TEXT_CONTRAST);
    }
  });
});
