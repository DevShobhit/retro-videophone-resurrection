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

/** Color tokens (hex). Halloween palette of orange, purple, and green on near-black. */
export const THEME_COLORS = {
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
} as const;
export type ThemeColorToken = keyof typeof THEME_COLORS;

/** Non-color design tokens. */
export const THEME_METRICS = {
  bevelWidthPx: 2,
  focusRingWidthPx: 2,
  fontFamily: "'RvrPixel', 'Courier New', monospace",
} as const;

/** Every text foreground and background token pair used by the theme. */
export const TEXT_PAIR_TOKENS: ReadonlyArray<readonly [ThemeColorToken, ThemeColorToken]> = [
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
];

/** Every foreground and background pair in the Halloween_Theme, as RGB. */
export const TEXT_PAIRS: Array<[RGB, RGB]> = TEXT_PAIR_TOKENS.map(([fg, bg]) => [
  hexToRgb(THEME_COLORS[fg]),
  hexToRgb(THEME_COLORS[bg]),
]);
