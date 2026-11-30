import type { Clock } from '@rvr/core/clock';

export const PATTERN_WIDTH = 160;
export const PATTERN_HEIGHT = 120;
export const PATTERN_FPS = 10;
/** Frame shown by `?pattern=static`: a fixed frame, so screenshots do not depend on timing. */
export const STATIC_PATTERN_INDEX = 25;

/** Frame index as a pure function of clock time: identical on every run. */
export function frameIndexAt(timeMs: number, fps: number = PATTERN_FPS): number {
  return Math.floor((Math.max(0, timeMs) * fps) / 1000);
}

const BARS: ReadonlyArray<readonly [number, number, number]> = [
  [255, 255, 255],
  [255, 255, 0],
  [0, 255, 255],
  [0, 255, 0],
  [255, 0, 255],
  [255, 0, 0],
  [0, 0, 255],
  [0, 0, 0],
];

/** RGBA pixels of the test pattern: colour bars, a grey ramp, and a marker moving with `index`. */
export function patternPixels(index: number): Uint8ClampedArray {
  const px = new Uint8ClampedArray(PATTERN_WIDTH * PATTERN_HEIGHT * 4);
  const markerX = (index * 4) % (PATTERN_WIDTH - 12);
  const markerY = 40 + ((index * 2) % 40);
  for (let y = 0; y < PATTERN_HEIGHT; y++) {
    for (let x = 0; x < PATTERN_WIDTH; x++) {
      let c: readonly [number, number, number];
      if (y < 80) c = BARS[Math.floor((x * BARS.length) / PATTERN_WIDTH)] as readonly [number, number, number];
      else {
        const g = Math.floor((x * 255) / (PATTERN_WIDTH - 1));
        c = [g, g, g];
      }
      if (x >= markerX && x < markerX + 12 && y >= markerY && y < markerY + 12) c = [255, 128, 0];
      const o = (y * PATTERN_WIDTH + x) * 4;
      px[o] = c[0];
      px[o + 1] = c[1];
      px[o + 2] = c[2];
      px[o + 3] = 255;
    }
  }
  return px;
}

/** The fixed fake "restoration" filter: a warm tint, clearly not provider output. */
export function fakeRestoreFilter(px: Uint8ClampedArray): Uint8ClampedArray {
  const out = new Uint8ClampedArray(px.length);
  for (let i = 0; i < px.length; i += 4) {
    out[i] = Math.min(255, (px[i] as number) * 1.1 + 12);
    out[i + 1] = px[i + 1] as number;
    out[i + 2] = (px[i + 2] as number) * 0.85;
    out[i + 3] = 255;
  }
  return out;
}

export interface TestPattern {
  readonly canvas: HTMLCanvasElement;
  readonly stream: MediaStream;
  /** Draws the frame for the current clock time and keeps drawing on the clock. */
  start(): void;
  stop(): void;
  /** Index of the last drawn frame, or -1. */
  readonly lastIndex: number;
}

export interface TestPatternOptions {
  clock: Clock;
  fps?: number;
  canvas?: HTMLCanvasElement;
  /** Draw this frame index on every tick instead of following the clock (`?pattern=static`). */
  fixedIndex?: number;
}

export function createTestPattern(opts: TestPatternOptions): TestPattern {
  const { clock } = opts;
  const fps = opts.fps ?? PATTERN_FPS;
  const canvas = opts.canvas ?? document.createElement('canvas');
  canvas.width = PATTERN_WIDTH;
  canvas.height = PATTERN_HEIGHT;
  const ctx = canvas.getContext('2d');
  if (ctx) ctx.imageSmoothingEnabled = false;
  const stream = canvas.captureStream(fps);
  let handle: number | null = null;
  let last = -1;
  const draw = (): void => {
    last = opts.fixedIndex ?? frameIndexAt(clock.now(), fps);
    if (!ctx) return;
    const img = ctx.createImageData(PATTERN_WIDTH, PATTERN_HEIGHT);
    img.data.set(patternPixels(last));
    ctx.putImageData(img, 0, 0);
  };
  const loop = (): void => {
    draw();
    handle = clock.schedule(1000 / fps, loop);
  };
  return {
    canvas,
    stream,
    start() {
      if (handle === null) loop();
    },
    stop() {
      if (handle !== null) clock.cancel(handle);
      handle = null;
    },
    get lastIndex() {
      return last;
    },
  };
}
