import { STRIP1_LEVELS, statusStrips } from '@rvr/core/desktop';
import type { Frame } from '@rvr/core/types';
import { useEffect, useLayoutEffect, useRef, useState, type ReactElement } from 'react';
import { PixelSprite } from '../ui/PixelSprite';
import { spriteFor, type Sprite } from '../ui/sprites';
import { useSettingsStore } from '../stores/settingsStore';
import './video-panel.css';

export const VIDEO_WIDTH = 160;
export const VIDEO_HEIGHT = 120;

export interface VideoStats {
  fps: number;
  kbps: number;
}
export interface VideoPanelProps {
  /** Which way the media flows: the local window sends, the remote window receives. */
  direction: 'sending' | 'receiving';
  /** Live stream (local camera, or the demo test pattern). Drawn onto the canvas every animation frame. */
  stream?: MediaStream | null;
  /** Decoded frame (remote video). Used when there is no stream. */
  frame?: Frame | null;
  /** Measured rate, or null when nothing was measured yet (shown as 0). */
  stats?: VideoStats | null;
  /** Transmission_Control caps. */
  fpsCap?: number | null;
  kbpsCap?: number | null;
  /** No frame for 3 s. */
  noSignal?: boolean;
  /** Signaling is reconnecting (Requirement 23.5). */
  reconnecting?: boolean;
  /** The measured bitrate does not reach the requested one (Requirement 4.3). */
  bandwidthWarning?: boolean;
  /** Restored window only: strip 2 shows "Lag N.Ns" or "fallback" instead of the receive rate. */
  restored?: { lagSec: number | null; fallback: boolean };
  /** Replaces the connection state shown between the asterisks of strip 1 (restored window). */
  stateText?: string;
  /** Accessible name of the image, e.g. "Restored video". Defaults to "Local video" / "Remote video". */
  imageLabel?: string;
  /** Text for screen readers only, such as the rate-limited and unavailable messages. */
  announcement?: string | null;
  /** Icon buttons. A button is drawn only when its handler is given. */
  onPictureAdjust?: () => void;
  onTransmission?: () => void;
}

/** Connection state shown between the asterisks of status strip 1. */
export function videoState(p: Pick<VideoPanelProps, 'noSignal' | 'reconnecting'> & { hasVideo: boolean }): string {
  if (p.reconnecting) return 'RECONNECTING';
  if (p.noSignal) return 'NO SIGNAL';
  return p.hasVideo ? 'LIVE' : 'WAITING';
}

/** Draws a stream or a frame with nearest-neighbour sampling. The CSS size scales it with the window. */
function VideoCanvas({
  stream,
  frame,
  label,
}: {
  stream: MediaStream | null;
  frame: Frame | null;
  label: string;
}): ReactElement {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const canvas = ref.current;
    const ctx = canvas?.getContext('2d');
    if (!canvas || !ctx) return; // no canvas in jsdom
    ctx.imageSmoothingEnabled = false;
    if (stream === null && frame !== null && typeof ImageData !== 'undefined') {
      canvas.width = frame.width;
      canvas.height = frame.height;
      ctx.imageSmoothingEnabled = false;
      ctx.putImageData(new ImageData(new Uint8ClampedArray(frame.pixels), frame.width, frame.height), 0, 0);
    }
  }, [stream, frame]);
  useEffect(() => {
    const canvas = ref.current;
    const ctx = canvas?.getContext('2d');
    if (!canvas || !ctx || stream === null) return;
    const video = document.createElement('video');
    video.muted = true;
    video.playsInline = true;
    video.srcObject = stream;
    void video.play().catch(() => undefined);
    let raf = 0;
    const draw = (): void => {
      if (video.readyState >= 2) {
        if (canvas.width !== VIDEO_WIDTH || canvas.height !== VIDEO_HEIGHT) {
          canvas.width = VIDEO_WIDTH;
          canvas.height = VIDEO_HEIGHT;
        }
        ctx.imageSmoothingEnabled = false;
        ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
      }
      raf = requestAnimationFrame(draw);
    };
    raf = requestAnimationFrame(draw);
    return () => {
      cancelAnimationFrame(raf);
      video.srcObject = null;
    };
  }, [stream]);
  return (
    <canvas
      ref={ref}
      className="rvr-video-canvas"
      width={VIDEO_WIDTH}
      height={VIDEO_HEIGHT}
      role="img"
      aria-label={label}
    />
  );
}

/**
 * Classic video window body: a 160 by 120 image that scales with the window, status strip 1
 * (22 px) and status strip 2 (24 px). The title is drawn by the window chrome from `windowTitle`.
 * Values come from real statistics; a missing value counts as 0 (Requirements 4.1, 29.13 to 29.17).
 */
export function VideoPanel({
  direction,
  stream = null,
  frame = null,
  stats = null,
  fpsCap = null,
  kbpsCap = null,
  noSignal = false,
  reconnecting = false,
  bandwidthWarning = false,
  restored,
  stateText,
  imageLabel,
  announcement = null,
  onPictureAdjust,
  onTransmission,
}: VideoPanelProps): ReactElement {
  const theme = useSettingsStore((s) => s.theme);
  const hasVideo = stream !== null || frame !== null;
  const stripInput = {
    fps: stats?.fps ?? 0,
    kbps: stats?.kbps ?? 0,
    fpsCap,
    kbpsCap,
    state: stateText ?? videoState({ hasVideo, noSignal, reconnecting }),
    direction,
    ...(restored ? { restored } : {}),
  };
  // Strip 1 shows the full text unless it is wider than the strip; then it takes the first shorter form
  // that fits (single spaces, then no space before the units, then without the cap), never clipped.
  const strip1Forms = Array.from({ length: STRIP1_LEVELS }, (_, level) =>
    statusStrips({ ...stripInput, strip1Level: level }).strip1,
  );
  const formsKey = strip1Forms.join('\n');
  const strip1Ref = useRef<HTMLDivElement>(null);
  const measureRef = useRef<HTMLSpanElement>(null);
  const [strip1Level, setStrip1Level] = useState(0);
  useLayoutEffect(() => {
    const strip = strip1Ref.current;
    const measure = measureRef.current;
    if (!strip || !measure) return undefined;
    const update = (): void => {
      const available = strip.clientWidth - 4; // 2 px padding on each side
      if (available <= 0) return setStrip1Level(0);
      const widths = [...measure.children].map((c) => (c as HTMLElement).offsetWidth);
      const fit = widths.findIndex((w) => w <= available);
      setStrip1Level(fit < 0 ? STRIP1_LEVELS - 1 : fit);
    };
    update();
    if (typeof ResizeObserver === 'undefined') return undefined;
    const ro = new ResizeObserver(update);
    ro.observe(strip);
    return () => ro.disconnect();
  }, [formsKey]);
  const strips = statusStrips({ ...stripInput, strip1Level });
  // The rate text is wider than the 160 px strip, so it breaks before the cap. The second line is short
  // and ends before the grow box; textContent stays the one-line text.
  const cut = strips.strip2.indexOf('(');
  const strip2Lines = cut > 0 ? [strips.strip2.slice(0, cut), strips.strip2.slice(cut)] : [strips.strip2];
  const name = direction === 'sending' ? 'Local' : 'Remote';
  return (
    <div className="rvr-video" data-direction={direction}>
      <div className="rvr-video-image">
        <VideoCanvas stream={stream} frame={frame} label={imageLabel ?? `${name} video`} />
        {(noSignal || reconnecting || bandwidthWarning) && (
          <div role="status" aria-label="Video status" className="rvr-video-alert">
            {reconnecting && <p>Reconnecting</p>}
            {noSignal && !reconnecting && <p>No signal</p>}
            {bandwidthWarning && <p>Low bandwidth</p>}
          </div>
        )}
      </div>
      {announcement !== null && (
        <p role="status" aria-label="Restoration status" className="sr-only">
          {announcement}
        </p>
      )}
      <div ref={strip1Ref} className="rvr-video-strip rvr-video-strip1" data-testid="video-strip-1">
        <div className="rvr-video-icons">
          <StripIcon
            label="Picture Adjust"
            sprite={spriteFor('picture', theme)}
            onClick={onPictureAdjust}
            unavailable="Picture Adjust is not available here"
          />
          <span className="rvr-video-icon-gap" />
          <StripIcon
            label="Transmission"
            sprite={spriteFor('transmission', theme)}
            onClick={onTransmission}
            unavailable="Transmission applies to the video you send, not to the video you receive"
          />
          <StripIcon
            label="Settings"
            sprite={spriteFor('settings', theme)}
            onClick={onTransmission}
            unavailable="Transmission settings apply to the video you send, not to the video you receive"
          />
        </div>
        <div className="rvr-video-strip-text">{strips.strip1}</div>
      </div>
      <span ref={measureRef} aria-hidden="true" className="rvr-video-strip-measure">
        {strip1Forms.map((form, level) => (
          <span key={level}>{form}</span>
        ))}
      </span>
      <div className="rvr-video-strip rvr-video-strip2" data-testid="video-strip-2">
        <span className="rvr-video-strip-text">
          {strip2Lines.map((line) => (
            <span key={line} className="rvr-video-strip-line">
              {line}
            </span>
          ))}
        </span>
      </div>
    </div>
  );
}

interface StripIconProps {
  label: string;
  sprite: Sprite;
  onClick: (() => void) | undefined;
  unavailable: string;
}

/** Strip 1 icon button. Without a handler it stays in place, disabled, with a description of why. */
function StripIcon({ label, sprite, onClick, unavailable }: StripIconProps): ReactElement {
  return (
    <button
      type="button"
      className="rvr-video-icon"
      aria-label={label}
      {...(onClick ? { onClick } : { disabled: true, 'aria-description': unavailable })}
    >
      <PixelSprite sprite={sprite} />
    </button>
  );
}
