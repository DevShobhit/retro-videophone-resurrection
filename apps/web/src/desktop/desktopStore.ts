import { MENU_BAR_HEIGHT, MIN_VIEWPORT, desktopArea, type Rect, type Viewport } from '@rvr/core/desktop';
import { create } from 'zustand';

export { MENU_BAR_HEIGHT, MIN_VIEWPORT };

export interface DesktopState {
  viewport: Viewport;
  /** Desktop_Area: the part of the viewport below the menu bar, in Desktop coordinates. */
  area: Rect;
  setViewport: (v: Viewport) => void;
}

function readViewport(): Viewport {
  if (typeof window === 'undefined') return { ...MIN_VIEWPORT };
  return { width: window.innerWidth, height: window.innerHeight };
}

function make(v: Viewport): Pick<DesktopState, 'viewport' | 'area'> {
  const area = desktopArea(v);
  return { viewport: { width: area.width, height: area.height + MENU_BAR_HEIGHT }, area };
}

export const useDesktopStore = create<DesktopState>()((set, get) => ({
  ...make(readViewport()),
  setViewport: (v) => {
    const next = make(v);
    const cur = get().viewport;
    if (cur.width === next.viewport.width && cur.height === next.viewport.height) return;
    set(next);
  },
}));
