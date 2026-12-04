import { create } from 'zustand';
import { useLayoutStore } from '../windows/layoutStore';
import { useSettingsStore } from './settingsStore';

/**
 * Participants whose video is hidden. In memory only: no `persist`, so nothing is written to
 * storage and a reload starts with everyone visible (Requirement 3.10).
 */
export interface HiddenState {
  hidden: ReadonlySet<string>;
  isHidden(id: string): boolean;
  hide(id: string): void;
  show(id: string): void;
  toggle(id: string): void;
  clear(): void;
}

export const hiddenStore = create<HiddenState>()((set, get) => ({
  hidden: new Set<string>(),
  isHidden: (id) => get().hidden.has(id),
  hide: (id) => set((s) => (s.hidden.has(id) ? s : { hidden: new Set(s.hidden).add(id) })),
  show: (id) =>
    set((s) => {
      if (!s.hidden.has(id)) return s;
      const next = new Set(s.hidden);
      next.delete(id);
      return { hidden: next };
    }),
  toggle: (id) => (get().hidden.has(id) ? get().show(id) : get().hide(id)),
  clear: () => set((s) => (s.hidden.size === 0 ? s : { hidden: new Set<string>() })),
}));

/** The `remote` and `restored` windows follow the hidden set (Requirements 3.7, 3.11). */
hiddenStore.subscribe((state, prev) => {
  if (state.hidden === prev.hidden) return;
  const layout = useLayoutStore.getState();
  const hiding = [...state.hidden].some((id) => !prev.hidden.has(id));
  if (hiding) {
    layout.close('remote');
    layout.close('restored');
  } else if (state.hidden.size < prev.hidden.size && state.hidden.size === 0) {
    layout.openRemoteWindow();
    layout.applyViewMode(useSettingsStore.getState().viewMode);
  }
});
