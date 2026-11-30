import { expect, test } from '@playwright/test';

/** Requirements 29.51, 30.2: Demo Mode makes no network request beyond the static page assets. */
test('?demo=1 makes no signaling, /restore/* or /ice request', async ({ page, baseURL }) => {
  const origin = new URL(baseURL ?? 'http://127.0.0.1:14173').origin;
  const requests: string[] = [];
  const sockets: string[] = [];
  page.on('request', (r) => requests.push(r.url()));
  page.on('websocket', (ws) => sockets.push(ws.url()));

  await page.goto('/?demo=1');
  await page.evaluate(() => document.fonts.ready);
  // The "Demo" label in the menu bar and the demo participants show Demo Mode is on.
  await expect(page.getByRole('menubar', { name: 'Menu bar' })).toContainText('Demo');
  await expect(page.getByRole('region', { name: 'Participants' })).toBeVisible();
  // Give lazy connections (signaling reconnects, restoration polling) time to show up.
  await page.waitForTimeout(2_000);

  expect(sockets, 'no WebSocket opened').toEqual([]);
  const network = requests.filter((u) => !/^(data|blob):/.test(u));
  expect(network.length).toBeGreaterThan(0);
  for (const url of network) {
    const { origin: o, pathname } = new URL(url);
    expect(o, `request ${url} stays on the page origin`).toBe(origin);
    expect(pathname, `request ${url} is not an API call`).not.toMatch(/^\/(restore|ice)(\/|$)/);
  }
});

/** Requirement 30.21: `clips=off` (the screenshot specs) never touches `/demo/`, with or without prepared clips. */
test('?demo=1&clips=off&pattern=static makes no /demo/ request', async ({ page }) => {
  const paths: string[] = [];
  page.on('request', (r) => paths.push(new URL(r.url()).pathname));
  await page.goto('/?demo=1&clips=off&pattern=static');
  await page.getByTestId('demo-label').waitFor();
  await page.waitForTimeout(1_000);
  expect(paths.filter((p) => p.startsWith('/demo/'))).toEqual([]);
});
