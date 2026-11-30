/** Demo clips index (Requirements 30.10 to 30.16). Pure functions, no DOM and no network. */
export const ALLOWED_LICENSES = ['public-domain', 'CC0-1.0'] as const;
export type ClipLicense = (typeof ALLOWED_LICENSES)[number];
export interface DemoClipEntry {
  id: string;
  title: string;
  /** Relative to `/demo/`, for example "nasa-apollo13-splashdown.webm". */
  file: string;
  license: ClipLicense;
  attribution_text: string;
  source_url: string;
  /** Seconds. */
  duration: number;
}
export interface DemoClipsIndex {
  clips: DemoClipEntry[];
}
export const DEFAULT_REMOTE_CLIP_ID = 'nasa-apollo13-splashdown';
export const DEFAULT_LOCAL_CLIP_ID = 'nasa-apollo11-prelaunch';
/** Same-origin location of the prepared clips. */
export const DEMO_BASE_PATH = '/demo/';
export const CLIPS_INDEX_URL = `${DEMO_BASE_PATH}clips.json`;
/** Accessible description of the Demo Clip items when no clip can play. */
export const CLIPS_UNAVAILABLE_DESCRIPTION = 'Run pnpm demo:prepare';
export function isAllowedLicense(license: unknown): license is ClipLicense {
  return typeof license === 'string' && (ALLOWED_LICENSES as readonly string[]).includes(license);
}
const text = (v: unknown): v is string => typeof v === 'string' && v !== '';
/** A file name inside `/demo/`: no path separators, no scheme, no parent segments. */
const safeFile = (v: unknown): v is string => text(v) && /^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(v);
function parseEntry(v: unknown): DemoClipEntry | null {
  if (typeof v !== 'object' || v === null) return null;
  const r = v as Record<string, unknown>;
  if (!text(r['id']) || !text(r['title']) || !safeFile(r['file'])) return null;
  if (!isAllowedLicense(r['license'])) return null;
  if (!text(r['attribution_text']) || !text(r['source_url'])) return null;
  const duration = r['duration'];
  if (typeof duration !== 'number' || !Number.isFinite(duration) || duration <= 0) return null;
  return {
    id: r['id'],
    title: r['title'],
    file: r['file'],
    license: r['license'],
    attribution_text: r['attribution_text'],
    source_url: r['source_url'],
    duration,
  };
}
/**
 * Validates the index shape and drops every entry that is malformed or whose licence is not
 * allowed, so a hand-edited index cannot enable another clip. Malformed input gives an empty list.
 */
export function parseClipsIndex(json: unknown): DemoClipsIndex {
  if (typeof json !== 'object' || json === null) return { clips: [] };
  const list = (json as Record<string, unknown>)['clips'];
  if (!Array.isArray(list)) return { clips: [] };
  const seen = new Set<string>();
  const clips: DemoClipEntry[] = [];
  for (const item of list) {
    const e = parseEntry(item);
    if (e === null || seen.has(e.id)) continue;
    seen.add(e.id);
    clips.push(e);
  }
  return { clips };
}
export interface ClipSelection {
  remote: DemoClipEntry;
  local: DemoClipEntry;
}
/**
 * Chooses the remote and the local clip. The remote clip is `remoteId` when it is in the index,
 * else the default, else the first entry. The local clip is the default local clip when it
 * differs from the remote one, else the next entry after the remote clip (wrapping). With a
 * single clip both share it. Null when the index is empty.
 */
export function selectClips(index: DemoClipsIndex, remoteId?: string): ClipSelection | null {
  const clips = index.clips;
  const first = clips[0];
  if (first === undefined) return null;
  const find = (id: string | undefined): DemoClipEntry | undefined =>
    id === undefined ? undefined : clips.find((c) => c.id === id);
  const remote = find(remoteId) ?? find(DEFAULT_REMOTE_CLIP_ID) ?? first;
  const preferred = find(DEFAULT_LOCAL_CLIP_ID);
  if (preferred !== undefined && preferred.id !== remote.id) return { remote, local: preferred };
  const next = clips[(clips.indexOf(remote) + 1) % clips.length] ?? remote;
  return { remote, local: next };
}
