// @vitest-environment node
// Uses temporary fixture dist directories: apps/web has no app entry yet, so a real Vite build is not possible.
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { checkBundleSplit } from '../../../scripts/verify-bundle-split';

const SCRIPT = resolve(__dirname, '../../../scripts/verify-bundle-split.ts');
const dirs: string[] = [];

function makeDist(files: Record<string, string>): string {
  const dir = mkdtempSync(join(tmpdir(), 'rvr-split-'));
  dirs.push(dir);
  for (const [name, content] of Object.entries(files)) {
    mkdirSync(join(dir, name, '..'), { recursive: true });
    writeFileSync(join(dir, name), content);
  }
  return dir;
}

function run(dist: string) {
  return spawnSync('pnpm', ['exec', 'tsx', SCRIPT, dist], { encoding: 'utf8' });
}

afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

const lazyManifest = {
  'index.html': { file: 'assets/index-a.js', isEntry: true, src: 'index.html', imports: ['_react.js'], dynamicImports: ['src/Whiteboard.tsx'] },
  '_react.js': { file: 'assets/react-b.js', name: 'react' },
  'src/Whiteboard.tsx': {
    file: 'assets/excalidraw-c.js',
    src: 'src/Whiteboard.tsx',
    name: 'excalidraw',
    isDynamicEntry: true,
    imports: ['_react.js'],
  },
};

describe('verify-bundle-split', () => {
  it('passes when Excalidraw is only a dynamic import (manifest)', () => {
    const dist = makeDist({
      '.vite/manifest.json': JSON.stringify(lazyManifest),
      'assets/index-a.js': 'import"./react-b.js";const W=()=>import("./excalidraw-c.js");',
      'assets/react-b.js': 'export const r=1;',
      'assets/excalidraw-c.js': 'export const e="@excalidraw/excalidraw";',
    });
    expect(checkBundleSplit(dist)).toEqual([]);
    const r = run(dist);
    expect(r.status).toBe(0);
  });

  it('fails when the entry chunk contains Excalidraw (manifest)', () => {
    const dist = makeDist({
      '.vite/manifest.json': JSON.stringify(lazyManifest),
      'assets/index-a.js': 'const e="node_modules/@excalidraw/excalidraw/index.js";',
      'assets/react-b.js': '',
      'assets/excalidraw-c.js': '',
    });
    const r = run(dist);
    expect(r.status).toBe(1);
    expect(r.stderr).toContain('assets/index-a.js');
  });

  it('fails when the entry statically imports an Excalidraw chunk (manifest)', () => {
    const manifest = {
      ...lazyManifest,
      'index.html': { ...lazyManifest['index.html'], imports: ['src/Whiteboard.tsx'] },
    };
    const dist = makeDist({
      '.vite/manifest.json': JSON.stringify(manifest),
      'assets/index-a.js': 'import"./excalidraw-c.js";',
      'assets/react-b.js': '',
      'assets/excalidraw-c.js': 'export const e=1;',
    });
    const r = run(dist);
    expect(r.status).toBe(1);
    expect(r.stderr).toContain('assets/excalidraw-c.js');
  });

  it('follows static imports from index.html without a manifest', () => {
    const html = '<script type="module" src="/assets/index-a.js"></script>';
    const ok = makeDist({
      'index.html': html,
      'assets/index-a.js': 'import{r}from"./react-b.js";import("./excalidraw-c.js");',
      'assets/react-b.js': 'export const r=1;',
      'assets/excalidraw-c.js': '"@excalidraw/excalidraw"',
    });
    expect(checkBundleSplit(ok)).toEqual([]);
    const bad = makeDist({
      'index.html': html,
      'assets/index-a.js': 'import{r}from"./vendor-b.js";',
      'assets/vendor-b.js': 'var x="@excalidraw/excalidraw";',
    });
    expect(checkBundleSplit(bad).map((f) => f.file)).toEqual(['assets/vendor-b.js']);
  });

  it('exits 2 when dist is missing or has no entry', () => {
    expect(run(join(tmpdir(), 'rvr-no-such-dist')).status).toBe(2);
    expect(run(makeDist({ 'assets/a.js': '' })).status).toBe(2);
  });
});
