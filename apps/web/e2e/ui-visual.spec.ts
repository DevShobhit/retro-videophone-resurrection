import { expect, test } from '@playwright/test';
import { chooseMenuItem } from './menu';
import { openDemo } from './ui-helpers';

/**
 * Screenshot baselines of our own UI in Demo Mode (Requirements 29.37, 30.9). Baselines live in
 * `e2e/__screenshots__/`. The test pattern and the demo data are deterministic (fake page clock).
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
  // Only the Phone Book window: it no longer covers the remote video, whose moving test-pattern marker
  // can be one frame apart after the menu interaction. The desktop baselines cover the other windows.
  await expect(page.getByTestId('window-phonebook')).toHaveScreenshot('phonebook-1280x800-classic.png', {
    animations: 'disabled',
    caret: 'hide',
  });
});
