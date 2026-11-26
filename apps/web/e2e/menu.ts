import type { Page } from '@playwright/test';
/** Chooses an item from the Mac menu bar, for example `chooseMenuItem(page, 'File', 'Phone Book...')`. */
export async function chooseMenuItem(page: Page, menu: string, item: string): Promise<void> {
  const bar = page.getByRole('menubar', { name: 'Menu bar' });
  await bar.getByRole('menuitem', { name: menu, exact: true }).click();
  await page.getByRole('menu', { name: menu }).getByRole('menuitem', { name: item }).click();
}
