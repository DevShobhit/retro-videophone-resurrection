/**
 * Demo clips index: parsing, licence filter, selection (Requirements 30.14, 30.15, 30.19).
 * **Validates: Requirements 30.14, 30.15**
 */
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  DEFAULT_LOCAL_CLIP_ID,
  DEFAULT_REMOTE_CLIP_ID,
  isAllowedLicense,
  parseClipsIndex,
  selectClips,
  type DemoClipEntry,
} from './clips';
const entry = (id: string, license: string = 'public-domain'): Record<string, unknown> => ({
  id,
  title: `Title ${id}`,
  file: `${id}.webm`,
  license,
  attribution_text: `Courtesy of ${id}`,
  source_url: `https://example.org/${id}`,
  duration: 20,
});
const index = (...ids: string[]) => parseClipsIndex({ clips: ids.map((i) => entry(i)) });
describe('isAllowedLicense', () => {
  it('allows public-domain and CC0-1.0 only', () => {
    expect(isAllowedLicense('public-domain')).toBe(true);
    expect(isAllowedLicense('CC0-1.0')).toBe(true);
    expect(isAllowedLicense('CC-BY-4.0')).toBe(false);
    expect(isAllowedLicense(undefined)).toBe(false);
  });
});
describe('parseClipsIndex', () => {
  it('keeps valid entries and drops disallowed licences, bad files and duplicates', () => {
    const parsed = parseClipsIndex({
      clips: [
        entry('a'),
        entry('b', 'CC-BY-4.0'),
        { ...entry('c'), file: '../etc/passwd' },
        { ...entry('d'), file: 'https://evil.example/x.webm' },
        { ...entry('e'), duration: 0 },
        entry('a'),
        entry('f', 'CC0-1.0'),
      ],
    });
    expect(parsed.clips.map((c) => c.id)).toEqual(['a', 'f']);
  });
  it('returns an empty list for malformed input', () => {
    for (const bad of [null, undefined, 3, 'x', [], {}, { clips: 'x' }, { clips: [null, 1] }]) {
      expect(parseClipsIndex(bad).clips).toEqual([]);
    }
  });
  it('property: every parsed entry has an allowed licence and a plain file name', () => {
    fc.assert(
      fc.property(fc.jsonValue(), (json) => {
        for (const c of parseClipsIndex({ clips: json }).clips) {
          expect(isAllowedLicense(c.license)).toBe(true);
          expect(c.file).not.toMatch(/[/\\:]/);
        }
      }),
      { numRuns: 100 },
    );
  });
});
describe('selectClips', () => {
  it('uses the defaults when both are present', () => {
    const sel = selectClips(index('x', DEFAULT_LOCAL_CLIP_ID, DEFAULT_REMOTE_CLIP_ID))!;
    expect(sel.remote.id).toBe(DEFAULT_REMOTE_CLIP_ID);
    expect(sel.local.id).toBe(DEFAULT_LOCAL_CLIP_ID);
  });
  it('picks the next clip for local when the remote is the default local clip', () => {
    const idx = index('a', DEFAULT_LOCAL_CLIP_ID, 'b');
    const sel = selectClips(idx, DEFAULT_LOCAL_CLIP_ID)!;
    expect(sel.remote.id).toBe(DEFAULT_LOCAL_CLIP_ID);
    expect(sel.local.id).toBe('b');
    expect(selectClips(index('a', 'b', DEFAULT_LOCAL_CLIP_ID), DEFAULT_LOCAL_CLIP_ID)!.local.id).toBe('a');
  });
  it('falls back to the first entry, shares a single clip, and is null when empty', () => {
    expect(selectClips(index('a', 'b'))!.remote.id).toBe('a');
    const one = selectClips(index('a'))!;
    expect(one.remote.id).toBe('a');
    expect(one.local.id).toBe('a');
    expect(selectClips({ clips: [] })).toBeNull();
  });
  it('property: remote is a member; local differs from remote whenever two clips exist', () => {
    const ids = fc.uniqueArray(
      fc.constantFrom('a', 'b', 'c', DEFAULT_LOCAL_CLIP_ID, DEFAULT_REMOTE_CLIP_ID),
      { minLength: 1, maxLength: 5 },
    );
    fc.assert(
      fc.property(ids, fc.constantFrom('a', 'b', 'zzz', undefined), (list, want) => {
        const idx = index(...list);
        const sel = selectClips(idx, want)!;
        const members = idx.clips.map((c: DemoClipEntry) => c.id);
        expect(members).toContain(sel.remote.id);
        expect(members).toContain(sel.local.id);
        if (list.length > 1) expect(sel.local.id).not.toBe(sel.remote.id);
        if (want !== undefined && members.includes(want)) expect(sel.remote.id).toBe(want);
      }),
      { numRuns: 100 },
    );
  });
});
