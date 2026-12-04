import type { RGB } from './types';

/** Local storage key for the window layout. */
export const LAYOUT_STORAGE_KEY = 'rvr.layout';

export const WINDOW_IDS = [
  'video',
  'audio',
  'talk',
  'local',
  'picture',
  'transmission',
  'phonebook',
  'whiteboard',
] as const;
export type WindowId = (typeof WINDOW_IDS)[number];

export interface WindowRect {
  x: number;
  y: number;
  width: number;
  height: number;
}
export type WindowLayout = Record<WindowId, WindowRect>;

/** Default placement of the eight windows (CSS pixels). */
export const DEFAULT_LAYOUT: WindowLayout = {
  video: { x: 16, y: 16, width: 360, height: 300 },
  audio: { x: 392, y: 16, width: 240, height: 140 },
  talk: { x: 392, y: 172, width: 320, height: 240 },
  local: { x: 16, y: 332, width: 200, height: 180 },
  picture: { x: 232, y: 332, width: 240, height: 180 },
  transmission: { x: 488, y: 428, width: 240, height: 160 },
  phonebook: { x: 728, y: 16, width: 280, height: 320 },
  whiteboard: { x: 728, y: 352, width: 400, height: 300 },
};

function cloneDefaults(): WindowLayout {
  const out = {} as WindowLayout;
  for (const id of WINDOW_IDS) out[id] = { ...DEFAULT_LAYOUT[id] };
  return out;
}

/** JSON for localStorage under {@link LAYOUT_STORAGE_KEY}. */
export function saveLayout(l: WindowLayout): string {
  return JSON.stringify(l);
}

function validRect(v: unknown): v is WindowRect {
  if (typeof v !== 'object' || v === null) return false;
  const r = v as Record<string, unknown>;
  return (
    Number.isFinite(r.x) &&
    Number.isFinite(r.y) &&
    Number.isFinite(r.width) &&
    Number.isFinite(r.height) &&
    (r.width as number) >= 0 &&
    (r.height as number) >= 0
  );
}

/**
 * Parses a saved layout. Returns the defaults for null or unparseable input.
 * A missing or malformed entry for one window falls back to that window's default.
 */
export function loadLayout(s: string | null): WindowLayout {
  const out = cloneDefaults();
  if (s === null) return out;
  let parsed: unknown;
  try {
    parsed = JSON.parse(s);
  } catch {
    return out;
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return out;
  const rec = parsed as Record<string, unknown>;
  for (const id of WINDOW_IDS) {
    const v = rec[id];
    if (validRect(v)) out[id] = { x: v.x, y: v.y, width: v.width, height: v.height };
  }
  return out;
}

/** Parses `#rrggbb`. */
export function hexToRgb(hex: string): RGB {
  const m = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(hex);
  if (!m) throw new Error(`Invalid hex color: ${hex}`);
  return { r: parseInt(m[1] as string, 16), g: parseInt(m[2] as string, 16), b: parseInt(m[3] as string, 16) };
}

function channel(v: number): number {
  const c = v / 255;
  return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
}

/** WCAG 2 relative luminance. */
export function luminance(c: RGB): number {
  return 0.2126 * channel(c.r) + 0.7152 * channel(c.g) + 0.0722 * channel(c.b);
}

/** WCAG 2 contrast ratio, in 1..21. */
export function contrastRatio(fg: RGB, bg: RGB): number {
  const a = luminance(fg);
  const b = luminance(bg);
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
}

/** Minimum text contrast ratio (Requirement 21.6). */
export const MIN_TEXT_CONTRAST = 4.5;

export type ThemeId = 'classic' | 'halloween';
export const THEME_IDS: readonly ThemeId[] = ['classic', 'halloween'];
export const DEFAULT_THEME: ThemeId = 'classic';
export function isThemeId(v: unknown): v is ThemeId {
  return v === 'classic' || v === 'halloween';
}
/**
 * Halloween palette of orange, purple, and green on near-black, mapped onto the shared token roles.
 * Role mapping: desktop checker = background and surface; panel face (`chrome`) stays `#c0c0c0`;
 * title stripes are purple on `titleActive`; selection = `titleActive`; menu bar = surface.
 */
const HALLOWEEN = {
  background: '#0a0a0f',
  surface: '#16121f',
  text: '#f2eee6',
  orange: '#ff7a1a',
  purple: '#b794f6',
  green: '#39ff14',
  chrome: '#c0c0c0',
  chromeText: '#000000',
  bevelLight: '#ffffff',
  bevelDark: '#808080',
  titleActive: '#4b1d7a',
  titleActiveText: '#ffffff',
  titleInactive: '#2a2a2a',
  titleInactiveText: '#e0e0e0',
  buttonText: '#000000',
  focusRing: '#ffd400',
  // Roles added for the Mac interface (task group 21).
  desktopLight: '#0a0a0f',
  desktopDark: '#16121f',
  menuBar: '#16121f',
  menuText: '#f2eee6',
  outline: '#000000',
  lightBevel: '#d0d0d0',
  darkEdge: '#5a5a5a',
  iconShadow: '#2a2a2a',
  iconNavy: '#4b1d7a',
  titleStripe: '#b794f6',
  selection: '#4b1d7a',
  selectionText: '#ffffff',
  selectionShade: '#35155a',
  selectionShadeText: '#ffffff',
  focusRingInner: '#000000',
} as const;
export type ThemeColorToken = keyof typeof HALLOWEEN;
export type ThemeColors = Record<ThemeColorToken, string>;
/**
 * Classic (System 7 gray) values, measured from the reference screenshots.
 * `chrome` is the panel face, `bevelLight` the highlight, `bevelDark` the stripe and shadow grey.
 * `orange`, `purple`, and `green` are darkened accents so they stay at 4.5:1 or better on gray and white.
 */
const CLASSIC: ThemeColors = {
  background: '#cccccc',
  surface: '#ffffff',
  text: '#000000',
  orange: '#8a2a00',
  purple: '#333366',
  green: '#005000',
  chrome: '#cccccc',
  chromeText: '#000000',
  bevelLight: '#ffffff',
  bevelDark: '#777777',
  titleActive: '#eeeeee',
  titleActiveText: '#000000',
  titleInactive: '#eeeeee',
  titleInactiveText: '#555555',
  buttonText: '#000000',
  focusRing: '#000000',
  desktopLight: '#a0a0a0',
  desktopDark: '#606060',
  menuBar: '#ffffff',
  menuText: '#000000',
  outline: '#000000',
  lightBevel: '#dddddd',
  darkEdge: '#555555',
  iconShadow: '#666666',
  iconNavy: '#333366',
  titleStripe: '#777777',
  selection: '#ccccff',
  selectionText: '#000000',
  selectionShade: '#a3a3d7',
  selectionShadeText: '#000000',
  focusRingInner: '#ffffff',
};
/** Both themes share every token name, so a theme change swaps values and never geometry. */
export const THEMES: Record<ThemeId, ThemeColors> = { classic: CLASSIC, halloween: HALLOWEEN };
/** The Halloween palette. Kept for existing imports. */
export const THEME_COLORS = THEMES.halloween;
/** Non-color design tokens. */
export const THEME_METRICS = {
  bevelWidthPx: 2,
  focusRingWidthPx: 2,
  /** Text_Button padding inside the 1 px border, minimum height and label line height. */
  buttonPadX: 2,
  buttonPadY: 1,
  buttonMinHeight: 13,
  buttonLineHeight: 11,
  /** Chicago look-alike: menu, window titles, buttons. */
  fontFamily: "'RvrChicago', monospace",
  /** Geneva 9 look-alike: transcript, status strips, list rows, slider labels. */
  fontFamilyBody: "'RvrGeneva', monospace",
} as const;

type TokenPair = readonly [ThemeColorToken, ThemeColorToken];
const SHARED_TEXT_PAIRS: readonly TokenPair[] = [
  ['text', 'background'],
  ['text', 'surface'],
  ['orange', 'background'],
  ['orange', 'surface'],
  ['purple', 'background'],
  ['purple', 'surface'],
  ['green', 'background'],
  ['green', 'surface'],
  ['chromeText', 'chrome'],
  ['buttonText', 'chrome'],
  ['titleActiveText', 'titleActive'],
  ['titleInactiveText', 'titleInactive'],
  ['menuText', 'menuBar'],
  ['selectionText', 'selection'],
  ['selectionShadeText', 'selectionShade'],
];
/** Every text foreground and background token pair, per theme. */
export const TEXT_PAIR_TOKENS: Record<ThemeId, readonly TokenPair[]> = {
  classic: SHARED_TEXT_PAIRS,
  halloween: SHARED_TEXT_PAIRS,
};
/**
 * Focus ring pairs per theme: the ring token must reach {@link MIN_FOCUS_CONTRAST} against the surface it
 * can sit on. Where the outer ring is too close to a surface (Halloween yellow on the gray panel face),
 * the dark inner ring `focusRingInner`, drawn between the control and the outer ring, covers that surface.
 */
export const FOCUS_PAIR_TOKENS: Record<ThemeId, readonly TokenPair[]> = {
  classic: [
    ['focusRing', 'desktopLight'],
    ['focusRing', 'desktopDark'],
    ['focusRing', 'background'],
    ['focusRing', 'surface'],
    ['focusRing', 'chrome'],
    ['focusRing', 'menuBar'],
    ['focusRing', 'titleActive'],
    ['focusRing', 'selection'],
    ['focusRingInner', 'focusRing'],
  ],
  halloween: [
    ['focusRing', 'desktopLight'],
    ['focusRing', 'desktopDark'],
    ['focusRing', 'background'],
    ['focusRing', 'surface'],
    ['focusRingInner', 'chrome'],
    ['focusRing', 'menuBar'],
    ['focusRing', 'titleActive'],
    ['focusRing', 'selection'],
    ['focusRing', 'focusRingInner'],
  ],
};
/** Minimum non-text (focus ring) contrast ratio (Requirement 21.10). */
export const MIN_FOCUS_CONTRAST = 3;
function toRgbPairs(theme: ThemeId, pairs: readonly TokenPair[]): Array<[RGB, RGB]> {
  return pairs.map(([fg, bg]) => [hexToRgb(THEMES[theme][fg]), hexToRgb(THEMES[theme][bg])]);
}
/** Text pairs of one theme, as RGB. */
export function textPairs(theme: ThemeId): Array<[RGB, RGB]> {
  return toRgbPairs(theme, TEXT_PAIR_TOKENS[theme]);
}
/** Focus ring pairs of one theme, as RGB. */
export function focusPairs(theme: ThemeId): Array<[RGB, RGB]> {
  return toRgbPairs(theme, FOCUS_PAIR_TOKENS[theme]);
}
/** Every text foreground and background pair of both themes, as RGB. */
export const TEXT_PAIRS: Array<[RGB, RGB]> = THEME_IDS.flatMap((t) => textPairs(t));
