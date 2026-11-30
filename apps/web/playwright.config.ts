import { defineConfig, devices } from '@playwright/test';

/**
 * Two-browser smoke test (Requirement 26.4). Everything stays on the loopback interface:
 * the Python server and a Vite preview of the production build run as `webServer` entries.
 * Run it with `pnpm exec playwright test --config apps/web/playwright.config.ts` (see docs/e2e-web.md).
 */
const SERVER_PORT = Number(process.env['E2E_SERVER_PORT'] ?? 18080);
const WEB_PORT = Number(process.env['E2E_WEB_PORT'] ?? 14173);
const HOST = '127.0.0.1';
/** Optional override for a Chromium binary that does not match the installed Playwright revision. */
const CHROMIUM_PATH = process.env['E2E_CHROMIUM_PATH'];
const WEB_ORIGIN = `http://${HOST}:${WEB_PORT}`;
const SERVER_HTTP = `http://${HOST}:${SERVER_PORT}`;
/** Fixed, non-secret value for the loopback test server only. */
const E2E_SIGNING_SECRET = 'e2e-test-signing-secret-0123456789abcdef';
const SERVER_WS = `ws://${HOST}:${SERVER_PORT}`;

export default defineConfig({
  testDir: './e2e',
  testMatch: '**/*.spec.ts',
  fullyParallel: false,
  workers: 1,
  retries: 0,
  timeout: 60_000,
  expect: { timeout: 20_000, toHaveScreenshot: { maxDiffPixels: 0, animations: 'disabled' } },
  outputDir: './dist/e2e-results',
  // Baselines of our own UI (never docs/ui-reference/). One folder, no per-platform suffix: the
  // fonts are bundled bitmap fonts, so Chromium renders them the same on every OS.
  snapshotPathTemplate: '{testDir}/__screenshots__/{arg}{ext}',
  reporter: [['list']],
  use: {
    baseURL: WEB_ORIGIN,
    trace: 'retain-on-failure',
    permissions: ['camera', 'microphone'],
    launchOptions: {
      ...(CHROMIUM_PATH ? { executablePath: CHROMIUM_PATH } : {}),
      args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'],
    },
  },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }],
  webServer: [
    {
      // No provider is configured, so restoration is unavailable and the call runs on the live signal.
      command: `uv run python -m uvicorn rvr_server.app:create_app --factory --host ${HOST} --port ${SERVER_PORT} --ws websockets-sansio --workers 1 --no-access-log`,
      cwd: '../server',
      url: `${SERVER_HTTP}/healthz`,
      reuseExistingServer: false,
      timeout: 60_000,
      env: {
        APP_ENV: 'development',
        SIGNING_SECRET: E2E_SIGNING_SECRET,
        // Parallel specs and the three-context refusal test must not hit a per-IP cap refusal that
        // would hide the slot-full dialog. Server defaults stay unchanged.
        CONNECTION_CAP_PER_IP: '10',
        ICE_RATE_LIMIT_PER_MIN: '1000',
        ICE_RATE_LIMIT_BURST: '100',
        PORT: String(SERVER_PORT),
        ALLOWED_ORIGINS: WEB_ORIGIN,
      },
    },
    {
      // VITE_* values are baked in at build time. The STUN URL is a loopback address that never
      // answers: two contexts on one machine connect through host candidates, and the default
      // Google STUN server (used when VITE_STUN_URLS is empty) must not be contacted.
      command: `pnpm exec vite build --outDir dist/e2e && pnpm exec vite preview --outDir dist/e2e --host ${HOST} --port ${WEB_PORT} --strictPort`,
      url: WEB_ORIGIN,
      reuseExistingServer: false,
      timeout: 180_000,
      env: {
        VITE_SIGNALING_URL: SERVER_WS,
        VITE_PROXY_URL: SERVER_HTTP,
        VITE_STUN_URLS: `stun:${HOST}:9`,
      },
    },
  ],
});
