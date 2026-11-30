import type { Clock } from '@rvr/core/clock';
import type { Frame } from '@rvr/core/types';
import { DEMO_BASE_PATH, type DemoClipEntry } from './clips';
export const CLIP_WIDTH = 320;
export const CLIP_HEIGHT = 240;
export const CLIP_FPS = 20;
export interface ClipSource {
  readonly entry: DemoClipEntry;
  readonly canvas: HTMLCanvasElement;
  /** The hidden element that plays the clip; the demo audio path taps its sound. */
  readonly video: HTMLVideoElement;
  /** `canvas.captureStream()` of the drawn clip. */
  readonly stream: MediaStream;
  /** Resolves when the first frame is drawn; rejects on a load, decode or playback error. */
  readonly ready: Promise<void>;
  /** The current picture as an RGBA frame. Null until the first frame is drawn. */
  pullFrame(): Frame | null;
  stop(): void;
}
export interface ClipSourceOptions {
  clock: Clock;
  fps?: number;
  /** Directory of the clip files. Same origin only. */
  basePath?: string;
}
/**
 * Plays a clip in a hidden, muted, looping video element and draws it to a 320x240 canvas
 * with smoothing off (the same drawing path as the test pattern). The canvas stream is the
 * clip's picture. The element stays muted; the demo audio path (`demoAudio.ts`) taps its sound.
 */
export function createClipSource(entry: DemoClipEntry, opts: ClipSourceOptions): ClipSource {
  const { clock } = opts;
  const fps = opts.fps ?? CLIP_FPS;
  const video = document.createElement('video');
  video.muted = true;
  video.loop = true;
  video.playsInline = true;
  video.preload = 'auto';
  video.hidden = true;
  const canvas = document.createElement('canvas');
  canvas.width = CLIP_WIDTH;
  canvas.height = CLIP_HEIGHT;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (ctx) ctx.imageSmoothingEnabled = false;
  const stream = canvas.captureStream(fps);
  let handle: number | null = null;
  let stopped = false;
  let drawn = 0;
  let seq = 0;
  const draw = (): boolean => {
    if (!ctx || video.readyState < 2) return false;
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(video, 0, 0, CLIP_WIDTH, CLIP_HEIGHT);
    drawn++;
    return true;
  };
  const loop = (): void => {
    if (stopped) return;
    draw();
    handle = clock.schedule(1000 / fps, loop);
  };
  const ready = new Promise<void>((resolve, reject) => {
    const fail = (): void => reject(new Error(`Demo clip ${entry.id} failed to load`));
    video.addEventListener('error', fail, { once: true });
    video.addEventListener(
      'loadeddata',
      () => {
        video.play().then(
          () => {
            if (stopped) return reject(new Error('stopped'));
            // Draw once so the stream carries a picture before it is handed out.
            if (draw()) resolve();
            else fail();
          },
          fail,
        );
      },
      { once: true },
    );
  });
  // A caller that never awaits `ready` must not trigger an unhandled rejection.
  ready.catch(() => undefined);
  video.src = `${opts.basePath ?? DEMO_BASE_PATH}${encodeURIComponent(entry.file)}`;
  video.load();
  loop();
  return {
    entry,
    canvas,
    video,
    stream,
    ready,
    pullFrame() {
      if (!ctx || drawn === 0) return null;
      const img = ctx.getImageData(0, 0, CLIP_WIDTH, CLIP_HEIGHT);
      return {
        seq: seq++,
        width: CLIP_WIDTH,
        height: CLIP_HEIGHT,
        pixels: img.data,
        receivedAt: clock.now(),
      };
    },
    stop() {
      stopped = true;
      if (handle !== null) clock.cancel(handle);
      handle = null;
      video.pause();
      video.removeAttribute('src');
      video.load();
      stream.getTracks().forEach((t) => t.stop());
    },
  };
}
