export const ALLOWED_LICENSES: string[];
export const CLIP_SECONDS: number;
export const STATE_FILE: string;
export const TITLES: Record<string, string>;
export interface CuratedSample {
  id: string;
  license: string;
  attribution_text: string;
  source_url: string;
  duration_sec?: number;
}
export interface DemoClipEntry {
  id: string;
  title: string;
  file: string;
  license: string;
  attribution_text: string;
  source_url: string;
  duration: number;
}
export function isAllowedLicense(license: string): boolean;
export function titleFor(id: string): string;
export function selectAllowed(samples: CuratedSample[]): CuratedSample[];
export function clipSeconds(sample: CuratedSample): number;
export function outputName(id: string): string;
export function ffmpegArgs(input: string, output: string, seconds: number): string[];
export function optionsSignature(seconds: number): string;
export function shouldConvert(x: {
  outputExists: boolean;
  inputMtimeMs: number;
  outputMtimeMs: number;
  previousSignature: string | undefined;
  signature: string;
}): boolean;
export function buildEntry(sample: CuratedSample): DemoClipEntry;
export function buildIndex(samples: CuratedSample[]): { clips: DemoClipEntry[] };
export function parseArgs(
  argv: string[],
  env: Record<string, string | undefined>,
  repoRoot: string,
): { curatedDir: string; outDir: string };
export function checkFfmpeg(): boolean;
export function prepare(
  opts: { curatedDir: string; outDir: string },
  log?: (m: string) => void,
): { ok: boolean; errors: string[]; converted: string[]; skipped: string[] };
