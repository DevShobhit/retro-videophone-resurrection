// Post-build check: fail if the frontend bundle contains a server secret.
// Usage: tsx scripts/verify-no-secrets.ts [distDir]   (default: apps/web/dist)
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

/** Server secrets named by the server settings. Their values are read from the environment. */
export const SECRET_ENV_NAMES = [
  'REPLICATE_API_TOKEN',
  'HF_API_TOKEN',
  'TURN_CREDENTIAL',
  'TURN_SHARED_SECRET',
  'LANGSMITH_API_KEY',
  'LANGCHAIN_API_KEY',
] as const;

/** Any other variable that looks like a credential, except `VITE_` variables, which are public by design. */
const SECRET_NAME_SUFFIX = /(_API_KEY|_TOKEN|_SECRET|_CREDENTIAL|_PASSWORD)$/;

/** Values shorter than this would match ordinary bundle text, so they are not scanned. */
export const MIN_SECRET_LENGTH = 8;

export const TOKEN_PATTERNS: ReadonlyArray<{ name: string; regex: RegExp }> = [
  { name: 'Replicate token', regex: /\br8_[A-Za-z0-9]{30,}/ },
  { name: 'Hugging Face token', regex: /\bhf_[A-Za-z0-9]{30,}/ },
  { name: 'LangSmith key', regex: /\blsv2_(?:pt|sk)_[A-Za-z0-9]{20,}/ },
  { name: 'OpenAI-style key', regex: /\bsk-(?:proj-)?[A-Za-z0-9_-]{32,}/ },
  { name: 'GitHub token', regex: /\b(?:ghp|gho|ghs|ghu)_[A-Za-z0-9]{36,}/ },
  { name: 'AWS access key id', regex: /\bAKIA[0-9A-Z]{16}\b/ },
  { name: 'Private key block', regex: /-----BEGIN [A-Z ]*PRIVATE KEY-----/ },
];

export interface Finding {
  file: string;
  /** What matched: an environment variable name or a token pattern name. The matched value is never recorded. */
  what: string;
}

export function collectSecrets(env: NodeJS.ProcessEnv): Array<{ name: string; value: string }> {
  const names = new Set<string>(SECRET_ENV_NAMES);
  for (const name of Object.keys(env)) {
    if (!name.startsWith('VITE_') && SECRET_NAME_SUFFIX.test(name)) names.add(name);
  }
  const secrets: Array<{ name: string; value: string }> = [];
  for (const name of names) {
    const value = env[name];
    if (value !== undefined && value.length >= MIN_SECRET_LENGTH) secrets.push({ name, value });
  }
  return secrets;
}

/** Forms in which a bundler could embed a value: raw, JSON-escaped, URL-encoded. */
function variants(value: string): string[] {
  return [...new Set([value, JSON.stringify(value).slice(1, -1), encodeURIComponent(value)])];
}

export function scanText(
  text: string,
  file: string,
  secrets: ReadonlyArray<{ name: string; value: string }>,
): Finding[] {
  const findings: Finding[] = [];
  for (const { name, value } of secrets) {
    if (variants(value).some((v) => text.includes(v))) findings.push({ file, what: `value of ${name}` });
  }
  for (const { name, regex } of TOKEN_PATTERNS) {
    if (regex.test(text)) findings.push({ file, what: name });
  }
  return findings;
}

function* walk(dir: string): Generator<string> {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) yield* walk(path);
    else if (entry.isFile()) yield path;
  }
}

export function scanDirectory(dir: string, env: NodeJS.ProcessEnv = process.env): Finding[] {
  const secrets = collectSecrets(env);
  const findings: Finding[] = [];
  for (const file of walk(dir)) {
    // latin1 keeps every byte, so binary assets are scanned without decoding errors.
    findings.push(...scanText(readFileSync(file, 'latin1'), file, secrets));
    // Also scan the UTF-8 view so non-ASCII secret values match.
    findings.push(...scanText(readFileSync(file, 'utf8'), file, secrets.filter((s) => /[^\x00-\x7f]/.test(s.value))));
  }
  return findings;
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
    console.error(`verify-no-secrets: ${dist} does not exist; run the build first.`);
    return 2;
  }
  const findings = scanDirectory(dist);
  if (findings.length > 0) {
    for (const f of findings) console.error(`verify-no-secrets: ${f.what} found in ${f.file}`);
    console.error(`verify-no-secrets: ${findings.length} secret match(es) in ${dist}`);
    return 1;
  }
  console.log(`verify-no-secrets: no secrets found in ${dist}`);
  return 0;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = main();
}
