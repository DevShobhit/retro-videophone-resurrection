/* global process, console */
// Demo_Prepare_Script (task 23.1, Requirements 30.10 to 30.13).
// Converts the curated clips to 320x240 WebM (VP9 + Opus) with the local ffmpeg and writes clips.json.
// Opens no socket and imports no HTTP module.
//
// Usage: node scripts/demo-prepare.mjs [--curated-dir DIR] [--out-dir DIR]
// Environment: DEMO_CURATED_DIR, DEMO_OUT_DIR (options win over environment).
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const ALLOWED_LICENSES = ['public-domain', 'CC0-1.0'];
export const CLIP_SECONDS = 20;
export const WIDTH = 320;
export const HEIGHT = 240;
export const STATE_FILE = '.demo-prepare-state.json';

/** Fixed id to title table; the manifest has no title field. */
export const TITLES = {
  'ia-htv-release-2019': 'HTV Release, Expedition 61 (2019)',
  'ia-oco-2009': 'Orbiting Carbon Observatory (2009)',
  'nasa-apollo11-prelaunch': 'Apollo 11 Pre-Launch and Launch (1969)',
  'nasa-apollo13-splashdown': 'Apollo 13 Splashdown and Recovery (1970)',
};

export const isAllowedLicense = (license) => ALLOWED_LICENSES.includes(license);

export const titleFor = (id) => Object.hasOwn(TITLES, id) ? TITLES[id] : id;

/** Keeps allowed-licence samples only, sorted by id. */
export function selectAllowed(samples) {
  return samples.filter((s) => isAllowedLicense(s.license)).sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}

export const clipSeconds = (sample) => {
  const d = Number(sample.duration_sec);
  return Number.isFinite(d) && d > 0 ? Math.min(d, CLIP_SECONDS) : CLIP_SECONDS;
};

export const outputName = (id) => `${id}.webm`;

/** Last "crop=w:h:x:y" of an ffmpeg cropdetect log (with reset=0 it is the union over all frames), or null. */
export function parseCropdetect(log) {
  const all = [...String(log).matchAll(/crop=(\d+):(\d+):(\d+):(\d+)/g)];
  if (all.length === 0) return null;
  const [, w, h, x, y] = all[all.length - 1].map(Number);
  // Ignore degenerate results (nearly black clip) so a bad detection never destroys the picture.
  if (w < 64 || h < 48) return null;
  return { w, h, x, y };
}

/** Drops a detected crop that does not remove anything from the source frame. */
export function effectiveCrop(crop, srcWidth, srcHeight) {
  if (!crop) return null;
  if (crop.w >= srcWidth && crop.h >= srcHeight) return null;
  return crop;
}

export const cropFilter = (crop) => (crop ? `crop=${crop.w}:${crop.h}:${crop.x}:${crop.y},` : '');

/** Finds the baked-in black borders over the clip window. Returns { crop, width, height } or null. */
export function detectCrop(input, seconds) {
  const r = spawnSync('ffmpeg', ['-hide_banner', '-nostats', '-y', '-t', String(seconds), '-i', input, '-an', '-vf', 'cropdetect=limit=24:round=2:reset=0', '-f', 'null', '-'], { encoding: 'utf8' });
  if (r.status !== 0) return null;
  const log = r.stderr ?? '';
  const size = /Stream #\d+:\d+.*Video:.*?, (\d{2,5})x(\d{2,5})/.exec(log);
  const crop = parseCropdetect(log);
  if (!size) return crop ? { crop, width: Infinity, height: Infinity } : null;
  return { crop: effectiveCrop(crop, Number(size[1]), Number(size[2])), width: Number(size[1]), height: Number(size[2]) };
}

export function ffmpegArgs(input, output, seconds, crop = null) {
  return [
    '-hide_banner', '-loglevel', 'error', '-y',
    '-i', input,
    '-t', String(seconds),
    '-vf', `${cropFilter(crop)}scale=${WIDTH}:${HEIGHT}:force_original_aspect_ratio=decrease,pad=${WIDTH}:${HEIGHT}:(ow-iw)/2:(oh-ih)/2:black,setsar=1`,
    '-c:v', 'libvpx-vp9', '-b:v', '0', '-crf', '36', '-pix_fmt', 'yuv420p', '-row-mt', '1', '-cpu-used', '4',
    '-c:a', 'libopus', '-b:a', '32k',
    '-f', 'webm',
    output,
  ];
}

/** Signature of everything besides the input file that affects the output. */
export function optionsSignature(seconds, crop = null) {
  return createHash('sha256').update(JSON.stringify(ffmpegArgs('IN', 'OUT', seconds, crop))).digest('hex').slice(0, 16);
}

/** Convert when the output is missing, older than the input, or made with other options. */
export function shouldConvert({ outputExists, inputMtimeMs, outputMtimeMs, previousSignature, signature }) {
  if (!outputExists) return true;
  if (previousSignature !== signature) return true;
  return !(outputMtimeMs > inputMtimeMs);
}

export function buildEntry(sample) {
  return {
    id: sample.id,
    title: titleFor(sample.id),
    file: outputName(sample.id),
    license: sample.license,
    attribution_text: sample.attribution_text,
    source_url: sample.source_url,
    duration: clipSeconds(sample),
  };
}

export function buildIndex(samples) {
  return { clips: selectAllowed(samples).map(buildEntry) };
}

export function parseArgs(argv, env, repoRoot) {
  let curated = env.DEMO_CURATED_DIR;
  let out = env.DEMO_OUT_DIR;
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--') continue;
    if (a === '--curated-dir' || a === '--out-dir') {
      const v = argv[i + 1];
      if (v === undefined) throw new Error(`${a} needs a value`);
      if (a === '--curated-dir') curated = v; else out = v;
      i += 1;
    } else {
      throw new Error(`unknown argument: ${a}`);
    }
  }
  return {
    curatedDir: resolve(curated ?? join(repoRoot, 'apps/server/build/curated')),
    outDir: resolve(out ?? join(repoRoot, 'apps/web/public/demo')),
  };
}

function readJson(path, fallback) {
  try {
    return JSON.parse(readFileSync(path, 'utf8'));
  } catch {
    return fallback;
  }
}

export function checkFfmpeg() {
  const r = spawnSync('ffmpeg', ['-version'], { stdio: 'ignore' });
  return r.status === 0;
}

/** Runs the conversion. Returns { ok, errors, converted, skipped }; never calls process.exit. */
export function prepare({ curatedDir, outDir }, log = () => {}) {
  const errors = [];
  if (!checkFfmpeg()) errors.push('ffmpeg not found or not runnable: install ffmpeg (for example `sudo apt install ffmpeg`) and make sure `ffmpeg -version` works');
  const manifestPath = join(curatedDir, 'manifest.json');
  if (!existsSync(curatedDir)) {
    errors.push(`curated directory not found: ${curatedDir}; run the dataset curation (task 16.13) or pass --curated-dir`);
  } else if (!existsSync(manifestPath)) {
    errors.push(`manifest not found: ${manifestPath}; run the dataset curation (task 16.13) or pass --curated-dir`);
  }
  let samples = [];
  if (errors.length === 0) {
    const manifest = readJson(manifestPath, null);
    if (manifest === null || !Array.isArray(manifest.samples)) {
      errors.push(`manifest is not valid JSON with a "samples" array: ${manifestPath}`);
    } else {
      samples = selectAllowed(manifest.samples);
      if (samples.length === 0) errors.push(`manifest has no public-domain or CC0-1.0 clip: ${manifestPath}`);
      for (const s of samples) {
        const input = join(curatedDir, 'downloads', s.id, 'segment.mkv');
        if (!existsSync(input)) errors.push(`clip file missing: ${input}; run the dataset curation (task 16.13)`);
      }
    }
  }
  if (errors.length > 0) return { ok: false, errors, converted: [], skipped: [] };

  mkdirSync(outDir, { recursive: true });
  const statePath = join(outDir, STATE_FILE);
  const state = readJson(statePath, {});
  const converted = [];
  const skipped = [];
  for (const s of samples) {
    const input = join(curatedDir, 'downloads', s.id, 'segment.mkv');
    const output = join(outDir, outputName(s.id));
    const seconds = clipSeconds(s);
    const detected = detectCrop(input, seconds);
    const crop = detected ? detected.crop : null;
    const signature = optionsSignature(seconds, crop);
    const outputExists = existsSync(output);
    const need = shouldConvert({
      outputExists,
      inputMtimeMs: statSync(input).mtimeMs,
      outputMtimeMs: outputExists ? statSync(output).mtimeMs : 0,
      previousSignature: state[s.id],
      signature,
    });
    if (!need) {
      skipped.push(s.id);
      log(`skip ${s.id} (up to date)`);
      continue;
    }
    log(`convert ${s.id}${crop ? ` (crop ${crop.w}x${crop.h}+${crop.x}+${crop.y})` : ''}`);
    const tmp = `${output}.tmp`;
    const r = spawnSync('ffmpeg', ffmpegArgs(input, tmp, seconds, crop), { encoding: 'utf8' });
    if (r.status !== 0) {
      rmSync(tmp, { force: true });
      errors.push(`ffmpeg failed for ${s.id} (exit ${r.status}): ${(r.stderr ?? '').trim().split('\n').slice(-3).join(' | ')}`);
      continue;
    }
    renameSync(tmp, output);
    state[s.id] = signature;
    converted.push(s.id);
  }
  if (errors.length > 0) return { ok: false, errors, converted, skipped };
  writeFileSync(statePath, `${JSON.stringify(state, null, 2)}\n`);
  writeFileSync(join(outDir, 'clips.json'), `${JSON.stringify(buildIndex(samples), null, 2)}\n`);
  return { ok: true, errors, converted, skipped };
}

function main() {
  const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
  let opts;
  try {
    opts = parseArgs(process.argv.slice(2), process.env, repoRoot);
  } catch (e) {
    console.error(`demo:prepare: ${e.message}`);
    process.exit(1);
  }
  const result = prepare(opts, (m) => console.log(`demo:prepare: ${m}`));
  if (!result.ok) {
    for (const e of result.errors) console.error(`demo:prepare: ${e}`);
    process.exit(1);
  }
  console.log(`demo:prepare: done, ${result.converted.length} converted, ${result.skipped.length} unchanged, output ${opts.outDir}`);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
