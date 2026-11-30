// @vitest-environment node
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import fc from 'fast-check';
import { afterEach, describe, expect, it } from 'vitest';
import {
  ALLOWED_LICENSES,
  TITLES,
  buildIndex,
  checkFfmpeg,
  cropFilter,
  detectCrop,
  effectiveCrop,
  ffmpegArgs,
  isAllowedLicense,
  optionsSignature,
  parseArgs,
  parseCropdetect,
  prepare,
  selectAllowed,
  shouldConvert,
  titleFor,
} from '../../../scripts/demo-prepare.mjs';

const SCRIPT = resolve(__dirname, '../../../scripts/demo-prepare.mjs');
const dirs: string[] = [];
const tmp = () => {
  const d = mkdtempSync(join(tmpdir(), 'rvr-demo-'));
  dirs.push(d);
  return d;
};
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

const sample = (id: string, license: string) => ({
  id,
  license,
  attribution_text: `by ${id}`,
  source_url: `https://example.test/${id}`,
  duration_sec: 20,
});

describe('licence filter and titles', () => {
  it('allows only public-domain and CC0-1.0', () => {
    expect(ALLOWED_LICENSES).toEqual(['public-domain', 'CC0-1.0']);
    expect(isAllowedLicense('CC-BY-4.0')).toBe(false);
  });
  it('keeps only allowed samples, sorted by id (property)', () => {
    fc.assert(
      fc.property(
        fc.array(fc.tuple(fc.string({ minLength: 1, maxLength: 6 }), fc.constantFrom('public-domain', 'CC0-1.0', 'CC-BY-4.0', 'x')), { maxLength: 12 }),
        (pairs) => {
          const out = selectAllowed(pairs.map(([id, l]) => sample(id, l)));
          expect(out.every((s) => isAllowedLicense(s.license))).toBe(true);
          expect(out.map((s) => s.id)).toEqual([...out.map((s) => s.id)].sort());
          expect(out.length).toBe(pairs.filter(([, l]) => isAllowedLicense(l)).length);
        },
      ),
      { numRuns: 100 },
    );
  });
  it('maps the four known ids and falls back to the id', () => {
    expect(Object.keys(TITLES)).toHaveLength(4);
    expect(titleFor('nasa-apollo13-splashdown')).toMatch(/Apollo 13/);
    expect(titleFor('unknown-id')).toBe('unknown-id');
    expect(titleFor('constructor')).toBe('constructor');
  });
});

describe('clips.json shape', () => {
  it('lists id, title, file, license, attribution_text, source_url, duration', () => {
    const idx = buildIndex([sample('nasa-apollo13-splashdown', 'public-domain'), sample('bad', 'CC-BY-4.0'), sample('a-clip', 'CC0-1.0')]);
    expect(idx.clips.map((c) => c.id)).toEqual(['a-clip', 'nasa-apollo13-splashdown']);
    expect(Object.keys(idx.clips[1]!)).toEqual(['id', 'title', 'file', 'license', 'attribution_text', 'source_url', 'duration']);
    expect(idx.clips[1]!.file).toBe('nasa-apollo13-splashdown.webm');
    expect(idx.clips[1]!.duration).toBe(20);
  });
});

describe('idempotence decision', () => {
  const sig = optionsSignature(20);
  it('skips only when the output is newer than the input and options are unchanged', () => {
    expect(shouldConvert({ outputExists: true, inputMtimeMs: 1, outputMtimeMs: 2, previousSignature: sig, signature: sig })).toBe(false);
  });
  it('converts for a missing, older, or differently built output', () => {
    expect(shouldConvert({ outputExists: false, inputMtimeMs: 1, outputMtimeMs: 0, previousSignature: sig, signature: sig })).toBe(true);
    expect(shouldConvert({ outputExists: true, inputMtimeMs: 3, outputMtimeMs: 2, previousSignature: sig, signature: sig })).toBe(true);
    expect(shouldConvert({ outputExists: true, inputMtimeMs: 1, outputMtimeMs: 2, previousSignature: undefined, signature: sig })).toBe(true);
    expect(optionsSignature(10)).not.toBe(sig);
  });
});

describe('baked-in border crop', () => {
  const log = 'x crop=320:200:0:20\nx crop=316:176:2:32\n';
  it('takes the last cropdetect result and rejects degenerate ones', () => {
    expect(parseCropdetect(log)).toEqual({ w: 316, h: 176, x: 2, y: 32 });
    expect(parseCropdetect('no result')).toBeNull();
    expect(parseCropdetect('crop=16:16:0:0')).toBeNull();
  });
  it('ignores a crop that removes nothing', () => {
    expect(effectiveCrop({ w: 640, h: 360, x: 0, y: 0 }, 640, 360)).toBeNull();
    expect(effectiveCrop({ w: 640, h: 300, x: 0, y: 30 }, 640, 360)).not.toBeNull();
  });
  it('puts the crop before the letterbox and into the options signature', () => {
    const crop = { w: 640, h: 300, x: 0, y: 30 };
    const args = ffmpegArgs('i', 'o', 20, crop);
    const vf = args[args.indexOf('-vf') + 1] ?? '';
    expect(vf.startsWith('crop=640:300:0:30,scale=')).toBe(true);
    expect(cropFilter(null)).toBe('');
    expect(optionsSignature(20, crop)).not.toBe(optionsSignature(20));
    expect(optionsSignature(20, null)).toBe(optionsSignature(20));
  });
});
describe('options and failures', () => {
  it('uses the documented defaults and lets options win over the environment', () => {
    const d = parseArgs([], {}, '/repo');
    expect(d).toEqual({ curatedDir: '/repo/apps/server/build/curated', outDir: '/repo/apps/web/public/demo' });
    expect(parseArgs(['--curated-dir', '/a'], { DEMO_CURATED_DIR: '/b', DEMO_OUT_DIR: '/c' }, '/repo')).toEqual({ curatedDir: '/a', outDir: '/c' });
  });
  it('exits 1 with a clear message when the curated directory is missing', () => {
    const r = spawnSync('node', [SCRIPT, '--curated-dir', join(tmp(), 'nope'), '--out-dir', tmp()], { encoding: 'utf8' });
    expect(r.status).toBe(1);
    expect(r.stderr).toMatch(/curated directory not found/);
  });
  it('exits 1 when the manifest is missing', () => {
    const r = spawnSync('node', [SCRIPT, '--curated-dir', tmp(), '--out-dir', tmp()], { encoding: 'utf8' });
    expect(r.status).toBe(1);
    expect(r.stderr).toMatch(/manifest not found/);
  });
  it('reports a missing clip file', () => {
    if (!checkFfmpeg()) return;
    const cur = tmp();
    writeFileSync(join(cur, 'manifest.json'), JSON.stringify({ samples: [sample('a', 'CC0-1.0')] }));
    const r = prepare({ curatedDir: cur, outDir: tmp() });
    expect(r.ok).toBe(false);
    expect(r.errors.join('\n')).toMatch(/clip file missing/);
  });
});

describe.skipIf(!checkFfmpeg())('real ffmpeg conversion', () => {
  it('detects black bars baked into the source', () => {
    const dir = tmp();
    const f = join(dir, 'bars.mkv');
    const gen = spawnSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc=size=160x90:rate=10:duration=1,pad=200:120:20:15:black', '-c:v', 'libx264', f], { encoding: 'utf8' });
    expect(gen.status).toBe(0);
    const d = detectCrop(f, 1);
    expect(d?.crop).not.toBeNull();
    expect(d!.crop!.w).toBeLessThanOrEqual(164);
    expect(d!.crop!.h).toBeLessThanOrEqual(94);
  }, 30_000);
  it('converts a tiny generated clip to 320x240 VP9 + Opus and is idempotent', () => {
    const cur = tmp();
    const out = tmp();
    mkdirSync(join(cur, 'downloads', 'tiny'), { recursive: true });
    const gen = spawnSync(
      'ffmpeg',
      ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc=size=160x120:rate=10:duration=1', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=1', '-c:v', 'libx264', '-c:a', 'aac', '-shortest', join(cur, 'downloads', 'tiny', 'segment.mkv')],
      { encoding: 'utf8' },
    );
    expect(gen.status).toBe(0);
    writeFileSync(join(cur, 'manifest.json'), JSON.stringify({ samples: [{ ...sample('tiny', 'CC0-1.0'), duration_sec: 1 }] }));
    const first = prepare({ curatedDir: cur, outDir: out });
    expect(first.errors).toEqual([]);
    expect(first.converted).toEqual(['tiny']);
    const index = JSON.parse(readFileSync(join(out, 'clips.json'), 'utf8'));
    expect(index.clips[0].file).toBe('tiny.webm');
    expect(index.clips[0].duration).toBe(1);
    const probe = spawnSync('ffprobe', ['-v', 'error', '-show_entries', 'stream=codec_name,width,height', '-of', 'json', join(out, 'tiny.webm')], { encoding: 'utf8' });
    if (probe.status === 0) {
      const streams = JSON.parse(probe.stdout).streams as { codec_name: string; width?: number; height?: number }[];
      expect(streams.map((s) => s.codec_name).sort()).toEqual(['opus', 'vp9']);
      const v = streams.find((s) => s.codec_name === 'vp9')!;
      expect([v.width, v.height]).toEqual([320, 240]);
    }
    const second = prepare({ curatedDir: cur, outDir: out });
    expect(second.converted).toEqual([]);
    expect(second.skipped).toEqual(['tiny']);
  }, 60_000);
});
