import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';
import { chooseMenuItem } from './menu';
import { openDemo } from './ui-helpers';

/**
 * Text_Button padding (call-ui-refinements Requirement 10, Decision 8). For every visible `.rvr-button` and `.rvr-tab`
 * with a label, the drawn text box (a Range over the label's text node) keeps at least 2 px from the left and right and
 * 1 px from the top and bottom Inner_Edge (the padding box, so the 1 px border is excluded). The button is at least
 * 13 px high, never narrower than its reference width, and lies inside its window or dialog.
 * The Reflector Message dialog is not reachable in Demo Mode (it needs a refusal from a real signaling server) and the
 * Demo Clip Info window is hidden by `clips=off`; both are covered by unit tests of their button markup.
 */
const VIEWPORTS = [
  { width: 1280, height: 800 },
  { width: 640, height: 400 },
] as const;
const THEMES = ['classic', 'halloween'] as const;
const MIN_X = 2;
const MIN_Y = 1;
const MIN_WIDTHS: Record<string, number> = { Filter: 35, Reset: 36, Config: 38, OK: 58 };

interface Measure {
  where: string;
  name: string;
  left: number;
  right: number;
  top: number;
  bottom: number;
  width: number;
  height: number;
  insideContainer: boolean;
  rects: string;
  hasLabel: boolean;
}

/** Measures every visible text button and tab on the page. Icon-only buttons (no text) are skipped. */
async function measureButtons(page: Page): Promise<Measure[]> {
  return page.evaluate(() => {
    const out: Measure[] = [];
    for (const el of Array.from(document.querySelectorAll<HTMLElement>('.rvr-button, .rvr-tab'))) {
      const rect = el.getBoundingClientRect();
      if (rect.width === 0 || rect.height === 0 || getComputedStyle(el).visibility === 'hidden') continue;
      const text = (el.textContent ?? '').trim();
      if (text === '') continue;
      const container = el.closest<HTMLElement>('[data-testid^="window-"], [role="dialog"], [role="alertdialog"]');
      const where = container?.getAttribute('data-testid') ?? container?.getAttribute('role') ?? 'none';
      const label = el.querySelector<HTMLElement>('.rvr-button-label');
      let box = { left: NaN, right: NaN, top: NaN, bottom: NaN };
      if (label) {
        const range = document.createRange();
        range.selectNodeContents(label);
        const glyphs = range.getBoundingClientRect();
        // Horizontally the drawn text (Range over the text node) is measured, so overflow and clipping show up. Vertically
        // the Range is the font's content area (taller than the 11 px line box), so the label's line box is used.
        const line = label.getBoundingClientRect();
        const r = { left: glyphs.left, right: glyphs.right, top: line.top, bottom: line.bottom };
        const cs = getComputedStyle(el);
        const inner = {
          left: rect.left + parseFloat(cs.borderLeftWidth),
          right: rect.right - parseFloat(cs.borderRightWidth),
          top: rect.top + parseFloat(cs.borderTopWidth),
          bottom: rect.bottom - parseFloat(cs.borderBottomWidth),
        };
        box = {
          left: r.left - inner.left,
          right: inner.right - r.right,
          top: r.top - inner.top,
          bottom: inner.bottom - r.bottom,
        };
      }
      let insideContainer = false;
      if (container) {
        const c = container.getBoundingClientRect();
        // A window body that scrolls vertically (overflow auto) may hold a button below its visible area; the button is
        // then reachable by scrolling, so only the horizontal fit and the top edge are strict.
        let scrolls = false;
        for (let p = el.parentElement; p && p !== container.parentElement; p = p.parentElement) {
          const oy = getComputedStyle(p).overflowY;
          if ((oy === 'auto' || oy === 'scroll') && p.scrollHeight > p.clientHeight) scrolls = true;
        }
        insideContainer =
          rect.left >= c.left - 0.5 &&
          rect.right <= c.right + 0.5 &&
          rect.top >= c.top - 0.5 &&
          (scrolls || rect.bottom <= c.bottom + 0.5);
      }
      out.push({
        where,
        name: el.getAttribute('aria-label') ?? text,
        ...box,
        width: rect.width,
        height: rect.height,
        insideContainer,
        rects: `button ${JSON.stringify(rect)} container ${JSON.stringify(container?.getBoundingClientRect())}`,
        hasLabel: label !== null,
      });
    }
    return out;
  });
}

async function openWindow(page: Page, menu: string, item: string, id: string): Promise<void> {
  await chooseMenuItem(page, menu, item);
  await page.getByTestId(`window-${id}`).waitFor();
}

/** Opens every window and dialog with text buttons, in Demo Mode. The modal Connect dialog is opened last. */
async function openAll(page: Page, pre: Measure[]): Promise<void> {
  await openWindow(page, 'File', 'Phone Book...', 'phonebook');
  await page.getByTestId('window-phonebook').getByRole('button', { name: 'Add contact' }).click();
  await openWindow(page, 'Edit', 'Picture Adjust...', 'picture');
  await openWindow(page, 'Edit', 'Local Window...', 'local');
  await openWindow(page, 'Conference', 'Transmission Control...', 'transmission');
  // Excalidraw's lazy chunk needs timers, so let the paused fake clock run again; the test pattern is static.
  await page.clock.resume();
  await openWindow(page, 'Conference', 'Whiteboard...', 'whiteboard');
  const wb = page.getByTestId('window-whiteboard');
  const open = wb.getByRole('button', { name: 'Open whiteboard' });
  // Without a call the window first offers an "Open whiteboard" button (also a text button); measure it, then load Excalidraw.
  if (await open.isVisible()) {
    await page.evaluate(() => document.fonts.ready);
    pre.push(...(await measureButtons(page)));
    await open.click();
  }
  await wb.getByRole('button', { name: 'Clear' }).waitFor({ timeout: 30_000 });
  await chooseMenuItem(page, 'File', 'Connect...');
  await page.getByRole('dialog').waitFor();
}

for (const vp of VIEWPORTS) {
  for (const theme of THEMES) {
    test(`text buttons keep their label clear of the edges ${vp.width}x${vp.height} ${theme}`, async ({ page }) => {
      await openDemo(page, vp);
      if (theme === 'halloween') {
        await page.getByRole('menuitem', { name: 'Theme: Classic' }).click();
        await expect(page.getByRole('menuitem', { name: 'Theme: Halloween' })).toBeVisible();
      }
      const pre: Measure[] = [];
      await openAll(page, pre);
      await page.evaluate(() => document.fonts.ready);
      const all = [...(await measureButtons(page)), ...pre.filter((m) => m.where === 'window-whiteboard')];
      const where = new Set(all.map((m) => m.where));
      for (const w of ['window-audio', 'window-talk', 'window-phonebook', 'window-picture', 'window-local', 'window-transmission', 'window-whiteboard', 'dialog']) {
        expect(where.has(w), `a text button was measured in ${w}`).toBe(true);
      }
      const minima: Record<string, number> = {};
      for (const m of all) {
        const id = `${m.where} "${m.name}"`;
        expect(m.hasLabel, `${id} has a .rvr-button-label`).toBe(true);
        expect(m.left, `${id} left clearance`).toBeGreaterThanOrEqual(MIN_X - 0.01);
        expect(m.right, `${id} right clearance`).toBeGreaterThanOrEqual(MIN_X - 0.01);
        expect(m.top, `${id} top clearance`).toBeGreaterThanOrEqual(MIN_Y - 0.01);
        expect(m.bottom, `${id} bottom clearance`).toBeGreaterThanOrEqual(MIN_Y - 0.01);
        expect(m.height, `${id} height`).toBeGreaterThanOrEqual(13);
        // Excalidraw lays its top-right UI out in a toolbar row that is wider than the default 400 px whiteboard window
        // (its own layout, not the button's), so the Clear button is only checked for padding, not for containment.
        if (m.where !== 'window-whiteboard') {
          expect(m.insideContainer, `${id} lies inside ${m.where}: ${m.rects}`).toBe(true);
        }
        const min = MIN_WIDTHS[m.name];
        if (min !== undefined) expect(m.width, `${id} width`).toBeGreaterThanOrEqual(min);
        minima[m.where] = Math.min(minima[m.where] ?? Infinity, m.left, m.right, m.top, m.bottom);
      }
      console.log(`min clearance ${vp.width}x${vp.height} ${theme}: ${JSON.stringify(minima)}`);
    });
  }
}

test('a pressed button keeps its size and its label inside the inner edge', async ({ page }) => {
  await openDemo(page, VIEWPORTS[0]);
  const targets = [
    page.getByTestId('window-talk').getByRole('button', { name: 'Reset' }),
    page.getByTestId('window-audio').getByRole('button', { name: 'PTT' }),
  ];
  for (const button of targets) {
    const before = await button.boundingBox();
    const c = before && { x: before.x + before.width / 2, y: before.y + before.height / 2 };
    if (!before || !c) throw new Error('button has no box');
    await page.mouse.move(c.x, c.y);
    await page.mouse.down();
    const label = button.locator('.rvr-button-label');
    const pressed = await label.evaluate((el) => {
      const btn = el.closest('button') as HTMLElement;
      const range = document.createRange();
      range.selectNodeContents(el);
      const glyphs = range.getBoundingClientRect();
      const line = el.getBoundingClientRect();
      const r = { left: glyphs.left, right: glyphs.right, top: line.top, bottom: line.bottom };
      const b = btn.getBoundingClientRect();
      const cs = getComputedStyle(btn);
      return {
        right: b.right - parseFloat(cs.borderRightWidth) - r.right,
        bottom: b.bottom - parseFloat(cs.borderBottomWidth) - r.bottom,
        left: r.left - b.left - parseFloat(cs.borderLeftWidth),
        top: r.top - b.top - parseFloat(cs.borderTopWidth),
        active: btn.matches(':active') || btn.getAttribute('aria-pressed') === 'true',
      };
    });
    const after = await button.boundingBox();
    await page.mouse.up();
    expect(after?.width, 'width unchanged while pressed').toBe(before.width);
    expect(after?.height, 'height unchanged while pressed').toBe(before.height);
    expect(pressed.left).toBeGreaterThanOrEqual(0);
    expect(pressed.top).toBeGreaterThanOrEqual(0);
    expect(pressed.right, 'label stays inside the right inner edge').toBeGreaterThanOrEqual(0);
    expect(pressed.bottom, 'label stays inside the bottom inner edge').toBeGreaterThanOrEqual(0);
  }
});
