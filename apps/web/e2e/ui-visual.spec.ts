import { expect, test } from '@playwright/test';
import { chooseMenuItem } from './menu';
import { afterHangUp, openDemo, rectOf, WINDOW_KEYS } from './ui-helpers';
import type { Page } from '@playwright/test';

/**
 * Screenshot baselines of our own UI in Demo Mode (Requirements 29.37, 30.9). Baselines live in
 * `e2e/__screenshots__/`. The test pattern is frozen at one frame (`pattern=static` in `openDemo`) and the demo data is deterministic (fake page clock).
 * Nothing here is compared with the files in docs/ui-reference/.
 */
const VIEWPORTS = [
  { width: 1280, height: 800 },
  { width: 640, height: 400 },
] as const;
const THEMES = ['classic', 'halloween'] as const;

for (const vp of VIEWPORTS) {
  for (const theme of THEMES) {
    test(`demo desktop ${vp.width}x${vp.height} ${theme}`, async ({ page }) => {
      await openDemo(page, vp);
      if (theme === 'halloween') {
        await page.getByRole('menuitem', { name: 'Theme: Classic' }).click();
        await expect(page.getByRole('menuitem', { name: 'Theme: Halloween' })).toBeVisible();
      }
      // Move the pointer off the windows and drop focus so no hover or focus ring is drawn.
      await page.mouse.move(vp.width - 1, vp.height - 1);
      await page.evaluate(() => {
        (document.activeElement as HTMLElement | null)?.blur();
        return document.fonts.ready;
      });
      await expect(page).toHaveScreenshot(`desktop-${vp.width}x${vp.height}-${theme}.png`, {
        animations: 'disabled',
        caret: 'hide',
      });
    });
  }
}

test('demo menu open 1280x800 classic', async ({ page }) => {
  await openDemo(page, VIEWPORTS[0]);
  await page.getByRole('menubar', { name: 'Menu bar' }).getByRole('menuitem', { name: 'File', exact: true }).click();
  await page.mouse.move(1279, 799);
  await expect(page).toHaveScreenshot('menu-file-1280x800-classic.png', { animations: 'disabled', caret: 'hide' });
});

test('demo Phone Book window 1280x800 classic', async ({ page }) => {
  await openDemo(page, VIEWPORTS[0]);
  await chooseMenuItem(page, 'File', 'Phone Book...');
  await page.mouse.move(1279, 799);
  await page.evaluate(() => {
    (document.activeElement as HTMLElement | null)?.blur();
    return document.fonts.ready;
  });
  await expect(page).toHaveScreenshot('phonebook-1280x800-classic.png', { animations: 'disabled', caret: 'hide' });
});

const SHOT = { animations: 'disabled', caret: 'hide' } as const;
async function toHalloween(page: Page): Promise<void> {
  await page.getByRole('menuitem', { name: 'Theme: Classic' }).click();
  await expect(page.getByRole('menuitem', { name: 'Theme: Halloween' })).toBeVisible();
}
/** Pointer away, focus cleared, fonts ready: nothing hover- or focus-dependent is drawn. */
async function settle(page: Page, vp: { width: number; height: number }): Promise<void> {
  await page.mouse.move(vp.width - 1, vp.height - 1);
  await page.evaluate(() => {
    (document.activeElement as HTMLElement | null)?.blur();
    return document.fonts.ready;
  });
}
// Startup desktop without a call: after Hang Up the four call-independent windows remain (Requirements 2, 4.4).
for (const vp of VIEWPORTS) {
  for (const theme of THEMES) {
    test(`demo desktop after hang up ${vp.width}x${vp.height} ${theme}`, async ({ page }) => {
      await openDemo(page, vp);
      if (theme === 'halloween') await toHalloween(page);
      await afterHangUp(page);
      await settle(page, vp);
      await expect(page).toHaveScreenshot(`desktop-nocall-${vp.width}x${vp.height}-${theme}.png`, SHOT);
    });
  }
}
// Halloween Sprites in Demo Mode (Requirements 6.7, 6.11): audio panel, menu bar icon and window boxes.
test('demo Halloween sprites 1280x800', async ({ page }) => {
  await openDemo(page, VIEWPORTS[0]);
  await toHalloween(page);
  await settle(page, VIEWPORTS[0]);
  await expect(page).toHaveScreenshot('sprites-1280x800-halloween.png', SHOT);
});
test('demo Halloween Sprites in the Phone Book and Picture Adjust 1280x800', async ({ page }) => {
  await openDemo(page, VIEWPORTS[0]);
  await toHalloween(page);
  await chooseMenuItem(page, 'Edit', 'Picture Adjust...');
  await settle(page, VIEWPORTS[0]);
  await expect(page).toHaveScreenshot('sprites-picture-1280x800-halloween.png', SHOT);
});
// Simplified Phone Book (Requirements 5.1, 5.2, 5.13).
for (const theme of THEMES) {
  test(`demo simplified Phone Book 1280x800 ${theme}`, async ({ page }) => {
    await openDemo(page, VIEWPORTS[0]);
    if (theme === 'halloween') await toHalloween(page);
    await chooseMenuItem(page, 'File', 'Phone Book...');
    const book = page.getByRole('dialog', { name: /Phone Book/ }).or(page.getByTestId('window-phonebook')).first();
    await expect(book).toBeVisible();
    await expect(book.getByText('Participant ID', { exact: true }).first()).toBeVisible();
    for (const gone of ['Conference ID', 'Password', 'Send Video', 'Receive Video']) {
      await expect(book.getByText(gone), `${gone} is absent`).toHaveCount(0);
      await expect(book.getByLabel(gone), `${gone} field is absent`).toHaveCount(0);
    }
    await settle(page, VIEWPORTS[0]);
    await expect(page).toHaveScreenshot(`phonebook-simple-1280x800-${theme}.png`, SHOT);
  });
}
// Participant List with a hidden participant (Requirement 3).
for (const theme of THEMES) {
  test(`demo Participant List with a hidden participant 1280x800 ${theme}`, async ({ page }) => {
    await openDemo(page, VIEWPORTS[0]);
    if (theme === 'halloween') await toHalloween(page);
    await page.getByRole('button', { name: /^Hide video of / }).first().click();
    await expect(page.getByRole('button', { name: /^Show video of / })).toHaveCount(1);
    await settle(page, VIEWPORTS[0]);
    await expect(page).toHaveScreenshot(`participants-hidden-1280x800-${theme}.png`, SHOT);
  });
}
// Geometry does not depend on the theme (Requirement 10.6).
test('window geometry is identical in both themes', async ({ page }) => {
  await openDemo(page, VIEWPORTS[0]);
  const read = async () => {
    const out: Record<string, unknown> = {};
    for (const key of WINDOW_KEYS) out[key] = await rectOf(page.getByTestId(`window-${key}`));
    out.menubar = await rectOf(page.getByRole('menubar', { name: 'Menu bar' }));
    return out;
  };
  const classic = await read();
  await toHalloween(page);
  expect(await read()).toEqual(classic);
});
