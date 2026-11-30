import type { Clock } from '@rvr/core/clock';
import type { StoreApi } from 'zustand';
import type { ClipState } from '../stores/clipStore';
import { selectClips, type DemoClipEntry } from './clips';
import { createClipSource, type ClipSource } from './clipSource';
export interface ClipStreams {
  /** Clip streams that are ready. Null means that window shows the test pattern. */
  local: MediaStream | null;
  remote: MediaStream | null;
}
export interface ClipController {
  readonly streams: ClipStreams;
  /** Calls back whenever a stream becomes ready, changes, or falls back to null. */
  subscribe(cb: (s: ClipStreams) => void): () => void;
  /** Frame of the remote clip for the later degrade path (task 23.3). */
  pullRemoteFrame(): ReturnType<ClipSource['pullFrame']>;
  /** Element of the remote clip once it is ready, else null. Its audio feeds the demo audio path. */
  remoteVideo(): HTMLVideoElement | null;
  dispose(): void;
}
export interface ClipControllerOptions {
  entries: readonly DemoClipEntry[];
  store: StoreApi<ClipState>;
  clock: Clock;
  create?: typeof createClipSource;
}
type Slot = 'local' | 'remote';
/**
 * Starts the local and the remote clip, switches them when the Demo Clip menu changes the remote
 * clip, and falls back to the test pattern (stream null) when a clip fails to load. A failure also
 * marks the clips unavailable, which disables the Demo Clip menu items (Requirement 30.19).
 */
export function createClipController(opts: ClipControllerOptions): ClipController {
  const { store, clock } = opts;
  const create = opts.create ?? createClipSource;
  const sources: Record<Slot, ClipSource | null> = { local: null, remote: null };
  const streams: ClipStreams = { local: null, remote: null };
  const listeners = new Set<(s: ClipStreams) => void>();
  let generation = 0;
  let disposed = false;
  const notify = (): void => {
    const snapshot = { ...streams };
    listeners.forEach((cb) => cb(snapshot));
  };
  const setPlaying = (slot: Slot, entry: DemoClipEntry | null): void => {
    store.getState().set({ playing: { ...store.getState().playing, [slot]: entry } });
  };
  const start = (remoteId: string | null): void => {
    const gen = ++generation;
    const choice = selectClips({ clips: [...opts.entries] }, remoteId ?? undefined);
    if (choice === null) return;
    for (const slot of ['local', 'remote'] as const) {
      const entry = choice[slot];
      const previous = sources[slot];
      const next = create(entry, { clock });
      sources[slot] = next;
      next.ready.then(
        () => {
          if (disposed || gen !== generation) return next.stop();
          streams[slot] = next.stream;
          setPlaying(slot, entry);
          if (previous !== null && previous !== next) previous.stop();
          notify();
        },
        () => {
          next.stop();
          if (disposed || gen !== generation) return;
          if (sources[slot] === next) sources[slot] = null;
          if (previous !== null) previous.stop();
          streams[slot] = null;
          setPlaying(slot, null);
          store.getState().set({ status: 'unavailable' });
          notify();
        },
      );
    }
  };
  const unsubscribe = store.subscribe((state, prev) => {
    if (state.status === 'ready' && state.remoteId !== prev.remoteId) start(state.remoteId);
  });
  start(store.getState().remoteId);
  return {
    streams,
    subscribe(cb) {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
    pullRemoteFrame: () => sources.remote?.pullFrame() ?? null,
    remoteVideo: () => (streams.remote === null ? null : (sources.remote?.video ?? null)),
    dispose() {
      disposed = true;
      unsubscribe();
      listeners.clear();
      for (const slot of ['local', 'remote'] as const) {
        sources[slot]?.stop();
        sources[slot] = null;
        streams[slot] = null;
      }
    },
  };
}
