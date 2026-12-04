import type { ThemeId } from '@rvr/core/theme';
import type { MacWindowId } from '@rvr/core/desktop';
import type { ViewMode } from '@rvr/core/types';
import { buildClipMenuItems, NO_CLIPS, type ClipMenuState } from '../demo/clipMenu';

/** Everything `buildMenus` needs. Plain data so the model is testable without a DOM. */
export interface MenuState {
  /** Ids of the windows that are currently open. */
  openWindows: ReadonlySet<MacWindowId> | readonly MacWindowId[];
  theme: ThemeId;
  viewMode: ViewMode;
  /** When false only Authentic_Only is selectable (Requirement 18). */
  restorationEnabled: boolean;
  /** True while a Session exists, which enables Hang Up. */
  hasSession: boolean;
  matchedFrame: boolean;
  /** True while Demo Mode is on (Requirement 30.4). */
  demo: boolean;
  /** Demo clips (Requirement 30.16). Missing means none are available. */
  clips?: ClipMenuState;
  /**
   * Hidden state of the selected (or only) participant, or null when there is none. Missing means
   * none. Drives the Hide_Show_Item (Requirement 3.2).
   */
  selectedParticipantHidden?: boolean | null;
  /** Display name of that participant, used in the item's accessible name. */
  selectedParticipantName?: string | null;
}

export type MenuItemKind = 'action' | 'checkbox' | 'radio' | 'separator' | 'heading';

export interface MenuItem {
  id: string;
  label: string;
  kind: MenuItemKind;
  /** Identifier handed to `onAction`. Empty for separators. */
  action: string;
  enabled: boolean;
  /** Present for checkbox and radio items. */
  checked?: boolean;
  /** Accessible description, set on disabled items to say why. */
  description?: string;
  /** Accessible name when it differs from the visible label. */
  ariaLabel?: string;
}

export interface Menu {
  id: 'file' | 'edit' | 'conference' | 'participants';
  label: string;
  items: MenuItem[];
}

export interface MenuModel {
  menus: Menu[];
  /** Right-edge theme toggle. Activating it flips the theme. */
  themeItem: MenuItem;
  /** "Demo" while Demo Mode is on, otherwise null. Text in the bar, not a menu. */
  demoLabel: string | null;
}

export const ACTION_THEME_TOGGLE = 'theme.toggle';
export const ACTION_CONNECT = 'file.connect';
export const ACTION_DEMO_TOGGLE = 'demo.toggle';
export const DEMO_LABEL = 'Demo';
export const ACTION_HANG_UP = 'session.hangUp';
export const ACTION_USE_VIDEO_FILE = 'edit.useFile';
export const ACTION_USE_CAMERA = 'edit.useCamera';
export const NO_DEMO_DESCRIPTION = 'Not available in Demo Mode';
export const ACTION_HIDE_SHOW = 'part.hideShow';
export const NO_PARTICIPANT_DESCRIPTION = 'Select a participant first';
export const ACTION_MATCHED_FRAME = 'view.matchedFrame';
export const openAction = (id: MacWindowId): string => `window.open:${id}`;
export const toggleAction = (id: MacWindowId): string => `window.toggle:${id}`;
export const viewModeAction = (mode: ViewMode): string => `view.mode:${mode}`;

export const NO_SESSION_DESCRIPTION = 'Available during a call';
export const NO_RESTORATION_DESCRIPTION = 'Restoration is not enabled';

export const VIEW_MODE_ITEMS: ReadonlyArray<{ mode: ViewMode; label: string }> = [
  { mode: 'Authentic_Only', label: 'Authentic Only' },
  { mode: 'Side_By_Side', label: 'Side By Side' },
  { mode: 'Restored_Only', label: 'Restored Only' },
];

export function themeLabel(theme: ThemeId): string {
  return theme === 'halloween' ? 'Theme: Halloween' : 'Theme: Classic';
}

const sep = (id: string): MenuItem => ({
  id,
  label: '',
  kind: 'separator',
  action: '',
  enabled: false,
});

const act = (id: string, label: string, action: string, enabled = true, description?: string) =>
  ({
    id,
    label,
    kind: 'action',
    action,
    enabled,
    ...(description && !enabled ? { description } : {}),
  }) satisfies MenuItem;

export function buildMenus(state: MenuState): MenuModel {
  const open = new Set<MacWindowId>(state.openWindows);
  const check = (
    id: string,
    label: string,
    window: MacWindowId,
    enabled = true,
    description?: string,
  ): MenuItem => ({
    id,
    label,
    kind: 'checkbox',
    action: toggleAction(window),
    enabled,
    checked: open.has(window),
    ...(description && !enabled ? { description } : {}),
  });

  const file: Menu = {
    id: 'file',
    label: 'File',
    items: [
      act('file.connect', 'Connect...', ACTION_CONNECT),
      act('file.phonebook', 'Phone Book...', openAction('phonebook')),
      sep('file.sep'),
      {
        id: 'demo.toggle',
        label: 'Demo Mode',
        kind: 'checkbox',
        action: ACTION_DEMO_TOGGLE,
        enabled: true,
        checked: state.demo,
      },
      ...(state.demo && state.clips?.status !== 'off' ? [sep('file.sep.clips'), ...buildClipMenuItems(state.clips ?? NO_CLIPS)] : []),
      sep('file.sep2'),
      act('file.hangup', 'Hang Up', ACTION_HANG_UP, state.hasSession, NO_SESSION_DESCRIPTION),
    ],
  };
  const edit: Menu = {
    id: 'edit',
    label: 'Edit',
    items: [
      act('edit.picture', 'Picture Adjust...', openAction('picture')),
      act('edit.local', 'Local Window...', openAction('local')),
      sep('edit.sep'),
      act('edit.useFile', 'Use Video File...', ACTION_USE_VIDEO_FILE, !state.demo, NO_DEMO_DESCRIPTION),
      act('edit.useCamera', 'Use Camera and Microphone', ACTION_USE_CAMERA),
    ],
  };
  const conference: Menu = {
    id: 'conference',
    label: 'Conference',
    items: [
      act('conf.transmission', 'Transmission Control...', openAction('transmission')),
      act('conf.whiteboard', 'Whiteboard...', openAction('whiteboard')),
      sep('conf.sep'),
      ...VIEW_MODE_ITEMS.map(({ mode, label }): MenuItem => {
        const enabled =
          mode === 'Authentic_Only' || (state.restorationEnabled && state.hasSession);
        // A missing call is the reason only when restoration itself is available.
        const reason = state.restorationEnabled ? NO_SESSION_DESCRIPTION : NO_RESTORATION_DESCRIPTION;
        return {
          id: `conf.view.${mode}`,
          label,
          kind: 'radio',
          action: viewModeAction(mode),
          enabled,
          checked: state.viewMode === mode,
          ...(enabled ? {} : { description: reason }),
        };
      }),
      sep('conf.sep2'),
      {
        id: 'conf.matched',
        label: 'Matched Frame',
        kind: 'checkbox',
        action: ACTION_MATCHED_FRAME,
        enabled: true,
        checked: state.matchedFrame,
      },
    ],
  };
  const participants: Menu = {
    id: 'participants',
    label: 'Participants',
    items: [
      check('part.video', 'Local Video Window', 'video'),
      check('part.audio', 'Audio', 'audio'),
      check('part.talk', 'Chat Window', 'talk'),
      check('part.list', 'Participant List', 'participants'),
      check('part.restored', 'Restored Window', 'restored', state.hasSession, NO_SESSION_DESCRIPTION),
    ],
  };

  const hidden = state.selectedParticipantHidden ?? null;
  const hideShowEnabled = state.hasSession && hidden !== null;
  const verb = hidden === true ? 'Show' : 'Hide';
  const who = state.selectedParticipantName || 'participant';
  participants.items.push(
    sep('part.sep'),
    {
      id: 'part.hideShow',
      label: `${verb} Video`,
      kind: 'action',
      action: ACTION_HIDE_SHOW,
      enabled: hideShowEnabled,
      ...(hideShowEnabled ? { ariaLabel: `${verb} video of ${who}` } : {}),
      ...(hideShowEnabled
        ? {}
        : { description: state.hasSession ? NO_PARTICIPANT_DESCRIPTION : NO_SESSION_DESCRIPTION }),
    },
  );
  return {
    menus: [file, edit, conference, participants],
    themeItem: act('theme', themeLabel(state.theme), ACTION_THEME_TOGGLE),
    demoLabel: state.demo ? DEMO_LABEL : null,
  };
}
