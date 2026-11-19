import {
  CaptureUpdateAction,
  Excalidraw,
  reconcileElements,
} from '@excalidraw/excalidraw';
import type { ExcalidrawImperativeAPI } from '@excalidraw/excalidraw/types';
import '@excalidraw/excalidraw/index.css';
import { THEME_COLORS } from '@rvr/core/theme';
import { useCallback, type ReactElement } from 'react';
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

/** Hides image insertion and Excalidraw's reset canvas, which does not bump element versions. */
export const UI_OPTIONS = {
  tools: { image: false },
  canvasActions: { clearCanvas: false },
};

/** Lazy-loaded entry. Everything that imports `@excalidraw/excalidraw` lives behind this module. */
export default function ExcalidrawBoard({ sync, onAttached }: ExcalidrawBoardProps): ReactElement {
  const onApi = useCallback(
    (api: ExcalidrawImperativeAPI) => {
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
      <Excalidraw
        theme="dark"
        initialData={INITIAL_DATA}
        UIOptions={UI_OPTIONS}
        excalidrawAPI={onApi}
        onChange={(elements) => sync.onLocalChange(elements as unknown as readonly WbElement[])}
        renderTopRightUI={() => (
          <button type="button" className="rvr-wb-clear" onClick={() => sync.clear()}>
            Clear
          </button>
        )}
      />
    </div>
  );
}
