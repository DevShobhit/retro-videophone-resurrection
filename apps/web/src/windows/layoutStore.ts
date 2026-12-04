import {
  KEYBOARD_STEP,
  LEGACY_LAYOUT_KEYS,
  MAC_LAYOUT_STORAGE_KEY,
  MAC_WINDOW_IDS,
  defaultMacLayout,
  defaultOpenWindows,
  fitLayout,
  fitMacRect,
  loadMacLayout,
  windowsForViewMode,
  outerHeight,
  saveMacLayout,
  toggleZoom,
  type MacLayout,
  type MacRect,
  type MacWindowId,
  type Rect,
} from '@rvr/core/desktop';
import type { ViewMode } from '@rvr/core/types';
import { create } from 'zustand';
import { persist, type PersistStorage } from 'zustand/middleware';
import { useDesktopStore } from '../desktop/desktopStore';
import { hiddenStore } from '../stores/hiddenStore';
import { useSettingsStore } from '../stores/settingsStore';
import { currentArea } from './defaultLayout';

export { outerHeight };

/** Keyboard step in CSS pixels for move and resize (Requirement 21.5). */
export const KEY_STEP = KEYBOARD_STEP;
/** Smallest outer size of any window. */
export const MIN_WINDOW_SIZE = { width: 96, height: 64 } as const;

export interface LayoutState {
  /** Rectangles as drawn: `stored` fitted into the current Desktop_Area. */
  layout: MacLayout;
  /** Rectangles the user chose (or the defaults). Only these are persisted. */
  stored: MacLayout;
  /** Desktop_Area the layout is fitted to. */
  area: Rect;
  /** Ids of the open windows. Closed windows are hidden, not unmounted. */
  open: MacWindowId[];
  /** Window ids from back to front. The last open id is on top and active. */
  order: MacWindowId[];
  /** Size before the last zoom of a resizable window. Not persisted. */
  previous: Partial<Record<MacWindowId, MacRect>>;
  /** True between openRemoteWindow and closeRemoteWindow. View modes never open call windows otherwise (Requirement 2.3). Not persisted. */
  callWindowsOpen: boolean;
  setRect: (id: MacWindowId, rect: Partial<Omit<MacRect, 'collapsed'>>) => void;
  /** Arrow key on a title bar: move by 8 px, or resize with Shift. */
  nudge: (id: MacWindowId, key: string, shift: boolean) => void;
  focus: (id: MacWindowId) => void;
  openWindow: (id: MacWindowId) => void;
  close: (id: MacWindowId) => void;
  /** Opens the Remote_Window at its stored rect, fitted into the Desktop_Area (Requirements 2.2, 2.4, 2.5). */
  openRemoteWindow: () => void;
  /** Closes the Remote_Window and the Restored_Window and resets View_Mode (Requirements 2.3, 2.8). */
  closeRemoteWindow: () => void;
  zoom: (id: MacWindowId) => void;
  setCollapsed: (id: MacWindowId, collapsed: boolean) => void;
  /** Opens and closes windows for a View_Mode in one transaction (Requirement 18.3, 29.23). */
  applyViewMode: (mode: ViewMode) => void;
  /** Toggles a window between open and closed. */
  toggleWindow: (id: MacWindowId) => void;
  /** Fits the stored layout into a new Desktop_Area (viewport resize or browser zoom). */
  applyArea: (area: Rect) => void;
  reset: () => void;
}

/** Keeps the window inside the Desktop_Area, at or above the minimum size and at most the area size. */
export function clampRect(_id: MacWindowId, r: MacRect, area: Rect = currentArea()): MacRect {
  const sized = {
    ...r,
    width: Math.max(MIN_WINDOW_SIZE.width, r.width),
    height: Math.max(MIN_WINDOW_SIZE.height, r.height),
  };
  return fitMacRect(sized, area);
}

/**
 * Applies an arrow key to a rect: moves by KEY_STEP, or with Shift resizes by KEY_STEP.
 * Returns null for other keys. Clamping is left to the store.
 */
export function applyArrowKey(rect: MacRect, key: string, shift: boolean): MacRect | null {
  const dx = key === 'ArrowLeft' ? -1 : key === 'ArrowRight' ? 1 : 0;
  const dy = key === 'ArrowUp' ? -1 : key === 'ArrowDown' ? 1 : 0;
  if (dx === 0 && dy === 0) return null;
  return shift
    ? { ...rect, width: rect.width + dx * KEY_STEP, height: rect.height + dy * KEY_STEP }
    : { ...rect, x: rect.x + dx * KEY_STEP, y: rect.y + dy * KEY_STEP };
}

/** Persists layout and open ids as the version 3 JSON under `rvr.layout.v3`; drops the older layout keys. */
export const layoutStorage: PersistStorage<Pick<LayoutState, 'layout' | 'open'>> = {
  getItem: (name) => {
    let raw: string | null;
    try {
      for (const k of LEGACY_LAYOUT_KEYS) globalThis.localStorage?.removeItem(k);
      raw = globalThis.localStorage?.getItem(name) ?? null;
    } catch {
      raw = null;
    }
    return { state: loadMacLayout(raw), version: 0 };
  },
  setItem: (name, value) => {
    try {
      globalThis.localStorage?.setItem(name, saveMacLayout(value.state));
    } catch {
      // Storage full or unavailable: keep working in memory.
    }
  },
  removeItem: (name) => {
    try {
      globalThis.localStorage?.removeItem(name);
    } catch {
      // ignore
    }
  },
};

/** Closed windows at the back, open windows in front in their saved order. */
function orderFor(open: readonly MacWindowId[]): MacWindowId[] {
  return [...MAC_WINDOW_IDS.filter((id) => !open.includes(id)), ...open];
}

export const useLayoutStore = create<LayoutState>()(
  persist(
    (set, get) => {
      const startArea = currentArea();
      const place = (id: MacWindowId, r: MacRect): Partial<LayoutState> => {
        const s = get();
        const next = clampRect(id, r, s.area);
        return {
          layout: { ...s.layout, [id]: next },
          stored: { ...s.stored, [id]: next },
        };
      };
      return {
        layout: fitLayout(defaultMacLayout(), startArea),
        stored: defaultMacLayout(),
        area: startArea,
        open: defaultOpenWindows(),
        order: orderFor(defaultOpenWindows()),
        previous: {},
        callWindowsOpen: false,
        setRect: (id, rect) =>
          set((s) => place(id, { ...s.layout[id], ...stripUndefined(rect) })),
        nudge: (id, key, shift) =>
          set((s) => {
            const next = applyArrowKey(s.layout[id], key, shift);
            return next ? place(id, next) : s;
          }),
        focus: (id) =>
          set((s) =>
            s.order[s.order.length - 1] === id
              ? s
              : { order: [...s.order.filter((w) => w !== id), id] },
          ),
        openWindow: (id) =>
          set((s) => ({
            open: s.open.includes(id) ? s.open : [...s.open, id],
            order: [...s.order.filter((w) => w !== id), id],
          })),
        close: (id) => set((s) => ({ open: s.open.filter((w) => w !== id) })),
        openRemoteWindow: () => {
          set({ callWindowsOpen: true });
          get().openWindow('remote');
        },
        closeRemoteWindow: () => {
          set((s) => ({
            callWindowsOpen: false,
            open: s.open.filter((w) => w !== 'remote' && w !== 'restored'),
          }));
          useSettingsStore.getState().setViewMode('Authentic_Only');
        },
        zoom: (id) =>
          set((s) => {
            const z = toggleZoom(
              { rect: s.layout[id], previous: s.previous[id] ?? null },
              fitMacRect(defaultMacLayout()[id], s.area),
              true,
            );
            const previous = { ...s.previous };
            if (z.previous) previous[id] = z.previous;
            return { ...place(id, z.rect), previous };
          }),
        setCollapsed: (id, collapsed) => set((s) => place(id, { ...s.layout[id], collapsed })),
        applyViewMode: (mode) =>
          set((s) => {
            const next = windowsForViewMode(mode, new Set(s.open));
            const hidden = hiddenStore.getState().hidden.size > 0;
            const open = [...next.open].filter(
              (id) => !((hidden || !s.callWindowsOpen) && (id === 'remote' || id === 'restored')),
            );
            const remote = place('remote', {
              ...s.layout.remote,
              collapsed: next.collapsed.has('remote'),
            });
            const opened = open.filter((id) => !s.open.includes(id));
            return {
              ...remote,
              open,
              order: [...s.order.filter((w) => !opened.includes(w)), ...opened],
            };
          }),
        toggleWindow: (id) =>
          set((s) =>
            s.open.includes(id)
              ? { open: s.open.filter((w) => w !== id) }
              : { open: [...s.open, id], order: [...s.order.filter((w) => w !== id), id] },
          ),
        applyArea: (area) =>
          set((s) => ({ area, layout: fitLayout(s.stored, area) })),
        reset: () =>
          set((s) => ({
            stored: defaultMacLayout(),
            layout: fitLayout(defaultMacLayout(), s.area),
            open: defaultOpenWindows(),
            order: orderFor(defaultOpenWindows()),
            previous: {},
            callWindowsOpen: false,
          })),
      };
    },
    {
      name: MAC_LAYOUT_STORAGE_KEY,
      storage: layoutStorage,
      partialize: (s) => ({ layout: s.stored, open: s.open }),
      merge: (persisted, current) => {
        const p = persisted as Pick<LayoutState, 'layout' | 'open'> | undefined;
        if (!p) return current;
        // Both windows are call-scoped: never open before a call exists (Requirements 2.1, 2.12).
        const open = p.open.filter((id) => id !== 'remote' && id !== 'restored');
        return {
          ...current,
          stored: p.layout,
          layout: fitLayout(p.layout, current.area),
          open,
          order: orderFor(open),
        };
      },
    },
  ),
);

// Fit the layout into the viewport whenever the Desktop_Area changes (resize, browser zoom).
useDesktopStore.subscribe((s, prev) => {
  if (s.area !== prev.area) useLayoutStore.getState().applyArea(s.area);
});

function stripUndefined<T extends object>(o: T): Partial<T> {
  return Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) as Partial<T>;
}
