import { readViteEnv } from '@rvr/core/ice';
import { toast } from 'sonner';
import { createBrowserPlatform } from './browser-platform';
import { createAppRuntime, type AppRuntime } from './compose';
import { systemClock } from './system-clock';
import type { AppMediaDevices, AppPeerConnection } from './types';
import type { WebSocketLike } from '../session/signaling-client';

export const PARTICIPANT_ID_KEY = 'rvr.participantId';

/** Stable participant id for this browser, matching the signaling id pattern. */
export function loadParticipantId(storage: Pick<Storage, 'getItem' | 'setItem'> | null): string {
  try {
    const saved = storage?.getItem(PARTICIPANT_ID_KEY) ?? null;
    if (saved !== null && /^[A-Za-z0-9._:-]{1,64}$/.test(saved)) return saved;
  } catch {
    // Storage unavailable: use a per-load id.
  }
  const id = `rvr-${crypto.randomUUID().slice(0, 8)}`;
  try {
    storage?.setItem(PARTICIPANT_ID_KEY, id);
  } catch {
    // ignore
  }
  return id;
}

/** Builds the runtime from `import.meta.env` and the real browser APIs. */
export function createBrowserRuntime(rawEnv: Readonly<Record<string, unknown>>): AppRuntime {
  const env = readViteEnv(rawEnv);
  const clock = systemClock;
  return createAppRuntime({
    env,
    selfId: loadParticipantId(globalThis.localStorage ?? null),
    clock,
    createSocket: (url) => new WebSocket(url) as unknown as WebSocketLike,
    createPeerConnection: (config) =>
      new RTCPeerConnection({ iceServers: config.iceServers }) as unknown as AppPeerConnection,
    mediaDevices: navigator.mediaDevices as unknown as AppMediaDevices,
    fetchFn: (url, init) => fetch(url, init),
    platform: createBrowserPlatform(env, clock),
    ui: {
      showMessage: (text) => void toast(text),
      notify: (text) => void toast.warning(text),
    },
    newSessionId: () => crypto.randomUUID(),
  });
}
