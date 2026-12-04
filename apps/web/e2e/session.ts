import { expect, type Browser, type Page } from '@playwright/test';

/** Opens a browser context on fake media and waits until the signaling server accepted it. */
export async function openParticipant(browser: Browser, label = 'page') {
  const context = await browser.newContext({ permissions: ['camera', 'microphone'] });
  const page = await context.newPage();
  page.on('console', (m) => {
    if (m.type() === 'error' || m.type() === 'warning') console.log(`[${label}] ${m.type()}: ${m.text()}`);
  });
  page.on('pageerror', (e) => console.log(`[${label}] pageerror: ${e.message}`));
  await page.goto('/');
  await expect(page.getByRole('status', { name: 'Signaling status' })).toHaveText('Online');
  // The own Participant ID is only exposed in the screen-reader status header; the UI has no visible field for it.
  const id = (await page.locator('header[aria-label="Status"] strong').innerText()).trim();
  return { context, page, id };
}

/** The Participant List footer is the visible call indicator ("1 participant" while a call is up). */
export const participantFooter = (page: Page) =>
  page.getByRole('region', { name: 'Participants' }).getByRole('status');
