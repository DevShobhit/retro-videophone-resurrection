import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { fcOptions, rgbArb } from './testing';
import {
  DEFAULT_LAYOUT,
  LAYOUT_STORAGE_KEY,
  FOCUS_PAIR_TOKENS,
  MIN_FOCUS_CONTRAST,
  MIN_TEXT_CONTRAST,
  TEXT_PAIR_TOKENS,
  THEMES,
  THEME_IDS,
  focusPairs,
  textPairs,
  type ThemeColorToken,
  type ThemeId,
  THEME_COLORS,
  TEXT_PAIRS,
  WINDOW_IDS,
  type WindowLayout,
  contrastRatio,
  hexToRgb,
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

describe('Property 35: layout round trip and contrast (property)', () => {
  // Feature: retro-videophone-resurrection, Property 35: Layout round trip and contrast
  // **Validates: Requirements 21.3, 21.4, 21.6**
  const bigRectArb = fc.record({
    x: fc.integer({ min: 0, max: 1_000_000 }),
    y: fc.integer({ min: 0, max: 1_000_000 }),
    width: fc.integer({ min: 0, max: 1_000_000 }),
    height: fc.integer({ min: 0, max: 1_000_000 }),
  });
  const bigLayoutArb: fc.Arbitrary<WindowLayout> = fc.record({
    video: bigRectArb,
    audio: bigRectArb,
    talk: bigRectArb,
    local: bigRectArb,
    picture: bigRectArb,
    transmission: bigRectArb,
    phonebook: bigRectArb,
    whiteboard: bigRectArb,
  });
  const badEntryArb = fc.oneof(
    fc.constant(null),
    fc.integer(),
    fc.string(),
    fc.constant({ x: 'a', y: 1, width: 1, height: 1 }),
    fc.constant({ x: 1, y: 1, width: -5, height: 1 }),
    fc.constant({ x: 1, y: 1 }),
    fc.constant([1, 2, 3, 4]),
  );

  it('uses the rvr.layout storage key', () => {
    expect(LAYOUT_STORAGE_KEY).toBe('rvr.layout');
  });

  it('saving then loading returns the same layout (large and negative coordinates)', () => {
    fc.assert(
      fc.property(fc.oneof(layoutArb, bigLayoutArb), (l) => {
        expect(loadLayout(saveLayout(l))).toEqual(l);
        expect(loadLayout(saveLayout(loadLayout(saveLayout(l))))).toEqual(l);
      }),
      fcOptions,
    );
  });

  it('keeps valid windows and defaults corrupted ones, ignoring unknown ids', () => {
    fc.assert(
      fc.property(
        layoutArb,
        fc.dictionary(fc.constantFrom(...WINDOW_IDS), badEntryArb),
        fc.dictionary(fc.string({ minLength: 1 }).filter((k) => !(WINDOW_IDS as readonly string[]).includes(k) && k !== '__proto__'), rectArb),
        (l, bad, unknown) => {
          const stored = { ...l, ...bad, ...unknown };
          const loaded = loadLayout(JSON.stringify(stored));
          expect(Object.keys(loaded).sort()).toEqual([...WINDOW_IDS].sort());
          for (const id of WINDOW_IDS) {
            expect(loaded[id]).toEqual(id in bad ? DEFAULT_LAYOUT[id] : l[id]);
          }
        },
      ),
      fcOptions,
    );
  });

  it('returns fresh defaults on every load, so mutation does not leak', () => {
    fc.assert(
      fc.property(fc.constantFrom(...WINDOW_IDS), fc.integer(), (id, n) => {
        const a = loadLayout(null);
        a[id].x = n;
        a[id].width = n;
        expect(loadLayout('{bad')).toEqual(DEFAULT_LAYOUT);
        expect(loadLayout(null)[id]).not.toBe(a[id]);
      }),
      fcOptions,
    );
  });

  it('contrastRatio is symmetric, within [1, 21], and 1 for identical colors', () => {
    fc.assert(
      fc.property(rgbArb, rgbArb, (a, b) => {
        const r = contrastRatio(a, b);
        expect(r).toBeCloseTo(contrastRatio(b, a), 10);
        expect(r).toBeGreaterThanOrEqual(1);
        expect(r).toBeLessThanOrEqual(21 + 1e-9);
        expect(contrastRatio(a, a)).toBeCloseTo(1, 10);
      }),
      fcOptions,
    );
    const black = { r: 0, g: 0, b: 0 };
    const white = { r: 255, g: 255, b: 255 };
    expect(contrastRatio(black, white)).toBeCloseTo(21, 10);
    expect(contrastRatio(white, black)).toBeCloseTo(21, 10);
  });

  it('every theme text pair has contrast >= 4.5', () => {
    expect(MIN_TEXT_CONTRAST).toBe(4.5);
    const pair = fc.constantFrom(...TEXT_PAIRS);
    fc.assert(
      fc.property(pair, ([fg, bg]) => {
        expect(contrastRatio(fg, bg)).toBeGreaterThanOrEqual(MIN_TEXT_CONTRAST);
      }),
      fcOptions,
    );
    for (const hex of Object.values(THEME_COLORS)) expect(() => hexToRgb(hex)).not.toThrow();
  });
});

describe('themes (Requirements 21.2, 21.6, 21.9, 21.10)', () => {
  const tokenNames = (t: ThemeId) => Object.keys(THEMES[t]).sort();
  it('defines classic and halloween with identical token names, all valid hex', () => {
    expect(THEME_IDS).toEqual(['classic', 'halloween']);
    expect(tokenNames('classic')).toEqual(tokenNames('halloween'));
    for (const t of THEME_IDS) for (const v of Object.values(THEMES[t])) expect(() => hexToRgb(v)).not.toThrow();
    expect(THEME_COLORS).toBe(THEMES.halloween);
  });
  it('uses the measured classic values', () => {
    expect(THEMES.classic).toMatchObject({
      desktopLight: '#a0a0a0',
      desktopDark: '#606060',
      menuBar: '#ffffff',
      menuText: '#000000',
      chrome: '#cccccc',
      lightBevel: '#dddddd',
      titleActive: '#eeeeee',
      bevelLight: '#ffffff',
      bevelDark: '#777777',
      darkEdge: '#555555',
      iconShadow: '#666666',
      iconNavy: '#333366',
      selection: '#ccccff',
      selectionShade: '#a3a3d7',
      titleInactiveText: '#555555',
    });
  });
  it.each(THEME_IDS)('%s: every text pair is at least 4.5:1', (t) => {
    expect(textPairs(t)).toHaveLength(TEXT_PAIR_TOKENS[t].length);
    for (const [fg, bg] of textPairs(t)) expect(contrastRatio(fg, bg)).toBeGreaterThanOrEqual(MIN_TEXT_CONTRAST);
  });
  it.each(THEME_IDS)('%s: every focus ring pair is at least 3:1', (t) => {
    expect(focusPairs(t)).toHaveLength(FOCUS_PAIR_TOKENS[t].length);
    for (const [fg, bg] of focusPairs(t)) expect(contrastRatio(fg, bg)).toBeGreaterThanOrEqual(MIN_FOCUS_CONTRAST);
  });
  it('property: all listed pairs of any theme pass their thresholds', () => {
    // **Validates: Requirements 21.6, 21.10**
    const t = fc.constantFrom(...THEME_IDS);
    fc.assert(
      fc.property(t, fc.nat(), (id, n) => {
        const text = textPairs(id);
        const focus = focusPairs(id);
        const [a, b] = text[n % text.length]!;
        const [c, d] = focus[n % focus.length]!;
        expect(contrastRatio(a, b)).toBeGreaterThanOrEqual(MIN_TEXT_CONTRAST);
        expect(contrastRatio(c, d)).toBeGreaterThanOrEqual(MIN_FOCUS_CONTRAST);
      }),
      fcOptions,
    );
  });
  it('keeps the classic inactive title text off the failing #777777', () => {
    const t: ThemeColorToken = 'titleInactiveText';
    expect(THEMES.classic[t]).not.toBe('#777777');
  });
});
