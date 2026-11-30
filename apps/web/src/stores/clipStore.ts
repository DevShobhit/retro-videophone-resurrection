import { create } from 'zustand';
import type { DemoClipEntry } from '../demo/clips';
/** "off": `?clips=off`, the clips are disabled on purpose and the menu group is not shown. */
export type ClipsStatus = 'loading' | 'ready' | 'unavailable' | 'off';
export interface ClipState {
  status: ClipsStatus;
  /** Allowed clips of the index, in index order. Empty unless `status` is "ready". */
  entries: readonly DemoClipEntry[];
  /** Clip chosen for the remote window, or null for the default. */
  remoteId: string | null;
  /** Clips that are actually playing right now. Null means the window shows the test pattern. */
  playing: { local: DemoClipEntry | null; remote: DemoClipEntry | null };
  /** File > Demo Clip: choose the remote clip. Ignored while no clip is available. */
  select(id: string): void;
  set(patch: Partial<Omit<ClipState, 'select' | 'set' | 'reset'>>): void;
  reset(): void;
}
const initial = {
  status: 'loading' as ClipsStatus,
  entries: [] as readonly DemoClipEntry[],
  remoteId: null as string | null,
  playing: { local: null, remote: null } as ClipState['playing'],
};
/** Demo clip state shared by the menu, the Demo Clip Info window and the demo runtime. */
export const clipStore = create<ClipState>()((set, get) => ({
  ...initial,
  select: (id) => {
    const s = get();
    if (s.status === 'ready' && s.entries.some((e) => e.id === id)) set({ remoteId: id });
  },
  set: (patch) => set(patch),
  reset: () => set({ ...initial }),
}));
export function useClipStore<T>(selector: (s: ClipState) => T): T {
  return clipStore(selector);
}
