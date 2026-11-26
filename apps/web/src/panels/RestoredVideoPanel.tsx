import type { Frame } from '@rvr/core/types';
import { useEffect, useRef, useState, type ReactElement } from 'react';
import { VideoPanel } from './VideoPanel';

export interface RestoredVideoPanelProps {
  /** The restored pane's frame (the authentic frame while the view falls back), or null. */
  frame?: Frame | null;
  /** Shown instead of the frame while the view falls back, in Demo Mode (the test pattern). */
  stream?: MediaStream | null;
  /** Restoration_Lag of the shown frame in seconds, null before the first result. */
  lagSec?: number | null;
  /** The view shows the authentic signal because restoration is late or unavailable. */
  fallback?: boolean;
  rateLimited?: boolean;
  unavailable?: boolean;
  /** Transmission_Control caps, shown as in the other video windows. */
  fpsCap?: number | null;
  kbpsCap?: number | null;
  /** Clock for the frame-rate measurement. */
  now?: () => number;
}

/** Window over which the restored frame rate is measured. */
const FPS_WINDOW_MS = 5000;

/** Strip 1 state text, in order of importance. */
export function restoredState(p: {
  hasFrame: boolean;
  fallback: boolean;
  rateLimited: boolean;
  unavailable: boolean;
}): string {
  if (p.rateLimited) return 'RATE LIMITED';
  if (p.unavailable) return 'UNAVAILABLE';
  if (p.fallback) return 'FALLBACK';
  return p.hasFrame ? 'RESTORED' : 'WAITING';
}

/** Restored frames per second: distinct frames seen in the last 5 s, or 0 when none. */
function useFrameRate(frame: Frame | null, now: () => number): number {
  const seen = useRef<number[]>([]);
  const last = useRef<Frame | null>(null);
  const [fps, setFps] = useState(0);
  useEffect(() => {
    if (frame === null || frame === last.current) return;
    last.current = frame;
    const t = now();
    seen.current = [...seen.current.filter((x) => t - x < FPS_WINDOW_MS), t];
    const span = Math.max(1000, t - (seen.current[0] ?? t));
    setFps(seen.current.length > 1 ? ((seen.current.length - 1) * 1000) / span : 0);
  }, [frame, now]);
  return frame === null ? 0 : fps;
}

/**
 * Restored video window: the same chrome as the other video windows, with strip 1 showing the
 * restoration state (RESTORED, FALLBACK, RATE LIMITED, UNAVAILABLE) and strip 2 "Lag N.Ns" or
 * "fallback". The image scales with the window with nearest-neighbour sampling.
 */
export function RestoredVideoPanel({
  frame = null,
  stream = null,
  lagSec = null,
  fallback = false,
  rateLimited = false,
  unavailable = false,
  fpsCap = null,
  kbpsCap = null,
  now = Date.now,
}: RestoredVideoPanelProps): ReactElement {
  const fps = useFrameRate(frame, now);
  const hasFrame = frame !== null || stream !== null;
  const announcement = rateLimited
    ? 'Restoration rate limited. Showing the live signal.'
    : unavailable
      ? 'Restoration unavailable. Showing the live signal.'
      : fallback
        ? 'Restoration is late. Showing the live signal.'
        : null;
  return (
    <VideoPanel
      direction="receiving"
      stream={stream}
      frame={frame}
      stats={{ fps, kbps: 0 }}
      fpsCap={fpsCap}
      kbpsCap={kbpsCap}
      restored={{ lagSec, fallback }}
      stateText={restoredState({ hasFrame, fallback, rateLimited, unavailable })}
      imageLabel="Restored video"
      announcement={announcement}
    />
  );
}
