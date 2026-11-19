import type { Frame, Millis, ViewMode } from './types';

/** Silence after the last frame at which the no-signal indicator shows. */
export const NO_SIGNAL_MS: Millis = 3000;

export interface PaneSpec {
  label: string;
  frame: Frame;
  lagSec?: number;
}

/** The restored pane as displayed. `pane.seq` is the source frame it came from. */
export interface RestoredView {
  label: string;
  pane: Frame;
  lagSec: number;
}

const ALL_MODES: readonly ViewMode[] = ['Authentic_Only', 'Restored_Only', 'Side_By_Side'];

export function allowedViewModes(restorationEnabled: boolean): ViewMode[] {
  return restorationEnabled ? [...ALL_MODES] : ['Authentic_Only'];
}

function restoredPane(restored: RestoredView): PaneSpec {
  return { label: restored.label, frame: restored.pane, lagSec: restored.lagSec };
}

/**
 * Builds the panes to show. With `matchOn`, the Side_By_Side authentic pane
 * holds `matched` when its `seq` equals the displayed restored frame's `seq`;
 * otherwise it falls back to the live frame.
 */
export function compose(
  mode: ViewMode,
  live: Frame,
  restored: RestoredView,
  matched: Frame | null,
  matchOn: boolean,
): PaneSpec[] {
  switch (mode) {
    case 'Authentic_Only':
      return [{ label: 'Authentic (live)', frame: live }];
    case 'Restored_Only':
      return [restoredPane(restored)];
    case 'Side_By_Side': {
      const useMatched = matchOn && matched !== null && matched.seq === restored.pane.seq;
      const left: PaneSpec = useMatched
        ? { label: 'Authentic (matched frame)', frame: matched }
        : { label: 'Authentic (live)', frame: live };
      return [left, restoredPane(restored)];
    }
  }
}

/** True once at least 3 s have passed since the last frame arrived. */
export function isNoSignal(lastFrameTime: Millis, now: Millis): boolean {
  return now - lastFrameTime >= NO_SIGNAL_MS;
}
