import { FakeClock } from '@rvr/core/clock';
import type { Frame } from '@rvr/core/types';
import fc from 'fast-check';
import { beforeAll, describe, expect, it } from 'vitest';
import { capDue, createDegradePipeline, measureFps } from './clipDegrade';

describe('capDue and measureFps', () => {
  it('limits the achieved rate to the cap on any poll grid', () => {
    fc.assert(
      fc.property(fc.integer({ min: 1, max: 30 }), fc.integer({ min: 5, max: 16 }), (fps, tick) => {
        let last: number | null = null;
        let n = 0;
        for (let t = 0; t <= 10_000; t += tick) {
          if (capDue(t, last, fps, tick)) {
            last = t;
            n++;
          }
        }
        expect(n / 10).toBeLessThanOrEqual(fps * 1.35 + 0.5);
      }),
      { numRuns: 100 },
    );
  });
  it('measures frames per second over the window', () => {
    expect(measureFps([], 5000)).toBe(0);
    expect(measureFps([4100, 4300, 4900, 100], 5000)).toBe(1.5);
  });
});

describe('createDegradePipeline', () => {
  // jsdom has no captureStream; the pipeline only needs an object with getTracks.
  beforeAll(() => {
    Object.defineProperty(HTMLCanvasElement.prototype, 'captureStream', {
      configurable: true,
      value: () => ({ getTracks: () => [] }),
    });
  });
  const raw = (): Frame => {
    const pixels = new Uint8ClampedArray(320 * 240 * 4);
    for (let i = 0; i < pixels.length; i += 4) {
      pixels[i] = (i / 4) % 256;
      pixels[i + 1] = 200;
      pixels[i + 2] = 30;
      pixels[i + 3] = 255;
    }
    return { seq: 0, width: 320, height: 240, pixels, receivedAt: 0 };
  };
  const setup = (settings: { colorMode: 'Grayscale_4bit' | 'Color_24bit'; profile: 'Standard' | 'High_Res'; fps: number }) => {
    const clock = new FakeClock();
    const pipe = createDegradePipeline({ pull: raw, settings: () => settings, clock, tickMs: 10 });
    return { clock, pipe };
  };
  it('applies the transmission settings (Property 67)', () => {
    // **Validates: Requirements 30.17**
    const gray = setup({ colorMode: 'Grayscale_4bit', profile: 'Standard', fps: 10 });
    gray.clock.advance(50);
    const g = gray.pipe.latest();
    expect([g?.width, g?.height]).toEqual([160, 120]);
    const levels = new Set<number>();
    for (let i = 0; i < (g?.pixels.length ?? 0); i += 4) levels.add(g?.pixels[i] as number);
    expect(levels.size).toBeLessThanOrEqual(16);
    expect([...levels].every((v) => v % 17 === 0)).toBe(true);
    const colour = setup({ colorMode: 'Color_24bit', profile: 'High_Res', fps: 10 });
    colour.clock.advance(50);
    const c = colour.pipe.latest();
    expect([c?.width, c?.height]).toEqual([320, 240]);
    expect(c?.pixels[1]).toBe(200);
    expect(gray.pipe.owns(g as Frame)).toBe(true);
    expect(gray.pipe.owns(raw())).toBe(false);
    gray.pipe.stop();
    colour.pipe.stop();
  });
  it('measures a frame rate that follows the cap', () => {
    const { clock, pipe } = setup({ colorMode: 'Grayscale_4bit', profile: 'Standard', fps: 5 });
    clock.advance(4000);
    expect(pipe.fps()).toBeGreaterThan(3.5);
    expect(pipe.fps()).toBeLessThanOrEqual(5.5);
    pipe.stop();
  });
});
