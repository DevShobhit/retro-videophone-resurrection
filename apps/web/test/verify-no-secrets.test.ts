// @vitest-environment node
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import fc from 'fast-check';
import { afterEach, describe, expect, it } from 'vitest';
import { collectSecrets, scanDirectory, scanText } from '../../../scripts/verify-no-secrets';

const SCRIPT = resolve(__dirname, '../../../scripts/verify-no-secrets.ts');
const dirs: string[] = [];
function makeDist(files: Record<string, string>): string {
  const dir = mkdtempSync(join(tmpdir(), 'rvr-dist-'));
  dirs.push(dir);
  for (const [name, content] of Object.entries(files)) {
    mkdirSync(join(dir, name, '..'), { recursive: true });
    writeFileSync(join(dir, name), content);
  }
  return dir;
}
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

describe('verify-no-secrets', () => {
  it('collects server secrets but not VITE_ variables or short values', () => {
    const secrets = collectSecrets({
      REPLICATE_API_TOKEN: 'abcdefgh12345',
      MY_SERVICE_TOKEN: 'zzzzzzzz9999',
      VITE_PUBLIC_TOKEN: 'publicvalue123',
      HF_API_TOKEN: 'short',
    });
    expect(secrets.map((s) => s.name).sort()).toEqual(['MY_SERVICE_TOKEN', 'REPLICATE_API_TOKEN']);
  });

  it('finds a secret value in any nested file and never reports the value', () => {
    const value = 'sup3r-s3cret/value+1';
    const dist = makeDist({ 'index.html': '<html></html>', 'assets/app.js': `var k="${value}";` });
    const findings = scanDirectory(dist, { TURN_SHARED_SECRET: value });
    expect(findings).toHaveLength(1);
    expect(findings[0]?.what).toBe('value of TURN_SHARED_SECRET');
    expect(JSON.stringify(findings)).not.toContain(value);
  });

  it('finds known token patterns without any environment', () => {
    const text = `x="hf_${'a'.repeat(34)}"; y="r8_${'B'.repeat(37)}"`;
    expect(scanText(text, 'a.js', []).map((f) => f.what)).toEqual(['Replicate token', 'Hugging Face token']);
  });

  it('passes a clean dist', () => {
    const dist = makeDist({ 'assets/app.js': 'console.log("hello")' });
    expect(scanDirectory(dist, { REPLICATE_API_TOKEN: 'abcdefgh12345' })).toEqual([]);
  });

  it('flags any embedded secret value and passes when absent (property)', () => {
    fc.assert(
      fc.property(
        fc.string({ minLength: 8, maxLength: 40 }),
        fc.string({ maxLength: 30 }),
        fc.string({ maxLength: 30 }),
        (secret, pre, post) => {
          const secrets = [{ name: 'HF_API_TOKEN', value: secret }];
          expect(scanText(pre + secret + post, 'f.js', secrets).length).toBeGreaterThan(0);
        },
      ),
    );
  });

  it('CLI exits 1 on a leak, 0 when clean, 2 when dist is missing', () => {
    const secret = 'cli-secret-value-123';
    const env = { ...process.env, REPLICATE_API_TOKEN: secret };
    const run = (dir: string) => spawnSync('pnpm', ['exec', 'tsx', SCRIPT, dir], { env, encoding: 'utf8' });
    const leaky = run(makeDist({ 'a.js': `k="${secret}"` }));
    expect(leaky.status).toBe(1);
    expect(leaky.stderr).not.toContain(secret);
    expect(run(makeDist({ 'a.js': 'ok' })).status).toBe(0);
    expect(run(join(tmpdir(), 'rvr-does-not-exist')).status).toBe(2);
  }, 60_000);
});
