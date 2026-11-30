import type { IceServerConfig } from '@rvr/core/ice';
import { z } from 'zod';

const IceResponseSchema = z.object({
  iceServers: z.array(
    z.object({
      urls: z.array(z.string()),
      username: z.string().nullish(),
      credential: z.string().nullish(),
    }),
  ),
});

export interface IceResponseLike {
  ok: boolean;
  status?: number;
  headers?: { get(name: string): string | null };
  json(): Promise<unknown>;
}
export type FetchLike = (
  url: string,
  init?: { headers?: Record<string, string> },
) => Promise<IceResponseLike>;
/** Where the Session_Token comes from. Kept separate from signaling so compose decides the wiring. */
export interface IceTokenSource {
  /** Token currently stored for this participant, or null. */
  current(): string | null;
  /** Resolves with a token different from `stale` (or the first one), or null after `timeoutMs`. */
  next(stale: string | null, timeoutMs: number): Promise<string | null>;
}
export interface FetchRuntimeTurnOptions {
  tokenSource?: IceTokenSource;
  /** Injectable for tests. */
  sleep?: (ms: number) => Promise<void>;
  /** Longest Retry-After honoured, in ms. Longer values skip the retry. */
  maxRetryAfterMs?: number;
  /** How long a 401 waits for a fresh token, in ms. */
  tokenWaitMs?: number;
}
const DEFAULT_MAX_RETRY_AFTER_MS = 10_000;
const DEFAULT_TOKEN_WAIT_MS = 3_000;
function retryAfterMs(res: IceResponseLike): number | null {
  const raw = res.headers?.get('Retry-After');
  if (raw == null || !/^\d+$/.test(raw.trim())) return null;
  return Number(raw.trim()) * 1000;
}
/**
 * Reads TURN credentials from `GET /ice?participantId=...` with `Authorization: Bearer <token>`.
 * A 401 waits for a fresh token and retries once; a 429 honours a bounded `Retry-After` and
 * retries once. Any other failure, or a failed retry, returns null (STUN-only fallback).
 * The token is never logged.
 */
export async function fetchRuntimeTurn(
  baseUrl: string,
  participantId: string,
  fetchFn: FetchLike,
  options: FetchRuntimeTurnOptions = {},
): Promise<IceServerConfig | null> {
  const sleep = options.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const maxRetryAfter = options.maxRetryAfterMs ?? DEFAULT_MAX_RETRY_AFTER_MS;
  const tokenWait = options.tokenWaitMs ?? DEFAULT_TOKEN_WAIT_MS;
  try {
    const url = new URL('/ice', baseUrl);
    url.searchParams.set('participantId', participantId);
    const call = (token: string | null) =>
      fetchFn(url.toString(), token === null ? {} : { headers: { Authorization: `Bearer ${token}` } });
    let sent = options.tokenSource?.current() ?? null;
    let res = await call(sent);
    if (res.status === 401 && options.tokenSource !== undefined) {
      const fresh = await options.tokenSource.next(sent, tokenWait);
      if (fresh === null) return null;
      sent = fresh;
      res = await call(sent);
    } else if (res.status === 429) {
      const wait = retryAfterMs(res);
      if (wait === null || wait > maxRetryAfter) return null;
      await sleep(wait);
      res = await call(options.tokenSource?.current() ?? sent);
    }
    if (!res.ok) return null;
    const parsed = IceResponseSchema.safeParse(await res.json());
    if (!parsed.success) return null;
    const turn = parsed.data.iceServers.find((s) => s.urls.some((u) => /^turns?:/i.test(u)));
    if (turn === undefined) return null;
    return {
      urls: turn.urls,
      ...(turn.username != null ? { username: turn.username } : {}),
      ...(turn.credential != null ? { credential: turn.credential } : {}),
    };
  } catch {
    return null;
  }
}
