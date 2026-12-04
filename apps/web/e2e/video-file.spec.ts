import { expect, test } from '@playwright/test';
import { chooseMenuItem } from './menu';
import { canRecordWebm, generateTestVideo } from './generate-test-video';

/** Requirements 1.2, 1.3, 1.11: a test-time recorded clip becomes the Local_Window source. */
test('a generated WebM chosen through the file chooser becomes the local source', async ({ browser }) => {
  const context = await browser.newContext({ permissions: ['camera', 'microphone'] });
  const page = await context.newPage();
  await page.goto('/');
  test.skip(!(await canRecordWebm(page)), 'MediaRecorder cannot record video/webm in this browser');

  const video = await generateTestVideo(page, { durationMs: 2000, name: 'test-clip.webm' });
  expect(video.buffer.length).toBeGreaterThan(1000);
  // EBML header of a WebM/Matroska file
  expect([...video.buffer.subarray(0, 4)]).toEqual([0x1a, 0x45, 0xdf, 0xa3]);

  await chooseMenuItem(page, 'Edit', 'Local Window...');
  const local = page.getByTestId('window-local');
  const videoWindow = page.getByTestId('window-video');
  const chooserPromise = page.waitForEvent('filechooser');
  await local.getByRole('button', { name: 'Use Video File...' }).click();
  await (await chooserPromise).setFiles(video);

  await expect(local.getByText('Source: test-clip.webm')).toBeVisible({ timeout: 15_000 });
  await expect(videoWindow).toContainText('test-clip.webm');
  // Without a call the chosen file is only validated (Requirement 1.9) and the local canvas stays
  // empty, so prove that the recorded bytes decode into non-blank frames in the same browser.
  const colours = await page.evaluate(async (b64: string) => {
    const bin = atob(b64);
    const bytes = Uint8Array.from(bin, (ch) => ch.charCodeAt(0));
    const el = document.createElement('video');
    el.muted = true;
    el.src = URL.createObjectURL(new Blob([bytes], { type: 'video/webm' }));
    await el.play();
    await new Promise((r) => setTimeout(r, 300));
    const c = document.createElement('canvas');
    c.width = 160;
    c.height = 120;
    const ctx = c.getContext('2d');
    if (!ctx) return 0;
    ctx.drawImage(el, 0, 0, c.width, c.height);
    const d = ctx.getImageData(0, 0, c.width, c.height).data;
    const seen = new Set<number>();
    for (let i = 0; i < d.length; i += 4) seen.add(((d[i] as number) << 16) | ((d[i + 1] as number) << 8) | (d[i + 2] as number));
    return seen.size;
  }, video.buffer.toString('base64'));
  expect(colours).toBeGreaterThan(1);
  await context.close();
});
