import type { Clock } from '@rvr/core/clock';
import { encodeFrame } from '@rvr/core/frame';
import type { ColorMode, CompressionProfile, Frame } from '@rvr/core/types';

/** The transmission settings the authentic path obeys. */
export interface DegradeSettings {
  colorMode: ColorMode;
  profile: CompressionProfile;
  /** Frame rate cap in frames per second. */
  fps: number;
}

export interface DegradePipeline {
  /** Degraded pictures drawn on a canvas, as the remote window's stream. */
  readonly stream: MediaStream;
  /** The newest degraded frame, or null before the first one. */
  latest(): Frame | null;
  /** True when `frame` was produced by this pipeline (the restoration client uses it to pick the filter). */
  owns(frame: Frame): boolean;
  /** Frames per second measured over the last `FPS_WINDOW_MS`. */
  fps(): number;
  /** Calls back once per second with the measured rate. */
  subscribe(cb: (fps: number) => void): () => void;
  stop(): void;
}

export interface DegradeOptions {
  /** Source of the raw clip frames (the clip controller). Null while no clip is ready. */
  pull: () => Frame | null;
  settings: () => DegradeSettings;
  clock: Clock;
  /** Poll period in ms. A frame is taken when the cap interval has elapsed. */
  tickMs?: number;
}

export const FPS_WINDOW_MS = 2000;
const REPORT_MS = 1000;
const DEFAULT_TICK_MS = 1000 / 60;

/**
 * Pure rate cap: true when a frame is due at `now`, given the previous emit time. The tolerance of
 * half a poll period keeps the achieved rate close to the cap despite the polling grid.
 */
export function capDue(now: number, lastAt: number | null, fps: number, tickMs: number): boolean {
  if (lastAt === null) return true;
  return now - lastAt >= 1000 / Math.max(1, fps) - tickMs / 2;
}

/** Frames per second over the window ending at `now`; `times` are emit times, oldest first. */
export function measureFps(times: readonly number[], now: number): number {
  const recent = times.filter((t) => now - t < FPS_WINDOW_MS);
  return recent.length === 0 ? 0 : (recent.length * 1000) / FPS_WINDOW_MS;
}

/**
 * The authentic path of a demo clip: every due frame goes through `encodeFrame` (scaling to the
 * profile size, 16 gray levels or 24-bit colour) and the frame rate cap of the transmission settings
 * before it reaches the remote canvas. It runs on its own timer and never waits for restoration,
 * which only reads `latest()` (Requirements 13, 14, 30.17).
 */
export function createDegradePipeline(opts: DegradeOptions): DegradePipeline {
  const { clock } = opts;
  const tickMs = opts.tickMs ?? DEFAULT_TICK_MS;
  const canvas = document.createElement('canvas');
  canvas.width = 160;
  canvas.height = 120;
  const ctx = canvas.getContext('2d');
  if (ctx) ctx.imageSmoothingEnabled = false;
  const stream = canvas.captureStream(30);
  const produced = new WeakSet<Frame>();
  const listeners = new Set<(fps: number) => void>();
  let newest: Frame | null = null;
  let lastAt: number | null = null;
  let times: number[] = [];
  let seq = 0;
  let stopped = false;
  let tickHandle: number | null = null;
  let reportHandle: number | null = null;

  const tick = (): void => {
    if (stopped) return;
    tickHandle = clock.schedule(tickMs, tick);
    const now = clock.now();
    const s = opts.settings();
    if (!capDue(now, lastAt, s.fps, tickMs)) return;
    const raw = opts.pull();
    if (raw === null) return;
    const degraded = { ...encodeFrame(raw, s.colorMode, s.profile), seq: seq++, receivedAt: now };
    produced.add(degraded);
    newest = degraded;
    lastAt = now;
    times.push(now);
    if (times.length > 120) times = times.slice(-120);
    if (ctx) {
      if (canvas.width !== degraded.width || canvas.height !== degraded.height) {
        canvas.width = degraded.width;
        canvas.height = degraded.height;
        ctx.imageSmoothingEnabled = false;
      }
      ctx.putImageData(new ImageData(new Uint8ClampedArray(degraded.pixels), degraded.width, degraded.height), 0, 0);
    }
  };
  const report = (): void => {
    if (stopped) return;
    reportHandle = clock.schedule(REPORT_MS, report);
    const f = measureFps(times, clock.now());
    listeners.forEach((cb) => cb(f));
  };
  tick();
  reportHandle = clock.schedule(REPORT_MS, report);
  return {
    stream,
    latest: () => newest,
    owns: (frame) => produced.has(frame),
    fps: () => measureFps(times, clock.now()),
    subscribe(cb) {
      listeners.add(cb);
      return () => void listeners.delete(cb);
    },
    stop() {
      stopped = true;
      if (tickHandle !== null) clock.cancel(tickHandle);
      if (reportHandle !== null) clock.cancel(reportHandle);
      listeners.clear();
      stream.getTracks().forEach((t) => t.stop());
    },
  };
}
