# Tech Stack

Monorepo: **pnpm workspaces + Turborepo** (Node >=24, pnpm). Python side managed with **uv**.

## Frontend (`apps/web`, `@rvr/web`)
- TypeScript, React 19, Vite, Tailwind CSS + shadcn/ui, Excalidraw (whiteboard), `idb` (IndexedDB), localStorage for layout/prefs.
- Canvas video (WebCodecs where available), Web Audio AudioWorklet, LPC-10 in TypeScript.
- Tests: Vitest, fast-check (property tests, >=100 runs), Testing Library, msw, fake-indexeddb, Playwright (e2e in `apps/web/e2e`).

## Server (`apps/server`, `@rvr/server`)
- Python >=3.13, FastAPI + uvicorn, pydantic v2 / pydantic-settings, structlog, aiohttp, websockets.
- Restoration adapters are built on `langchain-core` Runnables (retry/fallback); provider HTTP calls are written with aiohttp. LangChain/LangSmith tracing must stay disabled.
- Packages: `rvr_server` (app) and `rvr_eval` (PSNR/SSIM evaluation harness; optional `eval` extra with numpy, pillow, scikit-image).
- Tests: pytest, pytest-asyncio, Hypothesis, pytest-httpserver, schemathesis.
- Lint/type: ruff (line length 100, rules E,F,I,UP,B,TID), mypy `strict`.

## Shared packages
- `packages/contracts` (`@rvr/contracts`): TypeScript types generated from the Python pydantic models (`openapi.json`, `signaling.schema.json`, `src/api.d.ts`). Never hand-edit generated files; run `gen:contracts`. CI checks they are current.
- `packages/core` (`@rvr/core`): shared TS logic.

## Rules
- Do not import `httpx` (use aiohttp), `huggingface_hub`, or `langsmith` (banned in ruff / `scripts/rejected-packages.json`).
- Direct dependencies (npm and PyPI) must be recent, non-deprecated, and pass `pnpm audit:deps` (policy: requirement 27). Pin Python deps exactly.
- Never expose provider API keys or secrets to the browser (`verify-no-secrets` test enforces this). Use `.env.example` files for config; never commit `.env`.
- Authentic audio/video path must never be delayed by restoration work.

## Common commands (run from repo root)
- `pnpm install`
- `pnpm build` / `pnpm typecheck` / `pnpm lint` / `pnpm test` (all via turbo)
- `pnpm gen:contracts` - regenerate contract artifacts after changing pydantic models
- `pnpm audit:deps` - dependency policy check
- `pnpm --filter @rvr/web dev` - Vite dev server
- `pnpm --filter @rvr/web exec playwright test` - e2e (see `docs/e2e-web.md`)
- Server only, in `apps/server`: `uv run pytest`, `uv run ruff check .`, `uv run ruff format .`, `uv run mypy`, `uv run python -m rvr_server`
- Deploy docs: `docs/deploy-frontend.md`, `docs/deploy-server.md`
