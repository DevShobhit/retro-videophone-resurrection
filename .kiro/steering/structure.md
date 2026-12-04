# Project Structure

```
apps/
  web/                    React + Vite client (@rvr/web)
    src/
      app/ App.tsx main.tsx    entry and app shell
      windows/ panels/         Video/Audio/Talk/Local windows, control panels
      components/              shared UI (shadcn/ui)
      video/ audio/            canvas video, AudioWorklet, LPC-10
      session/                 WebRTC and signaling client
      restoration/             restored-view client, latency/fallback logic
      whiteboard/              Excalidraw sync
      phone-book/              IndexedDB contacts
      stores/ lib/ styles/ assets/
    e2e/                       Playwright specs
    test/                      repo-level checks (theme, bundle split, no secrets)
  server/                 FastAPI app (@rvr/server)
    src/rvr_server/
      app.py settings.py contracts.py   app factory, config, contract generation
      routers/                 ice, restore, signaling endpoints
      models/                  pydantic models (restoration, signaling)
      adapters/                restoration providers (replicate, huggingface, passthrough),
                               chain/guard/recording/registry
      hub.py registry.py ratelimit.py cost.py tracing.py turn.py middleware.py
    src/rvr_eval/              evaluation harness (curate, degrade, metrics, report)
    tests/                     pytest; restoration/ holds numbered property tests
                               (test_prop_NN_*), support/ has fakes and helpers
    eval/                      dataset manifest and curation spec
packages/
  contracts/              generated TS types and schemas from Python models
  core/                   shared TS code
scripts/                  audit_deps.py, gen-theme-css.ts, verify-* scripts
docs/                     deploy, e2e, and install notes
types/                    ambient TS declarations
.kiro/specs/              requirements, design, tasks for the product
.github/workflows/        ci.yml, dependency-audit.yml
```

## Conventions
- Python: `rvr_` package prefix, strict typing, ruff-formatted, pydantic models are the source of truth for API and signaling shapes.
- TypeScript: shared base config in `tsconfig.base.json`; ESLint flat config in `eslint.config.js`; tests run through the root `vitest.config.ts` with one project per package.
- Property tests are named after the design property they verify (e.g. `test_prop_30_rate_limit.py`); keep that mapping when adding tests.
- Config files at root: `turbo.json`, `pnpm-workspace.yaml`, `vercel.json` (web), `render.yaml` and `apps/server/fly.toml` (server).
