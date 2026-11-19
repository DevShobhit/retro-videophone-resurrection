// Post-build check: fail if Excalidraw is in the entry chunk or in a chunk the entry imports statically.
// Usage: tsx scripts/verify-bundle-split.ts [distDir]   (default: apps/web/dist)
// Uses the Vite manifest when present, otherwise index.html (script and modulepreload tags).
import { existsSync, readFileSync, statSync } from 'node:fs';
import { join, posix, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

interface ManifestChunk {
  file: string;
  src?: string;
  name?: string;
  isEntry?: boolean;
  imports?: string[];
  dynamicImports?: string[];
}

/** Matches an Excalidraw module path, chunk name, or an unminified package specifier in chunk text. */
const EXCALIDRAW = /excalidraw/i;
/** Static `import ... from "x"` and side-effect `import "x"`; dynamic `import("x")` is not matched. */
const STATIC_IMPORT = /\b(?:import|export)\s*(?:[\w$*{}\s,]*?\bfrom\s*)?["']([^"']+)["']/g;

export interface Finding {
  /** The chunk file, relative to the dist directory. */
  file: string;
  reason: string;
}

export function manifestPath(dist: string): string | undefined {
  return [join(dist, '.vite', 'manifest.json'), join(dist, 'manifest.json')].find((p) => existsSync(p));
}

function isExcalidrawChunk(file: string, text: string, chunk?: ManifestChunk, key?: string): string | undefined {
  if (chunk?.src && EXCALIDRAW.test(chunk.src)) return `module ${chunk.src}`;
  if (key && EXCALIDRAW.test(key)) return `module ${key}`;
  if (chunk?.name && EXCALIDRAW.test(chunk.name)) return `chunk name ${chunk.name}`;
  if (EXCALIDRAW.test(file)) return `file name ${file}`;
  if (text.includes('@excalidraw/')) return 'contains @excalidraw/ module path';
  return undefined;
}

function readChunk(dist: string, file: string): string {
  const path = join(dist, file);
  return existsSync(path) ? readFileSync(path, 'utf8') : '';
}

function staticImports(file: string, text: string): string[] {
  const out: string[] = [];
  for (const m of text.matchAll(STATIC_IMPORT)) {
    const spec = m[1];
    if (spec?.startsWith('.')) out.push(posix.normalize(posix.join(posix.dirname(file), spec)));
  }
  return out;
}

function fromManifest(dist: string, path: string): Finding[] {
  const manifest = JSON.parse(readFileSync(path, 'utf8')) as Record<string, ManifestChunk>;
  const entries = Object.entries(manifest).filter(([, c]) => c.isEntry);
  if (entries.length === 0) throw new Error(`no entry chunk in ${path}`);
  const findings: Finding[] = [];
  const seen = new Set<string>();
  const visit = (key: string): void => {
    if (seen.has(key)) return;
    seen.add(key);
    const chunk = manifest[key];
    if (!chunk) return;
    const reason = isExcalidrawChunk(chunk.file, readChunk(dist, chunk.file), chunk, key);
    if (reason) findings.push({ file: chunk.file, reason });
    for (const dep of chunk.imports ?? []) visit(dep);
  };
  for (const [key] of entries) visit(key);
  return findings;
}

function fromHtml(dist: string): Finding[] {
  const htmlPath = join(dist, 'index.html');
  if (!existsSync(htmlPath)) throw new Error(`no Vite manifest or index.html in ${dist}`);
  const html = readFileSync(htmlPath, 'utf8');
  const roots: string[] = [];
  for (const tag of html.matchAll(/<(?:script|link)\b[^>]*>/gi)) {
    const t = tag[0];
    const isScript = /^<script/i.test(t) && /type=["']module["']/i.test(t);
    const isPreload = /^<link/i.test(t) && /rel=["']modulepreload["']/i.test(t);
    const ref = /\b(?:src|href)=["']([^"']+)["']/i.exec(t)?.[1];
    if ((isScript || isPreload) && ref) roots.push(posix.normalize(ref.replace(/^\.?\//, '')));
  }
  if (roots.length === 0) throw new Error(`no module script in ${htmlPath}`);
  const findings: Finding[] = [];
  const seen = new Set<string>();
  const queue = [...roots];
  for (let file = queue.shift(); file !== undefined; file = queue.shift()) {
    if (seen.has(file)) continue;
    seen.add(file);
    const text = readChunk(dist, file);
    const reason = isExcalidrawChunk(file, text);
    if (reason) findings.push({ file, reason });
    queue.push(...staticImports(file, text));
  }
  return findings;
}

/** Returns the Excalidraw chunks that load with the entry chunk. Throws when dist has no entry to inspect. */
export function checkBundleSplit(dist: string): Finding[] {
  const manifest = manifestPath(dist);
  return manifest ? fromManifest(dist, manifest) : fromHtml(dist);
}

function main(): number {
  const dist = resolve(process.argv[2] ?? join(import.meta.dirname, '..', 'apps', 'web', 'dist'));
  let isDir = false;
  try {
    isDir = statSync(dist).isDirectory();
  } catch {
    // handled below
  }
  if (!isDir) {
    console.error(`verify-bundle-split: ${dist} does not exist; run the build first.`);
    return 2;
  }
  let findings: Finding[];
  try {
    findings = checkBundleSplit(dist);
  } catch (e) {
    console.error(`verify-bundle-split: ${e instanceof Error ? e.message : String(e)}`);
    return 2;
  }
  if (findings.length > 0) {
    for (const f of findings) {
      console.error(`verify-bundle-split: Excalidraw loads with the entry chunk: ${f.file} (${f.reason})`);
    }
    return 1;
  }
  console.log(`verify-bundle-split: Excalidraw is in a separate lazy chunk in ${dist}`);
  return 0;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = main();
}
