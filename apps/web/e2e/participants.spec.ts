import { expect, test, type Page } from '@playwright/test';
import { chooseMenuItem } from './menu';
import { openParticipant, participantFooter } from './session';
import { afterHangUp, openDemo } from './ui-helpers';

/** Requirement 3: hide and show a participant's video (Video_Cell, menu item, close box). */

const VIEWPORT = { width: 1280, height: 800 };
const hideButton = (page: Page) => page.getByRole('button', { name: /^Hide video of / });
const showButton = (page: Page) => page.getByRole('button', { name: /^Show video of / });
const groupLabel = (page: Page, id: 'visible' | 'hidden') =>
  page.locator(`[data-group="${id}"] .rvr-plist-head`);

async function expectHidden(page: Page, hidden: boolean): Promise<void> {
  await expect(groupLabel(page, 'hidden')).toHaveText(`Hidden Users (${hidden ? 1 : 0})`);
  await expect(groupLabel(page, 'visible')).toHaveText(`Visible Users (${hidden ? 0 : 1})`);
  await expect(participantFooter(page)).toHaveText('1 participant');
  if (hidden) await expect(page.getByTestId('window-remote')).toBeHidden();
  else await expect(page.getByTestId('window-remote')).toBeVisible();
  await expect(page.getByText('Lurkers')).toHaveCount(0);
}

/** Selects the participant row so the Participants menu item targets it. */
async function selectRow(page: Page): Promise<void> {
  await page.getByRole('option').first().click();
}

test.describe('hide and show a participant video (Demo Mode)', () => {
  test.beforeEach(async ({ page }) => {
    await openDemo(page, VIEWPORT);
    await expectHidden(page, false);
  });

  test('the Video_Cell hides the remote window and Show restores it', async ({ page }) => {
    await hideButton(page).click();
    await expectHidden(page, true);
    await showButton(page).click();
    await expectHidden(page, false);
  });

  test('Participants > Hide Video / Show Video does the same', async ({ page }) => {
    await selectRow(page);
    await chooseMenuItem(page, 'Participants', 'Hide Video');
    await expectHidden(page, true);
    await selectRow(page);
    await chooseMenuItem(page, 'Participants', 'Show Video');
    await expectHidden(page, false);
  });

  test('the remote close box hides the participant without ending the session', async ({ page }) => {
    await page.getByTestId('window-remote').getByRole('button', { name: /^Close / }).click();
    await expectHidden(page, true);
    await showButton(page).click();
    await expectHidden(page, false);
  });

  test('a view-mode change while hidden keeps the participant hidden (Requirement 3.15)', async ({ page }) => {
    // Side_By_Side needs restoration enabled in the stored settings (reload applies it).
    await page.evaluate(() => {
      const key = 'rvr.settings';
      const stored = JSON.parse(localStorage.getItem(key) ?? '{"version":1,"state":{}}');
      stored.state = { ...stored.state, restorationEnabled: true };
      localStorage.setItem(key, JSON.stringify(stored));
    });
    await page.reload();
    await page.getByTestId('demo-label').waitFor();
    await expectHidden(page, false);
    await hideButton(page).click();
    await expectHidden(page, true);
    const bar = page.getByRole('menubar', { name: 'Menu bar' });
    await bar.getByRole('menuitem', { name: 'Conference', exact: true }).click();
    await page.getByRole('menu', { name: 'Conference' }).getByRole('menuitemradio', { name: 'Side By Side' }).click();
    await expect(page.getByTestId('window-remote')).toBeHidden();
    await expect(page.getByTestId('window-restored')).toBeHidden();
    await expectHidden(page, true);
  });

  test('ending the call clears the hidden state', async ({ page }) => {
    await hideButton(page).click();
    await expectHidden(page, true);
    await afterHangUp(page);
    await expect(groupLabel(page, 'hidden')).toHaveText('Hidden Users (0)');
    await expect(page.getByRole('button', { name: /^Show video of / })).toHaveCount(0);
  });
});

/** True when the remote canvas holds a non-black pixel; also returns a cheap content hash. */
async function remoteCanvasSnapshot(page: Page): Promise<{ lit: boolean; hash: number }> {
  return page.evaluate(() => {
    const canvas = document.querySelector<HTMLCanvasElement>('[data-direction="receiving"] canvas');
    const ctx = canvas?.getContext('2d');
    if (!canvas || !ctx || canvas.width === 0 || canvas.height === 0) return { lit: false, hash: 0 };
    const data = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
    let lit = false;
    let hash = 0;
    for (let i = 0; i < data.length; i += 4) {
      if (data[i + 3] !== 0 && (data[i] | data[i + 1] | data[i + 2]) !== 0) lit = true;
      hash = (hash * 31 + data[i] + data[i + 1] * 3 + data[i + 2] * 7) | 0;
    }
    return { lit, hash };
  });
}

test('real call: Show reopens the remote window and new frames arrive (keyframe request)', async ({ browser }) => {
  const caller = await openParticipant(browser, 'caller');
  const callee = await openParticipant(browser, 'callee');
  try {
    await chooseMenuItem(caller.page, 'File', 'Connect...');
    const dialog = caller.page.getByRole('dialog', { name: 'Connect' });
    await dialog.getByRole('textbox').fill(callee.id);
    await dialog.getByRole('button', { name: 'Connect' }).click();
    await callee.page.getByRole('alertdialog').getByRole('button', { name: 'Accept' }).click();
    await expect(participantFooter(caller.page)).toHaveText('1 participant');
    await expect.poll(async () => (await remoteCanvasSnapshot(caller.page)).lit).toBe(true);

    // Hide: the window closes, the row moves, decoding stops.
    await hideButton(caller.page).click();
    await expectHidden(caller.page, true);

    // Show: the window reopens (a new canvas) and non-blank pixels arrive within a few seconds.
    await showButton(caller.page).click();
    await expectHidden(caller.page, false);
    await expect.poll(async () => (await remoteCanvasSnapshot(caller.page)).lit, { timeout: 8000 }).toBe(true);

    // The menu path and the close box also work in the real call, and frames resume again.
    await selectRow(caller.page);
    await chooseMenuItem(caller.page, 'Participants', 'Hide Video');
    await expectHidden(caller.page, true);
    await showButton(caller.page).click();
    await expect.poll(async () => (await remoteCanvasSnapshot(caller.page)).lit, { timeout: 8000 }).toBe(true);
    await caller.page.getByTestId('window-remote').getByRole('button', { name: /^Close / }).click();
    await expectHidden(caller.page, true);

    // Hang up clears the hidden state on both sides.
    await chooseMenuItem(caller.page, 'File', 'Hang Up');
    await expect(participantFooter(caller.page)).toHaveText('0 participants');
    await expect(groupLabel(caller.page, 'hidden')).toHaveText('Hidden Users (0)');
    await expect(caller.page.getByTestId('window-remote')).toBeHidden();
  } finally {
    await caller.context.close();
    await callee.context.close();
  }
});
