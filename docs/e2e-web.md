# Two-browser smoke test (task 19.5, Requirement 26.4)

`apps/web/e2e/call.spec.ts` opens two Chromium contexts against a real server and a built copy of the web app. It runs a full call on Chromium's fake camera and microphone: add a contact, call by participant id, accept in the Caller ID dialog, both sides reach `Active`, the remote video canvas holds non-black pixels, a public chat message crosses the data channel, and Hang up returns both sides to idle.

## Run

From the repository root, after `pnpm install` and `uv sync --all-extras` in `apps/server`:

```
pnpm exec playwright install chromium   # once
pnpm exec playwright test --config apps/web/playwright.config.ts
```

There is no `test:e2e` script: the task list says later tasks never edit a `package.json`. The test is outside the Vitest `include` globs, so `pnpm turbo run test` never runs it. CI runs it in the `e2e` job.

`E2E_CHROMIUM_PATH` points Playwright at a Chromium binary that does not match the installed Playwright revision (for example `~/.cache/ms-playwright/chromium_headless_shell-1248/*/chrome-headless-shell`). `E2E_SERVER_PORT` (default 18080) and `E2E_WEB_PORT` (default 14173) change the loopback ports.

## What starts

Playwright's `webServer` starts two processes and stops them afterwards:

- `uv run python -m uvicorn rvr_server.app:create_app --factory --host 127.0.0.1 --port 18080 --ws websockets-sansio --workers 1` in `apps/server`, with `ALLOWED_ORIGINS=http://127.0.0.1:14173`. No provider variable is set, so restoration is unavailable and the call shows the live signal. The test needs no keys.
- `vite build --outDir dist/e2e` then `vite preview` on port 14173, with `VITE_SIGNALING_URL=ws://127.0.0.1:18080`, `VITE_PROXY_URL=http://127.0.0.1:18080`, and `VITE_STUN_URLS=stun:127.0.0.1:9`. `dist/` is git-ignored.

Do not set `RESTORATION_PROVIDER` to an empty string in the environment: the server rejects it.

## Network

Everything uses 127.0.0.1. `buildIceServers` falls back to `stun:stun.l.google.com:19302` when `VITE_STUN_URLS` is empty or unset, so the config sets a loopback STUN URL that never answers. The two contexts connect through host candidates. The server returns no TURN entry.

## Notes

- Windows in the default layout overlap at the default viewport, so the spec sends chat with Enter instead of clicking Send.
- Chromium logs `Failed to decode downloaded font: kenpixel-*.ttf` (`cmap: Range glyph reference too high`). The font file is invalid and the browser falls back to another font. The test does not depend on it.
- Failure traces are written to `apps/web/dist/e2e-results`.
