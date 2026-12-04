// @vitest-environment node
import { readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';
/** User-visible text must say "Participant ID" (Requirement 9). Design Decision 7. */
const SRC = resolve(__dirname, '../src');
const OLD_TERM = /\bpeer id\b|\byour address\b|(?<!\bip )\baddress(?:es)?\b/i;
/** Every string literal, template chunk and JSX text in the file; comments are never visited. */
export function collectTexts(fileName: string, source: string): string[] {
  const kind = fileName.endsWith('x') ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
  const sf = ts.createSourceFile(fileName, source, ts.ScriptTarget.Latest, true, kind);
  const out: string[] = [];
  const visit = (n: ts.Node): void => {
    if (
      ts.isStringLiteral(n) ||
      ts.isNoSubstitutionTemplateLiteral(n) ||
      ts.isTemplateHead(n) ||
      ts.isTemplateMiddle(n) ||
      ts.isTemplateTail(n) ||
      ts.isJsxText(n)
    ) {
      out.push(n.text);
    }
    ts.forEachChild(n, visit);
  };
  visit(sf);
  return out;
}
export function findOldTerm(fileName: string, source: string): string[] {
  return collectTexts(fileName, source).filter((t) => OLD_TERM.test(t));
}
function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = join(dir, e.name);
    if (e.isDirectory()) return sourceFiles(p);
    return /\.tsx?$/.test(e.name) && !/\.(test|spec)\.tsx?$/.test(e.name) && !e.name.endsWith('.d.ts') ? [p] : [];
  });
}
describe('verify-participant-id-wording', () => {
  it('flags the old wording in string literals, JSX text and attributes', () => {
    const fixture = [
      "export const A = 'Enter a valid peer id';",
      'export const B = <label aria-label="Peer id">Your address: x</label>;',
      'export const C = <p title={`Address ${1}`}>Address book</p>;',
    ].join('\n');
    expect(findOldTerm('fixture.tsx', fixture)).toHaveLength(5);
  });
  it('ignores comments, identifiers and IP-address statements', () => {
    const fixture = [
      '// peer id and address in a comment',
      '/** address -> participantId migration */',
      'const address = 1; const peerId = address;',
      "export const T = 'The IP address is never shown';",
      "export const U = 'Participant ID of the other person:';",
    ].join('\n');
    expect(findOldTerm('fixture.ts', fixture)).toEqual([]);
  });
  it('finds no old term in any non-test source under apps/web/src', () => {
    const hits = sourceFiles(SRC).flatMap((f) =>
      findOldTerm(f, readFileSync(f, 'utf8')).map((t) => `${f.slice(SRC.length + 1)}: ${t}`),
    );
    expect(hits).toEqual([]);
  });
});
