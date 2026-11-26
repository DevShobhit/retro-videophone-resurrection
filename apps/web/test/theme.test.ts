// @vitest-environment node
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  contrastRatio,
  FOCUS_PAIR_TOKENS,
  hexToRgb,
  MIN_FOCUS_CONTRAST,
  MIN_TEXT_CONTRAST,
  TEXT_PAIR_TOKENS,
  THEME_IDS,
  THEMES,
  type ThemeColorToken,
  type ThemeId,
} from '@rvr/core/theme';
import { describe, expect, it } from 'vitest';
import { colorVar, OUTPUT_PATH, renderThemeCss } from '../../../scripts/gen-theme-css';

const read = (p: string) => readFileSync(resolve(__dirname, '../src', p), 'utf8');
const generated = readFileSync(OUTPUT_PATH, 'utf8');
const indexCss = read('index.css');

/** The `{...}` body of the generated rule for a theme. */
function themeBlock(theme: ThemeId): string {
  const m = new RegExp(`:root\\[data-theme="${theme}"\\][^{]*\\{([^}]*)\\}`).exec(generated);
  if (!m) throw new Error(`missing block for ${theme}`);
  return m[1] as string;
}
function generatedColor(theme: ThemeId, token: string): string {
  const m = new RegExp(`${colorVar(token)}: (#[0-9a-f]{6});`, 'i').exec(themeBlock(theme));
  if (!m) throw new Error(`missing ${colorVar(token)} in ${theme}`);
  return m[1] as string;
}
/** Resolves `--shadcn-name` in index.css `:root` to a hex color through its `var(--rvr-*)` mapping. */
function shadcnColor(theme: ThemeId, name: string): string {
  const m = new RegExp(`--${name}: var\\((--rvr-[a-z-]+)\\);`).exec(indexCss);
  if (!m) throw new Error(`--${name} is not mapped to a skin token`);
  const hex = new RegExp(`${m[1]}: (#[0-9a-f]{6});`, 'i').exec(themeBlock(theme));
  if (!hex) throw new Error(`${m[1]} not generated for ${theme}`);
  return hex[1] as string;
}
describe('generated theme CSS', () => {
  it('is up to date with the generator', () => {
    expect(generated).toBe(renderThemeCss());
  });
  it('writes both token sets under data-theme selectors, classic also as the default', () => {
    expect(generated).toContain(':root[data-theme="classic"],\n:root:not([data-theme]) {');
    expect(generated).toContain(':root[data-theme="halloween"] {');
  });
  it.each(THEME_IDS)('%s: has every token and each text and focus pair meets its threshold', (theme) => {
    for (const token of Object.keys(THEMES[theme])) {
      expect(generatedColor(theme, token).toLowerCase()).toBe(THEMES[theme][token as ThemeColorToken]);
    }
    for (const [fg, bg] of TEXT_PAIR_TOKENS[theme]) {
      expect(contrastRatio(hexToRgb(generatedColor(theme, fg)), hexToRgb(generatedColor(theme, bg)))).toBeGreaterThanOrEqual(MIN_TEXT_CONTRAST);
    }
    for (const [fg, bg] of FOCUS_PAIR_TOKENS[theme]) {
      expect(contrastRatio(hexToRgb(generatedColor(theme, fg)), hexToRgb(generatedColor(theme, bg)))).toBeGreaterThanOrEqual(MIN_FOCUS_CONTRAST);
    }
  });
});
describe.each(THEME_IDS)('skin contrast (%s)', (theme) => {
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
    const ratio = contrastRatio(hexToRgb(shadcnColor(theme, fg)), hexToRgb(shadcnColor(theme, bg)));
    expect(ratio).toBeGreaterThanOrEqual(MIN_TEXT_CONTRAST);
  });

  it('skin draws the inner focus ring from the focusRingInner token', () => {
    expect(read('styles/skin.css')).toMatch(/box-shadow: 0 0 0 var\(--rvr-focus-ring-width\) var\(--rvr-focus-ring-inner\)/);
  });
  it('self-hosts the pixel font with font-display swap', () => {
    const fonts = read('styles/fonts.css');
    expect(fonts).toMatch(/font-display:\s*swap/);
    expect(fonts).toMatch(/url\('\.\.\/assets\/fonts\/PixelOperator\.ttf'\)/);
  });
});
