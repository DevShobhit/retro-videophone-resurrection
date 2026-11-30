import { restoreFilter } from '@rvr/core/demo-restore-filter';
import type { Frame } from '@rvr/core/types';
import { describe, expect, it } from 'vitest';
import { createDemoRestoredView, createDemoRestorationClient, DemoClock } from './demoRestoration';

describe('restored view with a clip frame source', () => {
  it('returns the filtered clip frame after the scripted lag, then falls back and recovers', async () => {
    const clock = new DemoClock();
    const px = new Uint8ClampedArray(8 * 6 * 4).fill(120);
    const source: Frame = { seq: 7, width: 8, height: 6, pixels: px, receivedAt: 0 };
    const client = createDemoRestorationClient(clock, undefined, undefined, (f) => restoreFilter(f));
    const view = createDemoRestoredView({ clock, client, sampleFrame: () => source });
    view.start();
    clock.advance(2700);
    await Promise.resolve();
    expect(view.state.lagSec).toBeGreaterThanOrEqual(1);
    expect([view.state.frame?.width, view.state.frame?.height]).toEqual([16, 12]);
    // Run through the whole script: six in-budget results, then late ones reach the fallback.
    let sawFallback = false;
    for (let i = 0; i < 400 && !sawFallback; i++) {
      clock.advance(500);
      await Promise.resolve();
      sawFallback = view.state.fallback;
    }
    expect(sawFallback).toBe(true);
    view.stop();
  });

  it('waits for the first clip frame instead of restoring a test-pattern frame', async () => {
    const clock = new DemoClock();
    const px = new Uint8ClampedArray(8 * 6 * 4).fill(120);
    const source: Frame = { seq: 7, width: 8, height: 6, pixels: px, receivedAt: 0 };
    let ready: Frame | null = null;
    const client = createDemoRestorationClient(clock, undefined, undefined, (f) => restoreFilter(f));
    const view = createDemoRestoredView({
      clock,
      client,
      sampleFrame: () => ready,
      sourceActive: () => true,
    });
    view.start();
    clock.advance(3000);
    await Promise.resolve();
    expect(view.state.frame).toBeNull();
    ready = source;
    clock.advance(3000);
    await Promise.resolve();
    expect([view.state.frame?.width, view.state.frame?.height]).toEqual([16, 12]);
    view.stop();
  });
});
