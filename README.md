# Retro Videophone Resurrection

A browser videophone that recreates the 1990s Macintosh CU-SeeMe experience. Two people call each other directly over WebRTC, with retro video (4-bit grayscale or 24-bit colour) and LPC-10 voice. An optional AI "restored" view shows a cleaned-up version of the incoming picture a little later, and falls back to the original signal when the restoration is too slow. The interface is a System 7 style desktop with a Classic gray theme and a Halloween theme.

Built for the Kiroween hackathon.

## Features

- Two-party calls over WebRTC. Video and voice are never delayed by restoration work.
- Retro video encoding and an LPC-10 vocoder in TypeScript (AudioWorklet).
- A restored view from a hosted AI provider, proxied by the server. The browser never calls the provider or sees its keys. The view lags by up to the latency budget (3 s by default) and falls back to the original signal.
- Mac-style windows you can drag and resize: video windows, Audio, Chat Window, Participant List, Phone Book, Picture Adjust, Transmission, Local and an Excalidraw whiteboard.
- Hide or show a participant's video from the Participant List.
- Use a video file from your computer instead of the camera and microphone. The file never leaves your machine except as the call stream.
- Phone Book stored in IndexedDB.
- Demo Mode (`?demo=1`) with fictional data and no network requests, optionally playing curated public-domain NASA clips.

## Repository layout

```
apps/web        React + Vite client (@rvr/web)
apps/server     FastAPI signaling server and restoration proxy (Python 3.13)
packages/core   shared TypeScript logic (@rvr/core)
packages/contracts  TypeScript types and schemas generated from the server models
scripts         dependency audit, theme CSS generator, demo clip preparation
docs            deployment, e2e and install notes
.kiro/specs     requirements, design and tasks for each feature
```

## Requirements

- Node.js 24 or newer and pnpm
- Python 3.13 and [uv](https://docs.astral.sh/uv/)
- ffmpeg, only for `pnpm demo:prepare` and the dataset tools

## Getting started

```sh
pnpm install
cd apps/server && uv sync --all-extras && cd ../..
```

Copy the example settings and fill in what you need:

- `apps/server/.env.example` to `apps/server/.env`
- `apps/web/.env.example` to `apps/web/.env`

Never commit a real `.env` file.

Start the server (development mode, docs at `/docs`):

```sh
cd apps/server && uv run python -m rvr_server
```

Start the web app in another terminal:

```sh
pnpm --filter @rvr/web dev
```

Open the printed URL in two browser windows to call yourself, or add `?demo=1` to try Demo Mode without the server.

### Demo clips (optional)

`pnpm demo:prepare` converts the curated clips in `apps/server/build/curated` into small WebM files in `apps/web/public/demo` (git-ignored). Demo Mode then plays them instead of the test pattern.

## Common commands

Run from the repository root:

| Command | What it does |
| --- | --- |
| `pnpm build` | Build all packages |
| `pnpm typecheck` | Type-check all packages |
| `pnpm lint` | Lint all packages |
| `pnpm test` | Run the unit and property tests |
| `pnpm gen:contracts` | Regenerate the contract types after changing server models |
| `pnpm audit:deps` | Check dependencies against the project's dependency policy |
| `pnpm --filter @rvr/web exec playwright test` | Run the end-to-end tests (see `docs/e2e-web.md`) |

Server checks, from `apps/server`: `uv run pytest`, `uv run ruff check .`, `uv run mypy`.

## Deployment

- Frontend: static build on Vercel, see `docs/deploy-frontend.md`.
- Server: container on Fly.io or Render, see `docs/deploy-server.md`. Production needs `APP_ENV=production` (the default) and a `SIGNING_SECRET`.

## Security

The server issues short-lived session tokens on signaling connect, requires them on `/ice`, rate-limits signaling and `/ice`, caps connections, and disables the API docs in production. See the "Security notes" section of `docs/deploy-server.md` for the details and the accepted remaining risks.

## Media credits

The demo clips come from NASA and the Internet Archive NASA collection. Each clip's licence and attribution are listed in Demo Mode under File > Demo Clip Info and in `apps/server/build/curated/manifest.json`.

## License

[MIT](LICENSE)
