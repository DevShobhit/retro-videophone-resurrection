import {
  CaptureUpdateAction,
  Excalidraw,
  reconcileElements,
} from '@excalidraw/excalidraw';
import type { ExcalidrawImperativeAPI } from '@excalidraw/excalidraw/types';
import '@excalidraw/excalidraw/index.css';
import { THEMES, THEME_COLORS, type ThemeId } from '@rvr/core/theme';
import { useCallback, useEffect, useRef, type ReactElement } from 'react';
import { useSettingsStore } from '../stores/settingsStore';
import type { WbElement, WhiteboardSync } from './sync';
import './whiteboard.css';

export interface ExcalidrawBoardProps {
  sync: WhiteboardSync;
  /** Called after `sync.attachScene`, so the panel can send the full scene if the channel is already open. */
  onAttached?: () => void;
}

/** Halloween defaults for new elements and the canvas (Requirement 20.6). */
export const INITIAL_DATA = {
  appState: {
    theme: 'dark' as const,
    viewBackgroundColor: THEME_COLORS.background,
    currentItemStrokeColor: THEME_COLORS.orange,
  },
};

/** Excalidraw theme and canvas defaults per app theme: light under Classic, dark under Halloween. */
export function initialDataFor(theme: ThemeId): { appState: typeof INITIAL_DATA.appState | LightAppState } {
  if (theme === 'halloween') return INITIAL_DATA;
  return {
    appState: {
      theme: 'light',
      viewBackgroundColor: '#ffffff',
      currentItemStrokeColor: THEMES.classic.text,
    },
  };
}
interface LightAppState {
  theme: 'light';
  viewBackgroundColor: string;
  currentItemStrokeColor: string;
}

/** Hides image insertion and Excalidraw's reset canvas, which does not bump element versions. */
export const UI_OPTIONS = {
  tools: { image: false },
  canvasActions: { clearCanvas: false },
};

/** Lazy-loaded entry. Everything that imports `@excalidraw/excalidraw` lives behind this module. */
export default function ExcalidrawBoard({ sync, onAttached }: ExcalidrawBoardProps): ReactElement {
  const themeId = useSettingsStore((st) => st.theme);
  const initial = useRef(initialDataFor(themeId));
  const apiRef = useRef<ExcalidrawImperativeAPI | null>(null);
  useEffect(() => {
    const { viewBackgroundColor } = initialDataFor(themeId).appState;
    apiRef.current?.updateScene({ appState: { viewBackgroundColor } as never });
  }, [themeId]);
  const onApi = useCallback(
    (api: ExcalidrawImperativeAPI) => {
      apiRef.current = api;
      sync.attachScene({
        reconcile: (local, remote, appState) =>
          reconcileElements(local as never, remote as never, appState as never) as never,
        readScene: () => ({
          // Deleted elements are kept so clears and remote deletions keep merging.
          elements: api.getSceneElementsIncludingDeleted() as unknown as readonly WbElement[],
          appState: api.getAppState(),
        }),
        applyScene: (elements) =>
          api.updateScene({
            elements: elements as never,
            captureUpdate: CaptureUpdateAction.NEVER,
          }),
      });
      onAttached?.();
    },
    [sync, onAttached],
  );

  return (
    <div className="rvr-whiteboard">
      <div className="rvr-wb-bar">
        <button type="button" className="rvr-button rvr-wb-clear" onClick={() => sync.clear()}>
          <span className="rvr-button-label">Clear</span>
        </button>
      </div>
      <div className="rvr-wb-canvas">
        <Excalidraw
          theme={themeId === 'halloween' ? 'dark' : 'light'}
          initialData={initial.current}
          UIOptions={UI_OPTIONS}
          excalidrawAPI={onApi}
          onChange={(elements) => sync.onLocalChange(elements as unknown as readonly WbElement[])}
        />
      </div>
    </div>
  );
}
