import {
  DESKTOP,
  KEYBOARD_STEP,
  MAC_LAYOUT_STORAGE_KEY,
  MAC_WINDOW_IDS,
  MENU_BAR_HEIGHT,
  defaultMacLayout,
  defaultOpenWindows,
  loadMacLayout,
  saveMacLayout,
  toggleZoom,
  visibleHeight,
  type MacLayout,
  type MacRect,
  type MacWindowId,
} from '@rvr/core/desktop';
import { LAYOUT_STORAGE_KEY } from '@rvr/core/theme';
import { create } from 'zustand';
import { persist, type PersistStorage } from 'zustand/middleware';

/** Keyboard step in desktop pixels for move and resize (Requirement 21.5). */
export const KEY_STEP = KEYBOARD_STEP;
export const MIN_WINDOW_SIZE = { width: 120, height: 80 } as const;
/** Top and bottom outline of the window frame, added to the title bar when collapsed. */
const FRAME_OUTLINE = 2;

/** Windows with fixed content sizes (no grow box, no Shift+arrow resize). */
const FIXED_SIZE: ReadonlySet<MacWindowId> = new Set<MacWindowId>([
  'video',
  'remote',
  'restored',
  'audio',
]);

export function isResizable(id: MacWindowId): boolean {
  return !FIXED_SIZE.has(id);
}

/** Drawn height in desktop pixels: the full height, or the title bar plus frame when collapsed. */
export function outerHeight(r: MacRect): number {
  return r.collapsed ? visibleHeight(r) + FRAME_OUTLINE : r.height;
}

export interface LayoutState {
  layout: MacLayout;
  /** Ids of the open windows. Closed windows are hidden, not unmounted. */
  open: MacWindowId[];
  /** Window ids from back to front. The last open id is on top and active. */
  order: MacWindowId[];
  /** Size before the last zoom of a resizable window. Not persisted. */
  previous: Partial<Record<MacWindowId, MacRect>>;
  setRect: (id: MacWindowId, rect: Partial<Omit<MacRect, 'collapsed'>>) => void;
  /** Arrow key on a title bar: move by 8 desktop px, or resize with Shift. */
  nudge: (id: MacWindowId, key: string, shift: boolean) => void;
  focus: (id: MacWindowId) => void;
  openWindow: (id: MacWindowId) => void;
  close: (id: MacWindowId) => void;
  zoom: (id: MacWindowId) => void;
  setCollapsed: (id: MacWindowId, collapsed: boolean) => void;
  reset: () => void;
}

/** Keeps the window inside the desktop, below the menu bar, and at or above the minimum size. */
export function clampRect(id: MacWindowId, r: MacRect): MacRect {
  const resizable = isResizable(id);
  const width = resizable ? Math.min(DESKTOP.width, Math.max(MIN_WINDOW_SIZE.width, r.width)) : r.width;
  const height = resizable
    ? Math.min(DESKTOP.height - MENU_BAR_HEIGHT, Math.max(MIN_WINDOW_SIZE.height, r.height))
    : r.height;
  const next = { ...r, width, height };
  const maxX = Math.max(0, DESKTOP.width - width);
  const maxY = Math.max(MENU_BAR_HEIGHT, DESKTOP.height - outerHeight(next));
  return {
    ...next,
    x: Math.min(maxX, Math.max(0, next.x)),
    y: Math.min(maxY, Math.max(MENU_BAR_HEIGHT, next.y)),
  };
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

/** Persists layout and open ids as the version 2 JSON under `rvr.layout.v2`; drops the old `rvr.layout` key. */
export const layoutStorage: PersistStorage<Pick<LayoutState, 'layout' | 'open'>> = {
  getItem: (name) => {
    let raw: string | null;
    try {
      globalThis.localStorage?.removeItem(LAYOUT_STORAGE_KEY);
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
    (set) => ({
      layout: defaultMacLayout(),
      open: defaultOpenWindows(),
      order: orderFor(defaultOpenWindows()),
      previous: {},
      setRect: (id, rect) =>
        set((s) => {
          const fixed = !isResizable(id);
          const patch = fixed ? { x: rect.x, y: rect.y } : rect;
          const merged = { ...s.layout[id], ...stripUndefined(patch) };
          return { layout: { ...s.layout, [id]: clampRect(id, merged) } };
        }),
      nudge: (id, key, shift) =>
        set((s) => {
          if (shift && !isResizable(id)) return s;
          const next = applyArrowKey(s.layout[id], key, shift);
          return next ? { layout: { ...s.layout, [id]: clampRect(id, next) } } : s;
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
      zoom: (id) =>
        set((s) => {
          const z = toggleZoom(
            { rect: s.layout[id], previous: s.previous[id] ?? null },
            defaultMacLayout()[id],
            isResizable(id),
          );
          const previous = { ...s.previous };
          if (z.previous) previous[id] = z.previous;
          return { layout: { ...s.layout, [id]: clampRect(id, z.rect) }, previous };
        }),
      setCollapsed: (id, collapsed) =>
        set((s) => ({
          layout: { ...s.layout, [id]: clampRect(id, { ...s.layout[id], collapsed }) },
        })),
      reset: () =>
        set({
          layout: defaultMacLayout(),
          open: defaultOpenWindows(),
          order: orderFor(defaultOpenWindows()),
          previous: {},
        }),
    }),
    {
      name: MAC_LAYOUT_STORAGE_KEY,
      storage: layoutStorage,
      partialize: (s) => ({ layout: s.layout, open: s.open }),
      merge: (persisted, current) => {
        const p = persisted as Pick<LayoutState, 'layout' | 'open'> | undefined;
        if (!p) return current;
        return { ...current, layout: p.layout, open: p.open, order: orderFor(p.open) };
      },
    },
  ),
);

function stripUndefined<T extends object>(o: T): Partial<T> {
  return Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) as Partial<T>;
}
