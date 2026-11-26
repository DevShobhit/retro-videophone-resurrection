import { lazy, Suspense, useCallback, useEffect, type ReactElement } from 'react';
import '../panels/secondary-panels.css';
import type { WhiteboardSync } from './sync';

/** Vite emits this as its own chunk; nothing outside it may import `@excalidraw/excalidraw`. */
const ExcalidrawBoard = lazy(() => import('./ExcalidrawBoard'));

/** The part of RTCDataChannel the panel uses. */
export interface WhiteboardChannel {
  readonly readyState: string;
  addEventListener(type: 'message', listener: (ev: { data: unknown }) => void): void;
  addEventListener(type: 'open', listener: () => void): void;
  removeEventListener(type: 'message', listener: (ev: { data: unknown }) => void): void;
  removeEventListener(type: 'open', listener: () => void): void;
}

export interface WhiteboardPanelProps {
  sync: WhiteboardSync;
  /** Whiteboard data channel, or null before the call connects. */
  channel: WhiteboardChannel | null;
}

function parse(data: unknown): unknown {
  if (typeof data !== 'string') return data;
  try {
    return JSON.parse(data);
  } catch {
    return null; // fails schema validation in sync and is ignored
  }
}

/**
 * Mounted when the Whiteboard window first opens. Channel listeners attach immediately, so remote
 * batches that arrive while the chunk loads are held by `sync` and applied on `attachScene` (20.9).
 */
export function WhiteboardPanel({ sync, channel }: WhiteboardPanelProps): ReactElement {
  useEffect(() => {
    if (!channel) return;
    const onMessage = (ev: { data: unknown }) => sync.onRemoteMessage(parse(ev.data));
    const onOpen = () => sync.onChannelOpen();
    channel.addEventListener('message', onMessage);
    channel.addEventListener('open', onOpen);
    return () => {
      channel.removeEventListener('message', onMessage);
      channel.removeEventListener('open', onOpen);
    };
  }, [sync, channel]);

  // A channel that opened before the scene attached has nothing sent yet (20.5).
  const onAttached = useCallback(() => {
    if (channel?.readyState === 'open') sync.onChannelOpen();
  }, [sync, channel]);

  return (
    <Suspense
      fallback={
        <div role="status" aria-live="polite" className="rvr-panel">
          Loading whiteboard…
        </div>
      }
    >
      <ExcalidrawBoard sync={sync} onAttached={onAttached} />
    </Suspense>
  );
}
