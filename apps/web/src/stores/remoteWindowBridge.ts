import type { StoreApi } from 'zustand/vanilla';
import type { AppState } from '../app/app-store';
import { useLayoutStore } from '../windows/layoutStore';
import { hiddenStore } from './hiddenStore';
import { useSettingsStore } from './settingsStore';

function sync(active: boolean, wasActive: boolean): void {
  const layout = useLayoutStore.getState();
  if (active && !wasActive) {
    layout.openRemoteWindow();
    layout.applyViewMode(useSettingsStore.getState().viewMode);
  } else if (!active && wasActive) {
    hiddenStore.getState().clear();
    layout.closeRemoteWindow();
  }
}

/**
 * Opens the Remote_Window when a call becomes Call_Active and closes it, with the Restored_Window,
 * when the call ends (Requirements 2.2, 2.3, 2.8). The store's CURRENT state is applied once at
 * install time: the Demo runtime is already `Active` before the bridge subscribes, and `subscribe`
 * only reports later changes. A non-Active store at install closes a window that a previous
 * runtime left open. Returns the unsubscribe function.
 */
export function installRemoteWindowBridge(
  store: Pick<StoreApi<AppState>, 'subscribe' | 'getState'>,
): () => void {
  const startActive = store.getState().callState === 'Active';
  sync(startActive, !startActive);
  return store.subscribe((s, prev) => sync(s.callState === 'Active', prev.callState === 'Active'));
}
