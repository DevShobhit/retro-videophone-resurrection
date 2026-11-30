import { describe, expect, it, vi } from 'vitest';
import { fetchRuntimeTurn, type FetchLike, type IceResponseLike, type IceTokenSource } from './ice-client';

const TURN = { iceServers: [{ urls: ['turn:t.example:3478'], username: 'u', credential: 'c' }] };
const ok = (): IceResponseLike => ({ ok: true, status: 200, json: () => Promise.resolve(TURN) });
const fail = (status: number, retryAfter?: string): IceResponseLike => ({
  ok: false,
  status,
  headers: { get: (n) => (n.toLowerCase() === 'retry-after' ? (retryAfter ?? null) : null) },
  json: () => Promise.resolve({}),
});
function source(tokens: string[], fresh: string | null = null): IceTokenSource {
  return { current: () => tokens[0] ?? null, next: () => Promise.resolve(fresh) };
}
const auth = (fn: ReturnType<typeof vi.fn>, i: number): string | undefined =>
  (fn.mock.calls[i]?.[1] as { headers?: Record<string, string> } | undefined)?.headers?.Authorization;

describe('fetchRuntimeTurn', () => {
  it('sends the Bearer token', async () => {
    const f = vi.fn<FetchLike>(() => Promise.resolve(ok()));
    const turn = await fetchRuntimeTurn('http://s', 'p1', f, { tokenSource: source(['tok1']) });
    expect(turn?.urls).toEqual(['turn:t.example:3478']);
    expect(auth(f, 0)).toBe('Bearer tok1');
    expect(f.mock.calls[0]?.[0]).toContain('participantId=p1');
  });

  it('retries once with a fresh token on 401', async () => {
    const f = vi.fn<FetchLike>().mockResolvedValueOnce(fail(401)).mockResolvedValueOnce(ok());
    const turn = await fetchRuntimeTurn('http://s', 'p1', f, { tokenSource: source(['old'], 'new') });
    expect(turn).not.toBeNull();
    expect(f).toHaveBeenCalledTimes(2);
    expect(auth(f, 1)).toBe('Bearer new');
  });

  it('falls back after a second 401 and when no fresh token arrives', async () => {
    const f = vi.fn<FetchLike>(() => Promise.resolve(fail(401)));
    expect(await fetchRuntimeTurn('http://s', 'p1', f, { tokenSource: source(['a'], 'b') })).toBeNull();
    expect(f).toHaveBeenCalledTimes(2);
    const g = vi.fn<FetchLike>(() => Promise.resolve(fail(401)));
    expect(await fetchRuntimeTurn('http://s', 'p1', g, { tokenSource: source(['a'], null) })).toBeNull();
    expect(g).toHaveBeenCalledTimes(1);
  });

  it('honours Retry-After once on 429, then retries', async () => {
    const sleep = vi.fn(() => Promise.resolve());
    const f = vi.fn<FetchLike>().mockResolvedValueOnce(fail(429, '2')).mockResolvedValueOnce(ok());
    expect(await fetchRuntimeTurn('http://s', 'p1', f, { sleep, tokenSource: source(['t']) })).not.toBeNull();
    expect(sleep).toHaveBeenCalledWith(2000);
    expect(f).toHaveBeenCalledTimes(2);
  });

  it('falls back on 429 without a bounded Retry-After or after a second 429', async () => {
    const sleep = vi.fn(() => Promise.resolve());
    const long = vi.fn<FetchLike>(() => Promise.resolve(fail(429, '60')));
    expect(await fetchRuntimeTurn('http://s', 'p1', long, { sleep })).toBeNull();
    expect(long).toHaveBeenCalledTimes(1);
    expect(sleep).not.toHaveBeenCalled();
    const twice = vi.fn<FetchLike>(() => Promise.resolve(fail(429, '1')));
    expect(await fetchRuntimeTurn('http://s', 'p1', twice, { sleep })).toBeNull();
    expect(twice).toHaveBeenCalledTimes(2);
  });

  it('returns null on other errors and thrown fetches, omitting the header without a token', async () => {
    const f = vi.fn<FetchLike>(() => Promise.resolve(fail(500)));
    expect(await fetchRuntimeTurn('http://s', 'p1', f)).toBeNull();
    expect(auth(f, 0)).toBeUndefined();
    expect(await fetchRuntimeTurn('http://s', 'p1', () => Promise.reject(new Error('x')))).toBeNull();
  });
});
