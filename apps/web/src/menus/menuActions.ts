import type { MacWindowId } from '@rvr/core/desktop';
import type { ViewMode } from '@rvr/core/types';
import { clipIdOfAction } from '../demo/clipMenu';
import { clipStore } from '../stores/clipStore';
import { dialogStore } from '../stores/dialogStore';
import { demoStore } from '../stores/demoStore';
import { useSettingsStore } from '../stores/settingsStore';
import { useLayoutStore } from '../windows/layoutStore';
import {
  ACTION_CONNECT,
  ACTION_DEMO_TOGGLE,
  ACTION_HANG_UP,
  ACTION_MATCHED_FRAME,
  ACTION_THEME_TOGGLE,
  VIEW_MODE_ITEMS,
  openAction,
  toggleAction,
  viewModeAction,
} from './menuModel';
/** What a handler needs from the running app. Everything else is a global store. */
export interface MenuContext {
  /** Ends the current Session, if any. */
  hangUp(): void;
}
export type MenuHandler = (ctx: MenuContext) => void;
/** Windows opened from File, Edit and Conference. */
const OPENABLE: readonly MacWindowId[] = [
  'phonebook',
  'picture',
  'local',
  'transmission',
  'whiteboard',
  'clipinfo',
];
/** Windows toggled from the Participants menu (the video pair has its own handler). */
const TOGGLEABLE: readonly MacWindowId[] = ['audio', 'talk', 'participants', 'restored'];
const open = (id: MacWindowId): MenuHandler => () => {
  const layout = useLayoutStore.getState();
  layout.openWindow(id);
  layout.focus(id);
};
const toggle = (id: MacWindowId): MenuHandler => () => useLayoutStore.getState().toggleWindow(id);
const setView = (mode: ViewMode): MenuHandler => () => {
  useSettingsStore.getState().setViewMode(mode);
  // Only apply the window set when the settings store accepted the mode.
  if (useSettingsStore.getState().viewMode === mode) useLayoutStore.getState().applyViewMode(mode);
};
/**
 * Every action id that `buildMenus` can produce, each with exactly one handler. The keys are the
 * `action` fields of the menu items; a unit test asserts the two sets are equal.
 */
export const menuActions: Readonly<Record<string, MenuHandler>> = {
  [ACTION_CONNECT]: () => dialogStore.getState().openConnect(),
  [ACTION_DEMO_TOGGLE]: () => demoStore.getState().toggle(),
  [ACTION_HANG_UP]: (ctx) => ctx.hangUp(),
  [ACTION_THEME_TOGGLE]: () => {
    const s = useSettingsStore.getState();
    s.setTheme(s.theme === 'classic' ? 'halloween' : 'classic');
  },
  [ACTION_MATCHED_FRAME]: () => {
    const s = useSettingsStore.getState();
    s.setMatchedFrame(!s.matchedFrame);
  },
  ...Object.fromEntries(OPENABLE.map((id) => [openAction(id), open(id)])),
  ...Object.fromEntries(TOGGLEABLE.map((id) => [toggleAction(id), toggle(id)])),
  [toggleAction('video-windows')]: () => {
    const layout = useLayoutStore.getState();
    const both = layout.open.includes('video') && layout.open.includes('remote');
    for (const id of ['video', 'remote'] as const) {
      if (both) layout.close(id);
      else layout.openWindow(id);
    }
  },
  ...Object.fromEntries(VIEW_MODE_ITEMS.map(({ mode }) => [viewModeAction(mode), setView(mode)])),
};
/** Runs the handler for a menu action id. Unknown ids are ignored. */
export function dispatchMenuAction(actionId: string, ctx: MenuContext): void {
  // File > Demo Clip items carry the clip id in the action, so they have no fixed entry above.
  const clipId = clipIdOfAction(actionId);
  if (clipId !== null) {
    clipStore.getState().select(clipId);
    return;
  }
  menuActions[actionId]?.(ctx);
}
