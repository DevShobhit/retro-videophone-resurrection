# Deploying the frontend to Vercel

The frontend (`apps/web`) is a static Vite build served by Vercel (Requirements 23.1, 23.3). The signaling and restoration service runs separately as a Python container on Fly.io or Render, because WebSockets need a long-running host.

## Project settings

`vercel.json` at the repository root sets everything. Leave the Vercel "Root Directory" at the repository root so the pnpm workspace and Turborepo resolve.

| Field | Value |
| --- | --- |
| `installCommand` | `pnpm install --frozen-lockfile` |
| `buildCommand` | `pnpm turbo run build --filter=@rvr/web` |
| `outputDirectory` | `apps/web/dist` |
| `rewrites` | every path falls back to `/index.html` (single-page app). Files that exist, such as `/assets/*`, are served first. |

The filter uses the package name `@rvr/web` (the name in `apps/web/package.json`). The task text says `--filter=web`, which would not match that name.

The web `build` script runs `postbuild` checks (`verify-no-secrets`, `verify-bundle-split`). A failed check fails the deploy.

## Environment variables

Set these in the Vercel project (Production and Preview). They are public and end up in the bundle, so never put a secret in them. See `apps/web/.env.example`.

| Name | Meaning |
| --- | --- |
| `VITE_SIGNALING_URL` | Signaling_Server base URL, `wss://<host>` |
| `VITE_PROXY_URL` | Restoration_Proxy base URL, `https://<host>` |
| `VITE_STUN_URLS` | Comma-separated STUN URLs (optional) |

Provider keys and `TURN_SHARED_SECRET` belong only on the server host. The browser gets TURN credentials from `GET /ice`.

## Security headers and CSP

`vercel.json` cannot read environment variables or contain comments, so the `Content-Security-Policy` is a static string. What each part allows:

- `script-src 'self' 'wasm-unsafe-eval'`: bundled scripts only. The WASM allowance covers libraries that compile WebAssembly. Remove it if the built app does not need it.
- `worker-src 'self' blob:`: Web Workers and the AudioWorklet module. `AudioWorklet.addModule` is governed by `script-src` (and `worker-src` in some browsers), so the worklet file must be a same-origin bundled asset or a `blob:` URL.
- `style-src 'self' 'unsafe-inline'`: Excalidraw, Radix, and sonner inject inline styles.
- `font-src 'self' data: https:`: Excalidraw loads its fonts at runtime and by default fetches them from a CDN. To tighten this, self-host the fonts (set `window.EXCALIDRAW_ASSET_PATH`) and drop `https:`.
- `img-src 'self' data: blob:`, `media-src 'self' blob: mediastream:`: canvas snapshots, video, and camera streams.
- `connect-src 'self' https: wss: blob: data:`: the signaling WebSocket and the proxy fetches. Hosts are deliberately not named, because they are unknown until the server is deployed. After deploying, replace `https: wss:` with the exact origins, for example `https://rvr-server.fly.dev wss://rvr-server.fly.dev`, plus the STUN/TURN-related origins if any are fetched over HTTP. WebRTC media and STUN/TURN traffic is not governed by `connect-src`.
- `frame-ancestors 'none'`, `object-src 'none'`: no embedding, no plugins.

`Permissions-Policy` allows camera and microphone for the app's own origin only.

Not verified offline: the exact Vercel schema URL and header behavior were written from knowledge of the documented `vercel.json` fields (`installCommand`, `buildCommand`, `outputDirectory`, `rewrites`, `headers`). The CSP has not been tested against a real build, since the app entry (task 19.2) does not exist yet. Check the browser console for CSP violations after the first deploy.
