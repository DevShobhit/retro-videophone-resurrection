import type { ViewMode } from '@rvr/core/types';
import { useSettingsStore } from './settingsStore';
import { useLayoutStore } from '../windows/layoutStore';

/**
 * Applies the window set of the current View_Mode to the layout store, in one update each time
 * the mode changes (Requirements 18.3, 29.23). Authentic_Only closes the restored window,
 * Side_By_Side opens the remote and restored windows, Restored_Only opens the restored window
 * and collapses the remote window. The change runs synchronously, so it is well inside 200 ms.
 * Returns the unsubscribe function.
 */
export function installViewModeBridge(
  apply: (mode: ViewMode) => void = (m) => useLayoutStore.getState().applyViewMode(m),
): () => void {
  const initial = useSettingsStore.getState().viewMode;
  // A saved Authentic_Only keeps whatever windows the saved layout opened.
  if (initial !== 'Authentic_Only') apply(initial);
  return useSettingsStore.subscribe((s, prev) => {
    if (s.viewMode !== prev.viewMode) apply(s.viewMode);
  });
}
