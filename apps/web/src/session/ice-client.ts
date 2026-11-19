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

export type FetchLike = (url: string) => Promise<{ ok: boolean; json(): Promise<unknown> }>;

/**
 * Reads TURN credentials from `GET /ice?participantId=...`. Returns the first TURN entry for
 * `SessionManagerDeps.runtimeTurn`, or null when the server has none or the call fails.
 */
export async function fetchRuntimeTurn(
  baseUrl: string,
  participantId: string,
  fetchFn: FetchLike,
): Promise<IceServerConfig | null> {
  try {
    const url = new URL('/ice', baseUrl);
    url.searchParams.set('participantId', participantId);
    const res = await fetchFn(url.toString());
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
