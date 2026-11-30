import type { MenuItem } from '../menus/menuModel';
import { CLIPS_UNAVAILABLE_DESCRIPTION, selectClips, type DemoClipEntry } from './clips';
/** Menu model for File > Demo Clip and the "Demo Clip Info..." item (Requirements 30.16, 30.19). */
export interface ClipMenuState {
  status: 'loading' | 'ready' | 'unavailable' | 'off';
  entries: readonly DemoClipEntry[];
  /** Remote clip chosen from the menu, or null for the default. */
  remoteId: string | null;
}
export const ACTION_CLIP_PREFIX = 'demo.clip:';
export const ACTION_CLIP_INFO = 'window.open:clipinfo';
export const clipAction = (id: string): string => `${ACTION_CLIP_PREFIX}${id}`;
/** Id of the clip a `demo.clip:<id>` action selects, or null for any other action. */
export function clipIdOfAction(action: string): string | null {
  return action.startsWith(ACTION_CLIP_PREFIX) ? action.slice(ACTION_CLIP_PREFIX.length) : null;
}
export const NO_CLIPS: ClipMenuState = { status: 'unavailable', entries: [], remoteId: null };
/**
 * Items of the Demo Clip group, shown while Demo Mode is on. With clips: a heading, one radio
 * item per clip titled by `title` (the remote clip is checked) and "Demo Clip Info...". Without
 * clips the items are disabled and say why.
 */
export function buildClipMenuItems(state: ClipMenuState): MenuItem[] {
  const heading: MenuItem = {
    id: 'demo.clip.heading',
    label: 'Demo Clip',
    kind: 'heading',
    action: '',
    enabled: false,
  };
  if (state.status !== 'ready' || state.entries.length === 0) {
    const description = state.status === 'loading' ? 'Loading clips' : CLIPS_UNAVAILABLE_DESCRIPTION;
    return [
      heading,
      {
        id: 'demo.clip.none',
        label: 'No clips',
        kind: 'radio',
        action: clipAction(''),
        enabled: false,
        checked: false,
        description,
      },
      {
        id: 'demo.clip.info',
        label: 'Demo Clip Info...',
        kind: 'action',
        action: ACTION_CLIP_INFO,
        enabled: false,
        description,
      },
    ];
  }
  const selected = selectClips({ clips: [...state.entries] }, state.remoteId ?? undefined)?.remote.id;
  return [
    heading,
    ...state.entries.map(
      (e): MenuItem => ({
        id: `demo.clip.${e.id}`,
        label: e.title,
        kind: 'radio',
        action: clipAction(e.id),
        enabled: true,
        checked: e.id === selected,
        description: e.attribution_text,
      }),
    ),
    {
      id: 'demo.clip.info',
      label: 'Demo Clip Info...',
      kind: 'action',
      action: ACTION_CLIP_INFO,
      enabled: true,
    },
  ];
}
