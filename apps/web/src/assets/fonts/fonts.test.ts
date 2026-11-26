// @vitest-environment node
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const here = dirname(fileURLToPath(import.meta.url));
const fontsCss = resolve(here, '../../styles/fonts.css');
const readme = readFileSync(resolve(here, 'README.md'), 'utf8');
const css = readFileSync(fontsCss, 'utf8');

describe('self-hosted fonts', () => {
  it('lists every font and licence file in the README with a source and licence', () => {
    const files = readdirSync(here).filter((f) => f !== 'README.md' && !f.endsWith('.test.ts'));
    expect(files.length).toBeGreaterThan(0);
    for (const file of files) {
      const row = readme.split('\n').find((l) => l.startsWith(`| \`${file}\``));
      expect(row, `README entry for ${file}`).toBeDefined();
      expect(row).toMatch(/https:\/\//);
      expect(row).toMatch(/CC0 1\.0|public domain/i);
    }
  });

  it('points every @font-face source at an existing file', () => {
    const urls = [...css.matchAll(/url\('([^']+)'\)/g)].map((m) => m[1] as string);
    expect(urls.length).toBeGreaterThanOrEqual(3);
    for (const url of urls) expect(existsSync(resolve(dirname(fontsCss), url)), url).toBe(true);
  });

  it('declares RvrChicago and RvrGeneva with font-display swap and no leftover Kenney font', () => {
    for (const family of ['RvrChicago', 'RvrGeneva']) expect(css).toContain(`font-family: '${family}'`);
    expect(css.match(/@font-face/g)?.length).toBe(css.match(/font-display:\s*swap/g)?.length);
    expect(existsSync(resolve(here, 'kenpixel.ttf'))).toBe(false);
  });
});
