import {
  defaultMacLayout,
  defaultOpenWindows,
  fitLayout,
  type MacLayout,
  type MacWindowId,
  type Rect,
} from '@rvr/core/desktop';
import { useDesktopStore } from '../desktop/desktopStore';

export { defaultMacLayout, defaultOpenWindows };

/** The current Desktop_Area from the desktop store. */
export function currentArea(): Rect {
  return useDesktopStore.getState().area;
}

/** Default grid fitted into the area (moved into view, shrunk only when larger than the area). */
export function defaultLayoutFor(area: Rect = currentArea()): MacLayout {
  return fitLayout(defaultMacLayout(), area);
}

export type { MacWindowId };
