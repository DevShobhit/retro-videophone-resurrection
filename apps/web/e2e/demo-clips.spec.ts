import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { expect, test, type Page } from '@playwright/test';
import { chooseMenuItem } from './menu';

/**
 * Requirements 30.16, 30.17, 30.20, 30.21: Demo Mode with the prepared clips from `pnpm demo:prepare`.
 * Runs only when `apps/web/public/demo/clips.json` exists. Stays on the page origin: no signaling,
 * `/restore/*` or `/ice` request, only GETs of `/`, assets and `/demo/*`.
 */
const CLIPS_JSON = fileURLToPath(new URL('../public/demo/clips.json', import.meta.url));
const HAVE_CLIPS = existsSync(CLIPS_JSON);

interface ClipEntry {
  id: string;
  title: string;
  attribution_text: string;
}
const clips: ClipEntry[] = HAVE_CLIPS ? (JSON.parse(readFileSync(CLIPS_JSON, 'utf8')) as { clips: ClipEntry[] }).clips : [];
const DEFAULT_REMOTE = 'nasa-apollo13-splashdown';

/** Persisted settings with restoration on and Side_By_Side, read by the settings store on load. */
const SETTINGS = {
  state: { restorationEnabled: true, viewMode: 'Side_By_Side' },
  version: 1,
};

/** Hash of the canvas pixels inside the window with this test id, or null while it is empty. */
async function canvasStats(page: Page, windowId: string): Promise<{ hash: number; colours: number; uniform: boolean } | null> {
  return page.getByTestId(`window-${windowId}`).locator('canvas').first().evaluate((c: HTMLCanvasElement) => {
    const ctx = c.getContext('2d');
    if (!ctx || c.width === 0) return null;
    const d = ctx.getImageData(0, 0, c.width, c.height).data;
    const seen = new Set<number>();
    let hash = 0;
    for (let i = 0; i < d.length; i += 4) {
      const v = ((d[i] as number) << 16) | ((d[i + 1] as number) << 8) | (d[i + 2] as number);
      seen.add(v >> 3);
      hash = (Math.imul(hash, 31) + v) | 0;
    }
    return { hash, colours: seen.size, uniform: seen.size <= 1 };
  });
}

/**
 * The colour bars and grey ramp of the test pattern give 8 bar colours plus ramp greys. A clip frame
 * is not that: compare against the pattern's exact first row of bars (white, yellow, cyan, green...).
 */
async function looksLikePattern(page: Page, windowId: string): Promise<boolean> {
  return page.getByTestId(`window-${windowId}`).locator('canvas').first().evaluate((c: HTMLCanvasElement) => {
    const ctx = c.getContext('2d');
    if (!ctx || c.width === 0) return true;
    const w = c.width;
    const bars = [
      [255, 255, 255],
      [255, 255, 0],
      [0, 255, 255],
      [0, 255, 0],
      [255, 0, 255],
      [255, 0, 0],
      [0, 0, 255],
      [0, 0, 0],
    ];
    const row = ctx.getImageData(0, 4, w, 1).data;
    return bars.every((b, i) => {
      const x = Math.floor(((i + 0.5) * w) / bars.length);
      return b.every((v, k) => Math.abs((row[x * 4 + k] as number) - v) <= 8);
    });
  });
}

async function waitForChange(page: Page, windowId: string, from: number | null): Promise<number> {
  let hash = from;
  await expect
    .poll(async () => {
      hash = (await canvasStats(page, windowId))?.hash ?? null;
      return hash !== null && hash !== from;
    }, { timeout: 15_000, intervals: [250] })
    .toBe(true);
  return hash as number;
}

test.describe('demo clips', () => {
  test.skip(!HAVE_CLIPS, 'apps/web/public/demo/clips.json is missing: run `pnpm demo:prepare` to enable the clip spec');

  test('plays clips, restores them locally and stays on the page origin', async ({ page, baseURL }) => {
    test.setTimeout(120_000);
    const origin = new URL(baseURL ?? 'http://127.0.0.1:14173').origin;
    const requests: { url: string; method: string }[] = [];
    const sockets: string[] = [];
    page.on('request', (r) => requests.push({ url: r.url(), method: r.method() }));
    page.on('websocket', (ws) => sockets.push(ws.url()));
    await page.addInitScript((s) => {
      if (!localStorage.getItem('rvr.settings')) localStorage.setItem('rvr.settings', JSON.stringify(s));
    }, SETTINGS);
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto('/?demo=1');
    await page.evaluate(() => document.fonts.ready);
    await page.getByTestId('demo-label').waitFor();

    // Side_By_Side: remote authentic and restored windows are both open.
    await expect(page.getByTestId('window-restored')).toBeVisible();
    await expect(page.getByTestId('window-remote')).toBeVisible();

    // The default remote clip is checked in File > Demo Clip.
    const first = clips.find((c) => c.id === DEFAULT_REMOTE) ?? clips[0]!;
    const second = clips.find((c) => c.id !== first.id)!;
    const bar = page.getByRole('menubar', { name: 'Menu bar' });
    await bar.getByRole('menuitem', { name: 'File', exact: true }).click();
    const fileMenu = page.getByRole('menu', { name: 'File' });
    await expect(fileMenu.getByRole('menuitemradio', { name: first.title })).toBeChecked();
    await page.keyboard.press('Escape');

    // The remote (authentic) canvas holds clip pixels, not the test pattern, and changes over time.
    await expect
      .poll(async () => {
        const s = await canvasStats(page, 'remote');
        return s !== null && !s.uniform && !(await looksLikePattern(page, 'remote'));
      }, { timeout: 30_000, intervals: [250] })
      .toBe(true);
    const h1 = (await canvasStats(page, 'remote'))!.hash;
    const h2 = await waitForChange(page, 'remote', h1);

    // The Restored window shows frames with a Lag value and a non-zero frame rate.
    const strip2 = page.getByTestId('window-restored').getByTestId('video-strip-2');
    await expect(strip2).toContainText(/Lag \d+\.\ds/, { timeout: 30_000 });
    await expect
      .poll(async () => {
        const text = (await page.getByTestId('window-restored').getByTestId('video-strip-1').textContent()) ?? '';
        const m = /([\d.]+)\s*fps/.exec(text);
        return m ? Number(m[1]) : 0;
      }, { timeout: 30_000, intervals: [500] })
      .toBeGreaterThan(0);
    await expect
      .poll(async () => (await canvasStats(page, 'restored'))?.uniform, { timeout: 30_000, intervals: [250] })
      .toBe(false);

    // Switching clips changes the picture.
    await bar.getByRole('menuitem', { name: 'File', exact: true }).click();
    await page.getByRole('menu', { name: 'File' }).getByRole('menuitemradio', { name: second.title }).click();
    await bar.getByRole('menuitem', { name: 'File', exact: true }).click();
    await expect(page.getByRole('menu', { name: 'File' }).getByRole('menuitemradio', { name: second.title })).toBeChecked();
    await page.keyboard.press('Escape');

    // Demo Clip Info shows the attribution text of the playing clips.
    await chooseMenuItem(page, 'File', 'Demo Clip Info...');
    const info = page.getByRole('region', { name: 'Demo Clip Info' });
    await expect(info).toContainText(second.attribution_text);
    const local = clips.find((c) => c.id === 'nasa-apollo11-prelaunch');
    if (local) await expect(info).toContainText(local.attribution_text);
    await expect(info).not.toContainText(first.attribution_text);
    await page.mouse.move(1279, 799);
    // The picture after the switch differs from the one before it.
    await expect
      .poll(async () => {
        const s = await canvasStats(page, 'remote');
        return s !== null && s.hash !== h1 && s.hash !== h2;
      }, { timeout: 30_000, intervals: [250] })
      .toBe(true);

    // Same-origin GETs of `/`, assets and `/demo/*` only.
    expect(sockets, 'no WebSocket opened').toEqual([]);
    const network = requests.filter((r) => !/^(data|blob):/.test(r.url));
    expect(network.some((r) => new URL(r.url).pathname.startsWith('/demo/'))).toBe(true);
    for (const r of network) {
      const u = new URL(r.url);
      expect(u.origin, `request ${r.url} stays on the page origin`).toBe(origin);
      expect(r.method, `request ${r.url} is a GET`).toBe('GET');
      expect(u.pathname, `request ${r.url} is not an API call`).not.toMatch(/^\/(restore|ice)(\/|$)/);
    }
  });
});
