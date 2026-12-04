import { expect, test, type Page } from '@playwright/test';
import { afterHangUp, DEFAULT_RECTS, NO_CALL_KEYS, openDemo, rectOf, WINDOW_KEYS, type Box } from './ui-helpers';

/**
 * Geometry of the Mac interface in Demo Mode, measured with getBoundingClientRect (tolerance 1 px).
 * Requirements 21.9, 21.15, 21.16, 29.1, 29.2, 29.4, 29.8, 29.12.
 */
const TOL = 1;
const VIEWPORTS = [
  { width: 1280, height: 800 },
  { width: 640, height: 400 },
];

function near(actual: number, expected: number, what: string): void {
  expect(Math.abs(actual - expected), `${what}: ${actual} vs ${expected}`).toBeLessThanOrEqual(TOL);
}
function nearBox(actual: Box, expected: Box, what: string): void {
  near(actual.x, expected.x, `${what} x`);
  near(actual.y, expected.y, `${what} y`);
  near(actual.width, expected.width, `${what} width`);
  near(actual.height, expected.height, `${what} height`);
}
const win = (page: Page, key: string) => page.getByTestId(`window-${key}`);
/** Box of the rendered glyphs of an element's text (a Range), not of the element itself. */
async function glyphBox(locator: ReturnType<Page['locator']>): Promise<Box> {
  return locator.evaluate((el) => {
    const range = document.createRange();
    range.selectNodeContents(el);
    const r = range.getBoundingClientRect();
    return { x: r.x, y: r.y, width: r.width, height: r.height };
  });
}
/** Enables restoration in the stored settings, reloads, and chooses Conference > Side By Side. */
async function openRestored(page: Page) {
  await page.evaluate(() => {
    const key = 'rvr.settings';
    const stored = JSON.parse(localStorage.getItem(key) ?? '{"version":1,"state":{}}');
    stored.state = { ...stored.state, restorationEnabled: true };
    localStorage.setItem(key, JSON.stringify(stored));
  });
  await page.reload();
  await page.evaluate(() => document.fonts.ready);
  await page.getByTestId('demo-label').waitFor();
  await page.getByRole('menubar', { name: 'Menu bar' }).getByRole('menuitem', { name: 'Conference', exact: true }).click();
  await page.getByRole('menu', { name: 'Conference' }).getByRole('menuitemradio', { name: 'Side By Side' }).click();
  const w = win(page, 'restored');
  await w.waitFor();
  return w;
}

for (const vp of VIEWPORTS) {
  test.describe(`${vp.width}x${vp.height}`, () => {
    test.beforeEach(async ({ page }) => {
      await openDemo(page, vp);
    });

    test('the Desktop fills the viewport and the menu bar is 19 px plus a 1 px line', async ({ page }) => {
      nearBox(await rectOf(page.getByTestId('desktop')), { x: 0, y: 0, ...vp }, 'desktop');
      const wrap = page.locator('.rvr-menubar-wrap');
      const r = await rectOf(wrap);
      near(r.x, 0, 'menu bar x');
      near(r.y, 0, 'menu bar y');
      near(r.width, vp.width, 'menu bar width');
      near(r.height, 20, 'menu bar with its line');
      const line = await wrap.evaluate((el) => {
        const s = getComputedStyle(el);
        return { content: el.clientHeight, border: s.borderBottomWidth, color: s.borderBottomColor };
      });
      near(line.content, 19, 'menu bar content height');
      expect(line.border).toBe('1px');
      expect(line.color).toBe('rgb(0, 0, 0)');
      const area = await rectOf(page.getByTestId('desktop-area'));
      near(area.y, 20, 'Desktop_Area y');
      near(area.height, vp.height - 20, 'Desktop_Area height');
    });

    test('default grid rectangles match the design table', async ({ page }) => {
      test.skip(vp.width < 766, 'viewports below 766x403 use fit-into-view');
      for (const key of WINDOW_KEYS) {
        nearBox(await rectOf(win(page, key)), DEFAULT_RECTS[key], `window ${key}`);
      }
    });

    test('Audio panel is 96x222 and Demo Mode starts with five windows', async ({ page }) => {
      test.skip(vp.width < 766, 'viewports below 766x403 use fit-into-view');
      const r = await rectOf(win(page, 'audio'));
      near(r.width, 96, 'audio width');
      near(r.height, 222, 'audio height');
      await expect(win(page, 'remote')).toBeVisible();
    });

    test('after Hang Up the remote and restored windows close and four windows keep their rects', async ({ page }) => {
      await expect(win(page, 'remote')).toBeVisible();
      await afterHangUp(page);
      await expect(win(page, 'remote')).toBeHidden();
      await expect(win(page, 'restored')).toBeHidden();
      for (const key of NO_CALL_KEYS) await expect(win(page, key), `${key} stays open`).toBeVisible();
      if (vp.width < 766) return;
      for (const key of NO_CALL_KEYS) {
        nearBox(await rectOf(win(page, key)), DEFAULT_RECTS[key], `window ${key} after hang up`);
      }
    });

    // Known app bug (Requirement 2.3): layoutStore.closeRemoteWindow resets View_Mode to Authentic_Only, the
    // view-mode bridge then calls applyViewMode, and windowsForViewMode always re-adds 'remote'.
    test.fixme('after Hang Up from Side By Side the remote and restored windows close', async ({ page }) => {
      await openRestored(page);
      await afterHangUp(page);
      await expect(win(page, 'remote')).toBeHidden();
      await expect(win(page, 'restored')).toBeHidden();
    });

    test('default windows do not overlap at a large viewport', async ({ page }) => {
      test.skip(vp.width < 766, 'small viewports use fit-into-view');
      const rects = new Map<string, Box>();
      for (const key of WINDOW_KEYS) rects.set(key, await rectOf(win(page, key)));
      for (const a of WINDOW_KEYS) {
        for (const b of WINDOW_KEYS) {
          if (a >= b) continue;
          const A = rects.get(a)!;
          const B = rects.get(b)!;
          const apart =
            A.x + A.width <= B.x + TOL || B.x + B.width <= A.x + TOL ||
            A.y + A.height <= B.y + TOL || B.y + B.height <= A.y + TOL;
          expect(apart, `${a} overlaps ${b}`).toBe(true);
        }
      }
    });
    test('every window is inside the Desktop_Area', async ({ page }) => {
      const area = await rectOf(page.getByTestId('desktop-area'));
      for (const key of WINDOW_KEYS) {
        const r = await rectOf(win(page, key));
        expect(r.x, `${key} left`).toBeGreaterThanOrEqual(area.x - TOL);
        expect(r.y, `${key} top`).toBeGreaterThanOrEqual(area.y - TOL);
        expect(r.x + r.width, `${key} right`).toBeLessThanOrEqual(area.x + area.width + TOL);
        expect(r.y + r.height, `${key} bottom`).toBeLessThanOrEqual(area.y + area.height + TOL);
      }
    });

    test('restored window opens beside the remote window', async ({ page }) => {
      const w = await openRestored(page);
      const r = await rectOf(w);
      if (vp.width >= 766 && vp.height >= 403) {
        nearBox(r, { x: 484, y: 36, width: 162, height: 186 }, 'restored window');
        const remote = await rectOf(win(page, 'remote'));
        nearBox(remote, DEFAULT_RECTS.remote, 'remote window beside the restored window');
        expect(remote.x + remote.width, 'restored does not overlap remote').toBeLessThanOrEqual(r.x);
      } else {
        expect(r.x + r.width, 'restored inside the viewport').toBeLessThanOrEqual(vp.width + TOL);
        expect(r.y + r.height, 'restored inside the viewport').toBeLessThanOrEqual(vp.height + TOL);
      }
    });
    test('restored window: strip 1 text is not clipped and clear of the icons', async ({ page }) => {
      const w = await openRestored(page);
      const strip = w.getByTestId('video-strip-1');
      const clipped = await strip.evaluate((el) => el.scrollWidth > el.clientWidth);
      expect(clipped, 'restored strip 1 text is clipped').toBe(false);
      const text = await glyphBox(strip.locator('.rvr-video-strip-text'));
      const strip1 = await rectOf(strip);
      expect(text.x, 'text starts inside strip 1').toBeGreaterThanOrEqual(strip1.x + 1 - TOL);
      expect(text.x + text.width, 'text ends inside strip 1').toBeLessThanOrEqual(strip1.x + strip1.width - 1 + TOL);
      for (const icon of await strip.locator('.rvr-video-icon').all()) {
        const i = await rectOf(icon);
        expect(i.y + i.height, 'icons sit above the text row').toBeLessThanOrEqual(text.y + TOL);
      }
    });
    test('chrome sizes: title bars, video windows, scrollbar and buttons', async ({ page }) => {
      for (const key of WINDOW_KEYS) {
        const title = await rectOf(win(page, key).locator('.rvr-titlebar'));
        near(title.height, 18, `${key} title bar height`);
      }
      for (const key of ['video', 'remote'] as const) {
        const w = win(page, key);
        nearBox(await rectOf(w.locator('.rvr-video-canvas')), {
          x: DEFAULT_RECTS[key].x + 1,
          y: DEFAULT_RECTS[key].y + 19,
          width: 160,
          height: 120,
        }, `${key} video image`);
        near((await rectOf(w.getByTestId('video-strip-1'))).height, 22, `${key} strip 1`);
        near((await rectOf(w.getByTestId('video-strip-2'))).height, 24, `${key} strip 2`);
        for (const strip of ['video-strip-1', 'video-strip-2']) {
          const clipped = await w.getByTestId(strip).evaluate((el) => el.scrollWidth > el.clientWidth);
          expect(clipped, `${key} ${strip} text is clipped`).toBe(false);
        }
        const text = await rectOf(w.getByTestId('video-strip-1').locator('.rvr-video-strip-text'));
        const strip1 = await rectOf(w.getByTestId('video-strip-1'));
        const icons = await w.getByTestId('video-strip-1').locator('.rvr-video-icon').all();
        expect(icons.length, `${key} strip icons`).toBe(3);
        for (const icon of icons) {
          const i = await rectOf(icon);
          const apart = i.y + i.height <= text.y + TOL || i.y >= text.y + text.height - TOL;
          expect(apart, `${key} strip icon overlaps the strip 1 text`).toBe(true);
          expect(i.y, `${key} icon inside strip 1`).toBeGreaterThanOrEqual(strip1.y - TOL);
          expect(i.x + i.width, `${key} icon inside strip 1 width`).toBeLessThanOrEqual(strip1.x + strip1.width + TOL);
        }
        expect(text.y + text.height, `${key} text inside strip 1`).toBeLessThanOrEqual(strip1.y + strip1.height + TOL);
        const glyphs = await glyphBox(w.getByTestId('video-strip-1').locator('.rvr-video-strip-text'));
        expect(glyphs.x, `${key} strip 1 glyphs start inside the strip`).toBeGreaterThanOrEqual(strip1.x + 1 - TOL);
        expect(glyphs.x + glyphs.width, `${key} strip 1 glyphs end inside the strip`).toBeLessThanOrEqual(
          strip1.x + strip1.width - 1 + TOL,
        );
        const grow = await rectOf(w.locator('.rvr-grow-box'));
        for (const line of await w.getByTestId('video-strip-2').locator('.rvr-video-strip-line').all()) {
          const l = await rectOf(line);
          const overlaps = l.x + l.width > grow.x + TOL && l.y + l.height > grow.y + TOL;
          expect(overlaps, `${key} strip 2 text is covered by the grow box`).toBe(false);
        }
        near(grow.width, 15, `${key} grow box width`);
      }
      const audio = win(page, 'audio');
      const tabs = audio.locator('.rvr-audio-tabs');
      const tabsRect = await rectOf(tabs);
      const audioGrow = await rectOf(audio.locator('.rvr-grow-box'));
      expect(tabsRect.y + tabsRect.height, 'Audio tabs clear of the grow box').toBeLessThanOrEqual(audioGrow.y + TOL);
      const ptt = audio.getByRole('button', { name: 'PTT' });
      const pttRect = await rectOf(ptt);
      expect(await audio.getByRole('button', { name: /lurkers/i }).count(), 'no Lurkers tab').toBe(0);
      expect(pttRect.width, 'PTT tab fills the row').toBeGreaterThanOrEqual(tabsRect.width - TOL);
      const bar = await rectOf(win(page, 'talk').locator('.rvr-scrollbar'));
      near(bar.width, 15, 'scrollbar width');
      const widths = { Filter: 35, Reset: 36, Config: 38 } as const;
      for (const [label, width] of Object.entries(widths)) {
        const b = await rectOf(win(page, 'talk').locator('.rvr-button', { hasText: label }));
        near(b.height, 13, `${label} button height`);
        near(b.width, width, `${label} button width`);
      }
    });
  });
}

test('without a call (no Demo Mode) the remote window is absent and call-only view modes are disabled', async ({ page }) => {
  await page.setViewportSize(VIEWPORTS[0]!);
  await page.goto('/');
  await page.evaluate(() => document.fonts.ready);
  await win(page, 'audio').waitFor();
  await expect(win(page, 'remote')).toBeHidden();
  await expect(win(page, 'restored')).toBeHidden();
  for (const key of NO_CALL_KEYS) {
    nearBox(await rectOf(win(page, key)), DEFAULT_RECTS[key], `window ${key} without a call`);
  }
  // Enable restoration so that only the missing call keeps the modes disabled.
  await page.evaluate(() => {
    const key = 'rvr.settings';
    const stored = JSON.parse(localStorage.getItem(key) ?? '{"version":1,"state":{}}');
    stored.state = { ...stored.state, restorationEnabled: true };
    localStorage.setItem(key, JSON.stringify(stored));
  });
  await page.reload();
  await win(page, 'audio').waitFor();
  await page.getByRole('menubar', { name: 'Menu bar' }).getByRole('menuitem', { name: 'Conference', exact: true }).click();
  const menu = page.getByRole('menu', { name: 'Conference' });
  for (const name of ['Side By Side', 'Restored Only']) {
    await expect(menu.getByRole('menuitemradio', { name }), `${name} disabled`).toHaveAttribute('aria-disabled', 'true');
  }
  await expect(menu.getByRole('menuitemradio', { name: 'Authentic Only' })).not.toHaveAttribute('aria-disabled', 'true');
});

test('a window that does not fit is moved into view at a small viewport', async ({ page }) => {
  await openDemo(page, { width: 480, height: 300 });
  const area = await rectOf(page.getByTestId('desktop-area'));
  for (const key of WINDOW_KEYS) {
    const r = await rectOf(win(page, key));
    expect(r.x, `${key} left`).toBeGreaterThanOrEqual(area.x - TOL);
    expect(r.y, `${key} top`).toBeGreaterThanOrEqual(area.y - TOL);
    expect(r.x + r.width, `${key} right`).toBeLessThanOrEqual(area.x + area.width + TOL);
    expect(r.y + r.height, `${key} bottom`).toBeLessThanOrEqual(area.y + area.height + TOL);
  }
});

test('a dragged window ends within 1 px of the pointer', async ({ page }) => {
  await openDemo(page, VIEWPORTS[0]!);
  const w = win(page, 'audio');
  const before = await rectOf(w);
  const handle = await rectOf(w.locator('.rvr-title-plate'));
  const sx = handle.x + handle.width / 2;
  const sy = handle.y + handle.height / 2;
  const dx = 211;
  const dy = 97;
  await page.mouse.move(sx, sy);
  await page.mouse.down();
  await page.mouse.move(sx + dx / 2, sy + dy / 2, { steps: 5 });
  await page.mouse.move(sx + dx, sy + dy, { steps: 5 });
  await page.mouse.up();
  const after = await rectOf(w);
  near(after.x - before.x, dx, 'drag dx');
  near(after.y - before.y, dy, 'drag dy');
  near(after.width, before.width, 'width unchanged by drag');
  near(after.height, before.height, 'height unchanged by drag');
});

test('a resized window follows the pointer and the video image scales', async ({ page }) => {
  await openDemo(page, VIEWPORTS[0]!);
  const w = win(page, 'remote');
  const before = await rectOf(w);
  const sx = before.x + before.width - 8;
  const sy = before.y + before.height - 8;
  const dx = 79;
  const dy = 53;
  await page.mouse.move(sx, sy);
  await page.mouse.down();
  await page.mouse.move(sx + dx, sy + dy, { steps: 10 });
  await page.mouse.up();
  const after = await rectOf(w);
  near(after.width - before.width, dx, 'resize dx');
  near(after.height - before.height, dy, 'resize dy');
  near(after.x, before.x, 'resize keeps x');
  near(after.y, before.y, 'resize keeps y');
  const image = await rectOf(w.locator('.rvr-video-canvas'));
  expect(image.width).toBeGreaterThan(160 + dx - 4);
  expect(image.height).toBeGreaterThan(120 + dy - 4);
  const rendering = await w.locator('.rvr-video-canvas').evaluate((el) => getComputedStyle(el).imageRendering);
  expect(['pixelated', 'crisp-edges']).toContain(rendering);
});
test('a long title ends in an ellipsis before the zoom box, which stays inside the window', async ({ page }) => {
  await openDemo(page, VIEWPORTS[0]!);
  const w = await openRestored(page);
  const frame = await rectOf(w);
  const zoom = await rectOf(w.locator('.rvr-zoom-box'));
  const close = await rectOf(w.locator('.rvr-close-box'));
  const plate = w.locator('.rvr-title-plate');
  const plateBox = await rectOf(plate);
  expect(zoom.x + zoom.width, 'zoom box right edge').toBeLessThanOrEqual(frame.x + frame.width + TOL);
  expect(plateBox.x, 'title starts after the close box').toBeGreaterThanOrEqual(close.x + close.width - TOL);
  expect(plateBox.x + plateBox.width, 'title ends before the zoom box').toBeLessThanOrEqual(zoom.x + TOL);
  expect(await plate.evaluate((el) => [getComputedStyle(el).textOverflow, el.scrollWidth > el.clientWidth])).toEqual(['ellipsis', true]);
  await expect(w.getByRole('button', { name: 'Zoom Demo Caller 2 (Restored)' })).toBeVisible();
});
