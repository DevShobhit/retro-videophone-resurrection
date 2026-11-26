import { chooseMenuItem } from './menu';
import { openParticipant, participantFooter } from './session';
import { expect, test, type Page } from '@playwright/test';

/** Requirement 26.4: two browser contexts complete a call on fake media devices, loopback only. */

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

/** File > Connect...: type the peer id into the Mac modal and press the default Connect button. */
async function connectTo(page: Page, peerId: string): Promise<void> {
  await chooseMenuItem(page, 'File', 'Connect...');
  const dialog = page.getByRole('dialog', { name: 'Connect' });
  await dialog.getByRole('textbox').fill(peerId);
  await dialog.getByRole('button', { name: 'Connect' }).click();
  await expect(dialog).toHaveCount(0);
}

test('two participants complete a call, see video, chat, and hang up', async ({ browser }) => {
  const caller = await openParticipant(browser, 'caller');
  const callee = await openParticipant(browser, 'callee');
  try {
    expect(caller.id).not.toBe(callee.id);
    await expect(participantFooter(caller.page)).toHaveText('0 participants');

    // The caller connects by peer id through File > Connect...
    await connectTo(caller.page, callee.id);

    // The callee sees the Caller ID dialog and accepts.
    const dialog = callee.page.getByRole('alertdialog');
    await expect(dialog.getByText('Incoming call')).toBeVisible();
    await dialog.getByRole('button', { name: 'Accept' }).click();

    // Both sides show the other participant in the Participant List.
    await expect(participantFooter(caller.page)).toHaveText('1 participant');
    await expect(participantFooter(callee.page)).toHaveText('1 participant');

    // Frames arrive on both sides.
    await expect.poll(() => remoteFrameHasPixels(caller.page)).toBe(true);
    await expect.poll(() => remoteFrameHasPixels(callee.page)).toBe(true);

    // A chat message crosses the data channel and appears as "Name: message" in the Chat Window.
    // Enter submits the entry line.
    const input = caller.page.getByLabel('Message', { exact: true });
    await input.fill('hello over the wire');
    await input.press('Enter');
    await expect(callee.page.getByRole('log', { name: 'Chat transcript' })).toContainText(
      'hello over the wire',
    );

    // Hang Up returns both sides to an empty Participant List.
    await chooseMenuItem(caller.page, 'File', 'Hang Up');
    await expect(participantFooter(caller.page)).toHaveText('0 participants');
    await expect(participantFooter(callee.page)).toHaveText('0 participants');
  } finally {
    await caller.context.close();
    await callee.context.close();
  }
});

test('a third caller is refused with the Reflector Message dialog (Requirement 2.5)', async ({ browser }) => {
  const caller = await openParticipant(browser, 'caller');
  const callee = await openParticipant(browser, 'callee');
  const third = await openParticipant(browser, 'third');
  try {
    await connectTo(caller.page, callee.id);
    await callee.page.getByRole('alertdialog').getByRole('button', { name: 'Accept' }).click();
    await expect(participantFooter(callee.page)).toHaveText('1 participant');

    // The callee has no free slot, so the third party's offer is declined and the callee sees the refusal.
    await connectTo(third.page, callee.id);
    const reflector = callee.page.getByRole('alertdialog', { name: 'Reflector Message' });
    await expect(reflector).toContainText('Sorry, maximum number of users exceeded.');

    // OK is the default button: Enter dismisses the dialog and the first call stays up.
    await reflector.getByRole('button', { name: 'OK' }).press('Enter');
    await expect(reflector).toHaveCount(0);
    await expect(participantFooter(callee.page)).toHaveText('1 participant');
  } finally {
    await caller.context.close();
    await callee.context.close();
    await third.context.close();
  }
});
