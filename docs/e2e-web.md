# Two-browser smoke test (task 19.5, Requirement 26.4)

`apps/web/e2e/call.spec.ts` opens two Chromium contexts against a real server and a built copy of the web app. It runs a full call on Chromium's fake camera and microphone: connect by peer id through File > Connect..., accept in the Caller ID dialog, both Participant Lists show "1 participant", the remote video canvas holds non-black pixels, a public chat message crosses the data channel, and Hang Up empties both Participant Lists. A second test has a third browser call a busy participant and expects the "Reflector Message" dialog with "Sorry, maximum number of users exceeded.". `demo.spec.ts` loads `/?demo=1` and checks that no WebSocket, `/restore/*` or `/ice` request, and no request outside the page origin, is made.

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

- `uv run python -m uvicorn rvr_server.app:create_app --factory --host 127.0.0.1 --port 18080 --ws websockets-sansio --workers 1` in `apps/server`, with `--no-access-log` (so no request URL is logged) and the environment `APP_ENV=development`, a fixed non-secret test `SIGNING_SECRET`, `CONNECTION_CAP_PER_IP=10`, `ICE_RATE_LIMIT_PER_MIN=1000`, `ICE_RATE_LIMIT_BURST=100` and `ALLOWED_ORIGINS=http://127.0.0.1:14173`. The raised caps keep parallel specs and the three-context refusal test from meeting a cap refusal that would hide the slot-full dialog. Server defaults are unchanged. No provider variable is set, so restoration is unavailable and the call shows the live signal. The test needs no keys.
- `vite build --outDir dist/e2e` then `vite preview` on port 14173, with `VITE_SIGNALING_URL=ws://127.0.0.1:18080`, `VITE_PROXY_URL=http://127.0.0.1:18080`, and `VITE_STUN_URLS=stun:127.0.0.1:9`. `dist/` is git-ignored.

Do not set `RESTORATION_PROVIDER` to an empty string in the environment: the server rejects it.

## Network

Everything uses 127.0.0.1. `buildIceServers` falls back to `stun:stun.l.google.com:19302` when `VITE_STUN_URLS` is empty or unset, so the config sets a loopback STUN URL that never answers. The two contexts connect through host candidates. The server returns no TURN entry.

## Notes

- Windows in the default layout overlap at the default viewport, so the spec sends chat with Enter instead of clicking Send.
- The own peer id has no visible field. `e2e/session.ts` reads it from the screen-reader status header; call state is read from the visible Participant List footer.
- Task 21.1 replaced the font that Chromium rejected (`cmap: Range glyph reference too high`) with Pixel Operator.
- Failure traces are written to `apps/web/dist/e2e-results`.

## Demo clips (task 23.1, Requirements 30.10 to 30.13)
`pnpm demo:prepare` runs `scripts/demo-prepare.mjs`. It converts the curated clips with the local `ffmpeg` (VP9 video, Opus audio, 320x240, 20 s). Black borders baked into the source are detected with ffmpeg `cropdetect` over the 20 s window and cropped away first, so the 320x240 letterbox only adds the bars the picture needs. The crop is part of the options signature, so a changed crop re-converts) into `apps/web/public/demo/<id>.webm` and writes `apps/web/public/demo/clips.json`. Only clips with the licence `public-domain` or `CC0-1.0` are converted. The output directory is git-ignored and never committed, and the script uses no network.
- Prerequisites: `ffmpeg` with libvpx-vp9 and libopus on the PATH, and the curated dataset from task 16.13 in `apps/server/build/curated/` (`manifest.json` and `downloads/<id>/segment.mkv`).
- Options: `--curated-dir DIR` and `--out-dir DIR`, or the environment variables `DEMO_CURATED_DIR` and `DEMO_OUT_DIR`. For a git worktree without `build/`, point `--curated-dir` at the main checkout.
- A second run does nothing when each output is newer than its input and the ffmpeg options are unchanged (state in `.demo-prepare-state.json` in the output directory).
- A missing `ffmpeg`, curated directory, manifest, or clip file prints one line per problem and exits with status 1.
- CI does not run it. The Playwright clip test runs only when `apps/web/public/demo/clips.json` exists, and the screenshot baselines stay on the test pattern.

### Demo clips and the screenshot specs

With prepared clips in `apps/web/public/demo/`, `?demo=1` plays them. The screenshot and geometry specs open `/?demo=1&clips=off` (see `openDemo` in `apps/web/e2e/ui-helpers.ts`). The `clips=off` flag keeps the deterministic test pattern, makes no `/demo/` request and hides the File > Demo Clip group, so the baselines are the same with or without clips.
### Clip spec (task 23.5)
`apps/web/e2e/demo-clips.spec.ts` runs only when `apps/web/public/demo/clips.json` exists. Otherwise it is skipped with the reason "clips.json is missing: run `pnpm demo:prepare`". It stores `restorationEnabled` and Side_By_Side in `localStorage` before loading `/?demo=1`, checks the default remote clip in File > Demo Clip, and then expects that the remote canvas shows clip pixels (not the colour-bar pattern) and changes over time, that the Restored window shows `Lag N.Ns` and a non-zero fps, that choosing another clip changes the picture, and that Demo Clip Info shows the attribution text of the playing clips. It records every request and WebSocket: only same-origin GETs of `/`, assets and `/demo/*`. `vite build` copies `public/demo/` into `dist/e2e`, so a clip change needs a new build (Playwright rebuilds on each run).
### Deterministic screenshots (`?pattern=static`)
The animated test pattern has a moving marker. A screenshot taken a frame early or late differs by a few hundred pixels. `/?demo=1&pattern=static` draws one fixed frame (`STATIC_PATTERN_INDEX`, 25) instead of following the demo clock, and the fake restored view restores that same frame. `openDemo` in `apps/web/e2e/ui-helpers.ts` opens `/?demo=1&clips=off&pattern=static`, so all screenshot and geometry specs see identical pixels. Regenerate baselines only with `--update-snapshots`, never by editing PNG files.
