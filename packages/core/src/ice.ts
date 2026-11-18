export interface IceServerConfig {
  urls: string[];
  username?: string;
  credential?: string;
}

export interface IceEnv {
  /** VITE_STUN_URLS: one or more STUN URLs separated by commas. */
  stunUrls?: string;
}

export interface ViteEnv extends IceEnv {
  /** VITE_SIGNALING_URL */
  signalingUrl?: string;
  /** VITE_PROXY_URL */
  proxyUrl?: string;
}

export const DEFAULT_GOOGLE_STUN = 'stun:stun.l.google.com:19302';

function splitUrls(value: string | undefined): string[] {
  return (value ?? '')
    .split(',')
    .map((u) => u.trim())
    .filter((u) => u.length > 0);
}

/**
 * STUN entry first (VITE_STUN_URLS or the Google default), then the TURN entry
 * returned by `GET /ice`, if any. Returns fresh objects on every call.
 */
export function buildIceServers(
  env: IceEnv,
  runtimeTurn: IceServerConfig | null,
): IceServerConfig[] {
  const stun = splitUrls(env.stunUrls);
  const servers: IceServerConfig[] = [{ urls: stun.length > 0 ? stun : [DEFAULT_GOOGLE_STUN] }];
  if (runtimeTurn !== null) servers.push({ ...runtimeTurn, urls: [...runtimeTurn.urls] });
  return servers;
}

function nonEmpty(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() !== '' ? value.trim() : undefined;
}

/**
 * Reads only the three public build-time variables from a Vite-style env
 * record (for example `import.meta.env`). Every other key is ignored.
 */
export function readViteEnv(raw: Readonly<Record<string, unknown>>): ViteEnv {
  const env: ViteEnv = {};
  const signalingUrl = nonEmpty(raw['VITE_SIGNALING_URL']);
  const proxyUrl = nonEmpty(raw['VITE_PROXY_URL']);
  const stunUrls = nonEmpty(raw['VITE_STUN_URLS']);
  if (signalingUrl !== undefined) env.signalingUrl = signalingUrl;
  if (proxyUrl !== undefined) env.proxyUrl = proxyUrl;
  if (stunUrls !== undefined) env.stunUrls = stunUrls;
  return env;
}
