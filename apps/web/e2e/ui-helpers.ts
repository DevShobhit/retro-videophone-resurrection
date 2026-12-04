import type { Locator, Page } from '@playwright/test';
import { chooseMenuItem } from './menu';
export interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}
/** Fixed start of the fake page clock, so the demo test pattern and stats are the same on every run. */
const CLOCK_START = new Date('2000-01-01T00:00:00Z');
/** Fake time at which the page clock is paused (the demo clock ticks every 100 ms). */
const PAUSE_AT = new Date(CLOCK_START.getTime() + 10_000);
/**
 * Opens `/?demo=1&clips=off&pattern=static` at the given viewport with a fake page clock. The clock is paused at a fixed
 * fake time once the page has loaded, so the animated test pattern and the demo statistics are deterministic.
 */
export async function openDemo(page: Page, viewport: { width: number; height: number }): Promise<void> {
  await page.setViewportSize(viewport);
  await page.clock.install({ time: CLOCK_START });
  // clips=off: prepared clips in public/demo/ must not change the deterministic test-pattern baselines.
  await page.goto('/?demo=1&clips=off&pattern=static');
  await page.evaluate(() => document.fonts.ready);
  await page.getByTestId('demo-label').waitFor();
  await page.clock.pauseAt(PAUSE_AT);
  await page.evaluate(() => document.fonts.ready);
}
export async function box(locator: Locator): Promise<Box> {
  const b = await locator.boundingBox();
  if (!b) throw new Error('element has no box');
  return b;
}
/** Bounding rect from the DOM (`getBoundingClientRect`), in CSS pixels relative to the viewport. */
export async function rectOf(locator: Locator): Promise<Box> {
  return locator.evaluate((el) => {
    const r = el.getBoundingClientRect();
    return { x: r.x, y: r.y, width: r.width, height: r.height };
  });
}
/**
 * Demo Mode simulates an Active call. File > Hang Up ends it: the remote and restored windows close and the four
 * call-independent windows remain. Resolves once both call windows are gone.
 */
export async function afterHangUp(page: Page): Promise<void> {
  await chooseMenuItem(page, 'File', 'Hang Up');
  await page.getByTestId('window-remote').waitFor({ state: 'hidden' });
  await page.getByTestId('window-restored').waitFor({ state: 'hidden' });
}
export const DEFAULT_RECTS = {
  video: { x: 128, y: 36, width: 162, height: 186 },
  remote: { x: 306, y: 36, width: 162, height: 186 },
  audio: { x: 16, y: 36, width: 96, height: 222 },
  talk: { x: 128, y: 238, width: 402, height: 149 },
  participants: { x: 546, y: 238, width: 204, height: 82 },
} as const;
export type WindowKey = keyof typeof DEFAULT_RECTS;
export const WINDOW_KEYS = Object.keys(DEFAULT_RECTS) as WindowKey[];
/** The windows that exist without a call (everything except the remote window). */
export const NO_CALL_KEYS = WINDOW_KEYS.filter((k) => k !== 'remote');
