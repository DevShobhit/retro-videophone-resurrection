# Implementation Plan: Retro Videophone Resurrection

## Overview

The browser is TypeScript and the server and evaluation tooling are Python. The repository is a pnpm workspace orchestrated by Turborepo for the TypeScript packages, plus one uv project for Python. Packages: `packages/core` (pure and clock-injected browser logic, imported by subpath with no barrel file), `packages/contracts` (generated OpenAPI and signaling Contract_Artifacts, generated TypeScript types, zod signaling schemas, shared test vectors), `apps/web` (React 19, Vite 8, Tailwind CSS v4, shadcn/ui, react-rnd windows, zustand stores, lazy-loaded Excalidraw whiteboard), and `apps/server` (uv project, Python 3.13, `src` layout: package `rvr_server` is the FastAPI application running the Signaling_Server and Restoration_Proxy, and package `rvr_eval` is the Evaluation_Harness with scikit-image, Pillow, and the system `ffmpeg`). `apps/server/package.json` only holds scripts that call `uv run`, so Turborepo schedules both languages. Every dependency, npm or PyPI, follows the dependency policy (Requirement 27) and is checked by the Python `scripts/audit_deps.py`. Versions and release dates are listed in the design's dependency tables.

The plan follows the design's "pure core, thin shell" split in both languages. Scaffolding comes first (TypeScript workspace, uv project, audit script, CI). Pure server modules (settings, tracing guard, redaction, rate limiter, models, provider runnables and the chain factory, TURN) come next, then the routers, the application factory, and the generated contracts. The browser tasks (video, LPC-10, chat, phone book, whiteboard, layout, session, restoration pipeline, view composition) follow. The evaluation harness, deployment configuration, and final wiring come last. Each property in the design (Properties 1 to 47) has exactly one property test sub-task, in the language named by the property's test location. Sub-tasks added by this revision keep existing numbers stable where possible, and new sub-tasks are appended at the end of their parent task. Task 14.3 and the tasks after it run in later waves than before, because the browser client imports the generated contract types.

The restoration provider layer uses `langchain-core` (the only LangChain package) for the `Runnable` contract, `with_retry`, and `with_fallbacks`. The provider calls, the deadline and concurrency guard, the rate limiter, redaction, and the tracing guard are written in this project. `huggingface-hub` is not used. This revision replaces the Hugging Face adapter task (3.5) and the `huggingface-hub` compatibility check with `langchain-core` tasks (3.3 to 3.5, 3.14, 3.15) and appends tasks 2.8 and 3.16 to 3.19. Tasks 1.1, 1.4, and 1.7 no longer write the same files, so the first waves are conflict free. Install-time findings go to `docs/install-notes-web.md` (task 1.1) and `docs/install-notes-server.md` (tasks 1.7 and 3.14), and task 1.4 is the only task in its wave that writes `design.md`.

## Tasks

- [x] 1. Scaffold the monorepo, the Python project, and shared foundations
  - [x] 1.1 Create the pnpm and Turborepo workspace for the TypeScript packages
    - Create the pnpm workspace root (`pnpm-workspace.yaml` listing `packages/*`, `apps/*`, and `scripts`, root `package.json` with `packageManager`), `tsconfig.base.json`, `turbo.json` with `build`, `typecheck`, `lint`, `test`, and `gen:contracts` tasks (the `packages/contracts` `gen:contracts` task depends on `@rvr/server#gen:contracts`), a root Vitest 5 config with one project per TypeScript package, and an `eslint` 10 flat config
    - Create the `package.json` files of `packages/core`, `packages/contracts`, and `apps/web` only. `apps/server/package.json` is created in task 1.7
    - Give `packages/core` an `exports` map that exposes each module by subpath (`@rvr/core/<module>`) and create no barrel file. Give `packages/contracts` an `exports` map for `openapi.json`, `signaling.schema.json`, `api` (generated types), and `signaling` (zod schemas)
    - Declare every npm dependency of every package in this task so later tasks do not edit any `package.json`. `apps/web`: `react`, `react-dom`, `vite`, `@vitejs/plugin-react`, `idb`, `zustand`, `react-rnd`, `zod`, `react-hook-form`, `@hookform/resolvers`, `@excalidraw/excalidraw`. `packages/contracts`: `zod`, `openapi-typescript` (7.13.0) with scripts `gen:types` (`openapi-typescript openapi.json -o src/api.d.ts`) and `gen:contracts` (runs the server export, then `gen:types`). Root dev dependencies: `typescript`, `vitest`, `fast-check`, `msw`, `@testing-library/react`, `jsdom`, `fake-indexeddb`, `@playwright/test`, `eslint`, `typescript-eslint`, `tsx`, `@types/node`
    - Add `test`, `build`, `typecheck`, and `lint` scripts to every TypeScript package. Tests use `vitest --run`. `apps/web` `postbuild` runs `scripts/verify-no-secrets.ts` and `scripts/verify-bundle-split.ts` through `tsx`. The root `package.json` also defines `audit:deps` (`uv run python scripts/audit_deps.py`), so task 1.4 never edits a `package.json`
    - Confirm the installed `typescript` version compiles every package. Fall back to the latest 5.x or 6.x only if a tool requires it, and record the choice in `docs/install-notes-web.md` (task 1.4 copies it into the design's dependency table)
    - Do not add `ssim.js`, `image-ssim`, `react95`, `fluent-ffmpeg`, `@ffmpeg/ffmpeg`, `sharp`, `class-variance-authority`, `98.css`, or any Node server framework
    - _Requirements: 23.1, 26.1, 27.1, 28.1_

  - [x] 1.2 Define shared types and the Clock abstraction in `packages/core`
    - Define `ColorMode`, `CompressionProfile`, `ViewMode`, `RestorationState`, `Millis`, `RGB`, `Frame`, `AudioClip`, and `ClientResult` (its error code type is imported from the generated `@rvr/contracts/api` types when task 14.3 runs)
    - Define the `Clock` interface (`now`, `schedule`, `cancel`) and a `FakeClock` with a manual `advance(ms)` that fires due callbacks in order
    - Add a `testing` helper module with shared fast-check arbitraries for frames, audio buffers, and timestamp sequences, and a `numRuns: 100` default
    - _Requirements: 26.1, 26.2, 13.3_

  - [x] 1.3 Set up Tailwind CSS v4 and shadcn/ui in `apps/web`
    - Add `@tailwindcss/vite` to `vite.config.ts`, create `src/index.css` with `@import "tailwindcss"`, `@import "tw-animate-css"`, and an `@theme` block, and run `shadcn init` to create `components.json`, `src/lib/utils.ts` (`cn` from `clsx` and `tailwind-merge`)
    - Run `shadcn add` for `button`, `dialog`, `alert-dialog`, `slider`, `tabs`, `switch`, `select`, `scroll-area`, `tooltip`, `context-menu`, `form`, `input`, `label`, `separator`, and `sonner`. Add `lucide-react` icons
    - Rewrite every `class-variance-authority` import in `src/components/ui` to plain variant maps built with `clsx` and `tailwind-merge`, and remove the package from `apps/web/package.json` if the CLI added it
    - _Requirements: 21.1, 21.5, 27.1, 27.5_

  - [x] 1.4 Implement the Dependency_Audit script in Python
    - Create `scripts/audit_deps.py` (standard library only: `urllib.request`, `concurrent.futures`, `tomllib`, `json`) with the pure `evaluate_dependency(meta, now, policy, *, direct=True)` returning pass, warn, or fail with a reason (with `direct=False` a fail becomes a warn that keeps the reason), and a `fetch_meta(ecosystem, name)` that reads `https://registry.npmjs.org/<name>` (`dist-tags.latest`, `time[latest]`, `versions[latest].deprecated`) or `https://pypi.org/pypi/<name>/json` (`info.version`, newest `upload_time_iso_8601` among `urls`, `urls[].yanked`, and the `Development Status :: 7 - Inactive` classifier)
    - Collect direct dependencies from every `package.json` in the workspace and from `apps/server/pyproject.toml` (`project.dependencies`, `project.optional-dependencies`, `dependency-groups`). Parse requirement names with a regex, so no `packaging` dependency is needed
    - Read `uv.lock` with `tomllib` to find the locked packages that are not direct dependencies and the direct dependency that requires each one, fetch their metadata, and evaluate them with `direct=False`. Transitive findings are warnings and never change the exit code
    - Fail on deprecated, yanked, or inactive packages, on a latest release older than 18 months, on an unknown release date, and on any name in `scripts/rejected-packages.json` (one list per ecosystem: npm ssim.js, image-ssim, react95, @react95/core, fluent-ffmpeg, @ffmpeg/ffmpeg, sharp, class-variance-authority, 98.css, and PyPI httpx, replicate, slowapi, langchain, langgraph, langchain-community, langchain-huggingface, litellm, huggingface-hub). Names match exactly, so `langchain-core` passes. Warn between 12 and 18 months. Months are calendar months
    - Run `pnpm audit --audit-level=high` and `pip-audit` on `uv export --frozen --all-groups --no-hashes` output (confirm the `--no-deps` and `--disable-pip` flags against the installed pip-audit), fail on high or critical findings, write `deps-audit.json` with the resolved version and release date of each direct dependency and a `transitive` list (name, version, release date, requiring direct dependency, status), print the transitive warnings in the report, and exit non-zero on any failure. The root `audit:deps` script already exists (task 1.1)
    - Update the Release column of the design's dependency tables from `deps-audit.json`, copy the findings of `docs/install-notes-web.md` and `docs/install-notes-server.md` into the design's install-time table, and record each transitive warning (expected: `httpx` through `langsmith`) in the design's "Known transitive exceptions" table with its reason. This is the only task in its wave that writes `design.md`
    - _Requirements: 27.2, 27.3, 27.4, 27.5, 27.6, 27.9, 27.10, 27.11_

  - [x]* 1.5 Write property test for the dependency audit decision rules
    - In `apps/server/tests/audit/test_audit_rules.py`, Hypothesis with `max_examples=100`, fixtures through a replaced `fetch_meta`
    - Include `direct=False` cases: a package that fails as a direct dependency yields a warning with the same reason
    - **Property 42: Dependency audit decision rules**
    - **Validates: Requirements 27.3, 27.4, 27.5, 27.6, 27.10**

  - [x] 1.6 Add CI workflows and Dependabot configuration
    - Add `.github/workflows/ci.yml` with these jobs, all triggered on every pull request: `web` (pnpm install, `turbo run typecheck lint test build --filter=!@rvr/server`), `server` (`astral-sh/setup-uv`, `uv sync --frozen --all-groups`, `uv run ruff check`, `uv run ruff format --check`, `uv run mypy`, `uv run pytest`, run through `turbo run typecheck lint test --filter=@rvr/server`), `contracts` (`turbo run gen:contracts`, then `git diff --exit-code -- packages/contracts` so a stale artifact fails the job and names the file), and `audit` (`pnpm audit:deps`)
    - Add `.github/workflows/dependency-audit.yml` with a weekly `schedule` trigger that runs `audit:deps` and uploads `deps-audit.json`
    - Add `.github/dependabot.yml` with the `npm` ecosystem for the workspace root and each package, the `uv` ecosystem for `/apps/server` (use `pip` if the installed Dependabot does not support `uv.lock`), the `docker` ecosystem for `/apps/server`, and the `github-actions` ecosystem, all at a weekly interval with grouped minor and patch updates
    - _Requirements: 26.6, 27.7, 27.8, 28.4_

  - [x] 1.7 Create the Python project in `apps/server`
    - Create `apps/server/pyproject.toml` with `requires-python = ">=3.13"`, the `src` layout, packages `rvr_server` and `rvr_eval`, exact pins for every runtime dependency (`fastapi`, `starlette`, `uvicorn`, `pydantic`, `pydantic-settings`, `websockets`, `anyio`, `structlog`, `aiohttp`, `langchain-core`), the `eval` extra (`numpy`, `pillow`, `scikit-image`), and the dev dependency group (`ruff`, `mypy`, `pytest`, `pytest-asyncio`, `hypothesis`, `pytest-httpserver`, `pip-audit`, and optional `schemathesis`), using the versions in the design's Python dependency table. Do not add `httpx`, `replicate`, `slowapi`, `sharp`, any SSIM package, `huggingface-hub`, `langchain`, `langgraph`, `langchain-community`, `langchain-huggingface`, or `litellm`. Run `uv lock` and commit `uv.lock` and `.python-version` (3.13)
    - Verify at install time that every pinned package installs on Python 3.13, that `websockets` 17.4 works with uvicorn 0.54.0, and that Hypothesis `@given` tests run next to `pytest-asyncio` 1.5. Also verify that `langchain-core` 1.8.2 installs on Python 3.13 with pydantic 2.14.3 and aiohttp 3.14.5, that `uv tree --invert --package httpx` lists `langchain-core` (httpx 0.28.1) and that `langsmith` uses `httpx2`, and that `uv.lock` contains no `huggingface-hub`. Record every finding, and any package that needs a different Python version or pin, in `docs/install-notes-server.md` (task 1.4 copies them into the design's install-time table)
    - Configure ruff (lint and format, with the `TID251` banned-api rule for `httpx`, `huggingface_hub`, and `langsmith` so project code never imports them), mypy in strict mode, and pytest (`asyncio_mode = "auto"`, `pythonpath = ["../../scripts"]`, markers `property`, a Hypothesis profile with `max_examples=100` and `deadline=None` loaded in `tests/conftest.py`)
    - Create `apps/server/package.json` (`name: @rvr/server`, no dependencies) with scripts `build` (`uv build`), `typecheck` (`uv run mypy`), `lint` (`uv run ruff check . && uv run ruff format --check .`), `test` (`uv run pytest`), and `gen:contracts` (`uv run python -m rvr_server.contracts --out ../../packages/contracts`)
    - Create `src/rvr_server/__init__.py`, `src/rvr_eval/__init__.py`, and the test support in `tests/support`: `asgi.py` (in-house ASGI driver for HTTP and WebSocket scopes, no `httpx`), and `provider.py` (session-scoped `pytest-httpserver` fixture that records requests and exposes `clear()`)
    - In `tests/conftest.py` also add the autouse fixture `no_external_network` that records every socket connection attempt of the test process and fails the test when a host other than loopback is contacted (skipped for tests marked `live`)
    - _Requirements: 26.2, 26.5, 27.1, 27.5_

  - [x] 1.8 Replace clsx with tailwind-merge twJoin
    - `pnpm audit:deps` fails on `clsx` 2.1.1 (last release 2024-04-23, over the 18-month limit). Replace every `clsx` import and usage in `apps/web` (`src/lib/utils.ts` `cn()`, the variant maps in `src/components/ui/*.tsx`, and tests) with `twJoin` or `twMerge` from `tailwind-merge` (already a dependency)
    - Keep `cn()` behavior: conditional class objects and arrays must still work. If `twJoin` does not accept objects, implement a tiny local helper in `src/lib/utils.ts`. Add no new dependency
    - Remove `clsx` from `apps/web/package.json` and `pnpm-lock.yaml`, then confirm `pnpm audit:deps` reports no failure for `clsx`
    - Only touch `apps/web` (utils, ui components, tests, `package.json`) and `pnpm-lock.yaml`
    - _Requirements: 27.1, 27.3, 27.5_

- [x] 2. Implement configuration, ICE handling, and message models
  - [x] 2.1 Implement the settings loader in `apps/server/src/rvr_server/settings.py`
    - Implement `Settings(BaseSettings)` with the fields, defaults, and ranges in the design (budget 500 to 30000 ms default 3000, sampling 0.5 to 2 default 1, rate limit positive integer default 120 parsed from base-10 digit strings only, `max_payload_bytes`, `audio_clip_seconds`, `port`, `allowed_origins` split from a comma-separated string, provider literal, `restoration_fallbacks` (comma-separated, no unknown provider, no duplicate, not the primary), model identifiers, model parameters (JSON objects of scalars), `hf_payload_mode`, `provider_max_attempts` (1 to 5, default 2), `provider_max_concurrency` (at least 1, default 4), HF endpoint URLs, TURN settings) and `allow_inf_nan=False` on float fields
    - Hold provider tokens and TURN credentials as `SecretStr`. Implement `secret_values()`, `key_missing` (primary provider only), `usable_chain()` (providers with keys and endpoints, plus the variable names missing for dropped fallbacks), and `to_public()` returning only `PublicRestorationConfig`
    - Implement `load_settings(env)` that converts a `ValidationError` into `ConfigIssue` records (field, reason, value omitted for secret fields) without logging the raw error text, and `startup` behavior: exit status 1 on any issue, and on a missing key or missing provider log the variable name and start in Unavailable mode
    - _Requirements: 13.4, 13.10, 13.11, 14.1, 14.7, 14.11, 15.5, 23.2_

  - [x] 2.2 Implement the ICE configuration builder in `packages/core`
    - Implement `buildIceServers(env, runtimeTurn)` with the Google STUN default and the TURN entry returned by the server's `GET /ice` response
    - Implement `readViteEnv` that reads only `VITE_SIGNALING_URL`, `VITE_PROXY_URL`, and `VITE_STUN_URLS`
    - _Requirements: 22.1, 22.2, 22.3, 22.5, 23.3_

  - [x]* 2.3 Write property test for configuration validation
    - In `apps/server/tests/test_settings_property.py`, patch `os.environ` per example
    - Include the attempts, concurrency, and fallback-list fields
    - **Property 20: Configuration validation**
    - **Validates: Requirements 13.4, 13.10, 13.11, 15.5**

  - [x]* 2.4 Write property test for ICE server list construction
    - **Property 36: ICE server list construction**
    - **Validates: Requirements 22.1, 22.2, 22.3, 22.5**

  - [x] 2.5 Implement the pydantic models
    - In `models/signaling.py` implement `WireModel` (frozen, camelCase aliases, `extra="forbid"`), `SignalType`, `SignalMessage`, `SignalError`, and the error code constants `ERR_UNKNOWN_PARTICIPANT` (4404), `ERR_SPOOFED_SENDER` (4403)
    - In `models/restoration.py` implement `ProxyErrorCode`, `ProxyErrorBody`, `PublicRestorationConfig`, `RestoreHeaders` (non-empty session id, integer sequence at least 0), `IceServer`, and `IceServersResponse`
    - _Requirements: 2.2, 2.4, 14.6, 15.2, 22.5, 28.2_

  - [x] 2.6 Implement the contract export and the browser signaling schemas
    - In `rvr_server/contracts.py` implement `python -m rvr_server.contracts --out <dir>`: build the app with default test settings, merge the signaling models into `components.schemas` through a custom `app.openapi`, write `openapi.json` and `signaling.schema.json` (`TypeAdapter(SignalMessage).json_schema()`) with sorted keys and 2-space indentation, and write the fixtures `vectors/signaling-valid.json` and `vectors/signaling-invalid.json`
    - In `packages/contracts/src/signaling.ts` write the zod 4 schemas (`SignalMessageSchema`, `SignalErrorSchema`) that mirror the models. Do not rely on `z.fromJSONSchema`
    - _Requirements: 28.1, 28.2, 28.3_

  - [x]* 2.7 Write property test for signaling message round trip and validation
    - In `apps/server/tests/test_signaling_models_property.py`
    - **Property 44: Signaling message round trip and validation**
    - **Validates: Requirements 2.2, 28.2, 28.5**

  - [x] 2.8 Implement the tracing guard
    - In `rvr_server/tracing.py` implement `tracing_issues(env)` (tracing flags `LANGSMITH_TRACING`, `LANGCHAIN_TRACING_V2`, and the other `LANGSMITH_` or `LANGCHAIN_` tracing and OTEL flags with a true-like value, and the `LANGSMITH_` or `LANGCHAIN_` API key, endpoint, and API URL variables with a non-empty value, reported by name only), `force_tracing_off(environ)` (sets `LANGSMITH_TRACING=false` and `LANGCHAIN_TRACING_V2=false`), and `STARTUP_TRACING_ISSUES`
    - In `rvr_server/__init__.py` compute `STARTUP_TRACING_ISSUES` from `os.environ` and then call `force_tracing_off`, before any module imports LangChain, because LangSmith caches environment reads. Confirm the variable names against the installed `langchain-core` and `langsmith` (task 3.14)
    - _Requirements: 14.8, 14.9_

- [x] 3. Implement the Restoration_Proxy and the provider runnables
  - [x] 3.1 Implement key redaction and structlog configuration in `rvr_server/logging.py`
    - Implement `redact(text, secrets)` replacing each non-empty secret and its URL-encoded and base64 forms with `[REDACTED]`
    - Implement `redaction_processor(secrets)` (recursive over the event dict, censoring keys named authorization, token, api_key, apikey, credential, secret, and password, and rendering exception text through `redact`) and `configure_logging(secrets)` that installs it last before rendering and routes standard-library loggers (uvicorn, aiohttp, langchain_core, langsmith) through `structlog.stdlib.ProcessorFormatter` with the same processor
    - _Requirements: 14.1, 14.3_

  - [x] 3.2 Implement the clock, the sliding-window rate limiter, the session registry, and the cost ledger
    - In `clock.py` implement the `Clock` protocol, `MonotonicClock`, and `ManualClock` (`advance(ms)`, and `sleep_ms` that advances the clock)
    - In `ratelimit.py` implement `SlidingWindowRateLimiter(limit, clock)` with a sliding 60 s window per session, `try_acquire(session_id)` (synchronous, never awaits, guarded by a `threading.Lock`), `counts(session_id)`, and `forget(session_id)`. Rejected requests must not enter the window. `retry_after_sec` is at least 1
    - In `registry.py` implement `SessionRegistry` (open, close, `is_active`, sessions per participant). In `cost.py` implement `CostRecord` and `CostLedger` that logs the record on session end and removes the session from the limiter afterward
    - _Requirements: 15.1, 15.2, 15.4, 15.5, 15.6_

  - [x] 3.3 Implement the Restoration_Adapter Runnable contract and the Replicate runnable
    - In `adapters/base.py` (and `adapters/__init__.py`) define `RestorationKind`, the frozen pydantic models `RestorationRequest` (kind, `payload` bytes with `repr=False`, content type, `deadline_ms`) and `RestorationResult` (kind, `payload`, content type, `provider_id`, `model_id`), the errors `RestorationError`, `ProviderError`, `TransientProviderError`, `BudgetExhausted`, and `MissingRecordingError`, and `RestorationRunnable(Runnable[RestorationRequest, RestorationResult])` with `provider_id`, `video_model_id`, `audio_model_id`, a sync `invoke` that raises `NotImplementedError`, and an async `ainvoke` that each concrete runnable implements
    - In `adapters/replicate.py` implement `ReplicateRunnable` with aiohttp: create a prediction with `Prefer: wait`, poll `urls.get` until completion or the request deadline, and download the output. Merge the configured model parameters into the prediction input. Restrict the output URL to `https` and an injectable host allowlist (default `replicate.delivery` and subdomains, `api.replicate.com`), do not send the Authorization header to it, set the Authorization header only inside the runnable, and pass provider error text through `redact()`. Use an aiohttp timeout of the time left before `deadline_ms` plus `PROVIDER_GRACE_MS`. Translate `aiohttp.ClientError`, timeouts, and HTTP 429, 500, 502, and 504 into `TransientProviderError`, and every other failure into `ProviderError`, with redacted messages and `from None`. Do not use the `replicate` package
    - _Requirements: 13.3, 13.4, 13.13, 14.3, 14.5_

  - [x] 3.4 Implement the record, replay, and passthrough runnables
    - In `adapters/recording.py` implement `RecordedResponse`, the `RecordingStore` protocol, `JsonDirStore`, `record_key` (sha256 of model id, kind, and request bytes), `RecordRunnable` (wraps a runnable and stores the response bytes and the latency measured with the injected `Clock`), and `ReplayRunnable` (takes a `ManualClock` and advances it by the recorded latency). A missing key raises `MissingRecordingError` and never creates a network client
    - In `adapters/passthrough.py` implement `PassthroughRunnable`, which returns the request payload unchanged as a `RestorationResult`. The harness uses it as a baseline
    - _Requirements: 13.3, 25.6_

  - [x] 3.5 Implement the Hugging Face endpoint runnable
    - In `adapters/huggingface.py` implement `HuggingFaceEndpointRunnable` with aiohttp only: POST to `HF_VIDEO_ENDPOINT_URL` or `HF_AUDIO_ENDPOINT_URL` with `Authorization: Bearer <token>` (set only inside the runnable). With `HF_PAYLOAD_MODE=bytes` send the raw media bytes with the request content type. With `json` send `{"inputs": <base64>, "parameters": {...}}` built from the model parameters. The response body is the restored media bytes in both modes
    - Map HTTP 503 loading responses to `ProviderError` (no retry on the same endpoint), HTTP 429, 500, 502, and 504, connection errors, and timeouts to `TransientProviderError`, and other failures to `ProviderError`, with redacted messages and `from None`. Do not import `huggingface_hub`
    - _Requirements: 13.3, 13.4, 13.5, 13.13, 14.5_

  - [x] 3.6 Implement the Restoration_Proxy router
    - In `routers/restoration.py` implement `POST /restore/frame`, `POST /restore/audio`, `GET /restore/health` (frame path, counts toward the limit), and `GET /restore/config` (`response_model=PublicRestorationConfig`), with `responses=` entries and `ProxyErrorBody` models so OpenAPI documents every error code, and header parameters declared for documentation
    - Implement one ordered gate dependency per endpoint: availability (503), content-length and streamed body limit (413), `RestoreHeaders` and content type and magic bytes (400), session check (404), then rate limit (429 with `Retry-After`), then build a `RestorationRequest` with `deadline_ms = clock.now_ms() + latency_budget_ms` and call the Restoration_Adapter chain with `ainvoke` and an explicit config that attaches no callbacks, inside `anyio.fail_after(latency_budget + grace)`
    - Register exception handlers: `ProxyFailure` to `ProxyErrorBody` (every message through `redact()`), `RequestValidationError` to 400 `MALFORMED_REQUEST` with a fixed message, and a catch-all to 500 `INTERNAL_ERROR` with a fixed message. Map `BudgetExhausted` and `TimeoutError` to 504 `PROVIDER_TIMEOUT`, `ProviderError` to 502 `PROVIDER_ERROR`, and any other exception, including LangChain exceptions, to 500
    - Call `limiter.try_acquire` once per request in the gate, and never inside the chain, so retries and fallbacks do not change the count
    - _Requirements: 13.14, 14.2, 14.3, 14.5, 14.6, 14.7, 15.1, 15.2, 15.6, 15.7, 28.1_

  - [x] 3.7 Implement the frontend build secret scan script
    - Implement `scripts/verify-no-secrets.ts` that scans `apps/web/dist` for the values of all server secrets (read from the environment) and known token patterns, and exits non-zero on any match
    - Add it as a post-build step for `apps/web`
    - _Requirements: 14.4_

  - [x]* 3.8 Write unit tests for the provider runnables
    - In `apps/server/tests/restoration/test_provider_http.py`, use `pytest-httpserver` handlers shaped like recorded responses for Replicate (create, poll, output download, output URL outside the allowlist) and Hugging Face endpoints (raw-bytes and JSON modes, 503 loading, 429 and 500 transient). Assert that 429 and 500 raise `TransientProviderError`, 503 and 4xx raise `ProviderError`, and that no exception text contains the token
    - Assert URL, method, and Authorization header shape
    - _Requirements: 13.3, 13.4, 13.13, 14.5_

  - [x]* 3.9 Write property test for provider key secrecy
    - In `apps/server/tests/restoration/test_prop_28_key_secrecy.py`, capture structlog and standard-library log output (including the `langchain_core` logger), response bodies, and headers, and assert no secret appears. Also assert that `repr(settings)` and the OpenAPI document contain no secret, and raise exceptions whose message echoes the key from scripted runnables inside the `with_retry` and `with_fallbacks` wrappers and from LangChain itself
    - **Property 28: Provider key secrecy**
    - **Validates: Requirements 14.1, 14.3, 14.4**

  - [x]* 3.10 Write property test for provider and model routing with proxy-attached key
    - In `apps/server/tests/restoration/test_prop_19_routing.py`, build the chain with `build_restoration_chain` against the fake provider server and assert the `Runnable` contract, the target, the key, and the result identifiers
    - **Property 19: Provider and model routing with proxy-attached key**
    - **Validates: Requirements 13.3, 13.4, 13.5, 14.5**

  - [x]* 3.11 Write property test for request validation without provider call
    - In `apps/server/tests/restoration/test_prop_29_validation.py`
    - **Property 29: Request validation without provider call**
    - **Validates: Requirements 14.6, 14.7**

  - [x]* 3.12 Write property test for rate limit enforcement and recovery
    - In `apps/server/tests/restoration/test_prop_30_rate_limit.py`, include requests whose provider script retries and falls back, and assert the window gains one entry per accepted request
    - **Property 30: Rate limit enforcement and recovery**
    - **Validates: Requirements 15.1, 15.2, 15.4, 15.7**

  - [x]* 3.13 Write property test for request accounting
    - In `apps/server/tests/restoration/test_prop_31_accounting.py`, use scripted provider outcomes with retries and fallbacks
    - **Property 31: Request accounting**
    - **Validates: Requirements 15.6, 15.7**

  - [x] 3.14 Add the chain test fakes and the langchain-core compatibility check
    - In `tests/support/fakes.py` implement `ScriptedRunnable` (a `RestorationRunnable` that follows a per-call script of success bytes, `TransientProviderError`, `ProviderError`, or a hang, advances the `ManualClock` by a scripted latency, and records call order and the `deadline_ms` it saw) and a `ProbeRunnable` that records the callback handlers present in the config it receives
    - In `tests/test_langchain_compat.py` verify, and write the results to `docs/install-notes-server.md`: `langchain-core` imports on Python 3.13, an async-only `RestorationRunnable` subclass works with `with_retry` and `with_fallbacks` through `ainvoke`, the `with_retry` argument names and that no wait happens between attempts with `wait_exponential_jitter=False`, that `with_fallbacks` re-raises the first handled error and lets an unhandled exception propagate at once, that `RunnableConfig.max_concurrency` does not cap independent `ainvoke` calls, that pydantic 2.14 models with a `bytes` field work as Runnable input and output, that `get_debug()` and `get_verbose()` are false, and that `huggingface_hub` is neither installed nor imported by any module under `src`
    - If a behavior differs from the design, record the difference in the notes file and adjust the chain design in task 3.15 before it starts
    - _Requirements: 13.3, 13.12, 13.13, 14.8_

  - [x] 3.15 Implement the deadline guard, the model registry, and the chain factory
    - In `adapters/guard.py` implement `GuardedRunnable` (raises `BudgetExhausted` when the injected `Clock` is at or past `deadline_ms`, acquires a slot from a shared `anyio.CapacityLimiter` within the remaining time, re-checks the deadline after the wait, and always releases the slot)
    - In `adapters/registry.py` implement `ProviderSpec` and `MODEL_REGISTRY` (`replicate`, `huggingface`) with the required environment variables per provider. In `adapters/chain.py` implement `build_restoration_chain(settings, session, clock)`: for each provider in the chain build the leaf, wrap it in `GuardedRunnable`, apply `with_retry(retry_if_exception_type=(TransientProviderError,), wait_exponential_jitter=False, stop_after_attempt=settings.provider_max_attempts)`, and combine the legs with `with_fallbacks(..., exceptions_to_handle=(ProviderError,))`. Use a registry factory and not `configurable_alternatives`, as the design explains
    - Always invoke the chain with an explicit config that attaches no callbacks. Do not use `RunnableConfig.max_concurrency` for the cross-request cap
    - _Requirements: 13.3, 13.4, 13.5, 13.12, 13.13, 13.14, 13.15, 14.10, 14.11_

  - [x]* 3.16 Write property test for provider failover ordering
    - In `apps/server/tests/restoration/test_prop_45_failover.py`, use `ScriptedRunnable` legs and the `ManualClock`
    - **Property 45: Provider failover ordering**
    - **Validates: Requirements 13.5, 13.12, 13.13**

  - [x]* 3.17 Write property test for retry and concurrency bounded by the Latency_Budget
    - In `apps/server/tests/restoration/test_prop_46_budget.py`, use scripted latencies on the `ManualClock`, assert that no attempt starts at or after the deadline, and assert that in-flight calls never exceed the configured concurrency
    - **Property 46: Retry and concurrency bounded by the Latency_Budget**
    - **Validates: Requirements 13.13, 13.14, 13.15**

  - [x]* 3.18 Write property test for disabled tracing
    - In `apps/server/tests/restoration/test_prop_47_tracing.py`, generate environment mappings for `tracing_issues` and `force_tracing_off`, assert that `create_app` exits with status 1 when an issue exists, and run requests through a chain with a `ProbeRunnable` to assert that no tracer is attached, that `get_debug()` and `get_verbose()` are false, and that `no_external_network` records only loopback hosts
    - **Property 47: Tracing disabled and content stays on the provider path**
    - **Validates: Requirements 14.8, 14.9, 14.10**

  - [x]* 3.19 Write unit tests for the chain and the error mapping
    - In `apps/server/tests/restoration/test_chain_units.py`, cover the budget boundary (an attempt starting exactly at the deadline is not made), `BudgetExhausted` winning over an earlier `ProviderError`, the fallback list with a dropped provider, and the proxy error mapping (`BudgetExhausted` and `TimeoutError` to 504, `ProviderError` to 502, a `LangChainException` to 500 with a fixed message)
    - _Requirements: 13.12, 13.13, 13.14, 14.3_

- [x] 4. Implement the Signaling_Server, the application factory, and the contracts
  - [x] 4.1 Implement the signaling router and hub
    - In `hub.py` implement `SignalingHub` (connections with bounded outbound queues, `try_register`, `unregister`, `route(msg, sender)` returning `ERR_SPOOFED_SENDER`, `ERR_UNKNOWN_PARTICIPANT`, or delivered, and registry updates on OFFER, DECLINE, and HANGUP) and `origin_allowed`
    - In `routers/signaling.py` implement the `/signal` WebSocket route: origin check and duplicate-id check before `accept()` (close code 1008), `SignalMessage.model_validate_json` per frame, close code 1007 for invalid frames, `SignalError` replies, and cleanup in `finally`
    - Provide no code path that carries media, chat, or whiteboard payloads
    - _Requirements: 1.2, 1.4, 2.2, 2.4, 23.4, 28.5_

  - [x] 4.2 Implement security middleware, TURN credential providers, and the ICE route
    - In `middleware.py` implement `SecurityHeadersMiddleware` (pure ASGI) and a CORS setup helper using Starlette `CORSMiddleware` limited to `ALLOWED_ORIGINS`, the headers `Content-Type`, `X-Session-Id`, `X-Frame-Seq`, `X-Clip-Seq`, and `Retry-After` exposed
    - In `turn.py` implement `TurnProvider`, `HmacTurnProvider` (stdlib `hmac` and `hashlib`, username `<expiry>:<participant>`), and `StaticTurnProvider`. In `routers/ice.py` implement `GET /ice` returning `IceServersResponse`
    - _Requirements: 22.2, 22.5, 23.4_

  - [x] 4.3 Implement the application factory and entry points
    - In `app.py` implement `create_app(settings=None, *, adapter=None, clock=None, registry=None)`: load and validate settings (exit 1 with logged issues on failure), exit 1 and log the variable names when `STARTUP_TRACING_ISSUES` is not empty, `configure_logging`, build `AppState` on `app.state.rvr`, add the middleware in the design order, include the signaling, ICE, and restoration routers, add `GET /healthz`, create and close the shared `aiohttp.ClientSession` in the lifespan, build the Restoration_Adapter with `build_restoration_chain(settings, session, clock)` unless an `adapter` was injected, log the variable names that `usable_chain()` dropped, and write the `CostRecord` when a session ends
    - Implement `__main__.py` (`uvicorn.run(..., factory=True)`) and `tests/support/apps.py` with `make_app(**overrides)` that builds the app with a `ManualClock`, a fake runnable (`ScriptedRunnable` or `PassthroughRunnable`) or the real chain, and test settings
    - _Requirements: 14.7, 14.9, 14.11, 15.6, 23.2, 23.4_

  - [x] 4.4 Generate and commit the Contract_Artifacts and add the contract tests
    - Run `turbo run gen:contracts` and commit `packages/contracts/openapi.json`, `signaling.schema.json`, `src/api.d.ts`, and the `vectors/signaling-*.json` fixtures
    - Add `packages/contracts/src/signaling.check.ts` with the type-level assertion `satisfies z.ZodType<components['schemas']['SignalMessage']>` (and the same for `SignalError`), and a Vitest test that validates `signaling-valid.json` and `signaling-invalid.json` with the zod schemas
    - Add a pytest test that asserts the OpenAPI document lists every `/restore/*` route and every `ProxyErrorCode`
    - _Requirements: 28.1, 28.2, 28.3, 28.4_

  - [x]* 4.5 Write property test for signaling routing by identifier
    - **Property 4: Signaling routing by identifier**
    - **Validates: Requirements 2.2, 2.4**

  - [x]* 4.6 Write property test for the WebSocket origin allowlist
    - **Property 37: WebSocket origin allowlist**
    - **Validates: Requirements 23.4**

  - [x]* 4.7 Write unit tests for the signaling server
    - Use the in-house ASGI driver and one live uvicorn test with `websockets` clients. Only the five signaling types are forwarded, malformed frames close with 1007, a rejected origin gets HTTP 403, and nothing else is carried
    - _Requirements: 1.4, 2.4, 23.4_

  - [x]* 4.8 Write property test for TURN credential minting
    - **Property 43: TURN credential minting**
    - **Validates: Requirements 22.5**

- [x] 5. Checkpoint - Ensure all tests pass
  - Ensure all tests pass, ask the user if questions arise.

- [x] 6. Implement the video pipeline
  - [x] 6.1 Implement frame encoding transforms in `packages/core`
    - Implement `quantizeGray16`, `encodeFrame` (resize to 160x120 or 320x240 and quantize in Grayscale_4bit), and `fitAspect`
    - Defaults: `Grayscale_4bit` and `Standard`
    - Write the shared vector file `packages/contracts/vectors/quantize.json` (expected output of `quantizeGray16` for all 256 gray levels and a set of sample colors) from the implementation, so the Python harness test (task 16.12) checks the same values
    - _Requirements: 4.3, 10.2, 10.3, 10.5, 11.2, 11.3, 11.5_

  - [x] 6.2 Implement picture settings and transmission validation
    - Implement `setPicture`, `resetPicture`, `isSaturationEnabled`, `validateTransmission`, and `bandwidthWarning`
    - _Requirements: 8.2, 8.3, 8.4, 9.1, 9.2, 9.5_

  - [x] 6.3 Implement the FrameCodec with WebCodecs and canvas fallback in `apps/web`
    - Implement `createFrameCodec()` that uses `VideoEncoder` and `VideoDecoder` when available and an `OffscreenCanvas` JPEG pipeline otherwise
    - Reconfigure mode, profile, frame rate, and bitrate at the next keyframe without renegotiating the Peer_Connection
    - _Requirements: 4.4, 4.5, 8.1, 9.3, 10.4, 11.4_

  - [x]* 6.4 Write property test for encoded frame format
    - **Property 15: Encoded frame format**
    - **Validates: Requirements 10.2, 10.3, 11.2, 11.3**

  - [x]* 6.5 Write property test for aspect ratio
    - **Property 8: Aspect ratio preserved on resize**
    - **Validates: Requirements 4.3**

  - [x]* 6.6 Write property test for picture and transmission range validation
    - **Property 12: Picture and transmission range validation**
    - **Validates: Requirements 8.2, 9.1, 9.2**

  - [x]* 6.7 Write property test for picture reset and grayscale saturation lock
    - **Property 13: Picture reset and grayscale saturation lock**
    - **Validates: Requirements 8.3, 8.4**

  - [x]* 6.8 Write property test for the bandwidth warning
    - **Property 14: Bandwidth warning**
    - **Validates: Requirements 9.5**

  - [ ]* 6.9 Negotiate a common video format between peers (low priority, deferred)
    - Deferred and not required for the MVP. A peer without WebCodecs cannot decode VP8. This phase assumes WebCodecs is available in the test browser
    - The future task negotiates VP8 versus JPEG per call through the signaling payload and falls back to JPEG when either peer lacks WebCodecs
    - _Requirements: 10.2, 10.3_
- [x] 7. Implement LPC-10 voice
  - [x] 7.1 Implement the LPC10_Vocoder in `packages/core`
    - Implement `resampleTo8k`, `encode` (180-sample, 54-bit frames), and `decode` with repeat-previous-parameters concealment for lost or corrupt frames
    - _Requirements: 12.1, 12.2, 12.3, 12.4_

  - [x] 7.2 Implement mute and volume controls
    - Skip `encode` input when mute is on so no frames are produced
    - Apply `out[i] = clamp(in[i] * gain, -1, 1)` on playback
    - _Requirements: 5.2, 5.3_

  - [x] 7.3 Implement the AudioWorklet LPC-10 processor in `apps/web`
    - Implement `LpcWorkletProcessor` that runs encode and decode off the main thread and exchanges frames over a `MessagePort`
    - Register the processor and add level metering output at least 10 times per second
    - _Requirements: 5.1, 12.6_

  - [x]* 7.4 Write property test for LPC-10 frame rate and duration round trip
    - **Property 16: LPC-10 frame rate and duration round trip**
    - **Validates: Requirements 12.1, 12.2, 12.3, 12.5**

  - [x]* 7.5 Write property test for LPC-10 loss concealment
    - **Property 17: LPC-10 loss concealment**
    - **Validates: Requirements 12.4**

  - [x]* 7.6 Write property test for mute and volume
    - **Property 9: Mute and volume**
    - **Validates: Requirements 5.2, 5.3**

- [x] 8. Implement chat
  - [x] 8.1 Implement Talk_Window chat logic in `packages/core`
    - Implement `validateMessage` (1000 characters), `routeChat`, `paneFor`, `formatMessage`, and Undelivered marking on send failure
    - _Requirements: 6.1, 6.2, 6.3, 6.4, 6.5_

  - [x]* 8.2 Write property test for chat routing and display
    - **Property 10: Chat routing and display**
    - **Validates: Requirements 6.1, 6.2, 6.3**

  - [x]* 8.3 Write property test for the message length limit
    - **Property 11: Message length limit**
    - **Validates: Requirements 6.5**

- [x] 9. Implement the Phone_Book
  - [x] 9.1 Implement Phone_Book validation and IndexedDB store
    - Implement pure `addContact`, `editContact`, `deleteContact` and `createIdbPhoneBook()` using `idb` (store `contacts`, keyPath `address`)
    - Persist after every accepted change and load at startup. Record missed-call entries
    - _Requirements: 19.1, 19.2, 19.3, 19.4, 19.5, 19.6_

  - [x]* 9.2 Write property test for Phone_Book invariants
    - **Property 33: Phone book invariants**
    - **Validates: Requirements 19.1, 19.2, 19.4, 19.5, 19.6**

- [x] 10. Implement the Whiteboard
  - [x] 10.1 Implement the whiteboard sync wrapper in `apps/web/src/whiteboard/sync.ts`
    - Implement `createWhiteboardSync` with the zod `WbMessageSchema`, changed-element detection against the last version sent or received, a 50 ms coalescing flush on the injected Clock, `pending` buffering until `attachScene`, `onRemoteMessage` using the injected `reconcile`, `onChannelOpen` full-set send, and `clear` using `makeClearedElements`
    - Keep the module free of static imports from `@excalidraw/excalidraw` so it stays in the main chunk
    - _Requirements: 20.1, 20.3, 20.4, 20.5, 20.9_

  - [x]* 10.2 Write property test for whiteboard sync convergence
    - Use the real `reconcileElements` exported by `@excalidraw/excalidraw` as the merge, and apply the same updates in different orders, with duplicates and batch splits, to two replicas
    - **Property 34: Whiteboard convergence**
    - **Validates: Requirements 20.1, 20.3, 20.4, 20.9**

  - [x] 10.3 Implement the lazy-loaded Whiteboard window
    - Create `WhiteboardPanel.tsx` that loads `ExcalidrawBoard.tsx` with `React.lazy` on first open, shows a loading state, calls `sync.attachScene` when ready, and wires `onChange` to `sync.onLocalChange` and data-channel messages to `sync.onRemoteMessage` and `sync.onChannelOpen`
    - In `ExcalidrawBoard.tsx` pass `theme="dark"`, a Halloween `initialData.appState`, `UIOptions` that hide image insertion and the built-in reset canvas, and a custom clear action that calls `sync.clear()`, and use `updateScene` with `CaptureUpdateAction.NEVER` for remote merges
    - Add `whiteboard.css` overriding Excalidraw CSS variables with the Halloween tokens
    - _Requirements: 20.2, 20.3, 20.6, 20.7, 20.8_

  - [x] 10.4 Add the bundle-split verification script
    - Implement `scripts/verify-bundle-split.ts` that reads the Vite manifest in `apps/web/dist` and fails if the entry chunk statically imports any chunk containing `@excalidraw/excalidraw`
    - _Requirements: 20.7_

- [x] 11. Implement layout persistence and theme
  - [x] 11.1 Implement layout persistence and Halloween_Theme tokens
    - Implement `saveLayout`, `loadLayout` (defaults on bad JSON, key `rvr.layout`), `contrastRatio`, and `TEXT_PAIRS` covering every theme foreground and background pair
    - Define the eight window ids and the theme design tokens in `packages/core/src/theme.ts`
    - _Requirements: 21.1, 21.2, 21.3, 21.4, 21.6_

  - [x]* 11.2 Write property test for layout round trip and contrast
    - **Property 35: Layout round trip and contrast**
    - **Validates: Requirements 21.3, 21.4, 21.6**

  - [x] 11.3 Implement the Halloween CU-SeeMe skin on top of shadcn
    - Implement `scripts/gen-theme-css.ts` that reads the tokens from `packages/core/src/theme.ts` and writes `apps/web/src/styles/theme.generated.css`
    - Write `styles/skin.css` with beveled gray chrome, title bars, a self-hosted pixel font, a high-contrast focus ring, and the orange, purple, and green palette on near-black, and map the shadcn CSS variables in `index.css` to the skin tokens
    - Add a unit test that compares the generated CSS color values with `TEXT_PAIRS`
    - _Requirements: 21.2, 21.6_

  - [x] 11.4 Implement react-rnd windows and the layout store
    - Implement `windows/RndWindow.tsx` wrapping `react-rnd` with title-bar drag, resize handles, z-order on focus, and keyboard control (arrow keys move by 8 px, Shift with arrow keys resizes), and `windows/WindowHost.tsx` rendering the eight windows
    - Implement `stores/layoutStore.ts` (zustand 5 with `persist` and a custom storage using `saveLayout` and `loadLayout`, key `rvr.layout`)
    - _Requirements: 21.1, 21.3, 21.4, 21.5_

- [x] 12. Checkpoint - Ensure all tests pass
  - Ensure all tests pass, ask the user if questions arise.

- [x] 13. Implement session management
  - [x] 13.1 Implement SessionManager in `apps/web`
    - Implement `Session`, `ParticipantSlot`, `startCall`, `addSlot` (capacity 1), `onSetupTimeout` (30 s, with TURN hint when no TURN server is configured), `onConnectionLost` (10 s), and `endSession` closing the Peer_Connection, stopping the restoration pipeline, and releasing camera and microphone
    - Use `buildIceServers` and the injected Clock. Continue audio only when the camera is denied or unavailable
    - _Requirements: 1.1, 1.3, 1.5, 1.6, 1.7, 2.1, 2.3, 7.2, 7.3, 7.4, 22.4_

  - [x] 13.2 Implement Caller ID handling
    - Implement `onIncomingOffer`, `resolveDisplayName` using the Phone_Book, accept, decline, and the 30 s timer that sends a decline and records one missed call
    - _Requirements: 3.1, 3.2, 3.3, 3.4, 3.5, 3.6_

  - [x] 13.3 Implement the signaling client with reconnection
    - Implement a WebSocket client against `/signal?participantId=...` that reconnects with backoff, exposes a reconnecting state for the UI, and validates every incoming message with the zod schemas from `@rvr/contracts/signaling`, ignoring invalid messages
    - _Requirements: 23.5_

  - [x]* 13.4 Write property test for offer addressing
    - **Property 1: Offer addressing**
    - **Validates: Requirements 1.1**

  - [x]* 13.5 Write property test for session timeouts
    - **Property 2: Session timeouts**
    - **Validates: Requirements 1.5, 1.6**

  - [x]* 13.6 Write property test for teardown
    - **Property 3: Teardown releases resources**
    - **Validates: Requirements 1.7**

  - [x]* 13.7 Write property test for the single participant slot
    - **Property 5: Single participant slot in v1**
    - **Validates: Requirements 2.1, 2.3**

  - [x]* 13.8 Write property test for Caller ID resolution and timeout
    - **Property 6: Caller ID name resolution and unanswered timeout**
    - **Validates: Requirements 3.5, 3.6**

  - [x] 13.9 Cap signaling reconnection retries for close code 1008
    - In `apps/web/src/session/signaling-client.ts`, a 1008 close (origin rejected or duplicate participant id) currently retries forever with backoff capped at 30 s. Add a retry cap for 1008 only: default 5 consecutive 1008 closes, configurable through the client options
    - After the cap, set the status to `failed` with `lastCloseCode` 1008 and a user-visible reason. Other transient closes keep reconnecting as before, 1007 still stops immediately, and the counter resets after a successful open
    - Update `signaling-client.test.ts` with `FakeClock` tests for the cap, the reset, and the unchanged behaviors. Only touch `signaling-client.ts` and its test
    - _Requirements: 23.5_
- [x] 14. Implement the browser restoration pipeline
  - [x] 14.1 Implement the Sampler and audio clipper in `packages/core`
    - Implement `createSampler(rateFps)` selecting frames spaced at least `1000 / rate` ms apart, and `createAudioClipper(clipSeconds, sampleRate)` producing contiguous clips
    - _Requirements: 13.1, 13.2, 13.10_

  - [x] 14.2 Implement the restoration controller
    - Implement `Ctl`, `classify`, `step`, `onRateLimited`, `mayRequest`, `onProbeResult`, and the 30 s probe scheduling using the injected Clock
    - _Requirements: 13.8, 15.3, 16.2, 16.3, 16.4, 16.6_

  - [x] 14.3 Implement the browser RestorationClient
    - Implement `restoreFrame`, `restoreAudio`, `probe`, and `fetchConfig` against the proxy base URL, mapping 429 to `rateLimited` with `retryAfterSec` and other failures to `error`
    - Send only to the Restoration_Proxy, never to a provider. Import `ProxyErrorCode`, `ProxyErrorBody`, and `PublicRestorationConfig` from the generated `@rvr/contracts/api` types and read the `Retry-After` header and `retryAfterSec`
    - _Requirements: 13.1, 13.2, 14.2, 15.3_

  - [x] 14.4 Implement the restored presenter, lag calculation, and AuthenticRing
    - Implement `present` (drops sequence numbers not greater than the last shown), `current`, `computeLagSec`, `formatLag` (one decimal), and fallback label handling
    - Implement `AuthenticRing` retaining frames for at least `2 * latencyBudgetMs + 1000 / samplingRateFps` with a byte bound and oldest-first eviction
    - _Requirements: 13.7, 17.1, 17.2, 17.3, 17.4, 17.5, 18.4_

  - [x] 14.5 Implement the receive-side restoration pipeline orchestration
    - Implement `onAuthenticFrame` rendering the authentic frame first on a path that never awaits restoration, then sampling, gating with `mayRequest`, the Latency_Budget abort timer, and presenting in-budget results
    - Implement `onDecodedAudio` and the AudioRouter that always plays authentic audio, plays restored clips only in Restored_Only, discards late clips, and skips audio first when rate limited
    - Show the rate-limited and restoration-unavailable indicators, schedule probes, expose `stop()`, and send nothing when restoration is disabled
    - _Requirements: 13.1, 13.2, 13.6, 13.8, 13.9, 15.3, 16.1, 16.3, 16.5, 16.7_

  - [x]* 14.6 Write property test for sampling, clipping, and request gating
    - **Property 18: Sampling, clipping, and request gating**
    - **Validates: Requirements 13.1, 13.2, 13.8**

  - [x]* 14.7 Write property test for the restoration fallback state machine
    - **Property 24: Restoration fallback state machine**
    - **Validates: Requirements 16.2, 16.3, 16.4, 16.6**

  - [x]* 14.8 Write property test for restored presentation order
    - **Property 23: Restored presentation order**
    - **Validates: Requirements 13.7**

  - [x]* 14.9 Write property test for restored pane selection and fallback
    - **Property 22: Restored pane selection and fallback**
    - **Validates: Requirements 13.6, 16.1, 17.5**

  - [x]* 14.10 Write property test for restoration lag reporting
    - **Property 26: Restoration lag reporting**
    - **Validates: Requirements 17.1, 17.2, 17.3, 17.4**

  - [x]* 14.11 Write property test that the authentic path is never delayed
    - **Property 21: Authentic path is never delayed**
    - **Validates: Requirements 13.9, 16.5**

  - [x]* 14.12 Write property test for late audio clips
    - **Property 25: Late audio clips are discarded**
    - **Validates: Requirements 16.7**

  - [x]* 14.13 Write property test for rate-limited fallback and resume
    - **Property 32: Rate-limited fallback and resume**
    - **Validates: Requirements 15.3**

  - [x] 14.14 Replay the fallback scenarios through the restoration controller
    - In `apps/web/test/fallback-scenarios.test.ts`, read `packages/contracts/vectors/fallback-scenarios.json` (written by the Python harness in task 16.5), map each recorded proxy response to a `ClientResult`, run it through `classify`, `step`, `mayRequest`, and `RestoredPresenter`, and assert the expected Requirement 16 result (late frame shows the authentic frame with lag 0.0 and the fallback label, three consecutive late frames give Unavailable and a 30 s probe, a proxy error gives Unavailable)
    - _Requirements: 25.5, 16.1, 16.2, 16.3, 16.4_

- [x] 15. Implement view composition
  - [x] 15.1 Implement view modes and the no-signal check in `packages/core`
    - Implement `allowedViewModes`, `compose` (matched frame by `seq`), and `isNoSignal(lastFrameTime, now)` with a 3 s threshold
    - _Requirements: 4.2, 18.1, 18.2, 18.4, 18.5_

  - [x]* 15.2 Write property test for view mode composition
    - **Property 27: View mode composition**
    - **Validates: Requirements 18.1, 18.2, 18.4, 18.5**

  - [x]* 15.3 Write property test for the no-signal indicator
    - **Property 7: No-signal indicator**
    - **Validates: Requirements 4.2**

- [x] 16. Implement the Evaluation_Harness (Python, `rvr_eval`)
  - [x] 16.1 Implement dataset metadata validation and the split check
    - In `rvr_eval/dataset.py` implement the pydantic `SampleMeta` and `DatasetManifest`, `validate_sample` (all required fields, allowed licenses) and `check_split`
    - Add the Attribution_Record fields, a manifest at `apps/server/eval/manifest.json` sourcing NASA Image and Video Library and Internet Archive samples, and the documented tuning and held-out split
    - _Requirements: 24.1, 24.2, 24.3, 24.4, 24.5, 24.6, 24.7_

  - [x] 16.2 Implement PSNR and SSIM metrics with scikit-image
    - In `rvr_eval/metrics.py` implement `to_luma` (`round(0.299 R + 0.587 G + 0.114 B)` with numpy), `psnr` (`peak_signal_noise_ratio(data_range=255)`, `inf` when identical), `cap_psnr` (100 dB), `ssim` (`structural_similarity` with `data_range=255`, `win_size=11`, `gaussian_weights=True`, `sigma=1.5`, `use_sample_covariance=False`, `K1=0.01`, `K2=0.03`), and `percentile95` (nearest rank)
    - Raise `ValueError` for mismatched shapes and for images smaller than 11x11. Confirm against the known vectors that `win_size=11` gives the Wang et al. window with the installed scikit-image
    - _Requirements: 25.2, 25.4, 25.10_

  - [x] 16.3 Implement image IO and the degrade function
    - In `rvr_eval/imageio.py` implement `load_frame(path)`, `decode_png`, `encode_png`, and `resize_to` with Pillow (`Image.LANCZOS`), keeping the default decompression-bomb limit
    - In `rvr_eval/degrade.py` implement `quantize_gray16` and `encode_frame` (160x120 or 320x240, 16 gray levels with `level * 17`) and read the shared vector file `packages/contracts/vectors/quantize.json` in tests
    - _Requirements: 10.2, 10.3, 11.2, 11.3, 25.1, 25.9_

  - [x] 16.4 Implement `run_evaluation`, report writing, model comparison, and the CLI
    - In `rvr_eval/harness.py` degrade each sample with `encode_frame`, pass it through the Restoration_Adapter runnable as a `RestorationRequest` with `deadline_ms = math.inf` (no retry or fallback wrapper, so one attempt per sample, and a `PassthroughRunnable` baseline option), resize the restored image to the reference size, compute luma metrics, and honor the Rate_Limit with `SlidingWindowRateLimiter` and the injected `Clock` (sleep on `retry_after_sec`)
    - In replay mode, use a `ManualClock` advanced by the recorded `latency_ms` so reports are identical across runs. In `rvr_eval/report.py` implement `Report`, `compare_reports`, and `write_report` (sorted keys, 6-decimal rounding, `allow_nan=False`, PSNR capped at 100 dB)
    - In `rvr_eval/__main__.py` implement `run` (live or replay) and `compare` commands
    - _Requirements: 25.1, 25.3, 25.4, 25.6, 25.7, 25.8, 25.10_

  - [x] 16.5 Implement fallback scenario generation
    - In `rvr_eval/fallback.py` run each configured delay or failure scenario against the real proxy (`make_app` with a faulty runnable and a `ManualClock`), record the HTTP status, error code, retry-after, and elapsed time per request, and write `packages/contracts/vectors/fallback-scenarios.json` with the expected Requirement 16 result per scenario
    - _Requirements: 25.5, 16.1, 16.2, 16.3_

  - [x]* 16.6 Write property test for sample and split validation
    - **Property 38: Sample metadata and split validation**
    - **Validates: Requirements 24.2, 24.3, 24.4, 24.6, 24.7**

  - [x]* 16.7 Write property test for evaluation metrics and report
    - **Property 39: Evaluation metrics and report**
    - **Validates: Requirements 25.1, 25.2, 25.3, 25.4, 25.9, 25.10**

  - [x]* 16.8 Write property test for replay determinism and comparison
    - **Property 40: Replay determinism and comparison**
    - **Validates: Requirements 25.6, 25.7**

  - [x]* 16.9 Write property test that evaluation honors the rate limit
    - **Property 41: Evaluation honors the rate limit**
    - **Validates: Requirements 25.8**

  - [x] 16.10 Implement the dataset curation script
    - In `rvr_eval/curate.py` extract frames with the system `ffmpeg` binary through `subprocess.run` with an argument list (`shell=False`, `check=True`, `timeout`), check `shutil.which("ffmpeg")` and `ffmpeg -version` first and exit non-zero with an install message if missing, validate each sample with `validate_sample`, and document the `ffmpeg` prerequisite in `apps/server/src/rvr_eval/README.md`
    - _Requirements: 24.1, 24.3, 24.4, 24.6_

  - [x]* 16.11 Write unit tests for PSNR and SSIM known vectors
    - Identical images give SSIM 1 and PSNR infinity (100 after `cap_psnr`). Constant images `c1` and `c2` give `(2*c1*c2 + C1) / (c1^2 + c2^2 + C1)`. A constant offset `d` gives PSNR `10*log10(255^2 / d^2)`. Mismatched sizes and images under 11x11 raise `ValueError`. Add one fixed 16x16 gradient vector with a precomputed SSIM
    - _Requirements: 25.2, 25.10_

  - [x]* 16.12 Write a Hypothesis test for the harness degrade function
    - Python counterpart of the encoded-frame-format property: output dimensions, 16 gray levels with equal channels, and agreement with `quantize.json`
    - **Property 15: Encoded frame format**
    - **Validates: Requirements 10.2, 10.3, 11.2, 11.3**

  - [x] 16.13 Verify the dataset curation script against the live NASA and Internet Archive APIs
    - Runs only when explicitly invoked. Network access is allowed for this task only, and only for dataset curation
    - Run `rvr_eval.curate` with `--allow-network` on a small spec of 2 to 4 clips: at least one NASA Image and Video Library video and one Internet Archive item, public domain only
    - Confirm the real API field names and the `license` and `licenseurl` handling against the live responses. If they differ, fix `UrllibFetcher` parsing and the file-choice heuristics, and add offline tests with captured response fixtures for each parsing fix
    - Record the confirmed field names and the recorded attribution in `apps/server/eval/README.md`
    - Add curated manifest entries only when the license is verified from the live record. Never default a license
    - Commit no large media files. Store only metadata and, if small, a few extracted PNG frames. Otherwise keep media out of git and document how to re-fetch it
    - Only touch `apps/server/src/rvr_eval/curate.py`, its tests, and `apps/server/eval/**`
    - _Requirements: 24.1, 24.3, 24.4, 24.6_
- [x] 17. Checkpoint - Ensure all tests pass
  - Ensure all tests pass, ask the user if questions arise.

- [x] 18. Add deployment configuration
  - [x] 18.1 Add the Vercel configuration for the static frontend
    - Add `vercel.json` with the build command `pnpm turbo run build --filter=web`, output directory `apps/web/dist`, and SPA rewrites
    - Add `apps/web/.env.example` listing only `VITE_SIGNALING_URL`, `VITE_PROXY_URL`, and `VITE_STUN_URLS`
    - _Requirements: 23.1, 23.3_

  - [x] 18.2 Add the server container, Fly.io, and Render configuration
    - Add `apps/server/Dockerfile`, multi-stage: a builder stage from the uv image (`ghcr.io/astral-sh/uv:0.13.9` binary on a Python 3.13 slim image) that runs `uv sync --frozen --no-dev --no-install-project` and installs the project, and a runtime stage on `python:3.13-slim` that copies the virtual environment, runs as a non-root user, and starts `uvicorn rvr_server.app:create_app --factory --host 0.0.0.0 --port ${PORT:-8080} --ws-max-size 65536` with one worker. The `eval` extra is not installed
    - Add `apps/server/fly.toml` (internal port 8080, persistent WebSocket-capable service, HTTP health check on `/healthz`, one machine) and a root `render.yaml` (Docker web service with `dockerfilePath` and `dockerContext` under `apps/server`, health check path `/healthz`, one instance, `PORT` set to 8080). The health check never uses the rate-limited `/restore/health`
    - Add `apps/server/.env.example` listing every server variable from the design table with no real values, including the fallback, attempts, and concurrency variables, and a comment that `LANGSMITH_*` and `LANGCHAIN_*` variables must stay unset
    - _Requirements: 23.2, 14.1, 14.9_

- [x] 19. Integration and wiring
  - [x] 19.1 Add the live-server test fixture and server integration tests
    - In `tests/support/live_server.py` implement a fixture that starts `uvicorn.Server` in an asyncio task on an ephemeral port with `make_app` settings and returns the base URL, used with aiohttp and `websockets` clients
    - In `tests/integration/test_live_server.py` cover offer forwarding within 1 s between two clients, `/healthz` without rate limiting, and a rate-limited restoration request against a fake runnable
    - _Requirements: 1.2, 14.7, 15.2, 23.2_

  - [x] 19.2 Wire all components into the Videophone_App
    - Build `App.tsx` and `main.tsx` with `WindowHost`, the `sonner` Toaster, and the panels from task 19.6, and connect SessionManager, signaling client, FrameCodec, AudioWorklet, the lazy whiteboard, and the restoration pipeline with state, lag, fallback, and rate-limited indicators
    - Validate every incoming signaling message with the zod schemas from `@rvr/contracts/signaling` and ignore invalid ones. Fetch time-limited TURN credentials from `GET /ice`
    - Show the reconnecting indicator, bandwidth warning, no-signal indicator, and the TURN hint
    - Read base URLs from `readViteEnv` and fetch the public restoration config from the proxy
    - _Requirements: 1.3, 1.4, 4.1, 5.1, 7.1, 9.4, 13.1, 17.1, 18.1, 21.1, 21.2, 21.5, 22.4, 22.5, 23.3, 23.5, 28.3_

  - [x]* 19.3 Write integration tests
    - Peer_Connection establishment, level meter refresh, encoder reconfiguration within 2 s, picture adjust within 100 ms, view-mode switch within 200 ms, whiteboard element delivery within 500 ms over a fake data channel, and a live-provider round trip gated by environment variables and excluded from default runs
    - _Requirements: 1.3, 5.1, 8.1, 9.3, 10.4, 11.4, 18.3, 20.1_

  - [x]* 19.4 Write unit tests for UI behaviors and defaults
    - WebCodecs detection and canvas fallback, undelivered marking, default settings, rate-limited and restoration-unavailable indicators, view-mode offers, phone book call action, keyboard reachability, keyboard window move and resize, reconnect indicator, TURN hint, AudioWorklet registration, whiteboard lazy-load, and rejection of an invalid signaling message
    - Add Python unit tests for default config values (including 2 attempts and 4 concurrent calls), missing-key startup, a missing fallback key that drops the fallback, and startup failure with exit status 1 when `LANGSMITH_TRACING=true` is set, in `apps/server/tests/test_startup.py`
    - _Requirements: 4.4, 4.5, 6.4, 10.5, 11.5, 12.6, 13.10, 14.7, 14.9, 14.11, 15.3, 16.3, 18.1, 19.3, 21.5, 22.4, 23.5, 28.3_

  - [x] 19.5 Write the Playwright two-browser smoke test
    - Add `apps/web/playwright.config.ts` with `webServer` entries for the Vite preview build and the uvicorn server (`uv run uvicorn rvr_server.app:create_app --factory --port 8080`, `cwd` set to `apps/server`, `ALLOWED_ORIGINS` set to the preview origin), and Chromium launch args `--use-fake-device-for-media-stream` and `--use-fake-ui-for-media-stream`
    - In `apps/web/e2e/call.spec.ts` open two browser contexts, complete a call between them, and assert both sides reach Active and that a chat message sent by one arrives at the other. Add an `e2e` job to `.github/workflows/ci.yml` that sets up Node, pnpm, and uv, installs Chromium, and runs it
    - _Requirements: 26.4, 1.3_

  - [x] 19.6 Build the shadcn-based panels and zustand stores
    - Create `settingsStore`, `chatStore`, and `phoneBookStore` (backed by `createIdbPhoneBook`) in `apps/web/src/stores`
    - Create the panels in `apps/web/src/panels`: `CallerIdDialog` (shadcn dialog with Accept and Decline and a `sonner` toast for missed calls), `PhoneBookPanel` (`react-hook-form` with a zod resolver, context menu for Call, Edit, Delete), `PicturePanel` and `TransmissionPanel` (shadcn sliders, switch, select, tabs), `TalkPanel` (scroll-area, 1000-character validation), `AudioPanel`, `LocalPanel`, and `VideoPanel` with the view-mode select and the lag, fallback, and rate-limited indicators
    - _Requirements: 3.1, 3.3, 3.4, 5.1, 6.5, 8.1, 8.2, 9.1, 9.2, 17.1, 18.1, 19.1, 19.5, 19.6, 21.5_

- [x] 20. Final checkpoint - Ensure all tests pass
  - Ensure all tests pass, ask the user if questions arise.

- [x] 21. Rebuild the interface to match the original CU-SeeMe
  - Authoritative visual rules, measured values, and file layout: `.kiro/steering/ui.md`. Design: "Faithful CU-SeeMe interface". Reference images in `docs/ui-reference/` are local only and never committed.
  - [x] 21.1 Replace the pixel font with open-licensed bitmap fonts and record the licences
    - Remove `apps/web/src/assets/fonts/kenpixel.ttf` (Chromium rejects it with a cmap error). Add one Chicago-role font file and one Geneva-role font file under `apps/web/src/assets/fonts/`, and declare `RvrChicago` (12 px) and `RvrGeneva` (9 px) with `@font-face` in `apps/web/src/styles/fonts.css`
    - Rewrite `apps/web/src/assets/fonts/README.md` with the source URL, author, licence, and modification status of every font file
    - STOP AND ASK THE USER if no suitable open-licensed font file is available offline. Do not invent a font and do not download one without the user's approval
    - Add a unit test `apps/web/src/assets/fonts/fonts.test.ts` asserting every font file in the directory has a README entry and every `@font-face` source exists
    - _Requirements: 29.37, 29.38_
  - [x] 21.2 Add the Classic and Halloween theme tokens, the theme setting, and the generated CSS
    - In `packages/core/src/theme.ts` add `ThemeId`, `THEMES` (classic values measured in the design, halloween from `THEME_COLORS`), per-theme `TEXT_PAIR_TOKENS`, and the focus ring contrast pairs. Keep `contrastRatio`, `TEXT_PAIRS`, and `THEME_COLORS` exports
    - Update `scripts/gen-theme-css.ts` to write both token sets under `:root[data-theme="classic"]` and `:root[data-theme="halloween"]` into `apps/web/src/styles/theme.generated.css`
    - In `apps/web/src/stores/settingsStore.ts` add `theme` (default `classic`, persisted), `outputGainDb`, `micGainDb` (default 0, derive `volume` from `outputGainDb`), and `pttMode`. Apply `data-theme` on `document.documentElement`
    - Update `packages/core/src/theme.test.ts`, `apps/web/test/theme.test.ts`, and `apps/web/src/stores/stores.test.ts` for the two themes and the new settings
    - _Requirements: 21.2, 21.6, 21.7, 21.8, 21.9, 21.10_
  - [x] 21.3 Implement the pure desktop, layout, and model functions
    - Create `packages/core/src/desktop.ts` with `chooseScale`, `desktopOrigin`, `toDesktop`, `toClient`, `defaultMacLayout`, `cascade`, `saveMacLayout`, `loadMacLayout` (key `rvr.layout.v2`, ignores the old `rvr.layout` value), `toggleZoom`, `windowsForViewMode`, `statusStrips`, `windowTitle`, `participantRows`, `filterChat`, `dbToGain`, `transmitting` (PTT, mute, held), and `reflectorMessage`, using the default table in the design
    - Extend `WindowId` handling with the ids `remote`, `restored`, and `participants` without renaming the existing ids
    - _Requirements: 2.5, 2.6, 17.1, 17.4, 18.1, 18.3, 21.3, 21.4, 29.2, 29.4, 29.10, 29.11, 29.12, 29.13, 29.15, 29.16, 29.17, 29.18, 29.19, 29.20, 29.21, 29.22, 29.24, 29.25, 29.27, 29.28, 29.29, 29.33, 29.34_
  - [x] 21.4 Build the virtual desktop with integer scaling and pointer mapping
    - Create `apps/web/src/desktop/scale.ts` (React context, `useDesktopScale`, resize observer calling `chooseScale`) and `apps/web/src/desktop/VirtualDesktop.tsx` (640 by 480 checkerboard desktop, integer `transform: scale`, `image-rendering: pixelated`, centered with the checkerboard around it, `desktop.css`)
    - Pass the scale to `react-rnd` and map every pointer read through `toDesktop`
    - _Requirements: 29.1, 29.2, 29.3, 29.4, 29.5_
  - [x] 21.5 Build the Mac window chrome on top of react-rnd
    - Create `apps/web/src/windows/MacWindow.tsx` (outline, 18 px pinstriped title bar, 11 px close box at left, zoom box at right, 15 px grow box, active and inactive states, collapse) and `apps/web/src/styles/mac-chrome.css` and `apps/web/src/styles/mac-controls.css` (13 px buttons, checkbox, radio, slider, 15 px scrollbar, focus ring)
    - Update `apps/web/src/windows/RndWindow.tsx` to clamp windows inside the desktop, keep keyboard move and resize (8 px in desktop pixels), and use the `MacWindow` title bar as the focusable handle with accessible names
    - Update `apps/web/src/windows/layoutStore.ts` for `MacRect`, `open`, `collapsed`, and the close and zoom actions
    - Replace `'RvrPixel'` in the font family token in `packages/core/src/theme.ts` with `RvrChicago` / `RvrGeneva` roles, regenerate `theme.generated.css`, and remove the stopgap `--rvr-font-family` override in `skin.css`
    - _Requirements: 21.1, 21.5, 21.10, 21.12, 29.8, 29.9, 29.10, 29.11_
  - [x] 21.6 Build the menu bar and menus
    - Create `apps/web/src/menus/menuModel.ts` (`buildMenus`) and `apps/web/src/menus/MenuBar.tsx` with the 19 px bar, the generic multicolour application icon, File, Edit, Conference, Participants, and the theme toggle item, with the ARIA menu roles and keyboard navigation from the design
    - _Requirements: 21.5, 21.7, 21.11, 21.12, 29.6, 29.7_
  - [x] 21.30 Rework: replace the 640 by 480 virtual desktop with the full-viewport Desktop and the new layout functions
    - Delete `apps/web/src/desktop/scale.ts`, the scale context, and `VirtualDesktop.tsx`. Create `apps/web/src/desktop/Desktop.tsx` (1 px checkerboard filling the viewport in CSS pixels, origin at the viewport top left, no transform, no integer scaling, `image-rendering: pixelated`) and `apps/web/src/desktop/desktopStore.ts` (Desktop_Area size from a resize observer, `MENU_BAR_HEIGHT` 20, `MIN_VIEWPORT`)
    - Remove the `scale` prop and every `toDesktop` pointer mapping from `apps/web/src/windows/RndWindow.tsx`, and use `bounds="parent"` with the desktop area. Keep the 8 px keyboard move and resize clamped to the Desktop_Area
    - In `packages/core/src/desktop.ts` drop `chooseScale`, `desktopOrigin`, `toDesktop`, `toClient`, and the `DESKTOP` constant. Add `desktopArea(viewport)`, `fitIntoView(rect, area)`, `fitLayout(layout, area)`, `MIN_VIEWPORT`, `LAYOUT_VERSION` 3, `VU_SEGMENTS`, `levelToSegments`, and the viewport-aware `cascade(n, size, area)` starting at (40, 40) with 16 px steps. Revise `defaultMacLayout` to the new grid table (Audio 16,36,96,222; local video 128,36,162,186; remote video 306,36,162,186; Chat Window 128,238,402,149; Participant List 546,238,204,82) and `windowTitle` to the fallback display name, peer id, "CU-SeeMe User" with the IP-address check `looksLikeIp`
    - Move `saveMacLayout` and `loadMacLayout` to key `rvr.layout.v3` with `LAYOUT_VERSION` 3: any stored value of another version (the earlier `rvr.layout` and `rvr.layout.v2`) is dropped and the defaults are used. Update `apps/web/src/windows/layoutStore.ts` and create `apps/web/src/windows/defaultLayout.ts` so the store applies `fitLayout` on load and on viewport resize
    - Update `apps/web/src/windows/windows.test.tsx` and `packages/core/src/desktop.test.ts` for the removed functions and the new ones
    - _Requirements: 21.3, 21.13, 21.14, 21.15, 21.16, 21.17, 21.18, 29.1, 29.2, 29.3, 29.4, 29.12, 29.13, 29.55_
  - [x] 21.31 Rework: fix the chrome to the measured reference images
    - Title bar in `apps/web/src/styles/mac-chrome.css` and the tokens in `packages/core/src/theme.ts`: top edge row `#ccccff`, alternating `#eeeeee` / `#777777` pinstripe rows, bottom edge row `#a3a3d7`, then the 1 px black line. Inactive windows are flat `#eeeeee` with a `#555555` title. Regenerate `theme.generated.css` with `scripts/gen-theme-css.ts`
    - Create `apps/web/src/ui/PixelSprite.tsx` and `apps/web/src/ui/sprites.ts` (inline SVG of `<rect>` runs, `shape-rendering="crispEdges"`, fills from tokens) and `apps/web/src/ui/MacScrollbar.tsx`: System 7 scrollbar 15 px wide, `#dddddd` track with a `#777777` dot every 4 px, 1 px black borders, white thumb with 1 px black border, 15 by 15 arrow buttons with black pixel arrow glyphs, empty track in inactive windows
    - Buttons in `apps/web/src/styles/mac-controls.css`: pressed state inverts the bevel and moves the label 1 px down and right with `translate(1px, 1px)`. Create `apps/web/src/ui/DefaultButtonRing.tsx` drawing the dialog default button ring with a 3 px corner drawn as pixel steps (no `border-radius`, no antialiasing). Draw the grow box with the nested-squares glyph as a `PixelSprite` in `MacWindow.tsx`
    - Extend `apps/web/src/windows/windows.test.tsx` and `apps/web/test/theme.test.ts` with geometry checks of the title bar rows, the 15 px scrollbar, and the 13 px button height
    - _Requirements: 29.8, 29.9, 29.44, 29.45, 29.46, 29.47, 29.48, 21.9, 21.10_
  - [x] 21.34 Add the Demo Mode module
    - Create `apps/web/src/demo/seed.ts` (mulberry32 PRNG, fixed `DEMO_SEED`) and `apps/web/src/demo/demoData.ts` (`buildDemoData(seed)`: clearly fictional participants, status stats, chat lines, Phone Book entries, each carrying the demo marker and none satisfying `looksLikeIp`)
    - Create `apps/web/src/demo/testPattern.ts` (animated test-pattern canvas whose frame index is a pure function of `DemoClock` time, with `captureStream()` returning a `MediaStream` shown in both video windows) and `apps/web/src/demo/demoRestoration.ts` (`DemoRestorationClient` and `DemoClock` producing a fake restored view with fake lag and fallback)
    - Create `apps/web/src/demo/demoPhoneBook.ts` (in-memory `PhoneBookSource`, never opens IndexedDB) and `apps/web/src/demo/runtime.ts` with `createRuntime(demo)` that returns the demo equivalents and never calls the `SignalingClient` or `RestorationClient` constructors, importing the real modules lazily in the non-demo branch
    - Create `apps/web/src/stores/demoStore.ts` (`enabled` read once from `?demo=1`, `toggle()`, not persisted). Switching on hangs up any real Session and closes real signaling and restoration connections. Switching off removes all demo data from the displayed windows
    - Add unit tests `apps/web/src/demo/demo.test.ts` for determinism, the fictional marker, and the demo Phone Book not touching `fake-indexeddb`
    - _Requirements: 30.1, 30.2, 30.3, 30.5, 30.6, 30.7, 30.8, 30.9, 29.39, 29.41_
  - [x] 21.32 Wire the MenuBar into App with menu actions, the Demo label, and the Phone Book e2e fix
    - Create `apps/web/src/menus/menuActions.ts`: a plain map from every menu id in `buildMenus` to exactly one handler, covering `file.connect` (sets `dialogStore.connectOpen`), `file.phonebook`, `file.hangup`, `demo.toggle` (calls `demoStore.toggle`), `edit.picture`, `edit.local`, `conf.transmission`, `conf.whiteboard`, the Participants window toggles, `view.*` (applies `windowsForViewMode` in the same store transaction), and `theme.toggle`. Create `apps/web/src/stores/dialogStore.ts`
    - Update `apps/web/src/menus/menuModel.ts` and `MenuBar.tsx` to show the "Demo" label while Demo Mode is on, and update `apps/web/src/app/App.tsx` to render `Desktop`, `MenuBar` with `dispatchMenuAction`, `WindowHost`, and build services through `createRuntime(demoStore.enabled)`
    - Fix the three failing Playwright tests that open the Phone Book (`apps/web/e2e/call.spec.ts` and the phone book steps in `apps/web/e2e/timing.spec.ts`) to open it through File > Phone Book...
    - Add `apps/web/src/menus/menus.test.tsx` asserting the menu id set equals the `menuActions` key set, arrow-key navigation, and Escape closing
    - _Requirements: 19.1, 21.5, 21.11, 21.12, 29.6, 29.42, 29.43, 30.3, 30.4_
  - [x] 21.33 Build the Connect dialog
    - Create `apps/web/src/dialogs/ConnectDialog.tsx`: Mac modal with a single-line white text field (1 px black border) for the peer id of the other caller, a default "Connect" button drawn with `DefaultButtonRing`, and a "Cancel" button. Enter activates Connect, Escape activates Cancel, focus is trapped. Connect starts the call through `SessionManager.startCall` (the demo runtime in Demo Mode). Keep the Phone Book call action
    - Render it from `App.tsx` when `dialogStore.connectOpen` is set and add `apps/web/src/dialogs/connect.test.tsx` for Enter, Escape, the focus trap, and the Phone Book call action still working
    - _Requirements: 29.51, 29.52, 29.53, 29.54, 1.1, 2.7_
  - [x] 21.7 Rebuild the video window with title and two status strips from real statistics
    - Update `apps/web/src/panels/VideoPanel.tsx`: title from `windowTitle` (display name, else peer id, else "CU-SeeMe User", never an IP address), a 160 by 120 canvas with `imageSmoothingEnabled = false` and `image-rendering: pixelated` that scales nearest-neighbour with the window when the window is resized, initial outer size 162 by 186, title strip 18 px, status strip 1 (22 px) and 2 (24 px) from `statusStrips` fed by the real receive and send statistics and the Transmission_Control caps (0 for a missing value), and icon buttons for Picture Adjust and Transmission. In Demo Mode show the test-pattern stream and the demo stats
    - Both video windows are draggable and resizable inside the Desktop_Area
    - Keep the no-signal indicator, the reconnecting indicator, and the bandwidth warning, rendered with the Active_Theme
    - _Requirements: 4.1, 4.2, 4.3, 21.13, 21.19, 29.3, 29.13, 29.14, 29.15, 29.16, 29.17, 29.55_
  - [x] 21.8 Build the restored video window and the view-mode mapping
    - Create `apps/web/src/panels/RestoredVideoPanel.tsx` (title `windowTitle('restored')`, restored canvas, strip 2 "Lag N.Ns" or "fallback", rate-limited and unavailable indicators in strip 1, resizable with nearest-neighbour scaling) and `apps/web/src/stores/viewModeBridge.ts` that subscribes to the view mode and applies `windowsForViewMode` to `layoutStore` in one update (Authentic_Only closes the restored window, Side_By_Side opens both, Restored_Only opens the restored window and collapses the remote window). In Demo Mode the restored view comes from `DemoRestorationClient` with the fake lag and fallback
    - _Requirements: 17.1, 17.3, 17.4, 18.1, 18.2, 18.3, 18.5, 21.19, 29.18, 29.19, 29.20, 29.21, 29.22, 29.23, 30.5_
  - [x] 21.9 Rebuild the Audio panel
    - Update `apps/web/src/panels/AudioPanel.tsx`: speaker and microphone toggle buttons, two vertical sliders with ticks +10, 0, -10, -20, -30 mapped through `dbToGain`, Talk / Push to Talk button, PTT tab, disabled Lurkers tab and next arrow with the description "Not available in this version"
    - Replace the level bars with a segmented VU meter of `VU_SEGMENTS` discrete 2 px blocks drawn with `PixelSprite`, driven by `levelToSegments` of the RMS read from an `AnalyserNode` on the real post-gain microphone source once per animation frame (input and output level still update at least 10 times per second)
    - The Talk button shows the pressed state while held by pointer or Space, and releases on pointer up, pointer cancel, blur, and key up so a lost pointer never leaves the microphone open. When PTT mode is on the microphone transmits only while held (`transmitting`)
    - Apply the output gain to the remote playback gain node and the mic gain to the microphone gain node before the LPC-10 encoder (inspect `apps/web/src/audio` and `apps/web/src/app/App.tsx` wiring for the node names), and enable the mic track only when `transmitting` is true
    - _Requirements: 5.1, 5.2, 5.3, 29.32, 29.33, 29.34, 29.35, 29.36, 29.49, 29.50_
  - [x] 21.10 Rebuild the Chat Window
    - Update `apps/web/src/panels/TalkPanel.tsx`: pinstriped "Chat Window" content, plain "Name: message" transcript lines with the speaker name in bold (no bubbles, avatars, or timestamps) from real `chatStore` messages, `MacScrollbar` 15 px scrollbar, one-line entry at the bottom (Enter sends), Filter menu (All, Public, Private, also selects the send visibility), Reset, disabled Config with `aria-description` "Not available in this version", grow box, 1000 character validation. In Demo Mode the transcript comes from the demo chat lines
    - Add `clearView` to `apps/web/src/stores/chatStore.ts` (clears the local displayed transcript only and sets the filter to All) and a view filter field
    - _Requirements: 6.1, 6.2, 6.3, 6.4, 6.5, 29.27, 29.28, 29.29, 29.30, 29.31, 30.5_
  - [x] 21.11 Build the Participant List
    - Create `apps/web/src/panels/ParticipantListPanel.tsx` using `participantRows`: Visible Users (N), Hidden Users (0), Lurkers (0) with disclosure triangles, one row per connected participant with video and speaker cells, alternating row colors, and the footer "N participants" ("1 participant" for one). Rows come from real participants only (Hidden Users and Lurkers are 0) and show no IP address. In Demo Mode the rows come from the demo participants
    - _Requirements: 29.24, 29.25, 29.26, 29.39, 29.55, 30.5_
  - [x] 21.12 Build the Reflector Message dialog and wire it to slot-full and 1008
    - Create `apps/web/src/dialogs/ReflectorDialog.tsx` (Mac modal titled "Reflector Message", document icon, message, default OK button with `DefaultButtonRing`, focus trap, Enter activates OK) and `apps/web/src/stores/reflectorStore.ts`
    - In `apps/web/src/session/signaling-client.ts` call the store on a close with code 1008 using `reflectorMessage`, and in `apps/web/src/session/session-manager.ts` call it when the slot is full for an incoming offer (and decline that offer)
    - _Requirements: 2.5, 2.6, 2.7, 2.8_
  - [x] 21.13 Re-skin the Phone Book in Mac chrome
    - Update `apps/web/src/panels/PhoneBookPanel.tsx` to the layout of the Windows reference dialog: disabled Directory Services button, list box, New..., Remove, Edit..., Nickname group (Name, Address, disabled Send Video and Receive Video, disabled Conference ID and Password), Call, Close, disabled Help. Keep validation, IndexedDB persistence, the context menu, and the Phone Book's own Call action. Read and write contacts through the `PhoneBookSource` from `createRuntime`, so Demo Mode lists only the in-memory demo entries and never touches IndexedDB, and the list shows no IP address as a title
    - _Requirements: 19.1, 19.2, 19.3, 19.5, 19.6, 29.40, 29.41, 29.54, 30.5, 30.6_
  - [x] 21.14 Restyle Picture Adjust, Transmission, Local, and Whiteboard windows
    - Update `apps/web/src/panels/PicturePanel.tsx`, `TransmissionPanel.tsx`, `LocalPanel.tsx`, `LabeledSlider.tsx`, `apps/web/src/whiteboard/WhiteboardPanel.tsx`, and `apps/web/src/whiteboard/whiteboard.css` to the Mac controls, with the Whiteboard using the light Excalidraw theme under the Classic_Theme and the dark theme under the Halloween_Theme
    - _Requirements: 8.1, 9.1, 20.2, 20.6, 21.1, 21.2, 21.5_
  - [x] 21.15 Wire the window host to the default layout
    - Update `apps/web/src/windows/WindowHost.tsx` to render the open windows from the layout store (persisted under `rvr.layout.v3`, older layouts dropped by task 21.30), with secondary windows cascaded from (40, 40) in the viewport, and update `apps/web/src/app/App.tsx` to render `ReflectorDialog` and `ConnectDialog` next to `Desktop`, `MenuBar`, and `WindowHost`. Only the two video windows, Audio, Chat Window, and Participant List are open on first start, and every window is inside the Desktop_Area after a viewport resize
    - _Requirements: 21.1, 21.3, 21.11, 21.12, 21.13, 21.15, 21.16, 21.17, 21.18, 29.1, 29.12_
  - [x] 21.16 Update the existing unit and integration tests to the new interface
    - Update `apps/web/src/windows/windows.test.tsx`, `apps/web/src/panels/panels.test.tsx`, `apps/web/src/panels/ui-defaults.test.tsx`, and the keyboard reachability, view-mode switch (within 200 ms), and phone book call tests for the new components, accessible names, and default grid layout
    - Add `apps/web/src/panels/reflector.test.tsx` and `apps/web/src/panels/chat-audio.test.tsx` covering the Reflector dialog (OK default, focus trap, slot-full and 1008 messages), the "Name: message" transcript lines, the disabled Config, Lurkers, and Config descriptions, the held Talk button staying depressed and releasing on blur, and PTT behavior. Menu tests live in `apps/web/src/menus/menus.test.tsx` (task 21.32)
    - Add `apps/web/src/demo/demo-network.test.tsx` asserting that Demo Mode makes no `fetch`, `XMLHttpRequest`, `WebSocket`, `sendBeacon`, `EventSource`, or `RTCPeerConnection` call and constructs no `SignalingClient` or `RestorationClient`
    - _Requirements: 2.5, 2.6, 2.7, 2.8, 18.3, 21.5, 21.11, 21.12, 29.27, 29.31, 29.34, 29.36, 29.50, 30.7_
  - [x] 21.17 Update the Playwright call tests to the new interface
    - Update `apps/web/e2e/call.spec.ts` and `apps/web/e2e/timing.spec.ts` selectors to the full-viewport Desktop, the menus, and File > Connect... (no virtual desktop, no scale), and add a third-party refusal scenario that expects the "Reflector Message" dialog with "Sorry, maximum number of users exceeded."
    - Add a Playwright request-log check that `?demo=1` issues no network request beyond the static page assets
    - _Requirements: 1.3, 2.5, 26.4, 29.51, 30.2, 30.7_
  - [x] 21.18 Add Playwright screenshot baselines and geometry assertions
    - Add `apps/web/e2e/ui-layout.spec.ts` (Demo Mode, `?demo=1`) asserting, with `getBoundingClientRect`, the default window rectangles (table in the design, within 1 px) at viewports 1280 by 800 and 640 by 400, menu bar 19 px, title bar 18 px, video image 160 by 120, scrollbar 15 px, button height 13 px, the Desktop filling the viewport, every window inside the Desktop_Area, a window dragged or resized by the pointer ending within 1 px of the pointer, and a resized video window scaling its image
    - Add `apps/web/e2e/ui-visual.spec.ts` with screenshot baselines of our own UI in Demo Mode (same Demo_Data and test pattern) at 1280 by 800 and 640 by 400 in both themes, with fonts loaded (`document.fonts.ready`) and animations disabled, stored in `apps/web/e2e/__screenshots__/`. Never compare against files in `docs/ui-reference/`
    - _Requirements: 21.9, 21.15, 21.16, 29.1, 29.2, 29.4, 29.8, 29.12, 29.37, 30.9_
  - [x] 21.39 Fix visual fidelity issues found in the baseline review
    - Apply the new default layout (Audio 16,36,96,222; local video 128,36,162,186; remote video 306,36,162,186; Chat Window 128,238,402,149; Participant List 546,238,204,82; no default window overlaps another at viewports of 766 by 403 or more) in `packages/core/src/desktop.ts` and in all tests: the unit tests, the table in `apps/web/e2e/ui-helpers.ts`, and `apps/web/e2e/ui-layout.spec.ts` (including a no-overlap assertion at 1280 by 800)
    - Video windows: the grow box must not cover status strip 2. Status strip 2 shows its full text like the reference ("Receiving:  0 Kbps(105 cap)" form) and the text is never clipped. Reserve the strip width so the text ends before the grow box, and keep the 15 by 15 grow box inside the strip at the right and always visible. A grow box drawn only on hover and an invisible handle over the strip corner are not allowed
    - Video windows: status strip 1 shows pixel-sprite icons like the reference. The left icon is the picture icon and opens Picture Adjust. The right side has two icons, transmission/stop and settings, which open Transmission Control. These replace the "P" and "T" buttons drawn on the image
    - Audio panel: match the order in `cortland-cu-bj.JPG` and `umich-screen.gif`. Large speaker and microphone pixel-sprite icon buttons (mute toggles) at the top, then the two dB sliders with the +10 to -30 scale between or beside them and the VU meter, then a large full-width "Push to Talk" button, then the PTT, Lurkers and ">" tabs along the bottom edge. No label is clipped ("Lurkers" is fully visible) and the panel has no empty space
    - Chat Window: match `umich-chatwin.gif` order. Transcript with its scrollbar, then the one-line entry, then the Filter, Reset and Config button bar as the bottom row
    - Participant List: the group rows (Visible Users, Hidden Users, Lurkers) are `#cccccc` panel-face bars with disclosure triangles like the reference, the participant rows sit under Visible Users, and a footer row shows the total
    - Demo Mode data does not trigger the low-bandwidth warning: the demo available bandwidth is above the demo send rate
    - Regenerate the Playwright screenshot baselines of task 21.18 after these fixes
    - _Requirements: 21.1, 21.15, 21.16, 21.20, 29.1, 29.2, 29.4, 29.8, 29.12, 29.37, 30.2, 30.9_
  - [ ]* 21.19 Write property test for fitting the default layout into any viewport
    - **Property 48: Default layout fits or is moved into any viewport**
    - In `packages/core/src/desktop-layout.property.test.ts`
    - **Validates: Requirements 21.15, 21.16, 21.20, 29.1, 29.12**
  - [ ]* 21.20 Write property test for fit-into-view, cascade, and keyboard moves
    - **Property 49: Fit-into-view and cascade stay inside the Desktop_Area**
    - In `packages/core/src/desktop-fit.property.test.ts`
    - **Validates: Requirements 21.13, 21.14, 21.16, 21.17**
  - [ ]* 21.21 Write property test for the layout version round trip and old-version drop
    - **Property 50: Layout save and load round trip and old-version drop**
    - In `packages/core/src/desktop-layout-store.property.test.ts`
    - **Validates: Requirements 21.3, 21.4, 21.18**
  - [ ]* 21.22 Write property test for theme contrast and shared geometry
    - **Property 51: Both themes meet contrast and share geometry**
    - In `packages/core/src/theme-contrast.property.test.ts`
    - **Validates: Requirements 21.6, 21.7, 21.9, 21.10**
  - [ ]* 21.23 Write property test for status strip text
    - **Property 52: Status strip text is derived from real statistics**
    - In `packages/core/src/status-strip.property.test.ts`
    - **Validates: Requirements 29.15, 29.16, 29.17, 29.18, 17.1, 17.4**
  - [ ]* 21.24 Write property test for the view-mode window set
    - **Property 53: View mode determines the window set**
    - In `packages/core/src/view-windows.property.test.ts`
    - **Validates: Requirements 18.1, 18.3, 29.20, 29.21, 29.22, 29.23**
  - [ ]* 21.25 Write property test for titles and the participant list
    - **Property 54: Window titles and participant list come from real participants**
    - In `packages/core/src/participants.property.test.ts`
    - **Validates: Requirements 29.13, 29.19, 29.24, 29.25, 29.26, 29.39, 29.55**
  - [ ]* 21.26 Write property test for chat filter and send visibility
    - **Property 55: Chat filter and send visibility**
    - In `packages/core/src/chat-filter.property.test.ts`
    - **Validates: Requirements 29.27, 29.28, 29.29, 6.1, 6.2**
  - [ ]* 21.27 Write property test for the audio gain mapping
    - **Property 56: Audio gain mapping**
    - In `packages/core/src/audio-gain.property.test.ts`
    - **Validates: Requirements 29.33, 29.34, 5.2, 5.3**
  - [ ]* 21.28 Write property test for the zoom toggle
    - **Property 57: Zoom toggle round trip**
    - In `packages/core/src/zoom.property.test.ts`
    - **Validates: Requirements 29.10, 29.11**
  - [ ]* 21.29 Write property test for Reflector message selection
    - **Property 58: Reflector message selection**
    - In `packages/core/src/reflector-message.property.test.ts`
    - **Validates: Requirements 2.5, 2.6**
  - [ ]* 21.35 Write property test for the VU meter segment count
    - **Property 59: VU meter segment count is monotonic and bounded**
    - In `packages/core/src/vu-meter.property.test.ts`
    - **Validates: Requirements 29.49**
  - [ ]* 21.36 Write property test for Demo Mode network silence
    - **Property 60: Demo Mode issues zero network requests**
    - In `apps/web/src/demo/demo-network.property.test.tsx`
    - **Validates: Requirements 30.2, 30.3, 30.7**
  - [ ]* 21.37 Write property test for the demo phone book
    - **Property 61: Demo phone book never touches IndexedDB**
    - In `apps/web/src/demo/demo-phonebook.property.test.ts`
    - **Validates: Requirements 30.6, 30.8, 29.41**
  - [ ]* 21.38 Write property test for demo data determinism
    - **Property 62: Demo data is deterministic and fictional**
    - In `apps/web/src/demo/demo-data.property.test.ts`
    - **Validates: Requirements 30.5, 30.9, 29.55**
- [x] 22. Final checkpoint for the interface rebuild - Ensure all tests pass
  - Ensure all tests pass, ask the user if questions arise.

- [ ] 23. Demo Mode with the curated clips
  - Design: "Demo clips" under Demo Mode. Clips come from the task 16.13 output in `apps/server/build/curated/` and are converted offline. The converted files are git-ignored and never committed. No task in this group uses the network.
  - [x] 23.1 Add the `pnpm demo:prepare` script, the gitignore entry, and the docs
    - Add `scripts/demo-prepare.mjs`: read the curated manifest, keep only public-domain and CC0-1.0 clips, convert each `segment.mkv` with local ffmpeg to 320x240 letterboxed 20 s WebM (VP9 and Opus) in `apps/web/public/demo/`, write `clips.json` (id, title, file, license, attribution_text, source_url, duration), skip unchanged outputs, exit 1 with a clear message when ffmpeg, the manifest, or a clip is missing
    - Add the `demo:prepare` script to the root `package.json` (no new dependency) and `apps/web/public/demo/` to `.gitignore`
    - Document the command in `docs/e2e-web.md`
    - _Requirements: 30.10, 30.11, 30.12, 30.13_
  - [x] 23.2 Add the clip source, the Demo Clip menu, the info window, and the fallback
    - Add `apps/web/src/demo/clips.ts` (`parseClipsIndex`, `isAllowedLicense`, `selectClips`), `clipSource.ts` (hidden muted looping video drawn to a canvas, `captureStream`), and `clipMenu.ts`
    - Add the File > Demo Clip submenu and the "Demo Clip Info" secondary window with the attribution text; defaults are nasa-apollo13-splashdown (remote) and nasa-apollo11-prelaunch (local, or the next clip when equal)
    - Load `/demo/clips.json` from the same origin in `createRuntime(true)`; on any failure use the test pattern and show the menu items disabled with the description "Run pnpm demo:prepare"
    - Update the Property 60 request filter to allow same-origin `/demo/` GETs only
    - Update the Demo Mode section of `.kiro/steering/ui.md` to match
    - _Requirements: 30.14, 30.15, 30.16, 30.19, 30.20_
  - [x] 23.3 Wire the authentic degrade path and the local restoration filter through the restoration controller
    - Add `packages/core/src/demo-restore-filter.ts` (`restoreFilter`: 2x bilinear upscale plus 3x3 unsharp convolution, pure)
    - In `apps/web/src/demo`, pass the remote clip frames through the existing scaling, `encodeFrame`, and frame rate cap before the remote canvas; sample the degraded frame, apply `restoreFilter`, and return it from `DemoRestorationClient` with `DemoClock` so `step`, `mayRequest`, and `classify` produce lag, late frames, and fallback
    - _Requirements: 30.15, 30.17_
  - [x] 23.4 Add the demo audio path
    - Feed the remote clip audio through the LPC-10 encoder and decoder as the authentic voice, play the original clip audio on the restored side, and start Demo Mode with the speaker mute on
    - _Requirements: 30.18_
  - [x] 23.5 Add the Playwright clip spec gated on `clips.json`
    - In `apps/web/e2e/demo-clips.spec.ts`: `test.skip` unless `apps/web/public/demo/clips.json` exists; select a clip, assert remote frames have non-uniform pixels, the restored window shows a `Lag` value, no request goes to signaling, `/restore/*`, or `/ice`, and the attribution text is visible
    - Keep the screenshot baselines of task 21.18 on the test pattern
    - _Requirements: 30.16, 30.17, 30.20, 30.21_
  - [-] 23.6 Checkpoint - Ensure all tests pass
    - Ensure all tests pass, ask the user if questions arise.
  - [ ]* 23.7 Write property test for the restoration filter
    - **Property 63: Local restoration filter output has the restored size and is deterministic**
    - In `packages/core/src/demo-restore-filter.property.test.ts`
    - **Validates: Requirements 30.17**
  - [ ]* 23.8 Write property test for the licence filter
    - **Property 64: Clip selection never picks a clip with a disallowed licence**
    - In `apps/web/src/demo/clips.property.test.ts`
    - **Validates: Requirements 30.10, 30.14, 30.15**
  - [ ]* 23.9 Write property test for local and remote clip selection
    - **Property 65: Local clip differs from the remote clip when more than one clip exists**
    - In `apps/web/src/demo/clip-selection.property.test.ts`
    - **Validates: Requirements 30.15**
  - [ ]* 23.10 Write property test for the test-pattern fallback
    - **Property 66: Missing or invalid clips always fall back to the test pattern**
    - In `apps/web/src/demo/clip-fallback.property.test.tsx`
    - **Validates: Requirements 30.19**
  - [ ]* 23.11 Write property test for the authentic clip path
    - **Property 67: The authentic clip path applies the transmission settings**
    - In `apps/web/src/demo/clip-degrade.property.test.ts`
    - **Validates: Requirements 30.17**

## Notes

- Tasks marked with `*` are optional and can be skipped for faster MVP. The Playwright smoke test (19.5) and the fallback scenario replay (14.14) are required by Requirements 26.4 and 25.5 and are not optional
- npm dependencies are declared once in task 1.1 and by `shadcn add` in task 1.3. Python dependencies are declared once in task 1.7. Later tasks never edit a `package.json` or `pyproject.toml`, and `packages/core` has no barrel file, so tasks in the same wave write different files
- Run `pnpm audit:deps` (which runs `uv run python scripts/audit_deps.py`) after any dependency change. A failing package is replaced, not allowlisted
- Contract_Artifacts under `packages/contracts` are generated. Never edit `openapi.json`, `signaling.schema.json`, or `src/api.d.ts` by hand. Re-run `turbo run gen:contracts` after any change to a pydantic model or route, because CI fails on a stale artifact
- Python property tests are synchronous functions that drive coroutines with `asyncio.run`. Each carries `@settings(max_examples=100, deadline=None)`, a `@pytest.mark.property(N)` marker, and the tag `Feature: retro-videophone-resurrection, Property N: <title>`. TypeScript property tests use `numRuns: 100` and the same tag
- Server tests must not import `httpx` or Starlette's `TestClient`. Use `tests/support/asgi.py` and `tests/support/live_server.py`
- Server tests that need the application use `make_app` from `tests/support/apps.py` (task 4.3), so server property tests run after task 4.3
- Clock, provider runnables, HTTP client, and transport are faked in property tests, so no test sleeps or calls a network. The `no_external_network` fixture fails any test that contacts a non-loopback host
- `langchain-core` is the only LangChain package. Do not add `langchain`, `langgraph`, `langchain-community`, `langchain-huggingface`, `litellm`, or `huggingface-hub`, and never import `httpx` or `langsmith` in project code. `RunnableConfig.max_concurrency` does not cap calls across requests, so the concurrency cap is the `anyio.CapacityLimiter` in `GuardedRunnable`
- LangChain tracing stays disabled. Never set `LANGSMITH_*` or `LANGCHAIN_*` variables in any environment file or CI job. Run task 3.14 before task 3.15, and adjust the chain if a compatibility result differs from the design
- CI evaluation runs use replay mode. Live provider runs are manual and honor the Rate_Limit
- Each task references specific requirements for traceability
- Network access is allowed only for task 16.13 (dataset curation). Every other task and all tests run offline, including task 23.1, which converts the curated clips with the local ffmpeg
- Task group 21 rebuilds the interface. Read `.kiro/steering/ui.md` first. Reference screenshots in `docs/ui-reference/` are local only. Task 21.1 stops and asks the user when no suitable open-licensed font is available offline. Tasks 21.3 to 21.15 replace the layout and chrome of tasks 11.3, 11.4, 19.2, and 19.6 in place and do not renumber them. Tasks 21.1 to 21.6 are merged and kept as history. Rework tasks 21.30 to 21.34 (21.34 runs after 21.30 because it uses `looksLikeIp`) supersede the 640 by 480 virtual desktop, integer scale, and pointer mapping of 21.3 and 21.4 and run before the remaining panel tasks. Demo Mode (21.34) supplies the data for the Playwright baselines in 21.18
- This workflow produces planning artifacts only. Implementation starts from these tasks

## Task Dependency Graph

```json
{
  "waves": [
    { "id": 0, "tasks": ["1.1", "1.7"]},
    { "id": 1, "tasks": ["1.2", "1.3", "1.4", "1.6", "2.1", "2.5", "3.1", "3.2"]},
    { "id": 2, "tasks": ["1.8", "1.5", "2.2", "2.3", "2.6", "2.7", "2.8", "3.3", "3.7", "4.1", "4.2", "6.1", "6.2", "7.1", "7.2", "8.1", "9.1", "10.1", "11.1", "14.1", "14.2", "14.4", "15.1", "16.1", "16.2", "16.3"]},
    { "id": 3, "tasks": ["2.4", "3.4", "3.5", "3.14", "6.3", "6.4", "6.5", "6.6", "6.7", "6.8", "7.3", "7.4", "7.5", "7.6", "8.2", "8.3", "9.2", "10.2", "10.3", "11.2", "11.3", "13.1", "13.3", "14.6", "14.7", "14.8", "14.10", "15.2", "15.3", "16.6", "16.10", "16.11", "16.12"]},
    { "id": 4, "tasks": ["3.6", "3.8", "3.15", "10.4", "11.4", "13.2", "13.4", "13.9", "13.5", "13.6", "13.7", "16.4", "18.1"]},
    { "id": 5, "tasks": ["3.16", "3.17", "3.19", "4.3", "13.8", "16.7", "16.8", "16.9", "19.6"]},
    { "id": 6, "tasks": ["3.9", "3.10", "3.11", "3.12", "3.13", "3.18", "4.4", "4.5", "4.6", "4.7", "4.8", "16.5", "18.2", "19.1"]},
    { "id": 7, "tasks": ["14.3", "14.14"]},
    { "id": 8, "tasks": ["14.5"]},
    { "id": 9, "tasks": ["14.9", "14.11", "14.12", "14.13", "19.2"]},
    { "id": 10, "tasks": ["19.3", "19.4", "19.5"]},
    { "id": 11, "tasks": ["6.9"]},
    { "id": 12, "tasks": ["16.13"]},
    { "id": 13, "tasks": ["21.1", "21.2"]},
    { "id": 14, "tasks": ["21.3"]},
    { "id": 15, "tasks": ["21.30"]},
    { "id": 16, "tasks": ["21.34", "21.31", "21.19", "21.20", "21.21", "21.22", "21.23", "21.24", "21.25", "21.26", "21.27", "21.28", "21.29", "21.35"]},
    { "id": 17, "tasks": ["21.32", "21.36", "21.37", "21.38", "21.7", "21.9", "21.10", "21.11", "21.12", "21.13", "21.14"]},
    { "id": 18, "tasks": ["21.33", "21.8"]},
    { "id": 19, "tasks": ["21.15"]},
    { "id": 20, "tasks": ["21.16", "21.17"]},
    { "id": 21, "tasks": ["21.39"]},
    { "id": 22, "tasks": ["21.18"]},
    { "id": 23, "tasks": ["23.1", "23.7"]},
    { "id": 24, "tasks": ["23.2"]},
    { "id": 25, "tasks": ["23.3", "23.8", "23.9", "23.10"]},
    { "id": 26, "tasks": ["23.4", "23.5", "23.11"]}
  ]
}
```
