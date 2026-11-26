import { chooseMenuItem } from './menu';
import { expect, test, type Browser, type Page } from '@playwright/test';

/**
 * Task 19.3 real-browser timing checks over loopback, on an established two-browser call:
 * whiteboard delivery within 500 ms (Requirement 20.1) and picture adjust within 100 ms
 * (Requirement 8.1). Both contexts run on one machine, so Date.now() is a shared clock.
 */
const PEER_NAME = 'Callee';

async function openParticipant(browser: Browser) {
  const context = await browser.newContext({ permissions: ['camera', 'microphone'] });
  const page = await context.newPage();
  await page.goto('/');
  await expect(page.getByRole('status', { name: 'Signaling status' })).toHaveText('Online');
  const id = (await page.locator('header[aria-label="Status"] strong').innerText()).trim();
  return { context, page, id };
}

const callStatus = (page: Page) => page.getByRole('status', { name: 'Call status' });

async function establishCall(browser: Browser) {
  const caller = await openParticipant(browser);
  const callee = await openParticipant(browser);
  await chooseMenuItem(caller.page, 'File', 'Phone Book...');
  await caller.page.getByRole('button', { name: 'Add contact' }).click();
  await caller.page.getByLabel('Name').fill(PEER_NAME);
  await caller.page.getByLabel('Address').fill(callee.id);
  await caller.page.getByRole('button', { name: 'Save' }).click();
  await caller.page.getByRole('button', { name: `Call ${PEER_NAME}` }).click();
  await callee.page.getByRole('alertdialog').getByRole('button', { name: 'Accept' }).click();
  await expect(callStatus(caller.page)).toContainText('Active');
  await expect(callStatus(callee.page)).toContainText('Active');
  return { caller, callee };
}

/** Number of canvas pixels that differ from the top-left pixel, over the Excalidraw static canvas. */
async function inkPixels(page: Page): Promise<number> {
  return page.evaluate(() => {
    const canvas = document.querySelector<HTMLCanvasElement>('canvas.excalidraw__canvas.static');
    const ctx = canvas?.getContext('2d');
    if (!canvas || !ctx || canvas.width === 0) return -1;
    const d = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
    let n = 0;
    for (let i = 4; i < d.length; i += 4) {
      if (d[i] !== d[0] || d[i + 1] !== d[1] || d[i + 2] !== d[2]) n += 1;
    }
    return n;
  });
}

async function showWhiteboard(page: Page): Promise<void> {
  await chooseMenuItem(page, 'Conference', 'Whiteboard...');
  const open = page.getByRole('button', { name: 'Open whiteboard' });
  if (await open.count()) await open.click();
  await expect(page.locator('canvas.excalidraw__canvas.static')).toBeVisible();
}

test('a whiteboard stroke reaches the other browser within 500 ms', async ({ browser }) => {
  const { caller, callee } = await establishCall(browser);
  try {
    await showWhiteboard(caller.page);
    await showWhiteboard(callee.page);
    // Wait for the callee's scene to be attached and idle before drawing.
    await expect.poll(() => inkPixels(callee.page)).toBeGreaterThanOrEqual(0);
    const before = await inkPixels(callee.page);

    const surface = caller.page.locator('canvas.excalidraw__canvas.interactive');
    await surface.scrollIntoViewIfNeeded();
    const box = (await surface.boundingBox())!;
    // The window can be partly covered by others: draw in the middle of the canvas.
    const x = box.x + box.width / 2;
    const y = box.y + box.height / 2;
    // Record the pointer-up time in the page that draws; the callee reports when ink shows up.
    await caller.page.evaluate(() => {
      window.addEventListener('pointerup', () => ((window as never as { __t0: number }).__t0 = Date.now()), {
        capture: true,
        once: true,
      });
    });
    const arrival = callee.page.waitForFunction(
      (baseline) => {
        const c = document.querySelector<HTMLCanvasElement>('canvas.excalidraw__canvas.static');
        const ctx = c?.getContext('2d');
        if (!c || !ctx) return false;
        const d = ctx.getImageData(0, 0, c.width, c.height).data;
        let n = 0;
        for (let i = 4; i < d.length; i += 4) {
          if (d[i] !== d[0] || d[i + 1] !== d[1] || d[i + 2] !== d[2]) n += 1;
        }
        return n > baseline ? Date.now() : false;
      },
      before,
      { polling: 'raf', timeout: 8_000 },
    ).catch(() => null);
    await caller.page.locator('label:has([data-testid="toolbar-rectangle"])').click({ timeout: 5_000 });
    await caller.page.mouse.move(x - 40, y - 30);
    await caller.page.mouse.down();
    await caller.page.mouse.move(x + 40, y + 30, { steps: 5 });
    await caller.page.mouse.up();
    const handle = await arrival;
    expect(handle, 'ink reached the callee').not.toBeNull();
    const t1 = (await handle!.jsonValue()) as number;
    const t0 = await caller.page.evaluate(() => (window as never as { __t0: number }).__t0);
    console.log(`whiteboard delivery: ${t1 - t0} ms`);
    expect(t1 - t0).toBeLessThan(500);
  } finally {
    await caller.context.close();
    await callee.context.close();
  }
});

test('a picture adjustment shows in the Video_Window within 100 ms', async ({ browser }) => {
  const { caller, callee } = await establishCall(browser);
  try {
    await chooseMenuItem(caller.page, 'Edit', 'Picture Adjust...');
    const brightness = caller.page.getByRole('slider', { name: 'Brightness' });
    await expect(brightness).toBeVisible();
    const elapsed = await brightness.evaluate(async (slider) => {
      const target = document.querySelector<HTMLElement>('[data-testid="video-filter"]');
      if (!target) throw new Error('video filter target missing');
      const before = target.style.filter;
      slider.focus();
      const changed = new Promise<number>((resolve) => {
        new MutationObserver(() => {
          if (target.style.filter !== before) requestAnimationFrame(() => resolve(performance.now()));
        }).observe(target, { attributes: true, attributeFilter: ['style'] });
      });
      const t0 = performance.now();
      slider.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
      return (await changed) - t0;
    });
    console.log(`picture adjust: ${elapsed.toFixed(1)} ms`);
    expect(elapsed).toBeLessThan(100);
  } finally {
    await caller.context.close();
    await callee.context.close();
  }
});
