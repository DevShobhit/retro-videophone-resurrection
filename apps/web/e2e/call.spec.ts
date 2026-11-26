import { chooseMenuItem } from './menu';
import { expect, test, type Page } from '@playwright/test';

/** Requirement 26.4: two browser contexts complete a call on fake media devices, loopback only. */

const PEER_NAME = 'Callee';

async function openParticipant(browser: import('@playwright/test').Browser, label: string) {
  const context = await browser.newContext({ permissions: ['camera', 'microphone'] });
  const page = await context.newPage();
  page.on('console', (m) => {
    if (m.type() === 'error' || m.type() === 'warning') console.log(`[${label}] ${m.type()}: ${m.text()}`);
  });
  page.on('pageerror', (e) => console.log(`[${label}] pageerror: ${e.message}`));
  await page.goto('/');
  await expect(page.getByRole('status', { name: 'Signaling status' })).toHaveText('Online');
  const id = (await page.locator('header[aria-label="Status"] strong').innerText()).trim();
  return { context, page, id };
}

const callStatus = (page: Page) => page.getByRole('status', { name: 'Call status' });

/** True when the remote video window canvas holds at least one non-black, non-transparent pixel. */
async function remoteFrameHasPixels(page: Page): Promise<boolean> {
  return page.evaluate(() => {
    const canvas = document.querySelector<HTMLCanvasElement>('[data-direction="receiving"] canvas');
    const ctx = canvas?.getContext('2d');
    if (!canvas || !ctx || canvas.width === 0 || canvas.height === 0) return false;
    const data = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
    for (let i = 0; i < data.length; i += 4) {
      if (data[i + 3] !== 0 && (data[i] !== 0 || data[i + 1] !== 0 || data[i + 2] !== 0)) return true;
    }
    return false;
  });
}

test('two participants complete a call, see video, chat, and hang up', async ({ browser }) => {
  const caller = await openParticipant(browser, 'caller');
  const callee = await openParticipant(browser, 'callee');
  try {
    expect(caller.id).not.toBe(callee.id);

    // The caller adds the callee to the phone book and calls.
    await chooseMenuItem(caller.page, 'File', 'Phone Book...');
    await caller.page.getByRole('button', { name: 'Add contact' }).click();
    await caller.page.getByLabel('Name').fill(PEER_NAME);
    await caller.page.getByLabel('Address').fill(callee.id);
    await caller.page.getByRole('button', { name: 'Save' }).click();
    await caller.page.getByRole('button', { name: `Call ${PEER_NAME}` }).click();

    // The callee sees the Caller ID dialog and accepts.
    const dialog = callee.page.getByRole('alertdialog');
    await expect(dialog.getByText('Incoming call')).toBeVisible();
    await dialog.getByRole('button', { name: 'Accept' }).click();

    // Both sides reach Active.
    await expect(callStatus(caller.page)).toContainText('Active');
    await expect(callStatus(callee.page)).toContainText('Active');

    // Frames arrive on both sides.
    await expect.poll(() => remoteFrameHasPixels(caller.page)).toBe(true);
    await expect.poll(() => remoteFrameHasPixels(callee.page)).toBe(true);

    // A chat message crosses the data channel.
    // Enter submits the form: the default window layout overlaps the Send button at this viewport.
    const input = caller.page.getByLabel('Message', { exact: true });
    await input.fill('hello over the wire');
    await input.press('Enter');
    await expect(callee.page.getByRole('log', { name: 'Chat transcript' })).toContainText(
      'hello over the wire',
    );

    // Hang up returns both sides to idle.
    await chooseMenuItem(caller.page, 'File', 'Hang Up');
    await expect(callStatus(caller.page)).toHaveCount(0);
    await expect(callStatus(callee.page)).toHaveCount(0);
  } finally {
    await caller.context.close();
    await callee.context.close();
  }
});
