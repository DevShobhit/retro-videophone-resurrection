import { create } from 'zustand';

/** True when the query string asks for Demo Mode (`?demo=1`). */
export function demoFromSearch(search: string): boolean {
  return new URLSearchParams(search).get('demo') === '1';
}

export interface DemoState {
  enabled: boolean;
  toggle(): void;
  setEnabled(on: boolean): void;
}

/**
 * Demo Mode flag. Read once from the URL, never persisted. Observers (the runtime owner) use
 * `demoStore.subscribe` to hang up the real Session and swap runtimes when it flips.
 */
export const demoStore = create<DemoState>()((set) => ({
  enabled: typeof location === 'undefined' ? false : demoFromSearch(location.search),
  toggle: () => set((s) => ({ enabled: !s.enabled })),
  setEnabled: (on) => set({ enabled: on }),
}));

export function useDemoStore<T>(selector: (s: DemoState) => T): T {
  return demoStore(selector);
}
