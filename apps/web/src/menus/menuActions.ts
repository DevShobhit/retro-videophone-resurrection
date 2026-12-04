import type { MacWindowId } from '@rvr/core/desktop';
import type { ViewMode } from '@rvr/core/types';
import { clipIdOfAction } from '../demo/clipMenu';
import { clipStore } from '../stores/clipStore';
import { dialogStore } from '../stores/dialogStore';
import { demoStore } from '../stores/demoStore';
import { hiddenStore } from '../stores/hiddenStore';
import { participantSelectionStore } from '../stores/participantSelectionStore';
import { useSettingsStore } from '../stores/settingsStore';
import { useLayoutStore } from '../windows/layoutStore';
import {
  ACTION_CONNECT,
  ACTION_DEMO_TOGGLE,
  ACTION_HANG_UP,
  ACTION_HIDE_SHOW,
  ACTION_MATCHED_FRAME,
  ACTION_THEME_TOGGLE,
  ACTION_USE_CAMERA,
  ACTION_USE_VIDEO_FILE,
  VIEW_MODE_ITEMS,
  openAction,
  toggleAction,
  viewModeAction,
} from './menuModel';
/** What a handler needs from the running app. Everything else is a global store. */
export interface MenuContext {
  /** Ends the current Session, if any. */
  hangUp(): void;
  /** True while a Session exists. Omitted means unknown, which does not block view modes. */
  hasSession?: () => boolean;
  /** Id of the only participant, used when none is selected. Omitted means no fallback. */
  onlyParticipantId?: () => string | null;
  /** Opens the file picker and uses the chosen video file as the Local_Source (Edit menu). */
  useVideoFile?: () => void;
  /** Switches the Local_Source back to the camera and microphone (Edit menu). */
  useCamera?: () => void;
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
/** Windows toggled from the Participants menu . */
const TOGGLEABLE: readonly MacWindowId[] = ['video', 'audio', 'talk', 'participants', 'restored'];
const open = (id: MacWindowId): MenuHandler => () => {
  const layout = useLayoutStore.getState();
  layout.openWindow(id);
  layout.focus(id);
};
const toggle = (id: MacWindowId): MenuHandler => () => useLayoutStore.getState().toggleWindow(id);
const setView = (mode: ViewMode): MenuHandler => (ctx) => {
  // Side_By_Side and Restored_Only need a call (Requirement 2.6); Authentic_Only is always allowed.
  if (mode !== 'Authentic_Only' && ctx.hasSession?.() === false) return;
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
  [ACTION_USE_VIDEO_FILE]: (ctx) => ctx.useVideoFile?.(),
  [ACTION_USE_CAMERA]: (ctx) => ctx.useCamera?.(),
  [ACTION_HIDE_SHOW]: (ctx) => {
    if (ctx.hasSession?.() === false) return;
    const id = participantSelectionStore.getState().selected ?? ctx.onlyParticipantId?.() ?? null;
    if (id !== null) hiddenStore.getState().toggle(id);
  },
  [ACTION_MATCHED_FRAME]: () => {
    const s = useSettingsStore.getState();
    s.setMatchedFrame(!s.matchedFrame);
  },
  ...Object.fromEntries(OPENABLE.map((id) => [openAction(id), open(id)])),
  ...Object.fromEntries(TOGGLEABLE.map((id) => [toggleAction(id), toggle(id)])),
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
