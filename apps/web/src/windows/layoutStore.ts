import {
  DEFAULT_LAYOUT,
  LAYOUT_STORAGE_KEY,
  WINDOW_IDS,
  loadLayout,
  saveLayout,
  type WindowId,
  type WindowLayout,
  type WindowRect,
} from '@rvr/core/theme';
import { create } from 'zustand';
import { persist, type PersistStorage } from 'zustand/middleware';

/** Keyboard step in CSS pixels for move and resize (Requirement 21.5). */
export const KEY_STEP = 8;
export const MIN_WINDOW_SIZE = { width: 120, height: 80 } as const;

export interface LayoutState {
  layout: WindowLayout;
  /** Window ids from back to front. The last id is on top and active. */
  order: WindowId[];
  setRect: (id: WindowId, rect: Partial<WindowRect>) => void;
  focus: (id: WindowId) => void;
  reset: () => void;
}

function sanitize(r: WindowRect): WindowRect {
  return {
    x: Math.max(0, r.x),
    y: Math.max(0, r.y),
    width: Math.max(MIN_WINDOW_SIZE.width, r.width),
    height: Math.max(MIN_WINDOW_SIZE.height, r.height),
  };
}

/**
 * Applies an arrow key to a rect: moves by KEY_STEP, or with Shift resizes by KEY_STEP.
 * Returns null for other keys.
 */
export function applyArrowKey(rect: WindowRect, key: string, shift: boolean): WindowRect | null {
  const dx = key === 'ArrowLeft' ? -1 : key === 'ArrowRight' ? 1 : 0;
  const dy = key === 'ArrowUp' ? -1 : key === 'ArrowDown' ? 1 : 0;
  if (dx === 0 && dy === 0) return null;
  const next = shift
    ? { ...rect, width: rect.width + dx * KEY_STEP, height: rect.height + dy * KEY_STEP }
    : { ...rect, x: rect.x + dx * KEY_STEP, y: rect.y + dy * KEY_STEP };
  return sanitize(next);
}

/** Persists only the layout, as the plain JSON produced by saveLayout under `rvr.layout`. */
export const layoutStorage: PersistStorage<{ layout: WindowLayout }> = {
  getItem: (name) => {
    let raw: string | null;
    try {
      raw = globalThis.localStorage?.getItem(name) ?? null;
    } catch {
      raw = null;
    }
    return { state: { layout: loadLayout(raw) }, version: 0 };
  },
  setItem: (name, value) => {
    try {
      globalThis.localStorage?.setItem(name, saveLayout(value.state.layout));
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

function cloneDefaults(): WindowLayout {
  return Object.fromEntries(
    WINDOW_IDS.map((id) => [id, { ...DEFAULT_LAYOUT[id] }]),
  ) as WindowLayout;
}

export const useLayoutStore = create<LayoutState>()(
  persist(
    (set) => ({
      layout: cloneDefaults(),
      order: [...WINDOW_IDS],
      setRect: (id, rect) =>
        set((s) => ({ layout: { ...s.layout, [id]: sanitize({ ...s.layout[id], ...rect }) } })),
      focus: (id) =>
        set((s) =>
          s.order[s.order.length - 1] === id
            ? s
            : { order: [...s.order.filter((w) => w !== id), id] },
        ),
      reset: () => set({ layout: cloneDefaults(), order: [...WINDOW_IDS] }),
    }),
    {
      name: LAYOUT_STORAGE_KEY,
      storage: layoutStorage,
      partialize: (s) => ({ layout: s.layout }),
    },
  ),
);
