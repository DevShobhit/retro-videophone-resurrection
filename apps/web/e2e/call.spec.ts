import { chooseMenuItem } from './menu';
import { canRecordWebm, generateTestVideo } from './generate-test-video';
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

/** File > Connect...: type the Participant ID into the Mac modal and press the default Connect button. */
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

    // The caller connects by Participant ID through File > Connect...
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

/** 16x12 luma thumbnail of the remote canvas (nearest sampling), or null while it is empty. */
async function remoteThumb(page: Page): Promise<number[] | null> {
  return page.evaluate(() => {
    const canvas = document.querySelector<HTMLCanvasElement>('[data-direction="receiving"] canvas');
    const ctx = canvas?.getContext('2d');
    if (!canvas || !ctx || canvas.width === 0 || canvas.height === 0) return null;
    const out: number[] = [];
    for (let y = 0; y < 12; y += 1) {
      for (let x = 0; x < 16; x += 1) {
        const d = ctx.getImageData(
          Math.floor(((x + 0.5) * canvas.width) / 16),
          Math.floor(((y + 0.5) * canvas.height) / 12),
          1,
          1,
        ).data;
        out.push(0.299 * (d[0] ?? 0) + 0.587 * (d[1] ?? 0) + 0.114 * (d[2] ?? 0));
      }
    }
    return out;
  });
}
const distance = (a: number[], b: number[]): number =>
  a.reduce((sum, v, i) => sum + Math.abs(v - (b[i] ?? 0)), 0) / a.length;
/** Largest thumbnail distance between any two snapshots taken `gapMs` apart. */
async function motion(page: Page, samples = 6, gapMs = 150): Promise<number> {
  const thumbs: number[][] = [];
  for (let i = 0; i < samples; i += 1) {
    const t = await remoteThumb(page);
    if (t) thumbs.push(t);
    await page.waitForTimeout(gapMs);
  }
  let max = 0;
  for (const a of thumbs) for (const b of thumbs) max = Math.max(max, distance(a, b));
  return max;
}
/** Requirement 1: the caller sends a looping video file, before and during the call, and can switch back. */
test('a video file replaces the camera for the far end, then the camera returns (Requirement 1)', async ({ browser }) => {
  const caller = await openParticipant(browser, 'caller');
  const callee = await openParticipant(browser, 'callee');
  const origins = new Set<string>();
  const urls: string[] = [];
  for (const p of [caller.page, callee.page]) {
    p.on('request', (r) => {
      const u = new URL(r.url());
      if (u.protocol === 'http:' || u.protocol === 'https:') {
        origins.add(u.origin);
        urls.push(r.url());
      }
    });
  }
  try {
    test.skip(!(await canRecordWebm(caller.page)), 'MediaRecorder cannot record video/webm in this browser');
    const video = await generateTestVideo(caller.page, { durationMs: 1500, name: 'test-clip.webm' });
    // Before the call: the Local window button opens the chooser (Requirement 1.3).
    await chooseMenuItem(caller.page, 'Edit', 'Local Window...');
    const local = caller.page.getByTestId('window-local');
    const chooser = caller.page.waitForEvent('filechooser');
    await local.getByRole('button', { name: 'Use Video File...' }).click();
    await (await chooser).setFiles(video);
    await expect(local.getByText('Source: test-clip.webm')).toBeVisible({ timeout: 15_000 });
    await expect(caller.page.getByTestId('window-video')).toContainText('test-clip.webm');
    // The Remote_Window exists only once the call connects (Requirement 2.2).
    await expect(callee.page.getByTestId('window-remote')).toBeHidden();
    await connectTo(caller.page, callee.id);
    await callee.page.getByRole('alertdialog').getByRole('button', { name: 'Accept' }).click();
    await expect(participantFooter(callee.page)).toHaveText('1 participant');
    await expect(callee.page.getByTestId('window-remote')).toBeVisible();
    await expect.poll(() => remoteFrameHasPixels(callee.page)).toBe(true);
    // The looping file's pattern moves on the callee's remote canvas.
    await expect.poll(() => motion(callee.page), { timeout: 20_000 }).toBeGreaterThan(8);
    const fileThumb = await remoteThumb(callee.page);
    // The far end receives audio: the callee's output VU meter lights (speaker unmuted).
    const meter = callee.page.getByRole('meter', { name: 'Output level' });
    await expect
      .poll(async () => Number(await meter.getAttribute('aria-valuenow')), { timeout: 20_000 })
      .toBeGreaterThan(0);
    // The file keeps looping past its 1.5 s length.
    await callee.page.waitForTimeout(2500);
    expect(await motion(callee.page)).toBeGreaterThan(8);
    // Switching back during the call restores the fake camera (Requirement 1.8).
    await chooseMenuItem(caller.page, 'Edit', 'Use Camera and Microphone');
    await expect(local.getByText('Source: test-clip.webm')).toHaveCount(0);
    await expect(caller.page.getByTestId('window-video')).not.toContainText('test-clip.webm');
    await caller.page.waitForTimeout(1500);
    const camThumb = await remoteThumb(callee.page);
    expect(fileThumb).not.toBeNull();
    expect(camThumb).not.toBeNull();
    // The camera picture differs from the file pattern.
    expect(distance(fileThumb as number[], camThumb as number[])).toBeGreaterThan(8);
    await expect(callee.page.getByRole('meter', { name: 'Output level' })).toBeVisible();
    // Switching to the file again during the call works (Requirement 1.10).
    const chooser2 = caller.page.waitForEvent('filechooser');
    await chooseMenuItem(caller.page, 'Edit', 'Use Video File...');
    await (await chooser2).setFiles(video);
    await expect(caller.page.getByTestId('window-video')).toContainText('test-clip.webm', { timeout: 15_000 });
    await expect(participantFooter(callee.page)).toHaveText('1 participant');
    await expect.poll(() => motion(callee.page), { timeout: 20_000 }).toBeGreaterThan(8);
    // Hang up closes the Remote_Window (Requirement 2.3).
    await chooseMenuItem(caller.page, 'File', 'Hang Up');
    await expect(participantFooter(callee.page)).toHaveText('0 participants');
    await expect(callee.page.getByTestId('window-remote')).toBeHidden();
    // The file never travelled over the network: only the app origin and the signaling server were contacted.
    expect(urls.filter((u) => u.includes('test-clip'))).toEqual([]);
    const allowed = new Set([`http://127.0.0.1:${process.env['E2E_WEB_PORT'] ?? 14173}`, `http://127.0.0.1:${process.env['E2E_SERVER_PORT'] ?? 18080}`]);
    expect([...origins].filter((o) => !allowed.has(o))).toEqual([]);
  } finally {
    await caller.context.close();
    await callee.context.close();
  }
});
