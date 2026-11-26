// @vitest-environment node
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { contrastRatio, hexToRgb, MIN_TEXT_CONTRAST, TEXT_PAIR_TOKENS, TEXT_PAIRS, THEME_COLORS } from '@rvr/core/theme';
import { describe, expect, it } from 'vitest';
import { colorVar, OUTPUT_PATH, renderThemeCss } from '../../../scripts/gen-theme-css';

const read = (p: string) => readFileSync(resolve(__dirname, '../src', p), 'utf8');
const generated = readFileSync(OUTPUT_PATH, 'utf8');
const indexCss = read('index.css');

function generatedColor(token: string): string {
  const m = new RegExp(`${colorVar(token)}: (#[0-9a-f]{6});`, 'i').exec(generated);
  if (!m) throw new Error(`missing ${colorVar(token)}`);
  return m[1] as string;
}

/** Resolves `--shadcn-name` in index.css `:root` to a hex color through its `var(--rvr-*)` mapping. */
function shadcnColor(name: string): string {
  const m = new RegExp(`--${name}: var\\((--rvr-[a-z-]+)\\);`).exec(indexCss);
  if (!m) throw new Error(`--${name} is not mapped to a skin token`);
  const hex = new RegExp(`${m[1]}: (#[0-9a-f]{6});`, 'i').exec(generated);
  if (!hex) throw new Error(`${m[1]} not generated`);
  return hex[1] as string;
}

describe('generated theme CSS', () => {
  it('is up to date with the generator', () => {
    expect(generated).toBe(renderThemeCss());
  });

  it('has the TEXT_PAIRS colors, each pair at least 4.5:1', () => {
    expect(TEXT_PAIR_TOKENS.length).toBe(TEXT_PAIRS.length);
    TEXT_PAIR_TOKENS.forEach(([fg, bg], i) => {
      const [fgRgb, bgRgb] = TEXT_PAIRS[i]!;
      expect(hexToRgb(generatedColor(fg))).toEqual(fgRgb);
      expect(hexToRgb(generatedColor(bg))).toEqual(bgRgb);
      expect(contrastRatio(fgRgb, bgRgb)).toBeGreaterThanOrEqual(MIN_TEXT_CONTRAST);
    });
  });

  it('defines every color token', () => {
    for (const token of Object.keys(THEME_COLORS)) {
      expect(generatedColor(token).toLowerCase()).toBe(THEME_COLORS[token as keyof typeof THEME_COLORS]);
    }
  });
});

describe('skin contrast', () => {
  const shadcnPairs: Array<[string, string]> = [
    ['foreground', 'background'],
    ['card-foreground', 'card'],
    ['popover-foreground', 'popover'],
    ['primary-foreground', 'primary'],
    ['secondary-foreground', 'secondary'],
    ['muted-foreground', 'muted'],
    ['muted-foreground', 'background'],
    ['accent-foreground', 'accent'],
    ['destructive', 'background'],
    ['destructive', 'card'],
    ['sidebar-foreground', 'sidebar'],
    ['sidebar-primary-foreground', 'sidebar-primary'],
    ['sidebar-accent-foreground', 'sidebar-accent'],
  ];

  it.each(shadcnPairs)('shadcn %s on %s is at least 4.5:1', (fg, bg) => {
    const ratio = contrastRatio(hexToRgb(shadcnColor(fg)), hexToRgb(shadcnColor(bg)));
    expect(ratio).toBeGreaterThanOrEqual(MIN_TEXT_CONTRAST);
  });

  it('focus ring is at least 3:1 against the desktop and surface, and a dark inner ring covers the chrome', () => {
    const ring = hexToRgb(THEME_COLORS.focusRing);
    for (const bg of ['background', 'surface', 'chromeText'] as const) {
      expect(contrastRatio(ring, hexToRgb(THEME_COLORS[bg]))).toBeGreaterThanOrEqual(3);
    }
    expect(contrastRatio(hexToRgb(THEME_COLORS.chromeText), hexToRgb(THEME_COLORS.chrome))).toBeGreaterThanOrEqual(3);
    expect(read('styles/skin.css')).toMatch(/box-shadow: 0 0 0 var\(--rvr-focus-ring-width\) var\(--rvr-chrome-text\)/);
  });

  it('self-hosts the pixel font with font-display swap', () => {
    const fonts = read('styles/fonts.css');
    expect(fonts).toMatch(/font-display:\s*swap/);
    expect(fonts).toMatch(/url\('\.\.\/assets\/fonts\/PixelOperator\.ttf'\)/);
  });
});
