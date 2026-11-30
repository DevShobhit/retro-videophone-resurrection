# Design Document

## Overview

Retro Videophone Resurrection is a two-party peer-to-peer videophone with a Halloween-themed CU-SeeMe look. A small Signaling_Server brokers WebRTC setup. Media, chat, and whiteboard data then flow directly between peers. Outgoing video is degraded on purpose (4-bit grayscale or 24-bit color, 160x120 or 320x240) and voice uses LPC-10 at 2400 bps.

On the receiving side, an optional restoration pipeline produces a delayed, AI-enhanced "restored" view. Hosted inference takes seconds per request, so the pipeline samples 0.5 to 2 frames per second (default 1) and submits 2-second audio clips. The browser never talks to the inference provider. It calls the Restoration_Proxy, a thin HTTP service in the Python FastAPI application that holds the provider API keys and calls Replicate or a Hugging Face Inference Endpoint through the Restoration_Adapter, a model- and platform-agnostic langchain-core `Runnable` chain that is built from configuration. The restored view lags the authentic view. The Latency_Budget (default 3000 ms, range 500 to 30000 ms) bounds how long the app waits for a result before showing the Authentic_Signal in the restored pane. The lag is displayed to the caller.

Design decisions:

- **Authentic path is never delayed.** Received video and audio render and play directly from the decoder. The restoration pipeline taps the decoded stream, and no authentic render or playback code awaits a restoration call.
- **Delayed restored view, not a latency-bound filter.** The old model required restored frames within 250 ms. The new model treats restoration as a lagging side channel with a lag readout. A result is useful if it returns within the Latency_Budget. A late result is dropped (frames and audio clips alike).
- **Keys live only in the Restoration_Proxy.** Provider tokens are read from server environment variables into pydantic `SecretStr` fields, attached by the proxy, and redacted from every response, error, and log line. The frontend build receives only non-secret `VITE_` values.
- **TypeScript in the browser, Python on the server.** Session management, call state, chat, phone book, whiteboard sync, LPC-10, the video pipeline, and the restoration controller stay in the browser, because WebRTC peers live there. The server only routes signaling and proxies restoration. Server rules (signaling routing, presence, origin allowlist, TURN credentials, rate limiting, proxy validation, key redaction, config validation) and the evaluation harness are Python.
- **Pure core, thin shell.** In both languages the rules are pure or clock-injected functions. WebRTC, camera, microphone, HTTP, WebSocket, and provider calls are thin adapters. This keeps the core property-testable with fast-check in the browser and Hypothesis on the server.
- **Injected clock.** Every timeout reads time from a clock interface so tests use a fake clock. The browser uses a TypeScript `Clock` (30 s setup, 10 s loss, 3 s no-signal, Latency_Budget, 30 s probe). The server uses a Python `Clock` protocol (60 s rate window, provider timeout, TURN credential expiry, replay latency).
- **Provider swap by configuration.** `RESTORATION_PROVIDER`, `RESTORATION_FALLBACKS`, and the model identifiers select the providers when the chain is built at startup. No browser code changes.
- **LangChain for composition only.** The restoration layer uses `langchain-core` (the `Runnable` contract, `with_retry`, and `with_fallbacks`) and nothing else from LangChain. The provider calls are written with aiohttp. The rate limiter, the deadline guard, redaction, and the browser's fallback to the authentic signal stay outside LangChain (see "What LangChain does not replace").
- **Tracing is off.** LangSmith tracing can send run inputs to a third party. Startup fails when a tracing variable enables it, the tracing flags are forced to false, and a test asserts that no tracer callback is attached, so frames and audio clips go only to the configured provider.
- **Replay mode.** A recorded-response runnable (`ReplayRunnable`) makes evaluation deterministic without network access or provider cost.
- **Participant_Slot from day one.** Sessions hold a map of slots keyed by participant id. v1 enforces capacity one. Group calls (up to 8) raise the capacity and add a mixer, with no message format change.
- **Excalidraw whiteboard with a thin sync wrapper.** The Whiteboard is `@excalidraw/excalidraw`. Our wrapper sends only changed elements over the data channel and merges remote elements with Excalidraw's exported `reconcileElements` (version-based, with the version nonce as the tie-break). Both peers converge on the same element set without custom clocks or stroke code. The library is lazy-loaded, so it never slows call startup.
- **Typed contracts, generated from Python.** The pydantic models and FastAPI routes are the source of truth. The OpenAPI schema and the signaling JSON Schema are exported to `packages/contracts`, TypeScript types are generated from them with `openapi-typescript`, and the browser validates incoming signaling messages with zod schemas whose inferred type is compile-time checked against the generated types. CI fails when committed artifacts are stale (Requirement 28).
- **Established libraries first.** FastAPI, pydantic, pydantic-settings, structlog, aiohttp, langchain-core, scikit-image, shadcn/ui, Tailwind CSS, react-rnd, zustand, zod, and Excalidraw replace hand-written servers, validators, loggers, window managers, and whiteboard code. Only domain logic (LPC-10, restoration controller, sliding-window accounting) is written in-house.
- **Dependency policy.** A package is added only if its latest release (npm or PyPI) is recent and it is not deprecated or yanked. A CI audit enforces this (Requirement 27).

Language: TypeScript for browser interfaces and types, Python 3.13 for server and evaluation interfaces. Algorithms use Structured Pseudocode.

## Technology Stack and Dependency Policy

### Policy (Requirement 27)

- A package may be added as a direct dependency only if its latest release in its registry (npm or PyPI) is within roughly the last 12 months and it is not deprecated (npm), yanked, or classified `Development Status :: 7 - Inactive` (PyPI).
- The single script `scripts/audit_deps.py` is the Dependency_Audit for both ecosystems. It reads every `package.json` in the pnpm workspace and `apps/server/pyproject.toml` (`project.dependencies`, `project.optional-dependencies`, and `dependency-groups`, parsed with `tomllib`). It queries `https://registry.npmjs.org/<name>` (`dist-tags.latest`, `time[latest]`, `versions[latest].deprecated`) and `https://pypi.org/pypi/<name>/json` (`info.version`, the newest `upload_time_iso_8601` among `urls`, `urls[].yanked`, and `info.classifiers`). It uses only the Python standard library (`urllib.request`, `concurrent.futures`) so the audit itself adds no dependency.
- Rules: fail on deprecated, yanked, or inactive packages, fail when the latest release is older than 18 months, fail on any package in the Rejected_Package_List (`scripts/rejected-packages.json`, one list per ecosystem), fail when the release date cannot be determined, and warn when older than 12 months. Months are calendar months (a helper subtracts months and clamps the day).
- It also runs `pnpm audit --audit-level=high` and `pip-audit` on the exported lock file (`uv export --frozen --all-groups --no-hashes`), and fails on any high or critical finding (Requirement 27.9). It writes `deps-audit.json` with the resolved version and release date of every direct dependency and a `transitive` list (name, version, release date, requiring direct dependency, status).
- The decision rule is a pure function `evaluate_dependency(meta, now, policy, *, direct=True)` so it can be property-tested with Hypothesis (Property 42). With `direct=False` a failing result is downgraded to a warning that keeps the reason. Registry access is behind a `fetch_meta` function that tests replace with fixtures.
- CI runs the audit on every pull request and on a weekly schedule, because a package can become stale without any change in this repository. Dependabot (`.github/dependabot.yml`, weekly) proposes updates for the `npm`, `uv`, `docker`, and `github-actions` ecosystems.
- Where an established library or a component-library registry entry meets the policy, use it instead of custom code.
- The policy fails the build for direct dependencies only. For the Python project the audit also reads the locked packages from `uv.lock`, finds the ones that are not direct dependencies, fetches their registry metadata, and reports each one that is older than 12 months, deprecated, yanked, or inactive as a non-blocking warning that names the requiring direct dependency (Requirement 27.10). Every accepted transitive warning is documented under "Known transitive exceptions" below (Requirement 27.11). npm transitive dependencies are covered by `pnpm audit` only. Both ecosystems keep the high and critical vulnerability gate for transitive packages. Compatibility notes about specific packages are listed under "Install-time verification" below.
- **npm advisories are handled with pnpm overrides.** On 2026-11-19 `pnpm audit --audit-level=high` failed on `lodash-es` (below 4.18.1, GHSA-r5fr-rjxr-66jc) and `nanoid` (3.x below 3.3.18 and 4.x below 5.1.16; GHSA-28wg-ghj8-5hjv, GHSA-2v37-7h3g-55p8, GHSA-xwg4-73v4-xw9w). Both are reached only through `@excalidraw/excalidraw` 0.18.1. `pnpm-workspace.yaml` (pnpm 12 reads `overrides` there) pins patched ranges: `'lodash-es@<4.18.1': '^4.18.1'`, `'nanoid@>=3 <3.3.18': '^3.3.18'`, and `'nanoid@>=4 <5.1.16': '^5.1.16'`. After the change the audit reports no high or critical findings (1 low and 1 moderate remain), and the whiteboard tests that use the real `reconcileElements` pass. Maintenance: re-check the overrides whenever `@excalidraw/excalidraw` is upgraded, and remove them once upstream ships patched ranges. `pip-audit` reported no findings.

### npm dependency table

The user verified npm "last modified" dates on 2026-11-17. Exact latest-release dates are captured by the Dependency_Audit into `deps-audit.json` on the first run and the Release column below is updated from it. "Verified" means the package met the 12-month rule on 2026-11-17. A package that fails the audit at install time is replaced, not allowlisted.

| Package | Role | Version | Release | Verified |
|---|---|---|---|---|
| pnpm | Package manager, workspaces | 12.x | within 12 months | Yes |
| turbo | Monorepo task runner (also runs the Python tasks through `uv run`) | 2.x | within 12 months | Yes |
| typescript | Language | 7.x (fall back to latest 5.x or 6.x only if a tool requires it) | within 12 months | Yes |
| vite, @vitejs/plugin-react | Frontend build | 8.x | within 12 months | Yes |
| react, react-dom | UI | 19.x | within 12 months | Yes |
| tailwindcss, @tailwindcss/vite | Styling | 4.3.x | within 12 months | Yes |
| shadcn | Component registry CLI (copies components into `apps/web`) | 4.x | within 12 months | Yes |
| radix-ui (via shadcn components) | Accessible primitives | resolved by the registry | audited | Audit at install |
| tw-animate-css, tailwind-merge, clsx | Styling helpers | resolved at install | audited | Audit at install |
| lucide-react | Icons | resolved at install | audited | Audit at install |
| sonner | Toasts (Caller ID alerts) | resolved at install | audited | Audit at install |
| react-hook-form, @hookform/resolvers | Forms | resolved at install | audited | Audit at install |
| zod | Browser validation, including signaling messages | 4.x | within 12 months | Yes |
| openapi-typescript | Generates TypeScript types from the FastAPI OpenAPI schema | 7.13.0 | 2026-06-15 | Yes |
| react-rnd | Draggable, resizable windows | 10.5.x | within 12 months | Yes |
| zustand | Client state | 5.x | within 12 months | Yes |
| idb | IndexedDB wrapper | 8.0.x | within 12 months | Yes |
| @excalidraw/excalidraw | Whiteboard | 0.18.1 (MIT, React 17 to 19 peers) | 2026-11 | Yes |
| tsx | Run TypeScript scripts (bundle and secret scans, theme generator) | resolved at install | audited | Audit at install |
| mediabunny | Optional WebCodecs-based demuxing in the browser | 1.66 if used | within 12 months | Yes |
| vitest | Browser-side test runner | 5.x | within 12 months | Yes |
| fast-check | Browser-side property tests | 4.x | within 12 months | Yes |
| msw | Fake proxy HTTP in browser tests | 3.x | within 12 months | Yes |
| @testing-library/react, jsdom, fake-indexeddb | UI and IndexedDB tests | resolved at install | audited | Audit at install |
| @playwright/test | End-to-end smoke test | 1.65.x | within 12 months | Yes |
| eslint, typescript-eslint | Linting | eslint 10.x | within 12 months | Yes |

### Python dependency table (PyPI)

The user verified these PyPI release dates on 2026-11-17, including `langchain-core` 1.8.2 (released 2026-11-17). All versions are pinned exactly in `apps/server/pyproject.toml` and locked in `uv.lock`.

| Package | Role | Version | Release | Group |
|---|---|---|---|---|
| fastapi | Web framework, OpenAPI | 0.163.2 | 2026-11-17 | runtime |
| starlette | ASGI toolkit: middleware, WebSocket (imported directly) | 1.10.0 | 2026-10-24 | runtime |
| uvicorn | ASGI server, entry point | 0.54.0 | 2026-09-25 | runtime |
| pydantic | Request, response, and signaling models | 2.14.3 | 2026-11-05 | runtime |
| pydantic-settings | Environment configuration | 2.16.3 | 2026-11-13 | runtime |
| websockets | WebSocket protocol for uvicorn, and the client in tests | 17.4 | 2026-10-30 | runtime |
| anyio | Timeouts and task groups | 4.16.0 | 2026-11-01 | runtime |
| structlog | Structured logging with a redaction processor | 26.1.0 | 2026-06-06 | runtime |
| aiohttp | Async HTTP client for provider calls and test clients | 3.14.5 | 2026-10-11 | runtime |
| langchain-core | Runnable contract, `with_retry`, and `with_fallbacks` for the restoration provider layer (the only LangChain package) | 1.8.2 | 2026-11-17 | runtime |
| numpy | Array math in the harness | 2.5.5 | 2026-11-15 | `eval` extra |
| pillow | Image IO and resizing in the harness | 13.0.0 | 2026-10-16 | `eval` extra |
| scikit-image | `structural_similarity`, `peak_signal_noise_ratio` | 0.26.0 | 2025-12-20 | `eval` extra |
| uv | Package, environment, and lock management | 0.13.9 | 2026-11-17 | tool |
| ruff | Lint and format | 0.17.5 | 2026-11-12 | dev |
| mypy | Static types (strict) | 2.4.1 | 2026-10-28 | dev |
| pytest | Test runner | 9.2.0 | 2026-10-27 | dev |
| pytest-asyncio | Async tests | 1.5.0 | 2026-11-12 | dev |
| hypothesis | Property tests | 6.170.15 | 2026-11-06 | dev |
| pytest-httpserver | Fake provider HTTP server | 1.2.1 | 2026-11-10 | dev |
| schemathesis | Optional API contract fuzzing (non-blocking CI job) | 4.33.4 | 2026-11-12 | dev, optional |
| pip-audit | Vulnerability audit of the locked Python dependencies | 2.10.1 | 2026-06-10 | dev |

Notes:

- `scikit-image` 0.26.0 was released 2025-12-20, which is 11 months before 2026-11-17. The audit starts warning on 2026-12-20 and fails on 2027-06-20 unless a newer release exists. Plan to move to the next release when it appears.
- The `eval` extra is not installed in the server container image, so the runtime image carries no numpy, Pillow, or scikit-image. The provider runnables pass image and audio bytes through and decode nothing, so Pillow is not a runtime dependency.
- `langchain-core` is the only LangChain package. Checked on 2026-11-17 and not added: `langchain` 1.5.0 (2026-11-11), `langgraph` 1.2.22 (2026-11-14), `langchain-huggingface` 1.2.3 (2026-10-07), `langchain-community` 0.4.2 (2026-05-22), `litellm` 1.110.0 (2026-11-18), and `huggingface-hub`. They are on the Rejected_Package_List with reasons (see "Rejected packages"). `langsmith` 0.15.0 (2026-11-17) is a transitive dependency of `langchain-core` and is never imported by project code.
- Not declared: `opencv-python-headless` 5.1.0.95 (2026-11-17) and `limits` 5.8.0 (2026-02-05). Pillow covers resizing, and the sliding-window limiter is in-house. Add either only if a measured need appears, and record it here.

### Known transitive exceptions

The audit lists transitive packages in `deps-audit.json`. The packages below come with `langchain-core` (verified with `uv tree` in task 1.7). Transitive findings are non-blocking warnings: they never change the audit exit code, and every one is listed in `deps-audit.json` and printed in the report. The 2026-11-19 run reported 13 transitive warnings (frozenlist, h11, httpcore, httpx, license-expression, mdurl, pip-requirements-parser, pyyaml, requests-toolbelt, sniffio, sortedcontainers, tomli-w, zstandard) among 60 direct and 81 transitive packages. `httpcore` and `h11` come through `httpx`. Their versions and dates are taken from `deps-audit.json`.

| Package | Required by | Latest release | Audit result | Reason accepted |
|---|---|---|---|---|
| httpx | `langchain-core` 1.8.2 directly (verified with `uv tree --invert --package httpx`, 2026-11-19) | 0.28.1, 2024-12-06 | Warning (Rejected_Package_List hit and about 23 months old, so it would fail as a direct dependency) | We never import it (ruff `TID251` bans `httpx`), provider HTTP uses aiohttp, Starlette's `TestClient` is not used, and nothing in project code makes requests through it. Accepted only as transitive. A newer `httpx` release or a `langchain-core` change removes the warning |
| httpx2 | `langsmith` 0.15.0 | 2.16.2 | Pass (not stale) | `langsmith` depends on this separate package, not on `httpx`. Never imported by project code |
| langchain-protocol | `langchain-core` 1.8.2 | 0.0.21 | Resolved at install | New transitive dependency of `langchain-core`. Never imported by project code |
| langsmith | `langchain-core` | 0.15.0, 2026-11-17 | Pass | Fresh. Never imported by project code. Tracing is disabled (Requirements 14.8 and 14.9) |
| tenacity, jsonpatch, PyYAML, typing-extensions, packaging, uuid-utils | `langchain-core` | resolved at install | Reported by the audit | Document each one that warns, with its reason, in this table (Requirement 27.11) |

System prerequisites (not packages): the `ffmpeg` binary on `PATH`, used only by the dataset curation script through `subprocess`, and `uv` for the Python environment.

### Install-time verification

These items depend on package behavior that the plan cannot confirm without installing. Each has an owning task.

| Item | Risk | Owning task |
|---|---|---|
| Python 3.13 support of every pinned package (numpy 2.5.5, scikit-image 0.26.0, Pillow 13.0.0, aiohttp 3.14.5, langchain-core 1.8.2 and its dependencies). The `langchain-core` releases declare Python 3.10 or 3.11 as the minimum, so 3.13 should work | A package may lack wheels for 3.13 or require 3.14 | 1.7 |
| `langchain-core` 1.8.x `Runnable` subclassing with an async-only `ainvoke` (a sync `invoke` that raises), and `with_retry` and `with_fallbacks` called on such a subclass | Abstract members, `InputType` and `OutputType` inference for pydantic models, and whether the wrappers call only `ainvoke` | 3.14 |
| `with_retry` argument names (`retry_if_exception_type`, `wait_exponential_jitter`, `stop_after_attempt`) and that no wait happens between attempts when jitter is off | A renamed argument, or a default wait that spends the Latency_Budget | 3.14 |
| `with_fallbacks` error behavior | Expected: re-raises the first handled error when every runnable fails, and lets an unhandled exception propagate at once. The design relies on both | 3.14 |
| `RunnableConfig.max_concurrency` scope | Expected: it limits parallel work inside `batch` and parallel maps only, so the cross-request cap uses `anyio.CapacityLimiter`. Confirm it does not cap independent `ainvoke` calls | 3.14 |
| pydantic 2.14.3 with `langchain-core` 1.8.x, with a pydantic model (a `bytes` field with `repr=False`) as the Runnable input and output type | A version constraint conflict, or schema generation failing for the model | 3.14 |
| LangChain and LangSmith environment variable names, and the read-once caching of `langsmith` | Flag names can change between releases, and the guard must set the flags before the first LangChain import | 2.8 |
| `get_debug()` and `get_verbose()` from `langchain_core.globals` | Both must stay false, because debug mode prints chain inputs | 3.14 |
| No package imports `huggingface-hub` | `uv.lock` must not contain `huggingface-hub`, and the source must not import `huggingface_hub` | 3.14 |
| `httpx` provenance (verified 2026-11-19) | `uv tree --invert --package httpx` lists `langchain-core` 1.8.2 as the requirer of httpx 0.28.1 (2024-12-06). `langsmith` 0.15.0 uses `httpx2` 2.16.2 instead, and `langchain-protocol` 0.0.21 is a further transitive dependency of `langchain-core`. No project module imports `httpx` | 1.7 |
| scikit-image `structural_similarity` parameters | `win_size=11` must be passed with `gaussian_weights=True`, because the crop width follows `win_size` (default 7) while the gaussian filter radius follows `sigma` and `truncate`. Confirm the result matches the known vectors | 16.2 |
| `pytest-asyncio` 1.5 with Hypothesis 6.170 | `@given` does not support `async def` tests, so property tests are synchronous and drive coroutines with `asyncio.run` | 1.7 |
| Starlette `TestClient` needs `httpx` | Not used. Tests call the app through an in-house ASGI driver and through a real uvicorn server with aiohttp and `websockets` clients | 1.7 |
| `websockets` 17.4 with uvicorn 0.54.0 | Confirm the uvicorn `--ws websockets` implementation works with this major version | 1.7 |
| `pip-audit` with an exported lock file | Confirm the `--no-deps --disable-pip` flags for `-r` input | 1.4 |
| Dependabot `uv` ecosystem with `uv.lock` | Fall back to the `pip` ecosystem if the lock file is not supported | 1.6 |
| `zod` 4 `z.fromJSONSchema` | Not relied on. Browser schemas are hand-written and type-checked against generated types | 2.6 |

### Rejected packages

| Package | Ecosystem | Reason |
|---|---|---|
| httpx | PyPI | Last release 2024-12, stale. Rejected as a direct dependency and never imported. It arrives transitively as a direct requirement of `langchain-core` and is a known, accepted transitive exception (see "Known transitive exceptions"). Starlette's `TestClient` needs it, so tests do not use `TestClient` |
| langchain | PyPI | Meta package for agents and chains that pulls `langgraph` and more surface. A linear Runnable chain needs only `langchain-core` |
| langgraph | PyPI | Stateful agent graph runtime. Not needed |
| langchain-community | PyPI | Text and LLM integrations. The Replicate integration returns the first output as text and none handle binary image or audio. Latest 0.4.2 (2026-05-22) passes the age rule, so the reason is fit, not age |
| langchain-huggingface | PyPI | Text, chat, and embedding classes. It pulls `huggingface-hub` and has no raw-bytes image or audio path |
| litellm | PyPI | LLM gateway for text and chat APIs with a large dependency surface. Not needed |
| huggingface-hub | PyPI | Replaced by an aiohttp call to the configured endpoint URL. Dropping it avoids a second HTTP stack (`httpx`) and task methods that return PIL images |
| replicate (Python SDK) | PyPI | Last release 1.0.7 in 2025-05, stale. `ReplicateRunnable` calls the Replicate HTTP API with aiohttp |
| slowapi | PyPI | Not a policy failure. A fixed or approximate window does not give the exact sliding-window accounting the properties require, so the limiter is in-house |
| fluent-ffmpeg | npm | Deprecated. The harness calls the `ffmpeg` binary through `subprocess` |
| @ffmpeg/ffmpeg | npm | Last published 2025-04, stale |
| sharp | npm | Dropped with the Node harness. Pillow does image IO in Python |
| ssim.js | npm | Last published 2022. scikit-image replaces the in-house TypeScript implementation |
| image-ssim | npm | Last published 2022 |
| react95, @react95/core | npm | react95 last published 2022. Neither is used |
| class-variance-authority | npm | Last published 2024-11 |
| 98.css | npm | Last published 2025-04 |
| Custom Lamport-clock whiteboard | design | Replaced by Excalidraw |

`class-variance-authority` is imported by default shadcn component templates. After each `shadcn add`, a post-install step rewrites those imports to plain `clsx` and `tailwind-merge` variant maps in `apps/web/src/components/ui`, and the Dependency_Audit fails if the package reappears in any `package.json`.

### Monorepo layout

| Path | Contents |
|---|---|
| `packages/core` | Pure and clock-injected browser logic in TypeScript. No barrel file: consumers import subpaths such as `@rvr/core/sampler` through an `exports` map |
| `packages/contracts` | Contract_Artifacts: `openapi.json`, `signaling.schema.json`, generated `src/api.d.ts`, hand-written zod signaling schemas in `src/signaling.ts`, and shared test vectors in `vectors/` |
| `apps/web` | React 19, Vite 8, Tailwind v4, shadcn components, react-rnd windows, zustand stores, lazy Excalidraw whiteboard |
| `apps/server` | uv project (Python 3.13, `src` layout, `pyproject.toml`, `uv.lock`). Package `rvr_server` is the FastAPI application (signaling, restoration proxy, middleware). Package `rvr_eval` is the Evaluation_Harness (installed with the `eval` extra). A small `package.json` exposes `build`, `typecheck`, `lint`, `test`, and `gen:contracts` scripts that call `uv run`, so Turborepo can schedule them |
| `scripts` | `audit_deps.py` and `rejected-packages.json`, TypeScript build checks (`verify-no-secrets.ts`, `verify-bundle-split.ts`), theme CSS generator |

Turborepo (`turbo.json`) defines `build`, `typecheck`, `lint`, `test`, and `gen:contracts` tasks with dependency ordering and caching. The `gen:contracts` task in `packages/contracts` depends on `@rvr/server#gen:contracts`. Vitest 5 runs as one root config with a project per TypeScript package. The Python suite runs as `uv run pytest` through the `@rvr/server` `test` script.

Python tooling configuration lives in `apps/server/pyproject.toml`: `requires-python = ">=3.13"`, ruff (lint and format), mypy in strict mode, and pytest with `asyncio_mode = "auto"`, `pythonpath = ["../../scripts"]`, and a Hypothesis profile that sets `max_examples=100` and `deadline=None`.
## Architecture

### System context

```mermaid
flowchart LR
  subgraph ClientA[Videophone_App A - Vercel static site]
    UI_A["React, shadcn/ui, react-rnd windows, zustand"]
    WB_A["Whiteboard sync wrapper + lazy Excalidraw chunk"]
    SM_A[SessionManager]
    MP_A[MediaPipeline - Canvas, WebCodecs, AudioWorklet LPC-10]
    RP_A[RestorationPipeline]
    CT_A["Generated types + zod signaling schemas"]
  end
  subgraph ClientB[Videophone_App B]
    SM_B[SessionManager]
    MP_B[MediaPipeline]
  end
  subgraph Py[Python service - Fly.io or Render - FastAPI on uvicorn]
    MW["Middleware: CORS allowlist, security headers"]
    SIG["Signaling_Server - WebSocket route /signal"]
    ICE["TURN credential route /ice"]
    PX["Restoration_Proxy - /restore routes, pydantic models"]
    AD["Restoration_Adapter: langchain-core Runnable chain with retry and fallback"]
    RL["SlidingWindowRateLimiter - in-house"]
    CFG["Settings - pydantic-settings"]
    LOG["structlog with redaction"]
  end
  PROV[(Replicate or Hugging Face Inference Endpoints)]
  STUN[(STUN / TURN)]
  SM_A <-- offers, answers, ICE --> SIG
  SM_B <-- offers, answers, ICE --> SIG
  MP_A <== video, audio, chat, whiteboard over Peer_Connection ==> MP_B
  MP_A -.-> STUN
  SM_A -- time-limited TURN credentials --> ICE
  RP_A -- sampled frames, audio clips --> PX
  MW --> SIG
  MW --> PX
  PX --> RL
  PX --> AD
  AD -- provider API key attached here --> PROV
  CFG --> PX
  CFG --> SIG
  PX --> LOG
  UI_A --- SM_A
  UI_A --- MP_A
  UI_A --- RP_A
  UI_A --- WB_A
  UI_A --- CT_A
  WB_A <== element updates over data channel ==> MP_B
```

The Signaling_Server and the Restoration_Proxy run in one Python process with one uvicorn worker (Requirement 23.2). The session registry and the rate limiter are in memory, so the service must run as a single worker and a single instance. They share the `Settings` object and the session registry, so the proxy can check that a restoration request names an active session. `create_app(settings, *, adapter, clock, registry)` is an application factory (`adapter` is the Restoration_Adapter Runnable chain, and tests pass a fake runnable), so tests can build the app with fakes and drive it through the in-house ASGI driver or a real uvicorn server on an ephemeral port.

### Contract flow

```mermaid
flowchart LR
  M["pydantic models and FastAPI routes"] -->|rvr_server.contracts export| O["openapi.json"]
  M -->|TypeAdapter JSON Schema| S["signaling.schema.json"]
  O -->|openapi-typescript| T["src/api.d.ts"]
  S -->|fixtures and type check| Z["zod signaling schemas"]
  T --> Z
  T --> W["apps/web and packages/core"]
  Z --> W
  O -->|CI regenerate and git diff| CI[Stale artifact check]
  S --> CI
  T --> CI
```

The export step writes sorted, indented JSON, so the output is deterministic. The signaling models are merged into the OpenAPI `components.schemas` by a custom `app.openapi` function, so `openapi-typescript` also emits their TypeScript types even though WebSocket routes are not part of OpenAPI. The zod schemas are written by hand in `packages/contracts/src/signaling.ts`, and a type-level assertion (`satisfies z.ZodType<components['schemas']['SignalMessage']>`) fails the TypeScript build when they drift from the generated types. A Vitest contract test also validates the shared fixtures `vectors/signaling-valid.json` and `vectors/signaling-invalid.json` (written by the Python export) with the zod schemas.

### Deployment topology

```mermaid
flowchart TB
  Browser[Browser] -->|static assets| Vercel[Vercel - Vite build]
  Browser -->|wss: signaling| Py[Fly.io / Render - Python container, uvicorn]
  Browser -->|https: /restore and /ice| Py
  Py -->|https, provider key| Provider[Replicate / Hugging Face]
  Browser -->|ICE| STUN[STUN / TURN]
  CI[CI] -->|build, uv image| Py
```

The container is built in two stages from a uv-based Python image. The first stage runs `uv sync --frozen --no-dev` into a virtual environment. The second stage copies the environment into a slim Python image, runs as a non-root user, and starts `uvicorn rvr_server.app:create_app --factory` with one worker. The platform health check calls `GET /healthz`.
### Session state machine

```mermaid
stateDiagram-v2
  [*] --> Idle
  Idle --> Offering: startCall
  Idle --> Ringing: incomingOffer
  Ringing --> Connecting: accept
  Ringing --> Idle: decline / 30 s timeout (missed call)
  Offering --> Connecting: answer received
  Connecting --> Active: peer connected
  Connecting --> Failed: 30 s timeout
  Active --> Ended: hangup
  Active --> Ended: connection lost for 10 s
  Failed --> Idle
  Ended --> Idle
```

### Restoration state machine

The controller tracks the number of consecutive sampled frames that exceeded the Latency_Budget. Three consecutive late frames suspend restoration. While suspended, a probe every 30 seconds tests the proxy.

```mermaid
stateDiagram-v2
  [*] --> Active
  Active --> Degraded: sampled frame late
  Degraded --> Degraded: late, fewer than 3 consecutive
  Degraded --> Active: frame in budget
  Degraded --> Unavailable: 3rd consecutive late frame
  Active --> Unavailable: proxy error or unreachable
  Degraded --> Unavailable: proxy error or unreachable
  Unavailable --> Unavailable: probe late or failed (retry in 30 s)
  Unavailable --> Active: probe in budget
```

Rate limiting is an overlay, not a state. When the proxy answers `RATE_LIMITED`, the pipeline stops sending until the `retryAfter` time passes, shows the Authentic_Signal in the restored pane, and shows a rate-limited indicator. The controller state is unchanged.

### Restoration request sequence

```mermaid
sequenceDiagram
  participant V as Video pipeline
  participant S as Sampler
  participant C as RestorationClient (browser)
  participant P as Restoration_Proxy
  participant L as SlidingWindowRateLimiter
  participant A as Restoration_Adapter (Runnable chain)
  participant R as Provider
  V->>V: render authentic frame immediately
  V->>S: decoded frame(seq, receivedAt)
  S->>C: sampled frame (1 to 2 per second at most)
  C->>P: POST /restore/frame (session id, seq)
  P->>P: gate: availability, size, shape, session
  P->>L: try_acquire(session)
  alt over limit
    P-->>C: 429 RATE_LIMITED, retryAfter
  else accepted
    P->>A: ainvoke(RestorationRequest, deadline = now + Latency_Budget)
    A->>R: HTTPS with API key (retry, then next provider, only before the deadline)
    R-->>A: restored image
    A-->>P: RestorationResult
    P-->>C: 200 restored frame
  end
  C->>C: returned within Latency_Budget? display : drop and show authentic
```

### Video data flow (receive side)

```text
RemoteFrame(seq) -> decode -> AuthenticFrame(seq, receivedAt)
     |-> render immediately in the authentic pane (never delayed)
     |-> AuthenticRing.put(seq, frame)             // retained for matched-frame option
     |-> Sampler.offer(frame)                      // drops frames between samples
            -> [restoration enabled and state != Unavailable and not rate-limited]
               RestorationClient.restoreFrame(frame)
                 in budget  -> RestoredFrame(seq) -> restored pane, lag = now - receivedAt(seq)
                 late/error -> restored pane shows Authentic frame, lag 0.0, "fallback" label
```

## Components and Interfaces

### Shared types

```typescript
type ColorMode = 'Grayscale_4bit' | 'Color_24bit';
type CompressionProfile = 'Standard' | 'High_Res';
type ViewMode = 'Authentic_Only' | 'Restored_Only' | 'Side_By_Side';
type RestorationState = 'Active' | 'Degraded' | 'Unavailable';
type Millis = number;

interface Frame {
  seq: number;              // source sequence number, strictly increasing per slot
  width: number;
  height: number;
  pixels: Uint8ClampedArray; // RGBA, 4 bytes per pixel
  receivedAt: Millis;        // receiver-local arrival time of the source frame
}

interface AudioClip {
  startSeq: number;          // index of the clip in the stream
  sampleRate: number;        // 8000 for decoded LPC-10 audio
  samples: Float32Array;     // 2 s by default
  receivedAt: Millis;        // arrival time of the clip's last sample
}

interface Clock {
  now(): Millis;
  schedule(delay: Millis, cb: () => void): number;
  cancel(handle: number): void;
}
```

`receivedAt` is measured on the receiving machine so that lag never depends on the sender's clock.

### Server application structure (FastAPI)

```text
apps/server/
  pyproject.toml          uv project, pinned dependencies, ruff, mypy, pytest config
  uv.lock
  Dockerfile              multi-stage uv build
  src/rvr_server/
    app.py                create_app(settings, ...) application factory, lifespan, /healthz
    __main__.py           development entry point (uvicorn.run with the factory)
    settings.py           pydantic-settings Settings, load_settings, ConfigIssue
    logging.py            redact(), structlog configuration, redaction processor
    clock.py              Clock protocol, MonotonicClock, ManualClock
    ratelimit.py          SlidingWindowRateLimiter
    registry.py           SessionRegistry (active sessions), shared by signaling and proxy
    hub.py                SignalingHub (connections, routing), origin_allowed
    cost.py               CostLedger, CostRecord
    turn.py               TurnProvider protocol, HmacTurnProvider, StaticTurnProvider
    contracts.py          export of openapi.json and signaling.schema.json
    models/signaling.py   SignalMessage, SignalError, SignalType (pydantic)
    models/restoration.py ProxyErrorBody, ProxyErrorCode, PublicRestorationConfig, RestoreHeaders
    middleware.py         SecurityHeadersMiddleware (pure ASGI), CORS setup
    routers/signaling.py  WebSocket /signal
    routers/ice.py        GET /ice
    routers/restoration.py  /restore/* routes, ordered gate, error handlers
    adapters/             base.py (models, errors, RestorationRunnable), replicate.py (ReplicateRunnable), huggingface.py (HuggingFaceEndpointRunnable), recording.py (RecordRunnable, ReplayRunnable), passthrough.py, guard.py (GuardedRunnable), registry.py (MODEL_REGISTRY), chain.py (build_restoration_chain)
    tracing.py            tracing_issues, force_tracing_off, STARTUP_TRACING_ISSUES
  src/rvr_eval/           Evaluation_Harness (see below)
  tests/                  pytest, Hypothesis, support/ (ASGI driver, live server, fake provider)
```

Application assembly in `create_app`:

- Settings are loaded once. A `ValidationError` is converted to `ConfigIssue` records, logged without input values, and the process exits with status 1 (Requirement 13.11).
- State lives in one `AppState` dataclass on `app.state.rvr`: `settings`, `clock`, `registry`, `hub`, `limiter`, `ledger`, `adapter`, `turn_provider`, and `secrets`. Route functions read it through a `get_state(request)` dependency, so tests replace any member.
- The lifespan context creates the shared `aiohttp.ClientSession` (used by the provider runnables), builds the Restoration_Adapter with `build_restoration_chain(settings, session, clock)`, and closes the session on shutdown.
- Before it loads settings, `create_app` checks `STARTUP_TRACING_ISSUES` (see "Tracing guard"). Any entry logs the variable names and exits with status 1.
- Middleware order (outermost first): `SecurityHeadersMiddleware`, then Starlette `CORSMiddleware` with `allow_origins=settings.allowed_origins` (an empty list allows no origin), `allow_methods=["GET", "POST", "OPTIONS"]`, `allow_headers=["Content-Type", "X-Session-Id", "X-Frame-Seq", "X-Clip-Seq"]`, and `expose_headers=["Retry-After"]`. No third-party security-header package is added.
- `SecurityHeadersMiddleware` sets `X-Content-Type-Options: nosniff`, `Referrer-Policy: no-referrer`, `X-Frame-Options: DENY`, and `Strict-Transport-Security: max-age=15552000` on every response, and `Cache-Control: no-store` on `/restore/*` and `/ice`. It sets `Content-Security-Policy: default-src 'none'; frame-ancestors 'none'` on every response except the interactive docs paths (`/docs`, `/redoc`), which need script and style sources.
- Routers: `routers/signaling.py`, `routers/ice.py`, and `routers/restoration.py`, plus `GET /healthz` on the app. `/healthz` returns `{"status": "ok"}`, needs no state, and is never rate limited. The rate limiter is applied only by the restoration gate, so signaling and `/healthz` cannot be limited by it.
- Request bodies and signaling messages are validated by pydantic models. Hand-written checks cover only what pydantic cannot express (PNG and WAV magic bytes and the body size limit).
- OpenAPI docs are served at `/docs` and `/openapi.json` by FastAPI. Response models and `responses=` entries document every error code.
- Production runs `uvicorn rvr_server.app:create_app --factory --host 0.0.0.0 --port $PORT --ws-max-size 65536` with exactly one worker. Development runs `uv run python -m rvr_server`, which calls `uvicorn.run(..., factory=True, reload=True)`.

### Signaling_Server (Requirements 1, 2, 22.5, 23.4, 28.2, 28.5)

Signaling messages are pydantic models. The wire format is camelCase JSON (`alias_generator=to_camel`, `populate_by_name=True`), and `extra="forbid"` rejects unknown fields.

```python
class SignalType(StrEnum):
    OFFER = "OFFER"; ANSWER = "ANSWER"; ICE = "ICE"; DECLINE = "DECLINE"; HANGUP = "HANGUP"

Id = Annotated[str, StringConstraints(min_length=1, max_length=64, pattern=r"^[A-Za-z0-9._:-]+$")]

class SignalMessage(WireModel):                 # WireModel: frozen, camelCase aliases, extra="forbid"
    type: SignalType
    session_id: Id
    from_participant: Id
    to_participant: Id
    payload: Annotated[str, StringConstraints(max_length=65_536)]   # SDP or ICE JSON, never media
    display_name: Annotated[str, StringConstraints(max_length=64)] | None = None   # announced by OFFER

class SignalError(WireModel):
    type: Literal["ERROR"] = "ERROR"
    error_code: int
    message: str
    session_id: str | None = None

ERR_UNKNOWN_PARTICIPANT = 4404
ERR_SPOOFED_SENDER = 4403
WS_POLICY_VIOLATION = 1008          # close code for a rejected handshake or duplicate participant
WS_INVALID_PAYLOAD = 1007           # close code for a frame that is not a valid SignalMessage
```

```text
STATE connections: Map<ParticipantId, Connection>     // each Connection owns a bounded outbound queue (256)

FUNCTION route(msg, sender) -> SignalResult:           // SignalingHub.route, no I/O except the enqueue
  IF msg.fromParticipant != sender THEN RETURN Rejected(ERR_SPOOFED_SENDER)
  IF msg.toParticipant NOT IN connections THEN RETURN Rejected(ERR_UNKNOWN_PARTICIPANT)
  update registry: OFFER opens session(msg.sessionId, from, to); HANGUP or DECLINE closes it
  connections[msg.toParticipant].enqueue(msg)
  RETURN Delivered

FUNCTION origin_allowed(originHeader, allowedOrigins: Set<String>) -> Boolean:
  RETURN originHeader IS NOT NULL AND originHeader IN allowedOrigins
```

The WebSocket route:

```python
@router.websocket("/signal")
async def signal(ws: WebSocket, participant_id: Annotated[Id, Query(alias="participantId")], state=Depends(get_state)):
    if not origin_allowed(ws.headers.get("origin"), state.settings.allowed_origins):
        await ws.close(code=WS_POLICY_VIOLATION)      # before accept: the ASGI server answers HTTP 403
        return
    if not state.hub.try_register(participant_id, ws):
        await ws.close(code=WS_POLICY_VIOLATION)      # id already connected
        return
    await ws.accept()
    try:
        async for raw in ws.iter_text():
            try:
                msg = SignalMessage.model_validate_json(raw)
            except ValidationError:
                await ws.close(code=WS_INVALID_PAYLOAD)           # never routed
                return
            result = state.hub.route(msg, sender=participant_id)
            if not result.ok:
                err = SignalError(error_code=result.error_code, message=result.reason, session_id=msg.session_id)
                await ws.send_text(err.model_dump_json(by_alias=True))
    except WebSocketDisconnect:
        pass
    finally:
        state.hub.unregister(participant_id)          # also closes that participant's sessions in the registry
```

Rules:

- The origin check runs during the handshake and before `accept()`. Closing before accept makes Starlette and uvicorn refuse the upgrade with HTTP 403. A missing `Origin` header is rejected, so non-browser clients cannot connect unless the operator allows them by origin.
- The `participantId` query parameter is validated by the same `Id` type. An invalid value is closed with 1008 by FastAPI's WebSocket validation.
- The sender identity is the `participantId` of the connection. A message whose `fromParticipant` differs gets `ERR_SPOOFED_SENDER` and is not forwarded.
- uvicorn is started with `--ws-max-size 65536`, so oversized frames are closed by the server before pydantic sees them.
- The server accepts only the five `SignalType` values and forwards only validated models. It has no code path that carries audio, video, chat, or whiteboard payloads.
- `OFFER` carries the optional `displayName` that the Caller_ID_Alert shows when the address is not in the Phone_Book.

Time-limited TURN credentials (Requirement 22.5) are served by `GET /ice?participantId=...` (CORS limited to `ALLOWED_ORIGINS`, response model `IceServersResponse`):

```python
class TurnProvider(Protocol):
    def ice_servers(self, participant_id: str, now_s: float) -> list[IceServer]: ...

class HmacTurnProvider:      # TURN REST API credentials (coturn use-auth-secret style), stdlib hmac
    def __init__(self, urls: list[str], shared_secret: SecretStr, ttl_s: int): ...
    def ice_servers(self, participant_id, now_s):
        expiry = int(now_s) + self.ttl_s
        username = f"{expiry}:{participant_id}"
        digest = hmac.new(secret_bytes, username.encode(), hashlib.sha1).digest()
        return [IceServer(urls=self.urls, username=username, credential=base64.b64encode(digest).decode())]

class StaticTurnProvider:    # TURN_USERNAME and TURN_CREDENTIAL from the environment (Metered or Twilio static credentials)
```

`HmacTurnProvider` is used when `TURN_URLS` and `TURN_SHARED_SECRET` are set. `StaticTurnProvider` is used when `TURN_URLS`, `TURN_USERNAME`, and `TURN_CREDENTIAL` are set. With neither, `/ice` returns an empty list. The `TurnProvider` protocol is the extension point for a provider that issues credentials through its own API (called with aiohttp). v1 does not ship such a provider. The browser's `buildIceServers` places the result after the STUN entry. TURN secrets are `SecretStr` and pass through `redact()`.
### SessionManager (Requirements 1, 2, 3)

```typescript
interface ParticipantSlot { participantId: string; displayName: string; }

interface Session {
  id: string;
  state: 'Idle' | 'Offering' | 'Ringing' | 'Connecting' | 'Active' | 'Ended' | 'Failed';
  slots: Map<string, ParticipantSlot>;
  slotCapacity: number;      // v1 = 1
}
```

```text
FUNCTION startCall(contact) -> Session:
  session = newSession(slotCapacity = V1_SLOT_CAPACITY)
  session.addSlot(contact.participantId)
  signaling.send(OFFER, session.id, self.id, contact.participantId, createOffer())
  session.state = Offering
  clock.schedule(30000, onSetupTimeout(session))
  RETURN session

FUNCTION addSlot(session, pid):
  IF size(session.slots) >= session.slotCapacity THEN RETURN Error(SLOT_FULL)
  session.slots[pid] = ParticipantSlot(pid)

FUNCTION onSetupTimeout(session):
  IF session.state IN {Offering, Connecting} THEN
    session.state = Failed
    ui.showMessage("Connection failed")
    IF iceServers has no TURN THEN ui.showMessage("A TURN server may be required")
    teardown(session)

FUNCTION onConnectionLost(session):
  IF session.state == Active THEN
    ui.notify("Connection lost")
    clock.schedule(10000, IF session.state == Active THEN endSession(session))

FUNCTION endSession(session):
  closePeerConnection(session)
  restorationPipeline.stop()
  camera.release(); microphone.release()
  session.state = Ended
```

Caller_ID handling:

```text
FUNCTION onIncomingOffer(msg):
  name = resolveDisplayName(msg.fromParticipant, msg.displayName, phoneBook)
  ui.showCallerIdAlert(name)                       // target: within 500 ms
  audio.playHalloweenAlert()
  timer = clock.schedule(30000,
            signaling.send(DECLINE ...); phoneBook.recordMissedCall(msg.fromParticipant))
  RETURN pendingAlert(timer)

FUNCTION resolveDisplayName(address, announcedName, phoneBook) -> String:
  entry = phoneBook.findByAddress(address)
  RETURN entry != NULL ? entry.name : announcedName
```

### ICE configuration (Requirement 22)

```typescript
interface IceServerConfig { urls: string[]; username?: string; credential?: string; }

interface IceEnv {
  stunUrls?: string;          // VITE_STUN_URLS, default 'stun:stun.l.google.com:19302'
}   // TURN settings and secrets stay on the server and reach the browser only through GET /ice

declare function buildIceServers(env: IceEnv, runtimeTurn: IceServerConfig | null): IceServerConfig[];
// runtimeTurn comes from GET /ice on the Python service (time-limited HMAC credentials, Requirement 22.5)
```

```text
FUNCTION buildIceServers(env, runtimeTurn) -> List<IceServerConfig>:
  servers = [ { urls: [env.stunUrls OR DEFAULT_GOOGLE_STUN] } ]
  IF runtimeTurn != NULL THEN servers.append(runtimeTurn)           // credentials returned by GET /ice (static or time-limited)
  RETURN servers
```

### Video pipeline (Requirements 4, 8, 10, 11)

```typescript
const RESOLUTION: Record<CompressionProfile, { w: number; h: number }> = {
  Standard: { w: 160, h: 120 },
  High_Res: { w: 320, h: 240 },
};

declare function quantizeGray16(r: number, g: number, b: number): [number, number, number];
declare function encodeFrame(f: Frame, mode: ColorMode, profile: CompressionProfile): Frame;
declare function fitAspect(srcW: number, srcH: number, boxW: number, boxH: number): { w: number; h: number };
```

```text
FUNCTION quantizeGray16(p: RGB) -> RGB:
  y = round(0.299*p.r + 0.587*p.g + 0.114*p.b)       // 0..255
  level = min(15, floor(y / 16))                      // 0..15
  v = level * 17                                      // spreads 16 levels over 0..255
  RETURN RGB(v, v, v)

FUNCTION encodeFrame(f, mode, profile) -> Frame:
  (w, h) = RESOLUTION[profile]
  scaled = resize(f, w, h)
  IF mode == Grayscale_4bit THEN scaled.pixels = map(quantizeGray16, scaled.pixels)
  RETURN scaled                                       // Color_24bit keeps 8 bits per channel

FUNCTION fitAspect(srcW, srcH, boxW, boxH) -> (w, h):
  scale = min(boxW / srcW, boxH / srcH)
  RETURN (floor(srcW * scale), floor(srcH * scale))
```

Encoding and decoding use WebCodecs (`VideoEncoder`, `VideoDecoder`) when `typeof VideoEncoder !== 'undefined'`. Otherwise a Canvas-based pipeline (draw to `OffscreenCanvas`, quantize, send JPEG blobs on the data channel path) provides the same Color_Mode and Compression_Profile behavior behind the same `FrameCodec` interface:

```typescript
interface FrameCodec {
  configure(mode: ColorMode, profile: CompressionProfile, fps: number, kbps: number): void;
  encode(f: Frame): Promise<Uint8Array>;
  decode(bytes: Uint8Array): Promise<Frame>;
}
declare function createFrameCodec(): FrameCodec;   // picks WebCodecs or the canvas fallback
```

Picture adjustment:

```typescript
interface PictureSettings { brightness: number; contrast: number; saturation: number; } // 0..100
const DEFAULT_PICTURE: PictureSettings = { brightness: 50, contrast: 50, saturation: 50 };
declare function setPicture(s: PictureSettings, field: keyof PictureSettings, value: number, mode: ColorMode):
  { ok: true; value: PictureSettings } | { ok: false; error: 'OUT_OF_RANGE' | 'DISABLED' };
```

```text
FUNCTION setPicture(s, field, value, mode) -> Result:
  IF NOT isInteger(value) OR value < 0 OR value > 100 THEN RETURN Rejected(OUT_OF_RANGE)   // s unchanged
  IF field == saturation AND mode == Grayscale_4bit THEN RETURN Rejected(DISABLED)
  RETURN Ok(s with field = value)

FUNCTION isSaturationEnabled(mode) -> Boolean: RETURN mode == Color_24bit
```

Defaults: `colorMode = Grayscale_4bit`, `profile = Standard`. Mode, profile, frame rate, and bitrate changes reconfigure the encoder at the next keyframe, without renegotiating the Peer_Connection. The target is 2 seconds.

### Transmission_Control (Requirement 9)

```text
FUNCTION validateTransmission(fps, kbps) -> Result:
  IF NOT isInteger(fps) OR fps < 1 OR fps > 30 THEN RETURN Rejected(FPS_RANGE)
  IF NOT isInteger(kbps) OR kbps < 16 OR kbps > 2000 THEN RETURN Rejected(BITRATE_RANGE)
  RETURN Ok

FUNCTION bandwidthWarning(availableKbps, configuredKbps) -> Boolean:
  RETURN availableKbps < configuredKbps
```

The measured fps and bitrate are sampled once per second from `RTCPeerConnection.getStats()`.

### LPC10_Vocoder (Requirement 12)

LPC-10 uses 22.5 ms frames of 180 samples at 8 kHz, packed in 54 bits, giving 54 / 0.0225 = 2400 bps. The vocoder is a TypeScript module, optionally accelerated with WASM. It runs inside an AudioWorklet (`LpcWorkletProcessor`) that exchanges frames with the main thread over a `MessagePort`.

```typescript
const SAMPLE_RATE = 8000, FRAME_SAMPLES = 180, FRAME_BITS = 54, FRAME_MS = 22.5;
type LpcFrame = Uint8Array;   // 54 bits packed, pitch, gain, 10 reflection coefficients

interface LPC10Vocoder {
  encode(samples: Float32Array, inRate: number): LpcFrame[];
  decode(frames: Array<LpcFrame | 'LOST'>): Float32Array;
}
```

```text
FUNCTION encode(samples, inRate) -> List<LpcFrame>:
  s = resampleTo8k(samples, inRate)
  pad s with zeros to a multiple of FRAME_SAMPLES
  RETURN [analyze(chunk) FOR chunk IN split(s, FRAME_SAMPLES)]

FUNCTION decode(frames) -> Float32Array:
  last = SILENCE_PARAMS
  out = []
  FOR EACH fr IN frames:
    IF fr == LOST OR isCorrupt(fr) THEN params = last
    ELSE params = unpack(fr); last = params
    out.append(synthesize(params, FRAME_SAMPLES))
  RETURN concat(out)
```

Mute: when mute is on, the microphone source is not passed to `encode`, so no frames are sent. Volume applies `out[i] = clamp(in[i] * gain, -1, 1)`.

### Chat (Requirement 6)

```typescript
type Visibility = { kind: 'Public' } | { kind: 'Private'; target: string };
interface ChatMessage {
  id: string; sender: string; text: string; timestamp: Millis;
  visibility: Visibility; status: 'Sent' | 'Undelivered';
}
const MAX_CHARS = 1000;
declare function validateMessage(text: string): { ok: true } | { ok: false; error: string };
declare function routeChat(msg: ChatMessage, slots: Map<string, ParticipantSlot>): Set<string>;
declare function formatMessage(msg: ChatMessage): string;
```

```text
FUNCTION validateMessage(text) -> Result:
  IF length(text) > MAX_CHARS THEN RETURN Rejected("Limit is 1000 characters")
  RETURN Ok

FUNCTION routeChat(msg, slots) -> Set<ParticipantId>:
  IF msg.visibility is Public THEN RETURN keys(slots)
  ELSE RETURN { msg.visibility.target } INTERSECT keys(slots)

FUNCTION paneFor(msg) -> Pane: RETURN msg.visibility is Public ? PublicPane : PrivatePane
FUNCTION formatMessage(msg) -> String: RETURN "[" + formatTime(msg.timestamp) + "] " + msg.sender + ": " + msg.text
```

### Config and environment handling (Requirements 13.4, 13.10, 13.11, 14.1, 14.7, 15.5, 22, 23)

The Python service loads and validates configuration once at startup with pydantic-settings. The frontend receives only public values.

```python
class Settings(BaseSettings):
    model_config = SettingsConfigDict(extra="ignore", case_sensitive=False)   # field latency_budget_ms reads LATENCY_BUDGET_MS

    port: int = 8080
    allowed_origins: Annotated[list[str], NoDecode] = []            # comma-separated, split by a field validator
    restoration_provider: Literal["replicate", "huggingface"] | None = None       # primary provider, first in the Provider_Chain
    restoration_fallbacks: Annotated[list[Literal["replicate", "huggingface"]], NoDecode] = []   # comma-separated, in order
    restoration_video_model: str | None = None
    restoration_audio_model: str | None = None
    restoration_video_params: dict[str, str | int | float | bool] = {}   # JSON object, merged into the provider input
    restoration_audio_params: dict[str, str | int | float | bool] = {}
    hf_payload_mode: Literal["bytes", "json"] = "bytes"
    provider_max_attempts: StrictDigitsInt = Field(2, ge=1, le=5)       # attempts per provider, first try included
    provider_max_concurrency: StrictDigitsInt = Field(4, ge=1)          # concurrent provider calls across all requests
    replicate_api_token: SecretStr | None = None
    hf_api_token: SecretStr | None = None
    hf_video_endpoint_url: AnyHttpUrl | None = None
    hf_audio_endpoint_url: AnyHttpUrl | None = None
    latency_budget_ms: float = Field(3000, ge=500, le=30000, allow_inf_nan=False)
    sampling_rate_fps: float = Field(1, ge=0.5, le=2, allow_inf_nan=False)
    rate_limit_per_min: StrictDigitsInt = Field(120, ge=1)           # base-10 digit strings only
    max_payload_bytes: StrictDigitsInt = Field(1_048_576, ge=1)
    audio_clip_seconds: float = Field(2, gt=0, allow_inf_nan=False)
    stun_urls: str = "stun:stun.l.google.com:19302"
    turn_urls: str | None = None
    turn_username: str | None = None
    turn_credential: SecretStr | None = None
    turn_shared_secret: SecretStr | None = None
    turn_ttl_seconds: StrictDigitsInt = Field(3600, ge=60)

    def secret_values(self) -> list[str]: ...        # every non-empty SecretStr value, for redact()
    @property
    def key_missing(self) -> str | None: ...         # name of the missing key variable of the primary provider, or None
    def usable_chain(self) -> tuple[list[str], list[str]]: ...   # (provider ids with keys and endpoints, names of the missing variables of dropped fallbacks)
    # a model validator rejects a fallback list that names a provider twice, or names the primary provider
    def to_public(self) -> PublicRestorationConfig: ...   # the only object served to the browser
```

`StrictDigitsInt` is an `int` with a before-validator that accepts only base-10 digit strings, so `2.5`, `1e2`, and `2.0` are rejected for the Rate_Limit. `allow_inf_nan=False` rejects `NaN` and `Infinity` for the float fields. Secrets are `SecretStr`, so `repr`, `str`, and `model_dump` never print them. Only `secret_values()` and the provider runnables read the underlying values. A fallback provider whose key or endpoint is missing is not a validation error. `usable_chain()` drops it and startup logs the missing variable name (Requirement 14.11). An unknown provider name, a duplicate, or the primary named again as a fallback is a `ConfigIssue` (Requirement 13.11). Model parameters are parsed from JSON by pydantic-settings and hold scalar values only.

```python
@dataclass(frozen=True)
class ConfigIssue:
    field: str                  # environment variable name, for example LATENCY_BUDGET_MS
    reason: str
    value: str | None           # copied from the environment only for non-secret fields

def load_settings(env: Mapping[str, str]) -> tuple[Settings | None, list[ConfigIssue]]: ...
```

`load_settings` instantiates `Settings` and, on `ValidationError`, builds one `ConfigIssue` per error from `errors(include_input=False, include_url=False)`. The offending value is read from the `env` mapping and included only when the field is not a secret field. The raw `ValidationError` text is never logged, because it embeds input values. Tests exercise it by patching `os.environ` with `unittest.mock.patch.dict(os.environ, env, clear=True)`.

Environment variables (server):

| Variable | Meaning | Default |
|---|---|---|
| `PORT` | HTTP and WebSocket port for the development entry point | `8080` |
| `ALLOWED_ORIGINS` | Comma-separated origins allowed for WebSocket and CORS | none (reject all) |
| `RESTORATION_PROVIDER` | Primary provider: `replicate` or `huggingface` | none (restoration unavailable) |
| `RESTORATION_FALLBACKS` | Comma-separated fallback providers, tried in this order after the primary | none |
| `RESTORATION_VIDEO_MODEL`, `RESTORATION_AUDIO_MODEL` | Model identifiers or versions (Replicate). A Hugging Face endpoint URL identifies its own model | none |
| `RESTORATION_VIDEO_PARAMS`, `RESTORATION_AUDIO_PARAMS` | JSON objects of model parameters | `{}` |
| `PROVIDER_MAX_ATTEMPTS` | Attempts per provider, 1 to 5 | `2` |
| `PROVIDER_MAX_CONCURRENCY` | Concurrent provider calls, at least 1 | `4` |
| `HF_PAYLOAD_MODE` | `bytes` or `json` request body for Hugging Face endpoints | `bytes` |
| `LANGSMITH_*`, `LANGCHAIN_*` | Must not enable tracing: the flags (`LANGSMITH_TRACING`, `LANGCHAIN_TRACING_V2`) must be false or unset, and the API key and endpoint variables must be unset. A violating variable stops startup | unset (the service sets the flags to `false`) |
| `REPLICATE_API_TOKEN` | Replicate key | none |
| `HF_API_TOKEN`, `HF_VIDEO_ENDPOINT_URL`, `HF_AUDIO_ENDPOINT_URL` | Hugging Face key and endpoints | none |
| `LATENCY_BUDGET_MS` | Latency_Budget | `3000` |
| `SAMPLING_RATE_FPS` | Sampling_Rate | `1` |
| `RATE_LIMIT_PER_MIN` | Rate_Limit | `120` |
| `MAX_PAYLOAD_BYTES` | Maximum request size | `1048576` |
| `AUDIO_CLIP_SECONDS` | Audio_Clip length | `2` |
| `STUN_URLS` | STUN servers for the browser | Google STUN |
| `TURN_URLS`, `TURN_USERNAME`, `TURN_CREDENTIAL` | Static TURN credentials | none |
| `TURN_SHARED_SECRET`, `TURN_TTL_SECONDS` | Time-limited TURN credentials (HMAC) | none, `3600` |

Environment variables (frontend build, public only): `VITE_SIGNALING_URL`, `VITE_PROXY_URL`, `VITE_STUN_URLS`.

```text
FUNCTION startup(env):
  (settings, issues) = load_settings(env)
  IF issues NOT EMPTY THEN log each issue (field and offending non-secret value); EXIT(1)   // 13.11
  IF STARTUP_TRACING_ISSUES NOT EMPTY THEN log each variable name (never a value); EXIT(1)   // 14.9, computed in rvr_server/__init__.py before LangChain is imported
  IF settings.key_missing THEN log("missing key: " + keyEnvName); proxy.mode = Unavailable  // 14.7
  IF settings.restoration_provider IS NULL THEN proxy.mode = Unavailable
  (chain_ids, dropped) = settings.usable_chain(); log each dropped variable name            // 14.11
  adapter = build_restoration_chain(settings with chain_ids)                                // inside the lifespan, once the aiohttp session exists
  start the application
```

An invalid Latency_Budget, Sampling_Rate, Rate_Limit, attempts or concurrency value, provider name, or fallback list, or an environment variable that enables tracing, stops startup. A missing key of the primary provider, a missing key or endpoint of a fallback, or no provider at all, does not stop startup. The proxy starts, reports the missing key, signaling still works, and every restoration request returns `RESTORATION_UNAVAILABLE`.

### Restoration_Proxy (Requirements 13, 14, 15, 28.1)

FastAPI routes in `routers/restoration.py`, served by the same application:

| Method and path | Purpose |
|---|---|
| `POST /restore/frame` | Body is an encoded frame (`image/png`). Headers `X-Session-Id`, `X-Frame-Seq`. Returns a restored PNG. |
| `POST /restore/audio` | Body is a PCM16 WAV Audio_Clip (`audio/wav`). Headers `X-Session-Id`, `X-Clip-Seq`. Returns a restored WAV. |
| `GET /restore/health` | Probe used during suspension. Runs a small real frame request path (counts toward the Rate_Limit). |
| `GET /restore/config` | Returns `PublicRestorationConfig`. |

```python
class ProxyErrorCode(StrEnum):
    MALFORMED_REQUEST = "MALFORMED_REQUEST"              # 400
    PAYLOAD_TOO_LARGE = "PAYLOAD_TOO_LARGE"              # 413
    UNKNOWN_SESSION = "UNKNOWN_SESSION"                  # 404
    RATE_LIMITED = "RATE_LIMITED"                        # 429, with Retry-After
    RESTORATION_UNAVAILABLE = "RESTORATION_UNAVAILABLE"  # 503, missing key or provider disabled
    PROVIDER_ERROR = "PROVIDER_ERROR"                    # 502
    PROVIDER_TIMEOUT = "PROVIDER_TIMEOUT"                # 504
    INTERNAL_ERROR = "INTERNAL_ERROR"                    # 500, unexpected failure with a generic message

class ProxyErrorBody(WireModel):
    code: ProxyErrorCode
    message: str
    retry_after_sec: int | None = None

class PublicRestorationConfig(WireModel):
    latency_budget_ms: float
    sampling_rate_fps: float
    rate_limit_per_min: int
    audio_clip_seconds: float
    available: bool

class ProxyFailure(Exception):          # raised by the gate and the handlers, mapped by one exception handler
    code: ProxyErrorCode
    status: int
    retry_after_sec: int | None
```

Each route declares `responses={400: ..., 404: ..., 413: ..., 429: ..., 502: ..., 503: ..., 504: ...}` with `ProxyErrorBody` as the model, success responses use `Response(content=bytes, media_type=...)`, and `/restore/config` uses `response_model=PublicRestorationConfig`. The request headers and bodies are documented in the OpenAPI schema through `Header(alias="X-Session-Id")` parameters and `openapi_extra` for the binary body.

Check order is fixed by one gate dependency per endpoint, so the order does not depend on how FastAPI orders its own parameter validation:

```text
FUNCTION gate(request, kind) -> GateResult:                 // a FastAPI dependency, runs before the handler
  IF proxy.mode == Unavailable THEN RAISE ProxyFailure(RESTORATION_UNAVAILABLE, 503)
  IF content-length > settings.max_payload_bytes THEN RAISE ProxyFailure(PAYLOAD_TOO_LARGE, 413)   // before reading the body
  body = AWAIT read_limited(request.stream(), settings.max_payload_bytes)                          // 413 if the stream exceeds the limit
  headers = RestoreHeaders.parse(request.headers, kind)        // pydantic: non-empty X-Session-Id, integer seq >= 0
    ON ValidationError RAISE ProxyFailure(MALFORMED_REQUEST, 400)
  IF content-type NOT IN allowedTypesFor(kind) OR NOT hasValidMagicBytes(body) THEN RAISE ProxyFailure(MALFORMED_REQUEST, 400)
  IF NOT registry.is_active(headers.session_id) THEN RAISE ProxyFailure(UNKNOWN_SESSION, 404)
  decision = limiter.try_acquire(headers.session_id)           // the clock is injected into the limiter
  IF decision is Rejected THEN RAISE ProxyFailure(RATE_LIMITED, 429, retry_after_sec = decision.retry_after_sec)
  RETURN GateResult(headers, body)

FUNCTION handle_frame(gate_result):
  req = RestorationRequest(kind=FRAME, payload=gate_result.body, content_type="image/png",
                           deadline_ms = clock.now_ms() + settings.latency_budget_ms)
  TRY
    WITH anyio.fail_after((settings.latency_budget_ms + PROVIDER_GRACE_MS) / 1000):
      res = AWAIT adapter.ainvoke(req, config={"callbacks": [], "tags": [], "metadata": {}})   // retry, fallback, and concurrency live in the chain
    RETURN Response(res.payload, media_type=res.content_type)
  CATCH (TimeoutError, BudgetExhausted)  RAISE ProxyFailure(PROVIDER_TIMEOUT, 504)
  CATCH ProviderError                    RAISE ProxyFailure(PROVIDER_ERROR, 502)   // message passes through redact()
  CATCH other Exception                  RAISE ProxyFailure(INTERNAL_ERROR, 500)   // includes LangChain exceptions, fixed message

FUNCTION handle_audio(gate_result): the same steps with kind=AUDIO and content_type="audio/wav"
```

Exception handlers registered on the app:

- `ProxyFailure` becomes a JSON `ProxyErrorBody`. For `RATE_LIMITED` the response also carries a `Retry-After` header. Every message passes through `redact()` before it is serialized.
- `RequestValidationError` becomes a 400 `MALFORMED_REQUEST` with a fixed message. FastAPI's default 422 body, which echoes the input, is not used.
- A catch-all `Exception` handler logs through structlog and returns 500 `INTERNAL_ERROR` with a fixed message.

`GET /restore/health` and `GET /restore/config` live in the same router. The health route goes through the same gate steps for availability and rate limiting (it sends a small built-in PNG and counts toward the limit). The `/restore/*` routes are the only routes behind the rate limiter.

#### Key secrecy

```python
def redact(text: str, secrets: Iterable[str]) -> str:
    """Replace every occurrence of each non-empty secret, and its URL-encoded and base64 forms, with '[REDACTED]'."""

def redaction_processor(secrets: Callable[[], Iterable[str]]) -> structlog.typing.Processor:
    """structlog processor: recursively applies redact() to every string in the event dict, censors the values of
    keys named authorization, token, api_key, apikey, credential, secret, and password, and renders exception text through redact()."""

def configure_logging(secrets: Callable[[], Iterable[str]]) -> None: ...
```

```text
FUNCTION redact(text, secrets) -> String:
  FOR EACH s IN secrets WHERE length(s) > 0:
    FOR EACH form IN {s, urlEncode(s), base64(s)}:
      text = replaceAll(text, form, "[REDACTED]")
  RETURN text
```

Rules enforced in code:

- Secrets exist only as `SecretStr` fields of `Settings`. `PublicRestorationConfig` and every response model contain no secret fields, and `repr(settings)` shows `**********`.
- Every response body, error message, and log line is redacted. `configure_logging` installs the redaction processor as the last processor before rendering. Standard-library loggers (uvicorn, aiohttp, langchain_core, langsmith) are routed through `structlog.stdlib.ProcessorFormatter` with the same processor, and uvicorn is started with `log_config=None` or an equivalent config, so access and error logs are redacted too. Provider error bodies and exceptions are redacted before they are mapped to a `ProxyFailure`. Provider runnables convert aiohttp exceptions into `RestorationError` subclasses with redacted messages, so no raw aiohttp exception text (which can contain a request URL) reaches LangChain. The proxy handlers pass every message through `redact()` again, including any `LangChain` exception text, and map exceptions that are not `RestorationError` or `TimeoutError` to a fixed `INTERNAL_ERROR` message. `RestorationRequest.payload` and `RestorationResult.payload` are excluded from `repr`, so media bytes never appear in exception or log text.
- The Authorization header is set in the provider runnable only, immediately before the outbound call. The runnable never logs request headers.
- The Vite build reads only `VITE_`-prefixed variables. `scripts/verify-no-secrets.ts` scans `apps/web/dist` for the values of all server secrets and for known token patterns, and fails the build on any match. A server-side test scans captured log output and response bodies for the same secrets (Property 28).

#### Sliding-window rate limiter (Requirement 15)

The limiter is in-house so the accounting is exact. It does not use `slowapi` or a fixed-window store.

```python
@dataclass(frozen=True)
class Allowed:  count: int
@dataclass(frozen=True)
class Rejected: retry_after_sec: int

@dataclass(frozen=True)
class SessionCounts: accepted: int; rejected: int

class SlidingWindowRateLimiter:
    def __init__(self, limit: int, clock: Clock, window_ms: int = 60_000) -> None: ...
    def try_acquire(self, session_id: str) -> Allowed | Rejected: ...    # synchronous, never awaits
    def counts(self, session_id: str) -> SessionCounts: ...
    def forget(self, session_id: str) -> SessionCounts: ...              # called when the session ends
```

```text
CONSTANT WINDOW_MS = 60000
STATE log: Map<SessionId, Deque<Millis>>      // timestamps of accepted requests
STATE totals: Map<SessionId, {accepted, rejected}>

FUNCTION try_acquire(session) -> Allowed | Rejected:
  now = clock.now_ms()
  q = log[session]
  WHILE q NOT EMPTY AND q.front <= now - WINDOW_MS: q.popFront()
  IF size(q) >= limit THEN
    totals[session].rejected += 1
    retry = ceil((q.front + WINDOW_MS - now) / 1000)
    RETURN Rejected(retry_after_sec = max(1, retry))
  q.pushBack(now)
  totals[session].accepted += 1
  RETURN Allowed(size(q))
```

`try_acquire` contains no `await`, so the asyncio event loop cannot interleave two calls, and a `threading.Lock` guards the same state for callers on other threads (the evaluation harness may call it from a worker). The limiter reads time only from the injected `Clock`:

```python
class Clock(Protocol):
    def now_ms(self) -> float: ...                       # monotonic milliseconds
    async def sleep_ms(self, ms: float) -> None: ...

class MonotonicClock:  ...   # time.monotonic() * 1000, asyncio.sleep
class ManualClock:     ...   # advance(ms); sleep_ms advances the clock instead of waiting
```

The Restoration_Proxy and the Evaluation_Harness import the same `SlidingWindowRateLimiter` from `rvr_server.ratelimit`. The browser has no limiter. It reacts to `RATE_LIMITED` responses (Requirement 15.3).

Rejected requests do not enter the window, so a client that keeps retrying cannot extend its own lockout. The window slides, so the proxy accepts requests again as soon as fewer than `limit` accepted requests remain inside the preceding 60 seconds. Session entries are removed when the Signaling_Server ends the session. `CostLedger` first writes the final `CostRecord` (`session_id`, `accepted`, `rejected`, `started_at`, `ended_at`) to the structured log, so the cost of a Session is auditable (Requirement 15.6).

### Restoration_Adapter and provider runnables (Requirement 13.3 to 13.5, 13.12 to 13.15, 14.8 to 14.11)

The Restoration_Adapter contract is a `langchain_core.runnables.Runnable[RestorationRequest, RestorationResult]`. LangChain provider integrations (including the Replicate and Hugging Face ones) are built for text and chat models and embeddings, and the Replicate integration returns only the first output as text. None of them move binary images or audio in and out, so this project uses `langchain-core` for the abstraction and the composition (`with_retry`, `with_fallbacks`) and writes the provider calls itself with aiohttp. No other LangChain package is a direct dependency.

```python
class RestorationKind(StrEnum):
    FRAME = "frame"; AUDIO = "audio"

class RestorationRequest(BaseModel):                 # frozen, extra="forbid"
    kind: RestorationKind
    payload: bytes = Field(repr=False)               # PNG or WAV bytes; excluded from repr so logs and exception text never carry media
    content_type: Literal["image/png", "audio/wav"]
    deadline_ms: float                               # absolute time on the injected Clock; no attempt starts at or after it

class RestorationResult(BaseModel):                  # frozen
    kind: RestorationKind                            # equals the request kind
    payload: bytes = Field(repr=False)
    content_type: Literal["image/png", "audio/wav"]
    provider_id: str                                 # the provider that produced the result
    model_id: str                                    # video or audio model identifier, by kind

class RestorationError(Exception): ...               # message already redacted
class ProviderError(RestorationError): ...           # not retried. Triggers the next provider in the chain
class TransientProviderError(ProviderError): ...     # network error, attempt timeout, HTTP 429, 500, 502, 504. Retried
class BudgetExhausted(RestorationError): ...         # the request deadline passed before an attempt could start
class MissingRecordingError(RestorationError): ...   # replay mode only

class RestorationRunnable(Runnable[RestorationRequest, RestorationResult]):
    provider_id: str; video_model_id: str; audio_model_id: str
    def invoke(self, input, config=None, **kwargs):  # sync path is not supported
        raise NotImplementedError("use ainvoke")
    async def ainvoke(self, input, config=None, **kwargs) -> RestorationResult: ...   # implemented by each concrete runnable
```

Decisions:

- **Subclass of `Runnable`, not `RunnableLambda`.** A subclass gives each provider typed attributes (`provider_id`, model identifiers), one place that redacts exceptions, and an async-only contract. `RunnableLambda` would hide those in closures. `RunnableSerializable` is not used, because serializing a chain is a way to leak configuration and the chain is never serialized.
- **The leaf `ainvoke` bypasses `_acall_with_config`**, so a leaf does not start its own run. The `with_retry` and `with_fallbacks` wrappers do start runs, and those runs report their inputs only to the callback handlers attached to the call. The chain is always invoked with an explicit config that attaches none (see "Tracing guard").
- **Registry factory, not `configurable_alternatives`.** `configurable_alternatives` chooses the alternative at call time from `config["configurable"]`, which would put the choice in the invocation config. It also needs every alternative built up front, including providers without keys, and it adds nothing here because the provider is chosen by environment at startup. A registry factory reads `Settings` once, builds only the providers in the Provider_Chain, and keeps the choice out of any request path, so the browser cannot influence it.

```python
@dataclass(frozen=True)
class ProviderSpec:
    provider_id: str
    factory: Callable[[Settings, aiohttp.ClientSession, Clock], RestorationRunnable]
    required: Callable[[Settings], list[str]]        # names of the missing environment variables, empty when usable

MODEL_REGISTRY: dict[str, ProviderSpec] = {"replicate": ..., "huggingface": ...}
```

`Settings` selects the provider (`RESTORATION_PROVIDER`), the fallbacks in order (`RESTORATION_FALLBACKS`), the model identifier or version (`RESTORATION_VIDEO_MODEL`, `RESTORATION_AUDIO_MODEL`), the Hugging Face endpoint URLs, and optional model parameters (`RESTORATION_VIDEO_PARAMS`, `RESTORATION_AUDIO_PARAMS`, JSON objects). Changing any of them and restarting reroutes requests with no browser or code change.

```mermaid
flowchart LR
  G["gate: validation, session, rate limit (our limiter, one acquire per request)"] --> Q["RestorationRequest with deadline_ms"]
  Q --> FB["with_fallbacks on ProviderError"]
  FB --> L1["leg 1: with_retry on TransientProviderError"]
  FB -. next provider .-> L2["leg 2: with_retry on TransientProviderError"]
  L1 --> GR1["GuardedRunnable: deadline check, concurrency slot"]
  L2 --> GR2["GuardedRunnable: deadline check, concurrency slot"]
  GR1 --> RP["ReplicateRunnable: aiohttp"]
  GR2 --> HP["HuggingFaceEndpointRunnable: aiohttp"]
  RP --> RES[RestorationResult]
  HP --> RES
```

#### Chain assembly

```text
FUNCTION build_restoration_chain(settings, session, clock) -> Runnable[RestorationRequest, RestorationResult]:
  providers = [settings.restoration_provider] + settings.restoration_fallbacks       // fallbacks without a key or endpoint were dropped at startup
  slots = anyio.CapacityLimiter(settings.provider_max_concurrency)                    // one limiter shared by every leg
  legs = []
  FOR p IN providers:
    leaf = MODEL_REGISTRY[p].factory(settings, session, clock)
    guarded = GuardedRunnable(leaf, clock, slots)
    legs.append(guarded.with_retry(
        retry_if_exception_type = (TransientProviderError,),
        wait_exponential_jitter = False,                         // no sleep between attempts: the budget is short
        stop_after_attempt = settings.provider_max_attempts))
  IF len(legs) == 1 THEN RETURN legs[0]
  RETURN legs[0].with_fallbacks(legs[1:], exceptions_to_handle = (ProviderError,))

CLASS GuardedRunnable(RestorationRunnable):                       // wraps one provider leaf, runs once per attempt
  FUNCTION ainvoke(req, config):
    IF clock.now_ms() >= req.deadline_ms THEN RAISE BudgetExhausted
    WITH anyio.fail_after((req.deadline_ms - clock.now_ms()) / 1000):   // waiting for a slot counts toward the budget
      AWAIT slots.acquire()
    TRY
      IF clock.now_ms() >= req.deadline_ms THEN RAISE BudgetExhausted   // the wait may have used the remainder
      RETURN AWAIT leaf.ainvoke(req, config)
    FINALLY slots.release()
    // a TimeoutError raised while waiting for the slot becomes BudgetExhausted
```

Because `GuardedRunnable` sits inside `with_retry`, the deadline is checked before every attempt, including each retry. `BudgetExhausted` is neither a `TransientProviderError` (no retry) nor a `ProviderError` (no fallback), so it stops both and reaches the proxy as a provider timeout. `with_fallbacks` re-raises the first handled error when every provider fails, and lets an unhandled exception propagate at once, so a `BudgetExhausted` raised by a later leg wins over the earlier `ProviderError`. Both behaviors are confirmed at install (task 3.14).

The proxy sets `deadline_ms = clock.now_ms() + latency_budget_ms` after the gate passes. Each provider attempt uses an aiohttp timeout of `remaining + PROVIDER_GRACE_MS`, and the proxy still wraps the whole call in `anyio.fail_after((latency_budget_ms + PROVIDER_GRACE_MS) / 1000)`, so the hard cap of the previous design is unchanged. No attempt starts after the budget, and the cap cancels an attempt that began before it.

The chain is invoked with `config = {"callbacks": [], "tags": [], "metadata": {}}` and no `configurable` keys.

#### What LangChain does not replace

| Concern | Owner | Reason |
|---|---|---|
| Provider HTTP calls with binary image and audio bytes | Our runnables with aiohttp | LangChain provider integrations handle text and chat |
| Rate limiting per Session | `SlidingWindowRateLimiter` outside the chain | LangChain's `InMemoryRateLimiter` is a token bucket for chat models and has no per-session accounting or retry-after value |
| Cap on concurrent provider calls across requests | `anyio.CapacityLimiter` in `GuardedRunnable` | `RunnableConfig.max_concurrency` limits parallel work inside one `batch` or `RunnableParallel` call, not independent `ainvoke` calls from different requests. The key is not relied on (confirmed at install) |
| Time source | Injected `Clock` | Retries use tenacity, which reads the real clock. No sleep is configured between attempts, so tests advance a `ManualClock` from scripted provider latencies |
| Budget awareness | `GuardedRunnable` and `deadline_ms` | `with_retry` bounds the attempt count only |
| Error mapping and redaction | Proxy exception handlers and `redact()` | LangChain exception messages are not redacted |
| Fallback to the authentic signal after 3 late frames, the 30 s probe, and the lag display | Browser controller | The decision is client-side. The proxy only answers requests |
| Output URL allowlist, API key placement, no Authorization header on output downloads | `ReplicateRunnable` | Provider-specific security |

#### Provider runnables

**`ReplicateRunnable`.** Uses aiohttp against the Replicate HTTP API (the `replicate` SDK is rejected). It sends `POST {base}/v1/predictions` with `Authorization: Bearer <token>`, the model version from `RESTORATION_VIDEO_MODEL` or `RESTORATION_AUDIO_MODEL`, the media as a data URI input merged with the configured model parameters, and a `Prefer: wait` header so a quick model returns synchronously. If the response is not yet complete, the runnable polls the prediction `urls.get` until it succeeds, fails, or the deadline passes. It then downloads the output URL and returns the bytes. The output URL must use `https` and a host from an allowlist (`replicate.delivery` and its subdomains, `api.replicate.com`), and the Authorization header is not sent to it. A URL outside the allowlist raises `ProviderError`. Tests inject the allowlist to include the fake server's host.

**`HuggingFaceEndpointRunnable`.** Uses aiohttp only (`huggingface-hub` is not a dependency). It POSTs to the dedicated Inference Endpoint URL from `HF_VIDEO_ENDPOINT_URL` or `HF_AUDIO_ENDPOINT_URL` with `Authorization: Bearer <token>`. With `HF_PAYLOAD_MODE=bytes` (default) the body is the raw media bytes with the request content type. With `HF_PAYLOAD_MODE=json` the body is `{"inputs": "<base64>", "parameters": {...}}` built from the model parameters. In both modes the response body is the restored media bytes. HTTP 503 with a loading message raises `ProviderError` (no retry on the same endpoint, but the next provider is tried). HTTP 429, 500, 502, and 504 raise `TransientProviderError`.

**Error translation.** Each runnable catches `aiohttp.ClientError` and `TimeoutError` and raises `TransientProviderError` or `ProviderError` with a message built from the status code and a redacted body excerpt, and with `from None` so the aiohttp exception (whose text can contain the request URL) is not chained.

```text
FUNCTION replicate.ainvoke(req, config) -> RestorationResult:
  model = req.kind == FRAME ? cfg.video_model : cfg.audio_model
  body = { version: model, input: { <image or audio key>: toDataUri(req.payload), ...cfg.params } }
  res = AWAIT session.post(BASE + "/v1/predictions", json=body, headers{Authorization: "Bearer " + token, Prefer: "wait"}, timeout=remaining(req))
  pred = parse(res)
  WHILE pred.status IN {starting, processing} AND clock.now_ms() < req.deadline_ms:
    pred = AWAIT session.get(pred.urls.get, headers{Authorization...})
  IF pred.status != succeeded THEN RAISE ProviderError(redact(pred.error))
  url = firstOutputUrl(pred.output); REQUIRE https AND host IN allowlist
  RETURN RestorationResult(kind=req.kind, payload=AWAIT session.get(url).read(), content_type=req.content_type, provider_id, model_id)   // no Authorization header

FUNCTION huggingface.ainvoke(req, config) -> RestorationResult:
  url = req.kind == FRAME ? cfg.hf_video_endpoint_url : cfg.hf_audio_endpoint_url
  res = AWAIT session.post(url, data=encode(req, cfg.payload_mode), headers{Authorization: "Bearer " + token, Content-Type: ...}, timeout=remaining(req))
  IF res.status == 503 THEN RAISE ProviderError("model loading")
  IF res.status IN {429, 500, 502, 504} THEN RAISE TransientProviderError(status)
  IF res.status >= 400 THEN RAISE ProviderError(status)
  RETURN RestorationResult(kind=req.kind, payload=AWAIT res.read(), content_type=req.content_type, provider_id, model_id)
```

#### Record, replay, and passthrough runnables

```python
class RecordedResponse(BaseModel):
    body_b64: str
    latency_ms: float
    error: str | None = None

class RecordingStore(Protocol):
    def get(self, key: str) -> RecordedResponse | None: ...
    def put(self, key: str, value: RecordedResponse) -> None: ...

class JsonDirStore: ...      # one JSON file per key under a directory, sorted keys, UTF-8

def record_key(model_id: str, kind: RestorationKind, body: bytes) -> str:    # sha256 hex of model id, kind, body

class RecordRunnable(RestorationRunnable):    # wraps any RestorationRunnable, stores response bytes and the latency measured with the injected Clock
class ReplayRunnable(RestorationRunnable):    # (store, provider_id, video_model_id, audio_model_id, clock: ManualClock)
class PassthroughRunnable(RestorationRunnable):   # returns the request payload unchanged. Used as a baseline in the harness and in tests
```

`ReplayRunnable` looks up `record_key(model_id, kind, payload)`, advances the injected `ManualClock` by the recorded `latency_ms`, and returns the recorded bytes. A missing key raises `MissingRecordingError` naming the key, and never creates a network client. Replay and passthrough are used directly, without the retry and fallback wrappers, so recorded latency is not changed by chain behavior. The harness passes `deadline_ms = math.inf`.

#### Tracing guard (Requirements 14.8 to 14.10)

LangSmith tracing can ship the inputs of a run to a third party, and frames and audio clips must never leave the configured provider path. `rvr_server/tracing.py` provides two pure functions and a package-level call:

```python
FLAG_PATTERN = re.compile(r"^(LANGSMITH|LANGCHAIN)_(TRACING(_V2)?|OTEL_ENABLED)$")      # must be false-like or unset
FORBIDDEN_PATTERN = re.compile(r"^(LANGSMITH|LANGCHAIN)_(API_KEY|ENDPOINT|API_URL)$")   # must be unset or empty

def tracing_issues(env: Mapping[str, str]) -> list[ConfigIssue]: ...   # names only, never values
def force_tracing_off(environ: MutableMapping[str, str]) -> None: ...  # sets LANGSMITH_TRACING=false and LANGCHAIN_TRACING_V2=false
```

```text
FUNCTION tracing_issues(env) -> List<ConfigIssue>:
  FOR EACH (name, value) IN env:
    IF FLAG_PATTERN matches name AND lower(trim(value)) IN {"1", "true", "yes", "on"} THEN issue(name, "tracing enabled")
    IF FORBIDDEN_PATTERN matches name AND trim(value) != "" THEN issue(name, "tracing credential or endpoint set")
  RETURN sorted(issues)

FUNCTION rvr_server.__init__():                 // runs before any LangChain module is imported
  STARTUP_TRACING_ISSUES = tracing_issues(os.environ)
  force_tracing_off(os.environ)                 // LangSmith caches environment reads, so the flags are set before the first import
```

`create_app` reads `STARTUP_TRACING_ISSUES` and, when it is not empty, logs each variable name (never a value) and exits with status 1, in the same startup step as `load_settings`. The code never calls `set_debug(True)` or `set_verbose(True)`, and a test asserts both globals are false. The chain is invoked with an explicit config that attaches no callbacks. No project code imports `langsmith` (the banned-import rule in `pyproject.toml` enforces it), and the test fixture `no_external_network` records every socket connection and fails the test when a host other than loopback is contacted, which covers tracing from any library.

### Browser RestorationPipeline (Requirements 13, 15.3, 16, 17)

```typescript
interface RestorationClient {
  restoreFrame(frame: Frame, signal: AbortSignal): Promise<ClientResult<Frame>>;
  restoreAudio(clip: AudioClip, signal: AbortSignal): Promise<ClientResult<AudioClip>>;
  probe(signal: AbortSignal): Promise<ClientResult<void>>;
  fetchConfig(): Promise<PublicRestorationConfig>;
}
// ProxyErrorCode and PublicRestorationConfig come from the generated `@rvr/contracts` types (components['schemas']),
// so the browser cannot drift from the Python models. The client maps HTTP status and the JSON body to ClientResult.
type ClientResult<T> =
  | { kind: 'ok'; value: T; returnedAt: Millis }
  | { kind: 'rateLimited'; retryAfterSec: number }
  | { kind: 'error'; code: ProxyErrorCode | 'NETWORK' };

interface Sampler { offer(f: Frame): Frame | null; reset(): void; }
declare function createSampler(rateFps: number): Sampler;
declare function createAudioClipper(clipSeconds: number, sampleRate: number): { push(samples: Float32Array, now: Millis): AudioClip[] };
```

#### Sampler

```text
FUNCTION offer(frame) -> Frame | NULL:
  interval = 1000 / rateFps
  IF lastSampledAt == NONE OR frame.receivedAt - lastSampledAt >= interval THEN
    lastSampledAt = frame.receivedAt
    RETURN frame
  RETURN NULL
```

#### Restoration controller

The controller is a pure transition function plus a thin scheduler. It decides whether to request, how to classify each outcome, and when to probe.

```typescript
type Outcome = 'InBudget' | 'Late' | 'Error';
interface Ctl { state: RestorationState; consecutiveLate: number; rateLimitedUntil: Millis | null; }
const LATE_LIMIT = 3, PROBE_INTERVAL_MS = 30000;

declare function step(c: Ctl, o: Outcome): Ctl;
declare function onRateLimited(c: Ctl, now: Millis, retryAfterSec: number): Ctl;
declare function mayRequest(c: Ctl, enabled: boolean, now: Millis): boolean;
declare function onProbeResult(c: Ctl, o: Outcome): Ctl;
declare function classify(result: ClientResult<unknown>, elapsed: Millis, budget: Millis): Outcome;
```

```text
FUNCTION classify(result, elapsed, budget) -> Outcome:
  IF result.kind == 'ok' AND elapsed <= budget THEN RETURN InBudget
  IF result.kind == 'ok' OR (result.kind == 'error' AND result.code == PROVIDER_TIMEOUT) OR aborted-by-budget THEN RETURN Late
  RETURN Error

FUNCTION step(c, o) -> Ctl:
  MATCH o:
    InBudget: RETURN { state: Active, consecutiveLate: 0, rateLimitedUntil: c.rateLimitedUntil }
    Error:    RETURN { state: Unavailable, consecutiveLate: c.consecutiveLate, ... }
    Late:
      n = c.consecutiveLate + 1
      IF n >= LATE_LIMIT THEN RETURN { state: Unavailable, consecutiveLate: n, ... }   // suspend
      ELSE RETURN { state: Degraded, consecutiveLate: n, ... }

FUNCTION onRateLimited(c, now, retryAfterSec) -> Ctl:
  RETURN c with rateLimitedUntil = now + 1000 * retryAfterSec       // state and counter unchanged

FUNCTION mayRequest(c, enabled, now) -> Boolean:
  RETURN enabled AND c.state != Unavailable AND (c.rateLimitedUntil == NULL OR now >= c.rateLimitedUntil)

FUNCTION onProbeResult(c, o) -> Ctl:
  IF o == InBudget THEN RETURN { state: Active, consecutiveLate: 0, rateLimitedUntil: NULL }
  ELSE RETURN c
```

Main loop for each decoded frame:

```text
FUNCTION onAuthenticFrame(frame):
  render(authenticPane, frame)                       // first, unconditionally, never awaits anything below
  ring.put(frame)
  sampled = sampler.offer(frame)
  IF sampled == NULL OR NOT mayRequest(ctl, enabled, clock.now()) THEN RETURN
  start = clock.now()
  abort = AbortController(); timer = clock.schedule(budget, abort.abort)
  result = AWAIT client.restoreFrame(sampled, abort.signal)         // runs off the render path
  clock.cancel(timer)
  elapsed = clock.now() - start
  IF result.kind == 'rateLimited' THEN
    ctl = onRateLimited(ctl, clock.now(), result.retryAfterSec); showRateLimitedIndicator(); RETURN
  outcome = classify(result, elapsed, budget)
  ctl = step(ctl, outcome)
  IF outcome == InBudget THEN presentRestored(sampled.seq, result.value, result.returnedAt)
  ELSE keep restored pane on authentic fallback             // late result is dropped

WHEN ctl.state becomes Unavailable: scheduleProbe(PROBE_INTERVAL_MS)
FUNCTION runProbe():
  r = AWAIT client.probe(abortAfter(budget))
  ctl = onProbeResult(ctl, classify(r, elapsed, budget))
  IF ctl.state == Unavailable THEN scheduleProbe(PROBE_INTERVAL_MS)
```

`PROVIDER_TIMEOUT` returned by the proxy counts as Late. Network errors, 5xx other than timeout, and `RESTORATION_UNAVAILABLE` count as Error and move the controller to Unavailable (restoration-unavailable indicator).

#### Presentation, ordering, and lag

```typescript
interface RestoredPresenter {
  present(seq: number, restored: Frame, returnedAt: Millis): void;   // enforces ordering
  current(now: Millis): { pane: Frame; isFallback: boolean; lagSec: number; label: string };
}
declare function computeLagSec(now: Millis, sourceReceivedAt: Millis): number;
declare function formatLag(lagSec: number): string;       // one decimal, e.g. "2.4s"
```

```text
FUNCTION present(seq, restored, returnedAt):
  IF seq <= lastRestoredSeq THEN RETURN                    // out-of-order result is dropped (13.7)
  lastRestoredSeq = seq
  shown = { seq, frame: restored, sourceReceivedAt: ring.receivedAt(seq), displayedAt: clock.now() }
  ASSERT shown.displayedAt >= returnedAt                   // 17.5

FUNCTION current(now) -> View:
  IF fallbackActive(ctl, now) THEN
    RETURN { pane: latestAuthentic, isFallback: true, lagSec: 0.0, label: "fallback" }
  RETURN { pane: shown.frame, isFallback: false, lagSec: computeLagSec(now, shown.sourceReceivedAt), label: "delayed" }

FUNCTION computeLagSec(now, sourceReceivedAt) -> Float:
  RETURN round((now - sourceReceivedAt) / 1000, 1 decimal)
```

The lag readout refreshes at least once per second by a 250 ms UI tick. `fallbackActive` is true when the controller is Unavailable, or rate limited, or no restored frame has arrived within the Latency_Budget of the newest sampled frame. The restored pane is labeled "delayed", or "fallback" while it shows the authentic signal.

Authentic frame retention: `AuthenticRing` keeps frames for at least `2 * latencyBudgetMs + 1000/samplingRateFps` so that the matched-frame option (18.4) can fetch the authentic frame with the same `seq` as the displayed restored frame. The ring is bounded by a maximum byte size, and the oldest frames are evicted first.

#### Audio clips

```text
FUNCTION onDecodedAudio(samples):
  playAuthentic(samples)                                   // always, immediately (13.9)
  FOR EACH clip IN clipper.push(samples, clock.now()):
    IF mayRequest(ctl, enabled, clock.now()) THEN
      start = clock.now(); result = AWAIT client.restoreAudio(clip, abortAfter(budget))
      IF classify(result, clock.now() - start, budget) == InBudget THEN
        audioRouter.enqueueRestored(clip.startSeq, result.value)
      ELSE
        discard(result)                                    // late clip never plays (16.7)
```

The `AudioRouter` always plays the Authentic_Signal audio. It plays restored clips only when `View_Mode` is `Restored_Only`, replacing the authentic audio for the span of an in-budget clip. A late clip is discarded and the authentic audio continues. Audio clips count toward the per-minute Rate_Limit. At 1 fps video plus 2-second clips the steady state is 90 requests per minute, under the default 120. At 2 fps it is 150 per minute, so the Rate_Limit bounds the 2 fps setting. The pipeline skips audio clips first when it is rate limited.

### View composition (Requirement 18)

```typescript
interface PaneSpec { label: string; frame: Frame; lagSec?: number; }
declare function allowedViewModes(restorationEnabled: boolean): ViewMode[];
declare function compose(mode: ViewMode, live: Frame, restored: View, matched: Frame | null, matchOn: boolean): PaneSpec[];
```

```text
FUNCTION allowedViewModes(enabled) -> Set<ViewMode>:
  RETURN enabled ? {Authentic_Only, Restored_Only, Side_By_Side} : {Authentic_Only}

FUNCTION compose(mode, live, restored, matched, matchOn) -> List<PaneSpec>:
  MATCH mode:
    Authentic_Only: RETURN [("Authentic (live)", live)]
    Restored_Only:  RETURN [(restored.label, restored.pane, restored.lagSec)]
    Side_By_Side:
      left = (matchOn AND matched != NULL) ? ("Authentic (matched frame)", matched) : ("Authentic (live)", live)
      RETURN [left, (restored.label, restored.pane, restored.lagSec)]
```

The no-signal indicator shows when `clock.now() - lastFrameTime >= 3000`. When restoration is disabled, the pipeline is stopped and sends nothing.

### Phone_Book (Requirement 19)

```typescript
interface Contact { name: string; address: string; }
interface PhoneBookStore {
  list(): Promise<Contact[]>;
  put(c: Contact): Promise<void>;
  delete(address: string): Promise<void>;
}
declare function createIdbPhoneBook(): PhoneBookStore;   // `idb`, object store 'contacts', keyPath 'address'
declare function addContact(book: Contact[], c: Contact): { ok: true; book: Contact[] } | { ok: false; error: 'EMPTY' | 'DUPLICATE' };
```

```text
FUNCTION addContact(book, c) -> Result:
  IF isBlank(c.name) OR isBlank(c.address) THEN RETURN Rejected(EMPTY)
  IF EXISTS x IN book WHERE x.address == c.address THEN RETURN Rejected(DUPLICATE)
  RETURN Ok(book + [c])

FUNCTION editContact(book, address, newContact) -> Result      // same validation, excluding the edited entry
FUNCTION deleteContact(book, address) -> List<Contact>
```

Validation is a pure function over an in-memory list. The IndexedDB store persists after every accepted add, edit, and delete, and loads at startup. Because `address` is the `keyPath`, the database also enforces uniqueness.

### Whiteboard (Requirement 20)

The Whiteboard is `@excalidraw/excalidraw` 0.18.1. The Excalidraw package is loaded with `React.lazy(() => import('./ExcalidrawBoard'))` the first time the Whiteboard window opens, so Vite emits it as a separate chunk and it is absent from the entry chunk (20.7, 20.8). A post-build script `scripts/verify-bundle-split.ts` reads the Vite manifest and fails if the entry chunk's static imports reach any module of `@excalidraw/excalidraw`.

Our code is a small sync wrapper (`apps/web/src/whiteboard/sync.ts`) that has no dependency on the Excalidraw bundle. The lazily loaded module injects the library functions, so the wrapper stays in the main chunk and can receive remote messages before the library has loaded (20.9).

```typescript
/** Subset of Excalidraw's OrderedExcalidrawElement that the wrapper reads. */
interface WbElement {
  id: string; version: number; versionNonce: number; isDeleted: boolean;
  index: string | null; updated: number;
  [key: string]: unknown;                 // the rest passes through untouched
}
type WbMessage = { type: 'WB_ELEMENTS'; elements: WbElement[] };   // validated with a zod schema on receipt

interface WhiteboardSyncDeps {
  reconcile(local: readonly WbElement[], remote: readonly WbElement[], appState: unknown): WbElement[];  // Excalidraw's reconcileElements
  send(msg: WbMessage): void;                       // data channel send, no-op while the channel is closed
  readScene(): { elements: readonly WbElement[]; appState: unknown };
  applyScene(elements: WbElement[]): void;          // excalidrawAPI.updateScene({ elements, captureUpdate: CaptureUpdateAction.NEVER })
  clock: Clock;
}
interface WhiteboardSync {
  attachScene(deps: Pick<WhiteboardSyncDeps, 'reconcile' | 'readScene' | 'applyScene'>): void;  // called when the lazy chunk is ready
  onLocalChange(elements: readonly WbElement[]): void;     // from Excalidraw onChange
  onRemoteMessage(raw: unknown): void;
  onChannelOpen(): void;
  clear(): void;                                            // clear command
}
declare function createWhiteboardSync(deps: Pick<WhiteboardSyncDeps, 'send' | 'clock'>): WhiteboardSync;
declare function makeClearedElements(elements: readonly WbElement[], now: number, nonce: () => number): WbElement[];
```

```text
STATE sent: Map<ElementId, version>           // last version sent or received for each element
STATE pending: List<WbElement[]>              // remote batches received before attachScene
STATE outbox: Map<ElementId, WbElement>       // changed elements waiting for the coalescing tick

FUNCTION onLocalChange(elements):
  FOR EACH e IN elements WHERE sent[e.id] != e.version:
    outbox[e.id] = e; sent[e.id] = e.version
  schedule one flush at clock.now() + 50 ms if none is scheduled      // coalesces bursts while drawing

FUNCTION flush():
  IF outbox NOT EMPTY THEN send({ type: 'WB_ELEMENTS', elements: values(outbox) }); outbox = {}

FUNCTION onRemoteMessage(raw):
  msg = WbMessageSchema.safeParse(raw); IF NOT success THEN RETURN          // untrusted peer data
  IF scene not attached THEN pending.push(msg.elements); RETURN             // 20.9
  apply(msg.elements)

FUNCTION apply(remote):
  scene = readScene()
  merged = reconcile(scene.elements, remote, scene.appState)               // version, then lower versionNonce wins
  FOR EACH e IN remote: sent[e.id] = max(sent[e.id], e.version)            // do not echo remote changes back
  applyScene(merged)

FUNCTION attachScene(deps):
  store deps; FOR EACH batch IN pending: apply(batch); pending = []

FUNCTION onChannelOpen():
  IF scene attached THEN send({ type: 'WB_ELEMENTS', elements: readScene().elements })   // 20.5

FUNCTION clear():
  els = makeClearedElements(readScene().elements, clock.now(), randomNonce)
  applyScene(els)                                                          // onLocalChange then sends the deleted copies

FUNCTION makeClearedElements(elements, now, nonce):
  RETURN [ { ...e, isDeleted: true, version: e.version + 1, versionNonce: nonce(), updated: now } FOR e IN elements WHERE NOT e.isDeleted ]
```

Notes:

- `reconcileElements` skips an update for an element the local user is editing, resizing, or creating (read from the local `appState`). The sender keeps that element's newer local version and sends it, so convergence is reached when the local edit ends.
- Clear marks elements deleted with a bumped `version`, which is how Excalidraw deletes elements. A concurrent element added by the other caller after the clear started is kept, because it has no deleted copy with a higher version. This is the accepted behavior for 20.3: the clear removes what was on the clearing caller's board.
- Pen color, pen width, drawing tools, and the clear control use Excalidraw's own UI. The clear command is added as a custom `UIOptions` action calling `sync.clear()`, so remote peers receive deleted copies. Excalidraw's built-in "reset canvas" is hidden because it does not bump versions.
- Image insertion is hidden (`UIOptions.tools.image = false`) so no binary files cross the channel.
- Theme: `<Excalidraw theme="dark" />` plus `whiteboard.css`, which overrides Excalidraw CSS variables (`--color-primary`, `--island-bg-color`, `--color-surface-*`) with the Halloween tokens and sets the default element palette with `initialData.appState` (`viewBackgroundColor` near-black, `currentItemStrokeColor` orange).
- `onChange` fires on every pointer move. The 50 ms coalescing tick keeps the message rate bounded, and delivery stays well inside the 500 ms target (20.1).
- Excalidraw loads in jsdom for tests only through its exported functions. Property tests import `reconcileElements` directly and do not render the component. If importing the package under Vitest needs it, `server.deps.inline: ['@excalidraw/excalidraw']` is set in the web Vitest project.

### Layout persistence and theme (Requirement 21)

```typescript
type WindowId = 'video' | 'audio' | 'talk' | 'local' | 'picture' | 'transmission' | 'phonebook' | 'whiteboard';
type WindowLayout = Record<WindowId, { x: number; y: number; width: number; height: number }>;
declare function saveLayout(l: WindowLayout): string;       // JSON for localStorage 'rvr.layout'
declare function loadLayout(s: string | null): WindowLayout; // falls back to defaults on bad JSON
declare function contrastRatio(fg: RGB, bg: RGB): number;
const TEXT_PAIRS: Array<[RGB, RGB]> = [/* every foreground/background pair in the Halloween_Theme */];
```

```text
FUNCTION contrastRatio(fg, bg) -> Float:
  L1 = max(luminance(fg), luminance(bg)); L2 = min(luminance(fg), luminance(bg))
  RETURN (L1 + 0.05) / (L2 + 0.05)
```

### UI component structure (Requirements 3, 5, 8, 9, 19, 21)

Styling uses Tailwind CSS v4 (CSS-first config in `apps/web/src/index.css` with `@import "tailwindcss"` and `@theme`). Components are copied into `apps/web/src/components/ui` from the shadcn registry (`shadcn init`, then `shadcn add button dialog slider tabs switch select scroll-area tooltip context-menu form input label sonner separator`). The CU-SeeMe look is a custom skin on top of them, built from CSS variables.

```text
apps/web/src/
  index.css                  Tailwind import, @theme tokens, shadcn variables mapped to skin tokens
  styles/theme.generated.css CSS variables generated by scripts/gen-theme-css.ts from the TS tokens
  styles/skin.css            bevels, title bars, pixel font, focus ring, Halloween palette
  components/ui/             shadcn components (registry copies, cva removed)
  windows/RndWindow.tsx      react-rnd wrapper: drag by title bar, resize handles, z-order, keyboard move and resize
  windows/WindowHost.tsx     renders the eight windows from layoutStore
  panels/                    VideoPanel, AudioPanel, TalkPanel, LocalPanel, PicturePanel, TransmissionPanel, PhoneBookPanel, CallerIdDialog
  whiteboard/                sync.ts, WhiteboardPanel.tsx, ExcalidrawBoard.tsx (lazy), whiteboard.css
  stores/                    layoutStore, sessionStore, settingsStore, chatStore, phoneBookStore, restorationStore (zustand 5)
```

- **Skin.** Design tokens are defined once in TypeScript (`packages/core/src/theme.ts`): beveled light-gray chrome (`#c0c0c0` family, 2 px raised and sunken borders), title-bar colors, a self-hosted OFL pixel font (no npm package), and a Halloween palette of orange, purple, and green on near-black. `scripts/gen-theme-css.ts` writes them as CSS variables, and `TEXT_PAIRS` in the same module lists every foreground and background pair, so the contrast check (Property 35) covers exactly the colors the CSS uses. A unit test compares the generated CSS values with `TEXT_PAIRS`.
- **Windows.** `RndWindow` wraps `react-rnd`. Position and size write to `layoutStore`, which persists to `localStorage` key `rvr.layout` through `saveLayout` and `loadLayout` as a zustand `persist` custom storage. Because `react-rnd` is pointer-only, the title bar is focusable and handles keyboard input: arrow keys move the window by 8 px and Shift with arrow keys resizes it, which keeps every window operable without a pointer (21.5). Up to eight windows are movable at once.
- **shadcn use.** Dialogs: `CallerIdDialog` (Radix `AlertDialog` semantics, focus trapped, Accept and Decline), Phone_Book add and edit. Sliders: brightness, contrast, saturation, frame rate, bitrate. Tabs for settings groups, switch for mute and restoration enable, select for camera and View_Mode, scroll-area for chat history, tooltip for icon buttons, context-menu on a phone book entry (Call, Edit, Delete). `sonner` toasts show Caller ID alerts, missed calls, and rate-limited or unavailable notices.
- **Forms.** Phone_Book and settings forms use `react-hook-form` with `zod` schemas through `@hookform/resolvers`. The zod schema calls the same pure `validateContact` and range functions as the core, so the form and the stored-data rules cannot drift.
- **State.** Zustand stores hold UI state only. Core logic stays in `packages/core`. `layoutStore` (window layout), `sessionStore` (Session state, ICE, reconnecting flag), `settingsStore` (Color_Mode, Compression_Profile, picture, transmission, volume, mute, View_Mode), `chatStore`, `phoneBookStore` (mirrors IndexedDB through `idb`), `restorationStore` (controller state, lag, indicators). Tests set store state directly and render panels with Testing Library.
- **Accessibility.** Radix primitives supply focus management, roles, and keyboard handling. Skin tokens keep a 4.5:1 text contrast ratio (21.6), and the focus ring is a 2 px high-contrast outline.

### Faithful CU-SeeMe interface (Requirements 2.5 to 2.8, 21, 29, 30)

This section supersedes the "Skin" and "Windows" bullets and the eight-window default layout in "Layout persistence and theme" and "UI component structure" wherever they conflict. Window ids, the `rvr.layout` persistence idea, `contrastRatio`, and `TEXT_PAIRS` stay. The authoritative visual rules, measured values, and file layout are in `.kiro/steering/ui.md`. Reference screenshots stay in the git-ignored `docs/ui-reference/` and are used only for measuring.

**User decisions recorded verbatim.**

1. Theme: faithful 1990s gray Mac look is the DEFAULT; the Halloween palette becomes an optional theme toggle (a menu item) using the same layout and chrome. Contrast (text pairs >= 4.5:1) and visible focus must hold in BOTH themes.
2. Platform: Macintosh System 7-era look (checkerboard desktop, top menu bar, pinstriped title bars, close box at left, zoom box at right, grow box at lower right). Not Windows.
3. Layout: two video windows like cortland-cu-bj.JPG (v1 is two-party). The local and remote windows are titled with the participant display name, falling back to the peer identifier and then to "CU-SeeMe User" (never an IP address). When a third party is refused (slot full, Requirement 2) or the signaling server refuses the connection (1008 duplicate id / origin), show a Mac modal dialog titled "Reflector Message" with a document icon, the message "Sorry, maximum number of users exceeded." (or the specific refusal reason for 1008), and a default "OK" button with a double border.
4. Content: REAL DATA ONLY outside Demo Mode (Requirement 30). No canned names, chat lines, desktop icons or historic directory entries anywhere. Status strips show real fps/kbps/cap values; the Participant List shows real participants (Visible Users = connected participants, Hidden Users and Lurkers counts are 0 in v1) and the real total in the footer; the Chat Window shows real messages. The Finder "Hard Disk" window and desktop icons in the umich screenshot are part of the OS, not CU-SeeMe: omit them. Do not use the Apple logo in the menu bar; use a small generic multicolour application icon instead.
5. Sizing: the Desktop fills the browser viewport in normal CSS pixels. There is no fixed virtual desktop, no integer scale selection, no `transform` zoom, and no pointer mapping through a scale. Browser zoom and `devicePixelRatio` apply as usual. Canvases, icons, and sprites use `image-rendering: pixelated` / `crisp-edges`, and canvases set `imageSmoothingEnabled = false`. Default windows sit in the Cortland order below the 20 px menu bar, without overlap, windows stay draggable and resizable (react-rnd, bounds = the Desktop_Area), keyboard-movable, and the layout persists under a layout version (Requirement 21). Approved by the user on 2026-11-17, replacing the earlier 640x480 scaled desktop.
6. Reference images may be used locally for measurement and visual comparison but are never committed (docs/ui-reference/ is git-ignored). Fonts must be open-licensed bitmap look-alikes of Chicago (titles, menus, buttons) and Geneva 9 (body), at CSS sizes whose cap and x-heights match the references (see "Font plan"); the former Kenney Pixel font is rejected by Chromium (cmap error) and must be replaced. Font files must have their licence recorded; if no suitable open-licensed font file is available offline, the implementer must stop and ask the user rather than invent or download without approval.
7. Features the originals do not show (restored-view comparison and lag readout, whiteboard, Picture Adjust, Transmission control, Local window controls, Phone Book) become separate classic windows with the same chrome, opened from the menus (File, Edit, Conference, Participants, plus the theme toggle). Only the reference windows open by default (two video windows, Audio, Chat Window, Participant List). The restored view appears as an additional video window titled with the participant name plus " (Restored)", showing its lag ("Lag 2.4s" / "fallback") in its status strip. Keep Requirement 18 semantics: Authentic_Only = restored window closed; Side_By_Side = remote authentic and restored windows both open; Restored_Only = restored window open and the remote authentic window collapsed. The view-mode switch must still complete within 200 ms.

**Pure core (in `packages/core/src/theme.ts` and `packages/core/src/desktop.ts`).** The Desktop has no fixed size. Every function that needs bounds takes the current viewport or the Desktop_Area as an argument, so the helpers stay pure and testable without a DOM.

```typescript
const MENU_BAR_HEIGHT = 20;                       // 19 px bar + 1 px black line; Desktop_Area starts at y = 20
const MIN_VIEWPORT = { width: 320, height: 240 } as const;   // smallest viewport the layout guarantees; below it the page scrolls
const LAYOUT_VERSION = 3;                         // bumped from 2 (fixed 640x480 desktop); older versions are dropped
const VU_SEGMENTS = 24;                           // 2 px blocks in the Audio panel level meter
type ThemeId = 'classic' | 'halloween';
type MacWindowId = WindowId | 'remote' | 'restored' | 'participants';   // adds to the eight existing ids
interface Rect { x: number; y: number; width: number; height: number }
interface MacRect extends Rect { collapsed: boolean }

declare function desktopArea(viewport: { width: number; height: number }): Rect;   // { x: 0, y: 20, width: vw, height: vh - 20 }
declare function fitIntoView(r: Rect, area: Rect): Rect;
declare function fitLayout(l: Record<MacWindowId, MacRect>, area: Rect): Record<MacWindowId, MacRect>;
declare function defaultMacLayout(): Record<MacWindowId, MacRect>;
declare function cascade(n: number, size: { width: number; height: number }, area: Rect): Rect;
declare function toggleZoom(r: MacRect, defaultRect: Rect, previous: Rect | null): { rect: MacRect; previous: Rect | null };
declare function visibleHeight(r: MacRect): number;           // title bar height when collapsed, else height
declare function saveMacLayout(l: StoredLayout): string;        // { version: LAYOUT_VERSION, layout, open }
declare function loadMacLayout(s: string | null): StoredLayout | null;   // null for missing, bad JSON, or any other version
declare function windowsForViewMode(mode: ViewMode, open: ReadonlySet<MacWindowId>): { open: ReadonlySet<MacWindowId>; collapsed: ReadonlySet<MacWindowId> };
declare function statusStrips(s: StripStats): { strip1: string; strip2: string };
declare function looksLikeIp(s: string): boolean;              // IPv4, IPv6 literal, or host:port with such a host
declare function windowTitle(kind: 'local' | 'remote' | 'restored', who: { displayName?: string | null; peerId?: string | null }): string;
declare function participantRows(participants: ReadonlyArray<ParticipantInfo>): ParticipantListModel;
declare function filterChat(msgs: ReadonlyArray<ChatMessage>, filter: 'all' | 'public' | 'private'): ChatMessage[];
declare function clampDb(db: number): number;                 // clamp into [-30, 10]
declare function dbToGain(db: number): number;                // -30 dB and below -> 0, else 10^(db/20), db clamped to [-30, 10]
declare function transmitting(s: { muted: boolean; pttMode: boolean; held: boolean }): boolean;
declare function levelToSegments(rms: number, segments?: number): number;   // 0..VU_SEGMENTS
declare function parsePeerId(input: string): string | null;    // trimmed id when it passes the signaling identifier rules, else null
declare function reflectorMessage(r: { kind: 'slot_full' } | { kind: 'closed'; code: number; reason: string }): string | null;
```

```text
FUNCTION desktopArea(v) -> Rect:
  RETURN { x: 0, y: MENU_BAR_HEIGHT, width: max(v.width, MIN_VIEWPORT.width), height: max(v.height, MIN_VIEWPORT.height) - MENU_BAR_HEIGHT }

FUNCTION fitIntoView(r, a) -> Rect:                     // move first, shrink only when larger than the area
  w = min(r.width, a.width);  h = min(r.height, a.height)
  x = clamp(r.x, a.x, a.x + a.width - w);  y = clamp(r.y, a.y, a.y + a.height - h)
  RETURN { x, y, width: w, height: h }

FUNCTION cascade(n, size, a) -> Rect:                   // n = 0 for the first secondary window without a stored position
  RETURN fitIntoView({ x: 40 + 16*n, y: 40 + 16*n, ...size }, a)

FUNCTION loadMacLayout(s) -> StoredLayout | null:
  parse s as JSON, on any error RETURN null
  IF parsed.version != LAYOUT_VERSION OR shape is invalid THEN RETURN null     // older layouts are dropped, not converted
  RETURN parsed

FUNCTION windowTitle(kind, who) -> String:
  name = first of [trim(who.displayName), trim(who.peerId)] that is non-empty AND NOT looksLikeIp(it), else "CU-SeeMe User"
  RETURN name + (kind == 'restored' ? " (Restored)" : "")

FUNCTION levelToSegments(rms, n = VU_SEGMENTS) -> Int:  // monotonic, bounded
  IF NOT finite(rms) OR rms <= 0 THEN RETURN 0
  db = clamp(20 * log10(rms), -60, 0)                   // dBFS, floor at -60
  RETURN clamp(floor((db + 60) / 60 * n), 0, n)

FUNCTION windowsForViewMode(mode, open) -> (open', collapsed):
  Authentic_Only: open' = open MINUS {restored};            collapsed = {}
  Side_By_Side:   open' = open UNION {remote, restored};     collapsed = {}
  Restored_Only:  open' = open UNION {remote, restored};     collapsed = {remote}

FUNCTION statusStrips(s) -> (strip1, strip2):
  strip1 = fmtFps(s.fps) + " fps  *" + s.state + "*  (" + s.fpsCap + " cap)"   // fmtFps(0.5) = ".5", fmtFps(0)= "0", fmtFps(12) = "12"
  strip2 = "Receiving:  " + round(s.kbps) + " Kbps(" + s.kbpsCap + " cap)"
  // restored window strip 2 is "Lag " + lag.toFixed(1) + "s" or "fallback" instead of the Receiving text
```

`fps`, `kbps`, and the connection state come from the existing receive statistics (`getStats` via `SessionManager`) and the caps from `settingsStore` transmission values. A missing statistic is `0`. Nothing in `statusStrips`, `windowTitle`, or `participantRows` reads an address from ICE candidates or stats, and `looksLikeIp` filters peer identifiers and display names that look like addresses (Requirement 29.55).

**Desktop.** `desktop/Desktop.tsx` replaces the virtual desktop. It is a `position: fixed; inset: 0` element that fills the viewport in normal CSS pixels, with the 1 px checkerboard (`background-image` from a 2 by 2 px `data:` tile of the `--rvr-desktop-a` and `--rvr-desktop-b` tokens, `background-size: 2px 2px`, `image-rendering: pixelated`, origin at the viewport top left). It applies no `transform`, no zoom, and no scale. Browser zoom and `devicePixelRatio` change the CSS viewport size and the browser does the rest. Inside it are two children: `MenuBar` (the top 20 px) and the **Desktop_Area**, an absolutely positioned `div` at `top: 20px` with `left`, `right`, and `bottom` 0 and `overflow: hidden`. The Desktop_Area is the `react-rnd` `bounds="parent"` of every window. A `ResizeObserver` on the Desktop_Area publishes its size to `desktopStore` (`area: Rect`), and below `MIN_VIEWPORT` the Desktop gets that minimum size and the page scrolls. Layout rects are stored in Desktop coordinates (the y of the first window row is 36, below the 20 px bar), so `RndWindow` subtracts `MENU_BAR_HEIGHT` from y when it hands a position to `react-rnd` and adds it back on drag and resize stop. Pointer handling needs no mapping: `react-rnd` receives the default `scale` of 1, so the window edge stays under the pointer to within 1 CSS pixel (29.4). Canvases set `imageSmoothingEnabled = false` on every 2D context, and canvases, icons, and sprites use `image-rendering: pixelated` with a `crisp-edges` fallback (29.3).

**Mac window chrome.** `windows/MacWindow.tsx` is a presentational component over `RndWindow` with the props `title`, `active`, `resizable`, `collapsed`, `onClose`, `onZoom`, and children. All colors come from theme tokens (no hex in components). Measured Classic values:

- *Frame.* A 1 px `#000000` outline plus a 1 px black drop edge at the right and bottom (two extra pixel lines, no blur).
- *Title bar (active), top down.* One row of `#ccccff`, alternating rows of `#eeeeee` and `#777777` (pinstripe, drawn as a 1 by 2 px `data:` tile repeated vertically, no gradient), one row of `#a3a3d7`, and one black row, 18 px in total. The title sits on an `#eeeeee` plate centred in the bar, in the Chicago-role font (29.44).
- *Title bar (inactive).* A flat `#eeeeee` bar with a `#555555` title (`#777777` text fails 4.5:1). Active state comes from `layoutStore.order`, and the first window in the order is active.
- *Boxes.* An 11 by 11 close box at the left and an 11 by 11 zoom box at the right, and a 15 by 15 grow box at the lower right when `resizable`, with the nested-squares glyph. Close box, zoom box, and the title bar are focusable and named ("Close <title>", "Zoom <title>"). Enter on the close box closes the window without ending the Session (21.12). The keyboard move and resize of `RndWindow` stay (arrow keys 8 px, Shift 8 px, 21.14), clamped to the Desktop_Area.
- *Zoom.* `toggleZoom` collapses a fixed-size window to the title bar and restores it. For a resizable window it toggles between the default size and the previous size (29.10, 29.11).

**Controls.** Glyphs and chrome pieces are 1-bit sprites defined once as rows of palette letters in `ui/sprites.ts` (close, zoom, and grow glyphs, scrollbar arrows, document icon, speaker and microphone icons, disclosure triangle, application icon). A `PixelSprite` component renders a sprite as inline SVG made of `<rect>` runs with `shape-rendering="crispEdges"` and `fill="var(--rvr-...)"`, so both themes recolour sprites from tokens and nothing is blurred or fractional.

- *Buttons.* 13 px high text buttons (Filter 35 px, Reset 36 px, Config 38 px wide) with a `#cccccc` face, 1 px black outline, `#ffffff` top-left bevel and `#777777` bottom-right bevel. In the `:active` and `aria-pressed` state the bevel is inverted and the label moves 1 px down and right with `transform: translate(1px, 1px)` on the label (integer pixels, 29.46). The held Talk and Push to Talk buttons use the same pressed state (29.50).
- *Default button ring.* A `DefaultButtonRing` wrapper adds a 3 px black ring around the default button of a dialog. Its corners are cut with a `clip-path: polygon(...)` made of 1 px steps (a 3 px radius drawn as stairs), so there is no `border-radius` and no antialiasing. It is used by Connect, OK in the Reflector Message, and the Phone Book call dialog.
- *Scrollbar.* `ui/MacScrollbar.tsx` renders a 15 px wide `role="scrollbar"` column over a native scroller with `scrollbar-width: none`. Track `#dddddd` with a `#777777` dot every 4 px (a 4 by 4 `data:` tile), 1 px black borders, a white thumb with a 1 px black border, and 15 by 15 arrow buttons whose black arrow glyphs are sprites. An inactive window renders an empty track with no thumb (29.47). The same component serves the Chat Window, the Participant List, and the Phone Book list.

**Layout store.** `layoutStore` keeps `layout: Record<MacWindowId, MacRect>`, `open: MacWindowId[]`, and `order`. It persists `{ version: 3, layout, open }` under `rvr.layout.v3`. `defaultMacLayout()` returns the table below. The window ids stay as they are, `remote` is the right video window, and `local` remains the Local controls window.

| Window | x | y | width | height | Open by default |
| --- | --- | --- | --- | --- | --- |
| audio | 16 | 36 | 96 | 222 | yes |
| video (local) | 128 | 36 | 162 | 186 | yes |
| remote video | 306 | 36 | 162 | 186 | yes |
| talk (Chat Window) | 128 | 238 | 402 | 149 | yes |
| participants | 546 | 238 | 204 | 82 | yes |
| restored | 484 | 36 | 162 | 186 | no |
| phonebook | cascade | cascade | 260 | 300 | no |
| picture, transmission, local, whiteboard | cascade | cascade | per window | per window | no |

The restored window has a fixed default rect beside the remote window (16 px gap), so Side_By_Side has no overlap at viewports of 766 by 403 or more; the other secondary windows cascade. This is the Cortland order (Audio, local video, remote video on the top row, Chat Window and Participant List below) with 16 px margins and 16 px gaps below the 20 px bar. No default window overlaps another. The five default windows reach x = 750 and y = 387, so with the 16 px margin they fit any viewport of 766 by 403 or more unchanged. Smaller viewports use `fitLayout`.

- *Migration.* `loadMacLayout` returns `null` for a missing key, bad JSON, or a `version` other than 3, and the store then uses the defaults. The old `rvr.layout` and `rvr.layout.v2` values (coordinates in the earlier fixed desktop) are not converted. The store deletes both keys on first load (21.18).
- *Fit into view.* On load, after every viewport resize (including browser zoom), and when a secondary window opens, the store applies `fitLayout(layout, area)`. A window that does not fit is moved into the Desktop_Area and is shrunk only when it is larger than the Desktop_Area (21.16). Only a user drag, resize, or zoom writes a new rect to localStorage, so a temporarily small viewport does not permanently shrink the saved layout.
- *Cascade.* A secondary window other than the restored window with no stored rect opens at `cascade(n, size, area)`: (40, 40) for the first and 16 px right and down for each further one, kept inside the Desktop_Area (21.17). `n` is the count of open secondary windows without a stored rect.
- *Video windows.* The video window ids use `resizable: true` like every other window, and a minimum outer size of 96 by 64. The 160 by 120 canvas is drawn at its native size and stretched to the content box with `image-rendering: pixelated` (nearest-neighbour, 21.19). Property 8 (aspect ratio) still applies to the decoded frame, and the window may be resized to any aspect while the image box keeps the frame aspect ratio.

**Menu bar and menu model.** `menus/menuModel.ts` is pure data: `Menu = { id, label, items: MenuItem[] }`, `MenuItem = { id, label, kind: 'action' | 'checkbox' | 'radio' | 'separator', checked?, disabled?, shortcut? }`. A pure function `buildMenus(state)` derives the items from application state (`sessionActive`, `demo`, `viewMode`, `restorationEnabled`, `matchedFrame`, `open`, `theme`), so tests need no DOM.

| Menu | Items (action id) |
| --- | --- |
| (app icon) | decorative generic multicolour icon sprite, no menu |
| File | Connect... (`file.connect`), Phone Book... (`file.phonebook`), Demo Mode checkbox (`demo.toggle`), Hang Up (`file.hangup`, disabled unless a Session exists) |
| Edit | Picture Adjust... (`edit.picture`), Local Window... (`edit.local`) |
| Conference | Transmission Control..., Whiteboard..., View mode radio items Authentic Only, Side By Side, Restored Only (disabled except Authentic Only when restoration is disabled), Matched Frame checkbox |
| Participants | checkbox items for Video windows, Audio, Chat Window, Participant List, and Restored Window, showing which windows are open |
| right of the menus | "Demo" label (text, not a menu) while Demo Mode is on |
| right edge | Theme item, label "Theme: Classic" or "Theme: Halloween", toggles on activation |

`menus/MenuBar.tsx` renders the 19 px bar plus its 1 px black line. Menus open on pointer press and on Enter, Space, or Down Arrow, follow Left/Right/Up/Down, close on Escape, use `role="menubar"`, `menu`, `menuitem`, `menuitemcheckbox`, and `menuitemradio`, and a roving tabindex (29.43).

*Wiring into App.* `app/App.tsx` renders `<Desktop>` containing `<MenuBar menus={buildMenus(state)} onAction={dispatchMenuAction} />` and `<WindowHost />`. `dispatchMenuAction(id)` lives in `menus/menuActions.ts` as a plain map from action id to handler, so every id in the model has exactly one handler (a unit test asserts that the two key sets are equal):

- `file.connect` sets `dialogStore.connectOpen = true`, which shows `ConnectDialog`.
- `file.phonebook`, `edit.picture`, `edit.local`, `conf.transmission`, `conf.whiteboard`, and the Participants checkboxes call `layoutStore.open(id)` or `close(id)`, which also focuses the window (21.11).
- `file.hangup` calls `SessionManager.hangUp()`.
- `demo.toggle` calls `demoStore.toggle()` (see "Demo Mode").
- `view.*` calls `settingsStore.setViewMode`, which applies `windowsForViewMode` in the same store transaction so the visible result changes in one render and within 200 ms (18.3, 29.23).
- `theme.toggle` flips `settingsStore.theme` and persists it (21.7, 21.8).

**Connect dialog.** `dialogs/ConnectDialog.tsx` is a Radix `Dialog` (modal, focus trapped, focus returns to the menu item on close) in Mac chrome. It holds a single-line white text field with a 1 px black border for the peer identifier of the other caller, a default "Connect" button drawn with `DefaultButtonRing`, and a "Cancel" button. Enter activates Connect, Escape activates Cancel, and Tab cycles between the field and the two buttons (29.51 to 29.53). Connect passes the field value through `parsePeerId` (the same identifier rules as the signaling schema) and, when valid, calls the existing `SessionManager.startCall({ id, name: null })` that the Phone Book Call action also uses, so there is one call start path (29.54). An invalid or empty value keeps the dialog open, marks the field `aria-invalid`, and shows no network activity. In Demo Mode, Connect starts the simulated call (see "Demo Mode") and no real `startCall` runs.

**Reference windows.**

- *Video window (`VideoPanel`).* Initial outer size 162 by 186, resizable. Title strip (18 px) with `windowTitle(kind, { displayName, peerId })`: the participant display name, else the peer identifier, else "CU-SeeMe User", and never an IP address (29.13, 29.55). A 160 by 120 canvas (nearest-neighbour when the window is resized). Status strip 1 (22 px) holds two 16 px icon buttons (picture adjust, transmission) as in the reference and the text from `statusStrips().strip1`. Status strip 2 (24 px) holds `strip2`. The local window shows outgoing statistics (frame rate and bitrate measured by `TransmissionPanel`'s existing probe) and the remote window shows incoming statistics. A strip with no statistics yet shows `0 fps` and `0 Kbps`. The text uses the Geneva-role font at 8 px.
- *Restored window.* Same structure, title `windowTitle('restored')`, canvas fed by the restored pane of the composer from task 15. Strip 2 shows `Lag 2.4s` from `restorationStore.lag` rounded to one decimal, or `fallback` when the restored pane shows the Authentic_Signal, and the rate-limited and unavailable indicators from task 19.6 move into strip 1 text. It is created and destroyed by `windowsForViewMode`.
- *Audio panel (`AudioPanel`).* 96 by 222. A speaker button and a microphone button (toggle buttons, `aria-pressed`) above two vertical `role="slider"` controls with tick labels +10, 0, -10, -20, -30 (`aria-valuemin=-30`, `aria-valuemax=10`, `aria-valuenow` in dB, arrow keys step 1 dB, Page keys step 10 dB). The speaker slider writes `settingsStore.outputGainDb`, applied to the remote playback `GainNode` with `dbToGain`. The mic slider writes `micGainDb`, applied to the microphone `GainNode` before the LPC-10 encoder. The existing `volume` and `muted` fields are derived (`volume = min(1, dbToGain(outputGainDb))`) so the Requirement 5 tests keep working. The speaker and microphone buttons mute playback and microphone transmission.
  - *VU meter.* A column of `VU_SEGMENTS` (24) discrete blocks, each 2 px high, drawn as `PixelSprite` rects with no smooth bar (29.49). The level comes from the real microphone: an `AnalyserNode` on the post-gain microphone `MediaStreamAudioSourceNode` (`fftSize` 1024) is read with `getFloatTimeDomainData` once per animation frame, the RMS of the samples is computed, and `levelToSegments(rms)` maps it to a segment count (RMS to dBFS, floored at -60 dB, linear across the segments). A muted or absent microphone reads RMS 0 and lights no segment. The meter reads the signal only and never sits in the encode path, so the authentic path is not delayed (Property 21). The remote level meter of Requirement 5.1 uses the same mapping on the playback side.
  - *Talk button.* Below the meter, a "Talk" button (labelled "Push to Talk" while PTT mode is on). With `pttMode` on, the microphone track is enabled only while the button is pressed with the pointer or held with the Space key, and `transmitting({ muted, pttMode, held })` decides. The button shows the pressed state while held (pointer down or Space down) and releases on pointer up, pointer cancel, blur, or key up, so a lost pointer never leaves the microphone open (29.34, 29.50). With `pttMode` off, the button is disabled with an accessible description.
  - *Tabs.* A tab row "PTT | Lurkers | >". The PTT tab toggles `pttMode`. The Lurkers tab and the arrow are disabled with the description "Not available in this version" (29.36).
- *Chat Window (`TalkPanel` presented as the Chat Window).* 402 by 149. Pinstriped title "Chat Window". Transcript with Geneva 9, bold sender name followed by a colon and the text, real `chatStore` messages passed through `filterChat`. A 15 px scrollbar built from a native scroller with `scrollbar-width: none` and a custom `role="scrollbar"` column so the arrow buttons and the dotted thumb match the reference. A divider and the entry area (a single-line text input that grows to the entry area, with the same 15 px arrow strip, which scrolls the entry). Bottom row: Filter (35 px), Reset (36 px), Config (38 px), 13 px high, and the grow box. Filter opens a three-item menu (All, Public, Private) with the same menu component. The send visibility follows the filter (Requirement 29.29). Reset calls `chatStore.clearView()` which clears only the local displayed transcript. Config is disabled with `aria-describedby` pointing at the text "Not available in this version". The 1000 character limit (Requirement 6.5) stays in the entry validation.
- *Participant List (`ParticipantListPanel`).* 204 by 82 in the default layout and resizable. Rows are built by `participantRows`: a header "Visible Users (N)" with a disclosure triangle (a `button` with `aria-expanded`), followed by one row per connected participant (local and remote), then "Hidden Users (0)" and "Lurkers (0)" headers with no rows, then the footer "N participants" ("1 participant" for one). Each row has the video icon cell, the speaker cell (lit while that participant is transmitting audio, from the existing level meter), and the display name. Rows alternate `#cccccc` and `#dddddd`. Hidden and lurker groups are always empty in v1 because the data model has no such state.

**Reflector Message dialog.** `panels/ReflectorDialog.tsx` is a Radix `AlertDialog` (modal, focus trapped) in Mac chrome: a title bar "Reflector Message", a 32 by 32 document icon, the message text, and an "OK" button with a second square outline (double border). Enter activates OK. A zustand `reflectorStore` holds the current message. `reflectorMessage` maps `{ kind: 'slot_full' }` to "Sorry, maximum number of users exceeded." and a 1008 close to the reason string the Signaling_Server sent (or, when the reason is empty, "The reflector refused the connection."). Other close codes produce `null` and keep the existing reconnect handling. The signaling client calls the store when the WebSocket closes with code 1008, and `SessionManager` calls it when `addSlot` returns `SLOT_FULL` for an incoming offer (the offer is declined). The existing `CallerIdDialog` and `sonner` toasts stay for incoming calls and missed calls but use the same chrome.

**Phone Book in Mac chrome.** `PhoneBookPanel` keeps its store, validation, and IndexedDB logic and changes only the structure to the layout of the Windows reference dialog: a "Directory Services" button (disabled in v1), a list box with a Mac scrollbar, buttons New..., Remove, Edit... under the list, a "Nickname" group on the right with Name (read-only text), Address (text input), Send Video and Receive Video checkboxes, Conference ID and Password inputs, and the buttons Call, Close, Help at the bottom. Directory Services, Send Video, Receive Video, Conference ID, Password, and Help are present and disabled with a description, because the contact model of Requirement 19 stores name and address only. New... and Edit... open the existing add and edit form as a Mac dialog. Windows chrome is never reproduced. In Demo Mode the list comes from the in-memory demo phone book (see "Demo Mode").

**Secondary windows.** `WindowHost` renders every id in `layoutStore.open`. Picture Adjust, Transmission Control, Local, Whiteboard, and Phone Book are lazy per window (the Whiteboard keeps its Excalidraw lazy import, Requirements 20.7 and 20.8). Their content components keep their logic and are restyled to the same control set (13 px buttons, Mac checkboxes and radio buttons, Mac sliders), with no shadcn default radius. Opening happens through the menu model (Requirement 21.11). New windows get `cascade(n, size, area)` positions inside the Desktop_Area.

**Themes.** `packages/core/src/theme.ts` exports `THEMES: Record<ThemeId, Record<ThemeColorToken, string>>` and `TEXT_PAIR_TOKENS` per theme. Token names are shared, so a theme change swaps CSS variable values on the `html` element through a `data-theme` attribute and changes no geometry. Classic values (measured): desktop `#a0a0a0` and `#606060`, menu bar `#ffffff`, text `#000000`, panel face `#cccccc`, light bevel `#dddddd`, stripe light `#eeeeee`, highlight `#ffffff`, stripe and shadow `#777777`, dark edge `#555555`, icon shadow `#666666`, icon navy `#333366`, selection `#ccccff`, selection shade `#a3a3d7`, inactive title text `#555555`, focus ring `#000000` with a 2 px `#ffffff` inner line. Halloween keeps its existing tokens (`THEME_COLORS`: background `#0a0a0f`, surface `#16121f`, orange `#ff7a1a`, purple `#b794f6`, green `#39ff14`, focus ring `#ffd400`) applied to the same roles: desktop checker `#0a0a0f` and `#16121f`, panel face `#16121f` with text `#f2eee6`, title stripes purple on `#4b1d7a`, selection `#4b1d7a`. Every pair is listed in `TEXT_PAIR_TOKENS` for its theme, and the focus ring contrast against the adjacent surface is checked at 3:1 or higher. The theme id is stored in `settingsStore.theme`. `scripts/gen-theme-css.ts` writes both token sets into `theme.generated.css` under `:root[data-theme="classic"]` and `:root[data-theme="halloween"]`. The Excalidraw whiteboard uses its light theme with Classic tokens and the dark theme with Halloween tokens.

**Font plan.** Two font families are declared with `@font-face` in `apps/web/src/styles/fonts.css`: `RvrChicago` (Chicago role: menus, titles, buttons) is Pixel Operator (`PixelOperator.ttf`, CC0) at a 16 px CSS size, and `RvrGeneva` (Geneva role: transcript, status strips, Participant List, slider labels) is Pixel Operator 8 (`PixelOperator8.ttf`, with `PixelOperator8-Bold.ttf` for weight 700, CC0) at an 8 px CSS size. The sizes are exposed as `--rvr-chicago-size: 16px` and `--rvr-geneva-size: 8px`. They are chosen so that the cap height and x-height measured in Chromium at 1x equal the reference (Chicago: cap 9 px, x 7 px; Geneva 9: cap 7 px, x 5 px, measured against `umich-chatwin.gif`), and the text renders in pure black and white pixels. Pixel Operator glyphs are narrower than Chicago ("Chat Window" is about 73 px against about 88 px in the reference), so window, title, and button widths come from the reference measurements and the text is centred inside them; windows are never shrunk to fit the text. ChicagoFLF (public domain) was evaluated and rejected: it is an outline font and never renders crisply in Chromium (71 to 110 grey levels at 11 to 16 px). The files are TTF because no offline WOFF2 converter is available. The font family token in `packages/core/src/theme.ts` names the `RvrChicago` and `RvrGeneva` roles (the earlier `'RvrPixel'` value is replaced), and `theme.generated.css` is regenerated from it. All font files live in `apps/web/src/assets/fonts/` and are recorded in its `README.md` with source URL and licence. Rules: integer pixel sizes only, `font-smooth: never`, `-webkit-font-smoothing: none`, `text-rendering: optimizeSpeed`, `font-display: block`, and `document.fonts.ready` awaited by the e2e fixture. Kenney Pixel (`kenpixel.ttf`) is removed because Chromium rejects it (cmap error). No font file is invented or downloaded without the user's approval: if the implementer cannot find suitable open-licensed files that are already available offline, the font task stops and asks the user. A unit test loads each declared family through `FontFace` in Playwright and asserts `status === 'loaded'`, and a licence test asserts that each file in the fonts directory has an entry in the README.

**Visual verification approach.** The references are never compared pixel by pixel because their content differs. Playwright (Chromium with fake media) runs in Demo Mode (`?demo=1`), so the data, the test pattern, and the simulated restored view are the same on every run (30.9). The fixture awaits `document.fonts.ready`, disables CSS animations, and installs the Playwright clock (`page.clock`) so the demo clock and the test pattern frame are fixed. Baseline screenshots of our own UI live in `apps/web/e2e/__screenshots__/`, are taken at a 1280 by 800 viewport and a 640 by 400 viewport (the default layout is unchanged from 639 by 387), in both themes. Geometry assertions use `getBoundingClientRect` against the default layout table and the measured chrome sizes (menu bar 19 px, title bar 18 px, video image 160 by 120, scrollbar 15 px, buttons 13 px high) with a tolerance of 1 px. Playwright also checks that the Desktop covers the viewport with no transform. No test compares pixels to files in `docs/ui-reference/`. Pure-function properties cover layout, fit-into-view, view-mode mapping, status text, titles, VU segments, demo data, and contrast.

**Component structure additions.**

```text
apps/web/src/
  desktop/Desktop.tsx, desktopStore.ts            (checkerboard fill, Desktop_Area, area size; replaces VirtualDesktop.tsx and scale.ts)
  windows/MacWindow.tsx, defaultLayout.ts         (RndWindow without a scale prop, WindowHost, layoutStore extended)
  menus/MenuBar.tsx, menuModel.ts, menuActions.ts
  dialogs/ReflectorDialog.tsx, ConnectDialog.tsx
  panels/ParticipantListPanel.tsx                 (other panels restyled in place)
  ui/MacScrollbar.tsx, PixelSprite.tsx, sprites.ts, DefaultButtonRing.tsx
  demo/                                           (see "Demo Mode")
  stores/reflectorStore.ts, dialogStore.ts, demoStore.ts   (settingsStore gains theme, outputGainDb, micGainDb, pttMode)
packages/core/src/desktop.ts                      (pure functions above)
```

### Demo Mode (Requirement 30)

Demo Mode shows the whole interface with clearly fictional data and no network, for presentations and for the Playwright screenshot tests. It is off by default (30.1). Outside Demo Mode the app shows real data only (29.39), so demo content lives only in `apps/web/src/demo/` and is reachable only through `demoStore`.

```text
apps/web/src/demo/
  seed.ts                 mulberry32 seeded PRNG and the fixed DEMO_SEED
  demoData.ts             participants, stats, chat lines, phone book entries (pure, deterministic)
  testPattern.ts          animated test-pattern canvas and captureStream() MediaStream
  demoRestoration.ts      DemoRestorationClient and DemoClock for the restoration controller
  demoPhoneBook.ts        in-memory PhoneBookSource
  runtime.ts              createRuntime(demo): { signaling, restorationClient, phoneBook, media }
stores/demoStore.ts       enabled flag, toggle(), initial value from the URL
```

**Enabling.** `demoStore` reads `new URLSearchParams(location.search).get('demo') === '1'` once at startup (30.2). File > Demo Mode (`demo.toggle`) flips it at runtime (30.3). The flag is not persisted, so a reload without `?demo=1` starts with Demo Mode off. While it is on, `MenuBar` shows the "Demo" label (30.4). Switching it on hangs up any real Session, closes the real signaling and restoration clients, and swaps the runtime. Switching it off disposes the demo runtime, clears every demo value from the stores, and restores the real runtime, so no demo data stays in any window (30.8).

**Runtime factory.** `createRuntime(demo)` is the only place that constructs the network-facing objects. For `demo = false` it builds the real `SignalingClient`, `RestorationClient`, IndexedDB phone book source, and camera media. For `demo = true` it builds the demo equivalents and never calls the real constructors. The real modules are imported lazily by the non-demo branch, so a page started with `?demo=1` also never loads or runs the code that opens a socket. This is the hard guarantee for 30.7: the signaling client and the restoration client are not constructed, no ICE configuration is fetched, and no `RTCPeerConnection` is created, so no signaling connection and no restoration request can occur. Application assets (same-origin static chunks and fonts) load as in any page and are not demo features.

**Demo data (`demoData.ts`).** A pure function `buildDemoData(seed)` returns the same value for the same seed (the default is `DEMO_SEED`). All names carry an unmistakable fictional marker, for example "Demo Caller 1" and "Demo Caller 2" with peer ids `demo-1` and `demo-2`, never an IP address and never a real person's name.

- *Participants.* The local and one remote fictional participant, with one speaking at a time from the seeded sequence, feeding the Participant List and the window titles through the normal `participantRows` and `windowTitle` functions.
- *Stats.* A seeded sequence of `StripStats` values (frame rate, bitrate, caps, state) that drives `statusStrips` in both video windows, so the strips use the same formatting code as real data.
- *Chat.* A short list of fictional `ChatMessage` values with public and private visibility, to exercise the Filter menu.
- *Phone book.* A few fictional contacts that satisfy `validateContact`.

**Test pattern.** `testPattern.ts` draws colour bars and a moving marker at 160 by 120 on a canvas (`imageSmoothingEnabled = false`) and returns `canvas.captureStream(fps)` as a `MediaStream`. The frame index is a pure function of the `DemoClock` time, so the picture at a given time is identical on every run. The same stream feeds both video windows through the normal canvas video path, so the status strips, nearest-neighbour scaling, and window resizing behave as in a real call.

**Simulated restored view.** `DemoRestorationClient` implements the existing `RestorationClient` interface and returns scripted results, and `DemoClock` implements the existing `Clock` interface and is advanced by a timer tick (or by the Playwright clock in tests). The real restoration controller (`step`, `mayRequest`, `classify`, `onProbeResult`) runs unchanged on top of them. The script is a seeded cycle of in-budget results with lags between about 1 s and 2.6 s, then a run of late results that moves the controller to Degraded and Unavailable (the restored window shows `fallback` and the Authentic_Signal), then a successful probe that returns it to Active. The restored image is the test pattern passed through a fixed fake filter (for example a tint), clearly not a provider output. The restored window's strip 2 therefore shows real `Lag n.ns` and `fallback` text produced by the controller state (29.18). The View_Mode switches and the 200 ms behavior run through the normal `windowsForViewMode` path.

**Demo phone book.** The phone book panel depends on a `PhoneBookSource` interface (`list`, `add`, `update`, `remove`). `createRuntime(false)` supplies the IndexedDB source, and `createRuntime(true)` supplies `demoPhoneBook.ts`, which keeps its entries in an in-memory array seeded from `buildDemoData`. The demo source does not import `idb` and never calls `indexedDB.open`, so nothing a presenter adds or removes in Demo Mode reaches the caller's database (30.6). The memory array is discarded when Demo Mode is switched off. The Phone Book's disabled-control rules (Directory Services, Send Video, Receive Video, Conference ID, Password, Help) are the same in both modes.

**Calls in Demo Mode.** Connect and the Phone Book Call action start a simulated call: the Session state machine is driven by `createRuntime(true)` fakes (the same fake `PeerConnection` and signaling doubles the unit tests use), reaches Active without any socket, and the remote window shows the test pattern. A refusal dialog can be shown from the demo data as well, which keeps screenshot coverage of the Reflector Message.

**Verification.** A unit test with spies on `fetch`, `XMLHttpRequest`, `WebSocket`, `navigator.sendBeacon`, `EventSource`, and `RTCPeerConnection` runs the whole demo (enable, open every window, Connect, view modes, chat, phone book edits, disable) and asserts zero calls, and that `SignalingClient` and `RestorationClient` constructors are never called. A second unit test with `fake-indexeddb` spies on `indexedDB.open` and asserts that demo phone book edits cause no open and leave a pre-seeded real database unchanged. A Playwright test in Demo Mode records every request through `page.on('request')` and asserts that none goes to a signaling, ICE, or restoration route or to another origin. The screenshot specs use the same `buildDemoData` output (30.9).

#### Demo clips (Requirement 30.10 to 30.21)

Demo Mode can play the curated dataset clips instead of the test pattern. The clips are produced offline, never committed, and read only from the same origin. The test pattern stays as the fallback and as the source for the screenshot baselines (30.21).

```text
scripts/demo-prepare.mjs            the Demo_Prepare_Script (Node, child_process ffmpeg, no network)
apps/web/public/demo/               git-ignored output: <id>.webm and clips.json
apps/web/src/demo/
  clips.ts                          parseClipsIndex, isAllowedLicense, selectClips (pure)
  clipSource.ts                     ClipSource: hidden video element, canvas, MediaStream, audio element
  clipMenu.ts                       menu model for File > Demo Clip and the Demo Clip Info window
packages/core/src/demo-restore-filter.ts   restoreFilter(frame): pure upscale, smooth, sharpen
```

**Prepare script.** `pnpm demo:prepare` (root `package.json` script `demo:prepare`) runs `scripts/demo-prepare.mjs`. It reads `apps/server/build/curated/manifest.json` (field `samples`, each with `id`, `source_url`, `license`, `attribution_text`) and, for each sample whose `license` is `public-domain` or `CC0-1.0` and whose `downloads/<id>/segment.mkv` exists, runs the local `ffmpeg` with `-t 20`, a scale-and-pad filter to 320x240 (aspect ratio kept, black letterbox), `-c:v libvpx-vp9`, and `-c:a libopus`, writing `apps/web/public/demo/<id>.webm`. A fixed title table maps the four known ids to titles (the manifest has no title field); an unknown allowed id uses its id as the title. The script skips a clip whose output is newer than its input and whose index entry is unchanged, so a second run is a no-op with identical output (30.11). It writes `clips.json` sorted by id. Before any work it checks that `ffmpeg` runs (`ffmpeg -version`), that the manifest exists, and that every allowed clip file exists. On a missing item it prints one line naming the item and the command to fix it, and exits with status 1 (30.12). It opens no socket and imports no HTTP module (30.13). `apps/web/public/demo/` is listed in `.gitignore`. A short section in `docs/e2e-web.md` documents the command, the prerequisites, and the fact that CI does not run it.

**Clips_Index shape.**

```ts
interface DemoClipEntry {
  id: string; title: string; file: string;          // file is relative to /demo/, for example "nasa-apollo13-splashdown.webm"
  license: 'public-domain' | 'CC0-1.0';
  attribution_text: string; source_url: string; duration: number; // seconds
}
interface DemoClipsIndex { clips: DemoClipEntry[] }
```

`parseClipsIndex(json)` validates the shape and drops every entry whose license is not allowed (`isAllowedLicense`), so a hand-edited index cannot enable a disallowed clip. It returns an empty list for malformed input.

**Selection.** `selectClips(index, remoteId?)` returns `{ remote, local }`. The remote default is `nasa-apollo13-splashdown` when it is in the index, else the first entry. The local clip is `nasa-apollo11-prelaunch` when it differs from the remote clip, else the next entry after the remote clip in index order, wrapping around. With a single clip, local and remote share it. With no clips the result is `null` and the test pattern is used (30.14, 30.15, 30.19).

**ClipSource.** `createClipSource(entry, clock)` creates a hidden `HTMLVideoElement` (`muted`, `loop`, `playsInline`, `src = /demo/<file>`), starts `play()` once it is ready, and draws each frame to a 320x240 canvas with `imageSmoothingEnabled = false` (the same drawing path as `testPattern.ts`). It exposes `canvas.captureStream(fps)` as the `MediaStream` and a `pullFrame()` that returns the current `Frame`. A load or decode error rejects `ready` and the demo runtime then switches that window to the test pattern. The local window shows the local clip stream as the sent signal. The clip stream replaces the test-pattern stream inside `createRuntime(true).media`, so the status strips, scaling, and resizing code are unchanged.

**Authentic path reuse.** The remote clip frame goes through the same transform a real receive uses: scaling to the Compression_Profile size, `encodeFrame(frame, colorMode)` from `packages/core/src/frame.ts`, and the frame rate cap of the transmission settings (the existing frame limiter), before it reaches the remote canvas. A grayscale 4-bit setting therefore shows 16 gray levels, and changing the Transmission Control panel changes the picture. The status strips keep using the seeded demo stats.

**Local restoration filter.** `restoreFilter(frame: Frame): Frame` is a pure function in `packages/core/src/demo-restore-filter.ts`. It upscales the degraded frame to twice the width and height with bilinear smoothing, then applies a 3x3 unsharp (sharpen) convolution with edge clamping, and clamps channels to 0..255. The output has exactly `2 * width` by `2 * height` pixels and depends only on the input, so the same input gives the same output. The demo runtime samples the degraded authentic frame at the restoration cadence, calls `restoreFilter`, and returns the result from `DemoRestorationClient` after the scripted lag. The restoration controller (`step`, `mayRequest`, `classify`) and `DemoClock` run unchanged, so the restored window shows `Lag n.ns`, late frames, Degraded or Unavailable with `fallback` to the authentic frame, and recovery (30.17). No network is involved and the restored image is clearly a local filter, not a provider output.

**Audio path.** The remote clip's audio track feeds the LPC-10 encoder and decoder in `packages/core` through the existing audio pipeline (a `MediaElementAudioSourceNode` in the AudioWorklet graph), and the decoded result is the authentic voice. The restored side plays the original clip audio. Demo Mode starts with the speaker mute on, so the browser autoplay policy and the tests are not affected (30.18). The hidden video element stays muted for picture playback and the audio is taken from a separate muted-by-default path that the Audio panel speaker button unmutes.

**Fallback.** `createRuntime(true)` fetches `/demo/clips.json` once (same origin). A network error, a 404, a parse failure, an empty list after license filtering, or a clip `error` event selects the test pattern for that window, keeps the Demo Clip items disabled, and sets their accessible description to "Run pnpm demo:prepare" (30.19). Playwright baselines run without the clips and therefore always take this path, which keeps them deterministic (30.21).

**Menu and attribution.** `File` gains a `Demo Clip` submenu, shown only while Demo Mode is on, with one radio item per clip titled by `title` and a final item "Demo Clip Info...". Choosing an item sets the remote clip through `selectClips` and restarts the `ClipSource` objects. "Demo Clip Info..." opens a secondary Mac_Window that lists, for the local and remote clip, the title, `attribution_text`, `license`, and `source_url` as text (30.16). The menu follows the existing arrow-key and Escape rules. The menu items carry the clip title as their accessible name and the attribution as their accessible description.

**Network rule.** The only requests added are same-origin GETs for `/demo/clips.json` and `/demo/<file>.webm`. The Property 60 request filter treats these as allowed static assets and still fails on any signaling, `/restore/*`, or `/ice` request (30.20).

**Verification.** Unit tests cover `parseClipsIndex`, `selectClips`, `restoreFilter`, and the prepare script's argument checks with a fake ffmpeg. A Playwright spec (`apps/web/e2e/demo-clips.spec.ts`) calls `test.skip` unless `apps/web/public/demo/clips.json` exists. It starts with `?demo=1`, selects a clip from File > Demo Clip, reads the remote canvas and asserts non-uniform pixel data, asserts the restored window shows a `Lag` value, records `page.on('request')` and asserts no signaling, restore, or ICE request, and asserts the attribution text is visible in the Demo Clip Info window.

### Changes to already-merged code

This document changes no code. The tasks that follow from it change the merged UI as listed here.

- `packages/core/src/desktop.ts` keeps the pure helpers that still apply: `cascade` (gains an `area` argument), `toggleZoom`, `visibleHeight`, `windowTitle` (gains the peer id fallback and the IP filter), `participantRows`, `filterChat`, `statusStrips`, `clampDb`, `dbToGain`, `transmitting`, `reflectorMessage`, `windowsForViewMode`, and layout save and load (now version 3 through `saveMacLayout` and `loadMacLayout`). It drops `chooseScale`, `desktopOrigin`, `toDesktop`, `toClient`, and the 640 by 480 `DESKTOP` constant, and gains `desktopArea`, `fitIntoView`, `fitLayout`, `looksLikeIp`, `levelToSegments`, `parsePeerId`, `MIN_VIEWPORT`, and `VU_SEGMENTS`. `defaultMacLayout()` returns the non-overlapping Cortland-order layout in the table above in place of the cortland-offset positions.
- `apps/web/src/desktop/scale.ts` and the scale context are removed. `VirtualDesktop.tsx` becomes the full-viewport `Desktop.tsx`.
- `RndWindow` drops the `scale` prop, uses `bounds="parent"` inside the Desktop_Area, and converts between Desktop coordinates and the 20 px offset.
- `layoutStore` bumps to version 3 (`rvr.layout.v3`), drops older layouts, and applies `fitLayout` on load and on viewport changes.
- `menuModel.ts` gains `file.connect` and `demo.toggle` and the "Demo" label state, and `App.tsx` dispatches menu actions through `menuActions.ts`.
- The existing Playwright baselines taken at 1x and 2x on the scaled desktop are replaced by the Demo Mode baselines above.

### Evaluation_Harness (Requirements 24, 25)

The harness is the `rvr_eval` package in the `apps/server` uv project. It is installed with the `eval` extra (`uv sync --extra eval`) and run as `uv run python -m rvr_eval ...`. It imports `SlidingWindowRateLimiter`, `Clock`, `ManualClock`, and the provider runnables from `rvr_server`, so the harness and the proxy share one limiter and one Restoration_Adapter contract. Dataset metadata is validated with pydantic models.

```python
class SampleMeta(BaseModel):                       # every field required
    model_config = ConfigDict(extra="forbid", frozen=True)
    id: Annotated[str, StringConstraints(min_length=1)]
    source: Literal["nasa-images", "internet-archive"]
    source_url: AnyHttpUrl
    license: Annotated[str, StringConstraints(min_length=1)]
    attribution_text: Annotated[str, StringConstraints(min_length=1)]
    capture_year: int
    media_type: Literal["Video", "Audio", "AudioVideo"]
    duration_sec: float                            # greater than 0

class DatasetManifest(BaseModel):
    samples: list[SampleMeta]
    tuning: list[str]
    held_out: list[str]

class SampleReport(BaseModel):  id: str; psnr: float; ssim: float; latency_ms: float
class Report(BaseModel):
    provider_id: str; video_model_id: str
    per_sample: list[SampleReport]
    mean_psnr: float; mean_ssim: float
    p95_latency_ms: float; over_budget_count: int

@dataclass(frozen=True)
class EvalOptions:
    mode: ColorMode; profile: CompressionProfile; budget_ms: float
    adapter: Runnable[RestorationRequest, RestorationResult]; rate_limit_per_min: int; clock: Clock

def validate_sample(raw: Mapping[str, object], allowed_licenses: frozenset[str]) -> SampleMeta | SampleRejection: ...
def check_split(manifest: DatasetManifest) -> bool: ...
async def run_evaluation(samples: Sequence[LoadedSample], opts: EvalOptions) -> Report: ...
def compare_reports(a: Report, b: Report) -> ComparisonReport: ...
def write_report(report: Report | ComparisonReport, path: Path) -> None: ...   # deterministic JSON

Luma = np.ndarray                                  # 2-D uint8, 8-bit grayscale
def to_luma(rgb: np.ndarray) -> Luma: ...          # round(0.299 R + 0.587 G + 0.114 B), computed with numpy
def psnr(a: Luma, b: Luma) -> float: ...           # float("inf") when identical
def cap_psnr(db: float) -> float: ...              # min(db, 100.0), used in reports
def ssim(a: Luma, b: Luma) -> float: ...           # scikit-image, Wang et al. 2004 parameters
def percentile95(xs: Sequence[float]) -> float: ...   # nearest rank
def quantize_gray16(rgb: np.ndarray) -> np.ndarray: ...
def encode_frame(rgb: np.ndarray, mode: ColorMode, profile: CompressionProfile) -> np.ndarray: ...   # degrade
```

```text
FUNCTION validate_sample(raw, allowed) -> SampleMeta | Rejection:
  TRY SampleMeta.model_validate(raw)                    // missing or blank field -> MISSING_FIELD(field name)
  IF meta.license NOT IN allowed THEN RETURN Rejected(LICENSE)
  RETURN meta

FUNCTION check_split(manifest) -> Boolean:
  RETURN (set(manifest.tuning) INTERSECT set(manifest.held_out)) IS EMPTY

FUNCTION run_evaluation(samples, opts) -> Report:
  limiter = SlidingWindowRateLimiter(opts.rate_limit_per_min, opts.clock)
  FOR EACH s IN samples (fixed order):
    degraded = encode_frame(s.rgb, opts.mode, opts.profile)
    LOOP:
      d = limiter.try_acquire("eval")                                      // honors Rate_Limit (25.8)
      IF d is Allowed THEN BREAK
      AWAIT opts.clock.sleep_ms(d.retry_after_sec * 1000)
    t0 = opts.clock.now_ms()
    res = AWAIT opts.adapter.ainvoke(RestorationRequest(kind=FRAME, payload=encode_png(degraded), content_type="image/png", deadline_ms=inf))   // no retry or fallback wrapper, one attempt per sample
    restored_png = res.payload; lat = opts.clock.now_ms() - t0
    out_rgb = resize_to(decode_png(restored_png), s.rgb.shape)             // 25.9, Pillow LANCZOS
    out, ref = to_luma(out_rgb), to_luma(s.rgb)
    record(s.id, cap_psnr(psnr(ref, out)), ssim(ref, out), lat)
  RETURN Report(provider, model, per_sample, r6(mean_psnr), r6(mean_ssim),
                p95_latency_ms = percentile95(latencies), over_budget_count = count(lat > opts.budget_ms))
```

`write_report` serializes with `json.dumps(..., sort_keys=True, indent=2, allow_nan=False)` after rounding every float to 6 decimals, so the JSON is byte-identical for identical inputs, and no `Infinity` reaches the file (25.10).

#### PSNR and SSIM with scikit-image (Requirement 25.2, 25.9, 25.10)

Both metrics run on 8-bit luma only. The harness does not carry its own implementation.

```python
from skimage.metrics import peak_signal_noise_ratio, structural_similarity

def ssim(a: Luma, b: Luma) -> float:
    _require_same_shape_and_min_size(a, b, 11)          # ValueError for mismatched shape or an image smaller than 11x11
    return float(structural_similarity(
        a, b,
        data_range=255,
        win_size=11,                                    # crop width matches the 11x11 window
        gaussian_weights=True, sigma=1.5,               # gaussian window, truncate 3.5 gives a radius of 5
        use_sample_covariance=False,                    # population covariance, as in Wang et al.
        K1=0.01, K2=0.03,
    ))

def psnr(a: Luma, b: Luma) -> float:
    _require_same_shape(a, b)
    return float(peak_signal_noise_ratio(a, b, data_range=255))     # inf when mse == 0
```

- **Known vectors** (unit tests): identical images give SSIM 1 and PSNR infinity (`cap_psnr` gives 100). Two constant images `c1` and `c2` give `SSIM = (2*c1*c2 + C1) / (c1^2 + c2^2 + C1)` with `C1 = 6.5025`, because both variance and covariance terms are zero. A constant offset `d` on an unclamped image gives PSNR `10*log10(255^2 / d^2)`. Mismatched dimensions or images smaller than 11x11 raise `ValueError`. One fixed 16x16 gradient vector has a precomputed SSIM, to catch a change in the scikit-image defaults.
- **Image IO.** Pillow decodes PNG and JPEG (`Image.open`, `.convert("RGB")`) into numpy arrays and resizes the restored image to the reference size with `Image.LANCZOS`. Conversion to luma uses our own `to_luma`, not Pillow's `convert("L")`, so metrics do not change with a Pillow upgrade. `Image.MAX_IMAGE_PIXELS` stays at its default, so decompression-bomb images raise an error.
- **Degrade parity.** `quantize_gray16` and `encode_frame` repeat the browser's `quantizeGray16` and `encodeFrame` rules (16 levels with `level * 17`, 160x120 or 320x240). The browser and the harness share the vector file `packages/contracts/vectors/quantize.json` (gray input to expected output for all 256 gray levels and sample colors), which both test suites read. Resizing uses different resamplers on the two sides, so only dimensions and quantization are compared.
- **Frame extraction.** `rvr_eval/curate.py` extracts video frames with the system `ffmpeg` binary through `subprocess.run([...], shell=False, check=True, timeout=...)` with an argument list, so file names cannot inject commands. It checks `shutil.which("ffmpeg")` and `ffmpeg -version` first and exits with a clear message if the binary is missing. `ffmpeg` is a documented prerequisite in the package README.

Determinism: the harness uses a fixed sample order, no randomness in metrics, and, in replay mode, a `ReplayRunnable` that advances a `ManualClock` by the recorded `latency_ms`. In replay mode the Rate_Limit wait advances the `ManualClock` instead of sleeping. Latency statistics derive from recorded values, so replayed reports are fully identical. In live mode, latency values vary and are excluded from the determinism guarantee.

#### Fallback simulation (Requirement 25.5)

The restoration controller lives in the browser, so the Python harness cannot run it. The harness instead runs each scenario against the real proxy and publishes what the browser would see:

```text
FUNCTION simulate(scenario) -> ScenarioResult:             // rvr_eval/fallback.py
  app = create_app(settings with latency_budget_ms = scenario.budget_ms, adapter = FaultyRunnable(scenario.steps), clock = ManualClock)
  FOR EACH step IN scenario.steps:                         // each step: delay_ms or failure kind, or normal
    send POST /restore/frame through the in-house ASGI driver
    record (httpStatus, errorCode, retryAfterSec, elapsedMs)
  WRITE scenario file: scenario id, budget_ms, the recorded responses, and the expected Requirement 16 result
  // expected result is written per scenario, for example: "three consecutive late responses -> state Unavailable, restored pane shows the authentic frame"
```

The scenario file is committed at `packages/contracts/vectors/fallback-scenarios.json`. A Vitest test in `apps/web` (task 14.14) feeds each recorded response through `classify`, `step`, `mayRequest`, and the presenter, and asserts the expected Requirement 16 result. This keeps one implementation of the controller and still verifies it against responses from the real proxy.
## Data Models

| Model | Side | Fields | Notes |
|---|---|---|---|
| Session | TypeScript | id, state, slots, slotCapacity | `slotCapacity = 1` in v1 |
| ParticipantSlot | TypeScript | participantId, displayName | One per remote participant |
| SignalMessage | Python (pydantic), TS types generated | type, sessionId, fromParticipant, toParticipant, payload, displayName | Addressed by session and participant id. camelCase on the wire. Exported as JSON Schema |
| SignalError | Python, TS types generated | type `ERROR`, errorCode, message, sessionId | Reply to the sender when routing fails |
| Frame | TypeScript | seq, width, height, pixels, receivedAt | `seq` links authentic and restored frames. `receivedAt` is receiver-local |
| AudioClip | TypeScript | startSeq, sampleRate, samples, receivedAt | 2 s default, 8 kHz |
| Settings | Python | provider, fallbacks, models, model parameters, endpoints, hf_payload_mode, provider_max_attempts, provider_max_concurrency, latency_budget_ms, sampling_rate_fps, rate_limit_per_min, max_payload_bytes, audio_clip_seconds, secrets |
| RestorationRequest | Python (pydantic, frozen) | kind (`frame` or `audio`), payload (bytes, excluded from repr), content_type, deadline_ms | Input of the Restoration_Adapter Runnable. `deadline_ms` is on the injected Clock |
| RestorationResult | Python (pydantic, frozen) | kind, payload (bytes, excluded from repr), content_type, provider_id, model_id | Output of the Restoration_Adapter Runnable |
| ProviderSpec | Python | provider_id, factory, required | Entry of `MODEL_REGISTRY`. Selected by configuration, never by a request |
| TracingIssue (ConfigIssue) | Python | field (variable name), reason | Names only, never values | Validated at startup. Secrets are `SecretStr` |
| PublicRestorationConfig | Python, TS types generated | latencyBudgetMs, samplingRateFps, rateLimitPerMin, audioClipSeconds, available | Served to the browser |
| ProxyErrorBody | Python, TS types generated | code, message, retryAfterSec | Error body of every `/restore/*` failure |
| IceServersResponse | Python, TS types generated | iceServers (urls, username, credential) | Time-limited TURN credentials |
| Ctl | TypeScript | state, consecutiveLate, rateLimitedUntil | Restoration controller state |
| Rate limiter state | Python | session id to deque of timestamps, totals (accepted, rejected) | Sliding 60 s window |
| CostRecord | Python | session_id, accepted, rejected, started_at, ended_at | Logged when the session ends |
| RecordedResponse | Python | key, body_b64, latency_ms, error | Replay store entry. Key is a hash of model id, kind, and request bytes |
| ChatMessage | TypeScript | id, sender, text, timestamp, visibility, status | Max 1000 characters |
| Contact | TypeScript | name, address | IndexedDB store `contacts`, keyPath `address` |
| WbElement / WbMessage | TypeScript | id, version, versionNonce, isDeleted, index, updated, plus Excalidraw fields | `WB_ELEMENTS` batches merged with `reconcileElements` |
| WindowLayout | TypeScript | window id to x, y, width, height | localStorage |
| SampleMeta, DatasetManifest | Python (pydantic) | id, source, source_url, license, attribution_text, capture_year, media_type, duration_sec | All required |
| Report | Python | provider_id, video_model_id, per_sample, means, p95_latency_ms, over_budget_count | Written by the harness. PSNR is capped at 100 dB. Floats rounded to 6 decimals |
| DependencyRecord | Python | ecosystem, name, version, latest_release_date, deprecated, status | Written to `deps-audit.json` by the Dependency_Audit |

## Error Handling

| Condition | Behavior |
|---|---|
| Signaling message to unknown participant | Server replies `SignalError` with `ERR_UNKNOWN_PARTICIPANT` (4404) and forwards nothing |
| Signaling message whose `fromParticipant` differs from the connection | Server replies `ERR_SPOOFED_SENDER` (4403) and forwards nothing |
| Signaling frame that is not a valid `SignalMessage` | Connection closed with code 1007. Nothing is routed |
| WebSocket origin not in `ALLOWED_ORIGINS`, or no `Origin` header | Handshake closed before accept (HTTP 403, close code 1008) |
| Signaling WebSocket closes unexpectedly | Client reconnects with backoff and shows a reconnecting indicator |
| No Peer_Connection within 30 s | Session `Failed`, connection-failed message, TURN hint when only STUN is configured, teardown |
| Peer_Connection lost | Caller notified, session ended within 10 s, devices released |
| Caller ID unanswered for 30 s | Decline sent, missed call recorded |
| Camera denied or missing | Error in Local_Window, session continues audio only |
| Message over 1000 characters | Rejected with limit shown, nothing sent |
| Message send failure | Message marked Undelivered |
| Picture value outside 0..100 | Rejected, previous value kept |
| Frame rate or bitrate out of range | Rejected, previous value kept |
| Available bandwidth below configured bitrate | Bandwidth warning |
| LPC-10 frame lost or corrupt | Previous decoded parameters repeated |
| Invalid Latency_Budget, Sampling_Rate, Rate_Limit, attempts, concurrency, provider, or fallback list at startup | Process logs each offending field and non-secret value, then exits with status 1 |
| `LANGSMITH_*` or `LANGCHAIN_*` variable enables tracing or sets a tracing key or endpoint | Process logs the variable names only, then exits with status 1. The tracing flags are otherwise forced to `false` |
| Primary provider API key missing | Startup log names the missing variable. Proxy responds `RESTORATION_UNAVAILABLE`. Signaling keeps working |
| Request malformed or over `max_payload_bytes` | Proxy returns 400 or 413 and does not call the provider. The validation error body never echoes the input |
| Request names an unknown session | Proxy returns 404 `UNKNOWN_SESSION` and does not call the provider |
| Rate_Limit reached for a session | Proxy returns 429 `RATE_LIMITED` with `retryAfterSec` and a `Retry-After` header, no provider call. Browser shows authentic signal and a rate-limited indicator, then resumes after the retry time |
| Fallback provider key or endpoint missing | Startup log names the missing variable and the provider is omitted from the chain |
| Provider attempt fails with a transient error (network error, attempt timeout, HTTP 429, 500, 502, 504) | The attempt is retried on the same provider up to `PROVIDER_MAX_ATTEMPTS`, and only while the deadline has not passed |
| Provider attempt fails with a non-transient error, or its attempts are exhausted, and a fallback exists | The same request goes to the next provider in the configured order, only while the deadline has not passed |
| Deadline passes before an attempt starts, or while a call waits for a concurrency slot | No further attempt starts and the proxy returns 504 `PROVIDER_TIMEOUT` |
| Provider error or timeout | Proxy returns 502 or 504 with a redacted message. Browser shows authentic in the restored pane |
| LangChain exception that is not a `RestorationError` | Proxy returns 500 `INTERNAL_ERROR` with a fixed message. The redacted details go to the log |
| Provider output URL outside the allowlist | `ReplicateRunnable` raises `ProviderError`, the chain tries the next provider if one is configured, otherwise the proxy returns 502, and nothing is fetched |
| Unexpected exception in a route | Proxy returns 500 `INTERNAL_ERROR` with a fixed message. Details go to the redacted log |
| Sampled frame misses Latency_Budget | Authentic frame shown in the restored pane, lag 0.0 s with fallback label, late result dropped, state Degraded |
| 3 consecutive late sampled frames | State Unavailable, requests suspended, probe every 30 s, authentic in the restored pane |
| Proxy error or unreachable | State Unavailable, restoration-unavailable indicator, authentic in the restored pane |
| Late Audio_Clip | Clip discarded, authentic audio continues |
| Restored frame returns out of order | Frame dropped, presentation order preserved |
| Provider key appears in an outbound message | `redact()` replaces it before the response or log line is written |
| Whiteboard message fails schema validation | Message ignored, nothing applied |
| Signaling message from the server fails zod validation in the browser | Message ignored and counted for diagnostics |
| Whiteboard message arrives before the Excalidraw chunk loads | Batch held in memory and applied after `attachScene` |
| Whiteboard data channel not open | Changes stay in the scene. The full element set is sent when the channel opens |
| Direct dependency deprecated, yanked, inactive, older than 18 months, or on the Rejected_Package_List | Dependency_Audit exits non-zero and names the package and reason |
| High or critical finding from `pnpm audit` or `pip-audit` | Dependency_Audit exits non-zero and names the package |
| Registry returns no release date for a package | Dependency_Audit fails that package |
| Committed Contract_Artifacts differ from regenerated ones | CI job fails and names the stale file |
| `ffmpeg` binary missing during dataset curation | Script exits non-zero with an install message |
| Image smaller than 11x11 or mismatched sizes passed to SSIM | `ValueError`, run reports the sample as failed |
| Phone book empty field or duplicate address | Entry rejected with validation or duplicate message |
| Sample missing metadata or disallowed license | Sample rejected by the harness |
| Replay store missing a recorded response | Harness fails the run with the missing key. It never calls the network |

Error mapping at the proxy boundary (the first matching row wins):

| Raised in the chain | Proxy response |
|---|---|
| `BudgetExhausted`, `TimeoutError` (including `anyio.fail_after`), `aiohttp.ServerTimeoutError` translated by the runnable | 504 `PROVIDER_TIMEOUT` |
| `ProviderError` and `TransientProviderError` (including translated `aiohttp.ClientError`, HTTP error statuses, and a failed prediction) | 502 `PROVIDER_ERROR` |
| `MissingRecordingError` (replay only, never in the proxy) | Not mapped. Raised to the harness |
| Any other exception, including `langchain_core.exceptions.LangChainException` subclasses | 500 `INTERNAL_ERROR`, fixed message |

Every message passes through `redact()` before it is returned or logged. LangChain exception text is never returned to the browser. No exception text from aiohttp is chained (`raise ... from None`), and `RestorationRequest` and `RestorationResult` do not print their payloads.

Authentic video and audio are never paused or delayed by any restoration error.

## Testing Strategy

The test suite has two halves with one owner per property. Each property in the Correctness Properties section names its test location.

- **Browser side (TypeScript).** Vitest 5 and fast-check run the browser properties: session management and call state, LPC-10, the video pipeline, chat, phone book, whiteboard sync wrapper, layout and theme, ICE list construction, and the restoration controller, sampler, presenter, lag, and view composition. Each runs at least 100 iterations (`fc.assert(..., { numRuns: 100 })`) and carries the tag `Feature: retro-videophone-resurrection, Property N: <title>`. Time is driven by the TypeScript `FakeClock`, so no test sleeps. `@testing-library/react`, `jsdom`, and `fake-indexeddb` cover panels, dialogs, forms, stores, and keyboard window movement. Excalidraw itself is not rendered in jsdom. The sync wrapper is tested with injected fakes and with the real `reconcileElements`. `msw` fakes the proxy HTTP for `RestorationClient` tests.
- **Server and evaluation side (Python).** pytest, pytest-asyncio, and Hypothesis run the server and harness properties: signaling routing, origin allowlist, TURN credentials, configuration validation, key secrecy, request validation, provider routing, provider failover ordering, retry bounds, tracing disabled, rate limiting, accounting, signaling model round trip, dataset validation, metrics, replay determinism, evaluation rate limit, and the dependency audit rules. Each property is a test decorated with `@settings(max_examples=100, deadline=None)` (a shared profile in `conftest.py` sets the same values) and carries the tag `Feature: retro-videophone-resurrection, Property N: <title>` in its docstring and in a `@pytest.mark.property(n)` marker. Time comes from `ManualClock`, so no test sleeps.
- **Property tests are synchronous.** Hypothesis does not run `async def` test functions, so each property is a plain function that drives coroutines with `asyncio.run(...)` or calls pure functions directly. `pytest-asyncio` (mode `auto`) is used by the example and integration tests.
- **No `httpx`.** Starlette's `TestClient` needs `httpx`, which the policy rejects. Server tests use two helpers in `tests/support`: an in-house ASGI driver (`AsgiClient`, about 60 lines) that builds HTTP and WebSocket scopes and calls the app directly, and a `live_server` fixture that starts `uvicorn.Server` in an asyncio task on an ephemeral port and is called with aiohttp and `websockets` clients. Properties use the ASGI driver for speed. Handshake behavior (HTTP 403 for a rejected origin) is checked with both.
- **Fake runnables.** Unit and property tests for the chain use `ScriptedRunnable` (in `tests/support/fakes.py`), a `RestorationRunnable` that follows a script of outcomes per call (success with bytes, `TransientProviderError`, `ProviderError`, or a hang) and advances the `ManualClock` by a scripted latency. It records the call order and the `deadline_ms` it saw. No test calls a real provider or sleeps. Retry waits are disabled (`wait_exponential_jitter=False`), so tenacity never reads the real clock. Budget tests build the chain with `build_restoration_chain` over scripted leaves and the `ManualClock`.
- **Fake provider.** A session-scoped `pytest-httpserver` instance plays Replicate and Hugging Face. It is chosen over `aioresponses` because it exercises the real aiohttp stack and asserts real headers, and it is already a dev dependency, so no new package passes through the audit. It records the request method, path, headers, and body, so properties can assert "no provider call" and "key attached by the proxy". Each Hypothesis example calls `httpserver.clear()` first, because Hypothesis rejects function-scoped fixtures that change between examples. Secrets in tests are generated with Hypothesis (`st.text(min_size=8)`), so redaction is checked against arbitrary values, including values with URL or base64 special characters.
- **Secret-scan tests.** A Python test captures all structlog output and all response bodies and headers and asserts that no secret appears. The frontend `dist` scan (`scripts/verify-no-secrets.ts`) remains a post-build check.
- **Unit and example tests** cover: signaling forwards only the five signaling types (1.4), alert and accept/decline flows (3.1 to 3.4), camera toggle and switch (7.2, 7.3), camera-denied audio-only (7.4), WebCodecs feature detection and canvas fallback selection (4.4, 4.5), undelivered marking (6.4), default settings (10.5, 11.5), default config values (13.10), missing-key startup behavior (14.7), the rate-limited indicator (15.3), restoration-unavailable indicator (16.3), view-mode offers (18.1), phone book call action (19.3), keyboard reachability (21.5), WebSocket reconnect indicator (23.5), TURN hint message (22.4), the fallback scenario replay (25.5), the whiteboard lazy-load, buffering, and schema rejection (20.7 to 20.9), known-vector PSNR and SSIM values (25.2, 25.10), the bundle-split check (20.7), the zod signaling schemas against the exported fixtures (28.3), and the OpenAPI document containing every `/restore/*` route and error model (28.1).
- **Provider runnable tests** use `pytest-httpserver` handlers shaped like recorded Replicate (prediction create, poll, output download) and Hugging Face endpoint (raw-bytes and JSON modes, 503 loading, 429 and 500 transient) responses, and assert URL, method, and `Authorization` header shape. A separate test confirms the output-URL allowlist.
- **Chain tests.** The retry, fallback, deadline, and concurrency behavior is tested with fake runnables and the `ManualClock` (Properties 45 and 46). A compatibility test file (`tests/test_langchain_compat.py`, task 3.14) checks the `langchain-core` behaviors listed under "Install-time verification": async-only subclassing, `with_retry` and `with_fallbacks` semantics, `max_concurrency` scope, pydantic models as Runnable types, and that `huggingface_hub` is not installed or imported.
- **No tracing, no outside host.** An autouse fixture `no_external_network` records every socket connection of the process and fails a test when a non-loopback host is contacted. Property 47 uses it, inspects the callbacks seen by a probe runnable inside the chain, and checks `get_debug()` and `get_verbose()`.
- **Contract tests.** `uv run python -m rvr_server.contracts --out ../../packages/contracts` regenerates the artifacts, and CI runs `git diff --exit-code packages/contracts` afterward (28.4). `schemathesis` fuzzing of the OpenAPI schema runs as an optional, non-blocking CI job.
- **Integration tests** (1 to 3 examples each) cover: offer forwarding within 1 s (1.2, live server and two `websockets` clients), Peer_Connection establishment (1.3), level meter refresh (5.1), picture adjust within 100 ms (8.1), encoder reconfiguration within 2 s (9.3, 10.4, 11.4), view-mode switch within 200 ms (18.3), whiteboard end-to-end latency of 500 ms (20.1), and one end-to-end restoration round trip against a live provider, gated by environment variables and excluded from default CI runs.
- **End-to-end smoke test** (Playwright 1.65.x, `apps/web/e2e/call.spec.ts`): the config starts the Vite preview and the uvicorn server (`uv run uvicorn rvr_server.app:create_app --factory --port 8080` with `cwd` set to `apps/server`, through `webServer`), launches Chromium with `--use-fake-device-for-media-stream` and `--use-fake-ui-for-media-stream`, opens two browser contexts, completes a call, and asserts both sides reach Active and a chat message arrives. Restoration stays disabled (no provider keys), so the test needs no network beyond localhost.
- **Dependency audit tests**: Property 42 covers `evaluate_dependency`. The audit script's registry access is behind `fetch_meta`, which tests replace with fixtures, so tests do not need network access.
- **Smoke checks**: the frontend build contains no provider key (14.4). The frontend is a static Vercel build (23.1) and the Python service starts as a single uvicorn process serving signaling and proxy (23.2). The AudioWorklet registers the LPC-10 processor (12.6).
- **Demo Mode tests.** Unit tests spy on `fetch`, `XMLHttpRequest`, `WebSocket`, `sendBeacon`, `EventSource`, and `RTCPeerConnection` and on `indexedDB.open` while the demo runs (Properties 60 and 61). Playwright screenshot specs run with `?demo=1`, await `document.fonts.ready`, disable animations, and fix time with `page.clock` (Requirement 30.9).
- UI rendering, theme appearance, and window chrome use snapshot and manual review, not property tests.
- Evaluation runs in CI use replay mode, so metrics are deterministic and free. Live runs are manual and honor the Rate_Limit.
- **CI** runs both suites on every pull request through Turborepo: `turbo run typecheck lint test build` (which calls `uv run ruff`, `uv run mypy`, and `uv run pytest` through the `@rvr/server` scripts), the contract check, the Playwright job, and the Dependency_Audit.
## Correctness Properties

*A property is a characteristic or behavior that should hold true across all valid executions of a system-essentially, a formal statement about what the system should do. Properties serve as the bridge between human-readable specifications and machine-verifiable correctness guarantees.*

### Property 1: Offer addressing

For any contact, starting a call produces exactly one OFFER message whose `toParticipant` is that contact's participant id and whose `sessionId` matches the new session.

**Validates: Requirements 1.1**

**Test location:** TypeScript, Vitest and fast-check, `apps/web`

### Property 2: Session timeouts

For any session and any elapsed-time sequence, a session that has not reached Active 30 seconds after the offer ends as Failed with a connection-failed message, and an Active session whose connection is lost is Ended no later than 10 seconds after the loss.

**Validates: Requirements 1.5, 1.6**

**Test location:** TypeScript, Vitest and fast-check, `apps/web`

### Property 3: Teardown releases resources

For any session state in which the caller or a timeout ends the session, the Peer_Connection is closed, the restoration pipeline is stopped, and both camera and microphone are released.

**Validates: Requirements 1.7**

**Test location:** TypeScript, Vitest and fast-check, `apps/web`

### Property 4: Signaling routing by identifier

For any signaling message, any set of connected participants, and any authenticated sender, the hub delivers the message only to the participant named in `toParticipant` when that id is connected and `fromParticipant` equals the sender's id. Otherwise it delivers the message to nobody and returns `ERR_UNKNOWN_PARTICIPANT` (unknown recipient) or `ERR_SPOOFED_SENDER` (sender mismatch).

**Validates: Requirements 2.2, 2.4**

**Test location:** Python, pytest and Hypothesis, `apps/server/tests`

### Property 5: Single participant slot in v1

For any sequence of add-slot attempts on a v1 session, the session never holds more than one Participant_Slot.

**Validates: Requirements 2.1, 2.3**

**Test location:** TypeScript, Vitest and fast-check, `apps/web`

### Property 6: Caller ID name resolution and unanswered timeout

For any phone book and incoming caller, the displayed name equals the Phone_Book name when the address matches an entry and the announced name otherwise. For any alert left unanswered for 30 seconds, a decline is sent and exactly one missed-call entry is recorded.

**Validates: Requirements 3.5, 3.6**

**Test location:** TypeScript, Vitest and fast-check, `apps/web`

### Property 7: No-signal indicator

For any sequence of frame arrival times and any query time, the no-signal indicator is shown if and only if at least 3 seconds have elapsed since the last frame.

**Validates: Requirements 4.2**

**Test location:** TypeScript, Vitest and fast-check, `packages/core`

### Property 8: Aspect ratio preserved on resize

For any source size and any window size, `fitAspect` returns dimensions that fit within the window and whose ratio equals the source ratio within one pixel of rounding.

**Validates: Requirements 4.3**

**Test location:** TypeScript, Vitest and fast-check, `packages/core`

### Property 9: Mute and volume

For any audio buffer, when mute is on no audio frames are produced for transmission. For any buffer and any gain, playback output equals the input scaled by the gain and clamped to the valid sample range.

**Validates: Requirements 5.2, 5.3**

**Test location:** TypeScript, Vitest and fast-check, `packages/core`

### Property 10: Chat routing and display

For any message, slot map, and visibility, a public message is routed to every slot and shown in the public pane, a private message is routed only to its target slot and shown in the private pane, and the formatted text contains the sender name and the timestamp.

**Validates: Requirements 6.1, 6.2, 6.3**

**Test location:** TypeScript, Vitest and fast-check, `packages/core`

### Property 11: Message length limit

For any text, the message is accepted if and only if its length is at most 1000 characters. A rejected message is not transmitted.

**Validates: Requirements 6.5**

**Test location:** TypeScript, Vitest and fast-check, `packages/core`

### Property 12: Picture and transmission range validation

For any integer value, a picture adjustment is accepted if and only if the value is within 0 to 100 (and, for saturation, the color mode is Color_24bit), and for any frame rate and bitrate pair, the settings are accepted if and only if the frame rate is within 1 to 30 and the bitrate is within 16 to 2000 kbps. A rejected value leaves the settings unchanged.

**Validates: Requirements 8.2, 9.1, 9.2**

**Test location:** TypeScript, Vitest and fast-check, `packages/core`

### Property 13: Picture reset and grayscale saturation lock

For any picture settings, reset returns the default values for all adjustments. For any Color_Mode, the saturation control is enabled if and only if the mode is Color_24bit.

**Validates: Requirements 8.3, 8.4**

**Test location:** TypeScript, Vitest and fast-check, `packages/core`

### Property 14: Bandwidth warning

For any available and configured bitrate, the bandwidth warning is shown if and only if the available bandwidth is below the configured bitrate.

**Validates: Requirements 9.5**

**Test location:** TypeScript, Vitest and fast-check, `packages/core`

### Property 15: Encoded frame format

For any input frame, color mode, and compression profile, the encoded frame has dimensions 160x120 for Standard and 320x240 for High_Res. In Grayscale_4bit every pixel has equal red, green, and blue values drawn from exactly 16 possible levels, and in Color_24bit every pixel channel remains an 8-bit value.

**Validates: Requirements 10.2, 10.3, 11.2, 11.3**

**Test location:** TypeScript, Vitest and fast-check, `packages/core`. Python counterpart for the harness degrade function in `apps/server/tests/eval`

### Property 16: LPC-10 frame rate and duration round trip

For any valid audio input at any supported sample rate, encoding yields 54-bit frames at 22.5 ms intervals, which is 2400 bps, and decoding the frames yields audio whose duration differs from the input duration by at most 22.5 ms.

**Validates: Requirements 12.1, 12.2, 12.3, 12.5**

**Test location:** TypeScript, Vitest and fast-check, `packages/core`

### Property 17: LPC-10 loss concealment

For any frame sequence in which frame k is lost or corrupt, the decoder synthesizes frame k from the same parameters as the most recent good frame.

**Validates: Requirements 12.4**

**Test location:** TypeScript, Vitest and fast-check, `packages/core`

### Property 18: Sampling, clipping, and request gating

For any stream of frames with increasing arrival times and any Sampling_Rate in 0.5 to 2, the frames selected for restoration are spaced at least `1000 / rate` ms apart and no unselected frame follows the previous selection by `1000 / rate` ms or more. For any audio stream, clips are contiguous and each has the configured duration. For any enabled flag, controller state, and stream, requests are sent only when restoration is enabled and the controller is not Unavailable, and zero requests (frames or clips) are sent when restoration is disabled.

**Validates: Requirements 13.1, 13.2, 13.8**

**Test location:** TypeScript, Vitest and fast-check, `packages/core`

### Property 19: Provider and model routing with proxy-attached key

For any valid `Settings` naming a primary provider and model identifiers, and any request forwarded by the proxy, the Restoration_Adapter built by `build_restoration_chain` is a `Runnable` whose `ainvoke` accepts a `RestorationRequest` and returns a `RestorationResult` with the same kind, the bytes returned by the provider, and the identifiers of the configured provider and model. The first outbound provider call observed on a fake provider HTTP server targets the configured primary provider and model, carries the API key from `SecretStr` settings in its Authorization header, and does not depend on any key or provider field supplied by the browser request. Changing the configured provider or model identifier changes the outbound target for the next request without any change to the request format the browser sends.

**Validates: Requirements 13.3, 13.4, 13.5, 14.5**

**Test location:** Python, pytest and Hypothesis, `apps/server/tests`

### Property 20: Configuration validation

For any values of Latency_Budget, Sampling_Rate, and Rate_Limit supplied as environment strings (including `NaN`, `Infinity`, fractional, exponent, and negative forms), `load_settings` succeeds if and only if the Latency_Budget is a finite number within 500 to 30000 ms, the Sampling_Rate is a finite number within 0.5 to 2 frames per second, the Rate_Limit is a base-10 positive integer, the maximum attempts is a base-10 integer within 1 to 5, the maximum concurrency is a base-10 positive integer, and the fallback list names only known providers, names no provider twice, and does not name the primary provider. A rejected configuration reports each offending field, and its value only when the field is not a secret. Absent values take the defaults 3000 ms, 1 frame per second, 120 requests per minute, 2 attempts, and 4 concurrent calls.

**Validates: Requirements 13.4, 13.10, 13.11, 15.5**

**Test location:** Python, pytest and Hypothesis, `apps/server/tests`

### Property 21: Authentic path is never delayed

For any sequence of authentic frames and audio samples and any sequence of restoration outcomes, delays, and errors, the presentation time of every authentic frame and audio sample equals its arrival time, and playback is never paused by the restoration pipeline.

**Validates: Requirements 13.9, 16.5**

**Test location:** TypeScript, Vitest and fast-check, `apps/web`

### Property 22: Restored pane selection and fallback

For any sampled frame, restoration result, and elapsed time, the restored pane shows the restored frame if and only if the result is a success returned within the Latency_Budget, and otherwise shows the authentic frame with the same sequence number. A restored frame is never displayed earlier than the time it was returned.

**Validates: Requirements 13.6, 16.1, 17.5**

**Test location:** TypeScript, Vitest and fast-check, `packages/core`

### Property 23: Restored presentation order

For any arrival order of restored frames, the displayed restored frames have strictly increasing source sequence numbers, and a restored frame whose sequence number is not greater than the last displayed one is dropped.

**Validates: Requirements 13.7**

**Test location:** TypeScript, Vitest and fast-check, `packages/core`

### Property 24: Restoration fallback state machine

For any sequence of outcomes and probe results, the controller state is always one of Active, Degraded, or Unavailable. Three consecutive Late outcomes move it to Unavailable and stop restoration requests, an InBudget outcome resets the consecutive-late count, and an Error outcome moves it to Unavailable. While Unavailable, a probe returning within the Latency_Budget returns the state to Active, and any other probe leaves it Unavailable and schedules the next probe 30 seconds later. While Unavailable, the restored pane shows the authentic frame.

**Validates: Requirements 16.2, 16.3, 16.4, 16.6**

**Test location:** TypeScript, Vitest and fast-check, `packages/core`

### Property 25: Late audio clips are discarded

For any audio clip result and elapsed time, the clip is queued for playback if and only if it returned within the Latency_Budget. A late clip is never played, and authentic audio continues without a gap.

**Validates: Requirements 16.7**

**Test location:** TypeScript, Vitest and fast-check, `apps/web`

### Property 26: Restoration lag reporting

For any displayed restored frame and any current time, the displayed lag equals `(now - sourceReceivedAt)` in seconds rounded to one decimal place, and is refreshed at least once per second of elapsed time. The restored pane is labeled delayed. For any state in which the restored pane shows the authentic signal because of fallback, the lag shown is 0.0 seconds and the label is fallback.

**Validates: Requirements 17.1, 17.2, 17.3, 17.4**

**Test location:** TypeScript, Vitest and fast-check, `packages/core`

### Property 27: View mode composition

For any view mode and any live frame, restored view, and matched frame, Authentic_Only shows one labeled authentic pane, Restored_Only shows one labeled restored pane, and Side_By_Side shows both labeled panes in one display. With the matched-frame option on, the authentic pane in Side_By_Side holds the frame whose sequence number equals that of the displayed restored frame. For any restoration setting, the allowed view modes are all three when restoration is enabled and only Authentic_Only when it is disabled.

**Validates: Requirements 18.1, 18.2, 18.4, 18.5**

**Test location:** TypeScript, Vitest and fast-check, `packages/core`

### Property 28: Provider key secrecy

For any API key string and any proxy interaction (successful response, rejected request, provider error whose body or message echoes the key, raised exception, or log call through structlog or a standard-library logger, including structured fields and string arguments), the key does not appear in any response body, response header, error message, or captured log output. This holds when the key is echoed in the message of an exception raised inside the chain, including exceptions re-raised by `with_retry` and `with_fallbacks` and exceptions raised by LangChain itself. The key does not appear in `repr(settings)`, in any object returned to the browser, or in the OpenAPI document. For any server secret value, a scan of the frontend build output does not find it.

**Validates: Requirements 14.1, 14.3, 14.4**

**Test location:** Python, pytest and Hypothesis, `apps/server/tests` (the frontend `dist` scan is a build script, `scripts/verify-no-secrets.ts`)

### Property 29: Request validation without provider call

For any request that is malformed or whose body exceeds the configured maximum payload size, the proxy returns the matching error code, never invokes the Restoration_Adapter, and makes zero provider calls. For any missing provider key, every restoration request returns `RESTORATION_UNAVAILABLE` and makes zero provider calls.

**Validates: Requirements 14.6, 14.7**

**Test location:** Python, pytest and Hypothesis, `apps/server/tests`

### Property 30: Rate limit enforcement and recovery

For any Rate_Limit L and any non-decreasing sequence of request times for a session on a `ManualClock`, a request sent through the restoration gate is accepted if and only if fewer than L accepted requests lie within the preceding 60 seconds. A rejected request returns `RATE_LIMITED` with a positive retry-after value and a `Retry-After` header, makes zero provider calls, and does not enter the window. A request made at or after the retry-after time, with no other requests in between, is accepted. Sessions are limited independently. For any accepted request, the window gains exactly one entry regardless of how many provider attempts, retries, or fallbacks follow, and a rate-limited request never invokes the chain.

**Validates: Requirements 15.1, 15.2, 15.4, 15.7**

**Test location:** Python, pytest and Hypothesis, `apps/server/tests`

### Property 31: Request accounting

For any sequence of requests for a session and any scripted provider outcomes (including retries and fallbacks), the recorded accepted count equals the number of requests that entered the Restoration_Adapter chain for that session, not the number of provider calls. The recorded rejected count equals the number of rate-limited rejections, and the two together equal the number of requests that passed validation. When every provider call succeeds on the first attempt, the accepted count also equals the number of provider calls.

**Validates: Requirements 15.6, 15.7**

**Test location:** Python, pytest and Hypothesis, `apps/server/tests`

### Property 32: Rate-limited fallback and resume

For any rate-limited response with retry-after value r received at time t, the pipeline sends no restoration requests before `t + r`, including when a later rate-limited response carries a shorter retry-after (overlapping windows keep the latest end time), shows the authentic signal and the rate-limited indicator in the restored pane until then, and leaves the controller state and consecutive-late count unchanged.

**Validates: Requirements 15.3**

**Test location:** TypeScript, Vitest and fast-check, `apps/web`

### Property 33: Phone book invariants

For any phone book and any contact, adding is accepted if and only if the name and address are both non-blank and no existing contact has the same address. After any sequence of accepted add, edit, and delete operations, the book contains no duplicate addresses, and storing then loading the book returns an equal book.

**Validates: Requirements 19.1, 19.2, 19.4, 19.5, 19.6**

**Test location:** TypeScript, Vitest and fast-check, `packages/core`

### Property 34: Whiteboard convergence

For any set of Whiteboard_Element updates (including elements produced by `makeClearedElements`) and any two delivery orders at two replicas, with duplicates and batch splits allowed, merging each delivery into the replica with Excalidraw's `reconcileElements` through the sync wrapper leaves both replicas with identical sets of (id, version, versionNonce, isDeleted). For any element list, `makeClearedElements` yields copies that are deleted with a strictly higher version, so a replica that holds the originals ends with every one of those ids deleted. For any local change, the wrapper sends exactly the elements whose version differs from the last version sent or received, and never echoes a remote update back.

**Validates: Requirements 20.1, 20.3, 20.4, 20.9**

**Test location:** TypeScript, Vitest and fast-check, `apps/web`

### Property 35: Layout round trip and contrast

For any window layout, saving then loading returns the same layout. For any text and background color pair in the Halloween_Theme, the contrast ratio is at least 4.5.

**Validates: Requirements 21.3, 21.4, 21.6**

**Test location:** TypeScript, Vitest and fast-check, `packages/core`

### Property 36: ICE server list construction

For any environment, the ICE server list starts with the configured STUN server (the Google STUN server by default). It includes a TURN server if and only if the server's `/ice` response provides TURN credentials (static from its environment, or time-limited), and otherwise contains STUN only.

**Validates: Requirements 22.1, 22.2, 22.3, 22.5**

**Test location:** TypeScript, Vitest and fast-check, `packages/core`

### Property 37: WebSocket origin allowlist

For any configured set of allowed origins and any `Origin` header value (including an absent header), the Signaling_Server accepts the WebSocket connection if and only if the header is present and in the set. A rejected handshake is refused before the connection is accepted.

**Validates: Requirements 23.4**

**Test location:** Python, pytest and Hypothesis, `apps/server/tests`

### Property 38: Sample metadata and split validation

For any sample metadata, `validate_sample` accepts the sample if and only if the source, source URL, license, attribution text, capture year, media type, and duration are all present and valid and the license is in the allowed set. For any tuning and held-out split, the split is valid if and only if the two sets share no sample.

**Validates: Requirements 24.2, 24.3, 24.4, 24.6, 24.7**

**Test location:** Python, pytest and Hypothesis, `apps/server/tests`/eval

### Property 39: Evaluation metrics and report

For any Luma_Image, PSNR of the image against itself is infinity (100 dB in reports) and SSIM is 1. For any two Luma_Images of equal size of at least 11x11, SSIM lies within -1 to 1 and `ssim(a, b)` equals `ssim(b, a)`. For any constant image pair, SSIM equals `(2*c1*c2 + C1) / (c1^2 + c2^2 + C1)`, and for any image and constant offset d that causes no clamping, PSNR equals `10*log10(255^2 / d^2)`. For any image pair of different size or smaller than 11x11, `ssim` raises `ValueError`. For any restored image of a different size, the metrics are computed after resizing it to the reference size. For any run, the report contains the provider identifier, the model identifier, per-sample PSNR and SSIM, the mean of each metric equal to the arithmetic mean of the per-sample values within 1e-6, a 95th percentile latency equal to the nearest-rank value of the recorded latencies, and an over-budget count equal to the number of recorded latencies above the Latency_Budget.

**Validates: Requirements 25.1, 25.2, 25.3, 25.4, 25.9, 25.10**

**Test location:** Python, pytest and Hypothesis, `apps/server/tests`/eval

### Property 40: Replay determinism and comparison

For any model identifier, dataset, and settings, two runs in replay mode with the same recorded responses produce byte-identical report JSON, including latency statistics. For any request that a `RecordRunnable` wrapping a scripted runnable recorded, a `ReplayRunnable` returns the same bytes, advances the `ManualClock` by the recorded latency, and creates no network client. For any two model identifiers, the comparison report contains both models' metrics for every sample.

**Validates: Requirements 25.6, 25.7**

**Test location:** Python, pytest and Hypothesis, `apps/server/tests`/eval

### Property 41: Evaluation honors the rate limit

For any Rate_Limit L and any number of samples, a live-mode evaluation run submits no more than L requests within any 60-second window.

**Validates: Requirements 25.8**

**Test location:** Python, pytest and Hypothesis, `apps/server/tests`/eval

### Property 42: Dependency audit decision rules

For any package metadata (ecosystem, latest release date or none, deprecated, yanked, or inactive flag, name), any current time, and any policy, `evaluate_dependency` with `direct=True` returns fail if and only if the package is deprecated, yanked, or inactive, or its latest release is older than 18 months, or its release date is unknown, or its name is in the Rejected_Package_List of its ecosystem. It returns warn if and only if it does not fail and the latest release is older than 12 months, and pass otherwise. A failing result names the package and the reason. For any package metadata evaluated as a transitive dependency (`direct=False`), the result is never fail: a package that would fail as a direct dependency returns warn with the same reason, and a package that would pass or warn keeps that result.

**Validates: Requirements 27.3, 27.4, 27.5, 27.6, 27.10**

**Test location:** Python, pytest and Hypothesis, `apps/server/tests`/audit

### Property 43: TURN credential minting

For any shared secret, participant id, current time, and TTL of at least 60 seconds, `HmacTurnProvider.ice_servers` returns credentials whose username is `<expiry>:<participant id>` with `expiry` equal to the integer current time plus the TTL, whose credential equals the base64 HMAC-SHA1 of that username under the shared secret, and which differ from the credentials minted under any different secret. For any configuration without TURN settings, the provider returns an empty list.

**Validates: Requirements 22.5**

**Test location:** Python, pytest and Hypothesis, `apps/server/tests`

### Property 44: Signaling message round trip and validation

For any valid `SignalMessage`, serializing it to JSON with aliases and parsing the result yields an equal message, and the serialized JSON conforms to the exported JSON Schema. For any JSON value that has a `type` outside the five signaling types, a missing required field, an extra field, a non-string identifier, or an oversized identifier or payload, parsing raises a validation error and the hub forwards nothing.

**Validates: Requirements 2.2, 28.2, 28.5**

**Test location:** Python, pytest and Hypothesis, `apps/server/tests`

### Property 45: Provider failover ordering

For any Provider_Chain of 1 to 3 distinct providers, any maximum attempts N from 1 to 5, and any script of per-attempt outcomes for each provider (success, transient error, non-transient error), the Restoration_Adapter returns the result of the first provider in the configured order that succeeds. A provider is called only after every earlier provider has failed, either with a non-transient error or with N attempts that ended in transient errors. A provider after the successful one is never called. A provider receives at most N attempts, and only transient errors are retried. When every provider fails and the deadline has not passed, the error is a `ProviderError` that the proxy maps to 502.

**Validates: Requirements 13.5, 13.12, 13.13**

**Test location:** Python, pytest and Hypothesis, `apps/server/tests/restoration`

### Property 46: Retry and concurrency bounded by the Latency_Budget

For any Latency_Budget B, any maximum attempts N, any Provider_Chain, and any script of per-attempt latencies on a `ManualClock`, no provider attempt starts at or after the request deadline (start time plus B). An attempt that would start at or after the deadline is not made, and the chain raises `BudgetExhausted`, which the proxy maps to 504 `PROVIDER_TIMEOUT`. Neither a retry nor a fallback is started after that point, and the total number of attempts never exceeds the number of providers times N. For any maximum concurrency C and any set of concurrent requests, the number of provider calls in flight never exceeds C, and a call that waits for a slot for longer than its remaining budget ends with `BudgetExhausted` without calling the provider.

**Validates: Requirements 13.13, 13.14, 13.15**

**Test location:** Python, pytest and Hypothesis, `apps/server/tests/restoration`

### Property 47: Tracing disabled and content stays on the provider path

For any set of environment variables, `tracing_issues` reports exactly the variables named `LANGSMITH_` or `LANGCHAIN_` that are tracing flags with a true-like value or that are API key or endpoint variables with a non-empty value, reports names but never values, and `force_tracing_off` leaves every flag false. When the report is not empty, `create_app` exits with status 1. For any request run through a chain built from any valid settings, the callbacks seen by a probe runnable inside the chain contain no tracer, `get_debug()` and `get_verbose()` are false, and the only hosts contacted by the process are loopback hosts of the configured fake providers.

**Validates: Requirements 14.8, 14.9, 14.10**

**Test location:** Python, pytest and Hypothesis, `apps/server/tests/restoration`

### Property 48: Default layout fits or is moved into any viewport

For any viewport of at least `MIN_VIEWPORT`, every window in `fitLayout(defaultMacLayout(), desktopArea(viewport))` lies fully inside the Desktop_Area (x at least 0, y at least 20, x+width at most the viewport width, y+height at most the viewport height). When the viewport is at least 766 by 403, the five default windows keep exactly the default table rectangles (Audio 16,36,96,222; local video 128,36,162,186; remote video 306,36,162,186; Chat Window 128,238,402,149; Participant List 546,238,204,82). A window is shrunk only when it is larger than the Desktop_Area, and otherwise keeps its size. At those viewports no two default windows overlap.

**Validates: Requirements 21.15, 21.16, 21.20, 29.1, 29.12**

**Test location:** TypeScript, fast-check, `packages/core`

### Property 49: Fit-into-view and cascade stay inside the Desktop_Area

For any rectangle and any Desktop_Area, `fitIntoView` returns a rectangle inside the area whose size on each axis is the smaller of the input size and the area size, equals the input when it already fits, and is idempotent. For any index n and any secondary window size, `cascade(n, size, area)` equals (40 + 16n, 40 + 16n) when that placement fits and is otherwise moved into the Desktop_Area. For any keyboard move or resize of a window by any delta, the resulting rectangle is inside the Desktop_Area.

**Validates: Requirements 21.13, 21.14, 21.16, 21.17**

**Test location:** TypeScript, fast-check, `packages/core`

### Property 50: Layout save and load round trip and old-version drop

For any valid stored layout, `loadMacLayout(saveMacLayout(l))` equals l. For any stored value whose version is not the current `LAYOUT_VERSION` (including the earlier `rvr.layout` and `rvr.layout.v2` shapes), any malformed JSON, and a missing value, `loadMacLayout` returns null and the store uses the defaults.

**Validates: Requirements 21.3, 21.4, 21.18**

**Test location:** TypeScript, fast-check, `packages/core`

### Property 51: Both themes meet contrast and share geometry

For any theme in {classic, halloween} and any foreground and background token pair listed in that theme's `TEXT_PAIR_TOKENS`, the contrast ratio is at least 4.5, and the focus ring token has a contrast ratio of at least 3 against each surface token it can touch. For any two themes and any layout, switching the theme leaves every window rectangle and the open set unchanged.

**Validates: Requirements 21.6, 21.7, 21.9, 21.10**

**Test location:** TypeScript, fast-check, `packages/core` and `apps/web`

### Property 52: Status strip text is derived from real statistics

For any non-negative frame rate, bitrate, caps, and connection state, `statusStrips` returns strip 1 equal to the formatted frame rate, the state in asterisks, and the frame rate cap, and strip 2 equal to the rounded bitrate and the bitrate cap, and contains no value that was not an input. For any missing statistic, the text shows 0 for that value. For any lag value or fallback flag, the restored strip 2 shows "Lag" with the lag rounded to one decimal, or "fallback" when the flag is set.

**Validates: Requirements 29.15, 29.16, 29.17, 29.18, 17.1, 17.4**

**Test location:** TypeScript, fast-check, `packages/core`

### Property 53: View mode determines the window set

For any View_Mode, any initial set of open windows, and any restoration setting, `windowsForViewMode` returns a restored window that is open exactly when the mode is Side_By_Side or Restored_Only, a remote video window that is open in every mode, and a remote video window that is collapsed exactly when the mode is Restored_Only. Applying the same mode twice gives the same result as applying it once.

**Validates: Requirements 18.1, 18.3, 29.20, 29.21, 29.22, 29.23**

**Test location:** TypeScript, fast-check, `packages/core`

### Property 54: Window titles and participant list come from real participants

For any display name and peer identifier (including null, blank, and address-like strings), `windowTitle` returns the trimmed display name when it is non-empty and does not look like an IP address, else the trimmed peer identifier when it is non-empty and does not look like an IP address, else "CU-SeeMe User", and for the restored window appends " (Restored)". The title never satisfies `looksLikeIp` apart from the suffix, for any IPv4 or IPv6 literal given as the name or the peer identifier. For any list of connected participants, `participantRows` returns one row per participant in the Visible Users group with a header count equal to the list length, Hidden Users and Lurkers counts of 0, a footer equal to "N participants" (or "1 participant" for one), and no row whose name is absent from the input.

**Validates: Requirements 29.13, 29.19, 29.24, 29.25, 29.26, 29.39, 29.55**

**Test location:** TypeScript, fast-check, `packages/core`

### Property 55: Chat filter and send visibility

For any list of chat messages and any filter in {all, public, private}, `filterChat` returns exactly the messages whose visibility matches the filter (all messages for all) in their original order, and the send visibility is private only when the filter is private.

**Validates: Requirements 29.27, 29.28, 29.29, 6.1, 6.2**

**Test location:** TypeScript, fast-check, `packages/core`

### Property 56: Audio gain mapping

For any slider value in dB, `dbToGain` returns 0 at -30 dB and below, 1 at 0 dB, a value of at most 10^(10/20) for any input, and is non-decreasing in dB. For any dB value outside [-30, 10], the stored slider value is clamped into that range. For any PTT mode, button-held flag, and mute flag, the microphone is transmitting exactly when it is not muted and (PTT mode is off or the button is held).

**Validates: Requirements 29.33, 29.34, 5.2, 5.3**

**Test location:** TypeScript, fast-check, `packages/core`

### Property 57: Zoom toggle round trip

For any window rectangle and any default rectangle, activating the zoom control twice returns the rectangle and the collapsed flag to their original values, and a collapsed fixed-size window has a height equal to the title bar height.

**Validates: Requirements 29.10, 29.11**

**Test location:** TypeScript, fast-check, `packages/core`

### Property 58: Reflector message selection

For any refusal event, `reflectorMessage` returns "Sorry, maximum number of users exceeded." for a slot-full refusal, returns the received reason for a close with code 1008 and a non-empty reason, returns a fixed fallback message for code 1008 with an empty reason, and returns null for every other close code.

**Validates: Requirements 2.5, 2.6**

**Test location:** TypeScript, fast-check, `packages/core`

### Property 59: VU meter segment count is monotonic and bounded

For any two microphone RMS levels a at most b (including 0, negative, NaN, and values above 1), `levelToSegments(a)` is at most `levelToSegments(b)`, and for any level the result is an integer between 0 and `VU_SEGMENTS`. A level of 0 lights no segment and a full-scale level lights all of them.

**Validates: Requirements 29.49**

**Test location:** TypeScript, fast-check, `packages/core`

### Property 60: Demo Mode issues zero network requests

For any sequence of user actions in Demo Mode (open or close any window, Connect with any peer identifier, change View_Mode, send chat messages, edit the demo Phone Book, toggle the theme, and switch Demo Mode on and off), the number of calls to `fetch`, `XMLHttpRequest`, `WebSocket`, `sendBeacon`, `EventSource`, and `RTCPeerConnection` made while Demo Mode is on is 0, and the `SignalingClient` and `RestorationClient` constructors are not called.

**Validates: Requirements 30.2, 30.3, 30.7**

**Test location:** TypeScript, fast-check over action sequences with spies, `apps/web` (jsdom), plus a Playwright request-log check

### Property 61: Demo phone book never touches IndexedDB

For any sequence of add, update, and remove operations on the demo Phone Book, no call to `indexedDB.open` occurs, a pre-seeded real database is unchanged, and the demo entries equal the model of the operations applied to the seeded entries. After Demo Mode is switched off, the Phone Book lists exactly the real stored contacts and no demo entry.

**Validates: Requirements 30.6, 30.8, 29.41**

**Test location:** TypeScript, fast-check with `fake-indexeddb`, `apps/web`

### Property 62: Demo data is deterministic and fictional

For any seed, `buildDemoData(seed)` called twice returns equal values, and for any seed every participant name, peer identifier, chat sender, and contact name carries the fictional demo marker and does not satisfy `looksLikeIp`. For any two times, the test-pattern frame index is a pure function of the `DemoClock` time.

**Validates: Requirements 30.5, 30.9, 29.55**

**Test location:** TypeScript, fast-check, `apps/web` and `packages/core`

### Property 63: Local restoration filter output has the restored size and is deterministic

For any frame with width and height between 1 and 64 and any pixel values, `restoreFilter(frame)` returns a frame of exactly twice the width and twice the height with every channel in 0..255, and calling it twice on equal input returns equal output.

**Validates: Requirements 30.17**

**Test location:** TypeScript, fast-check, `packages/core`

### Property 64: Clip selection never picks a clip with a disallowed licence

For any clips index whose entries have any licence strings, `parseClipsIndex` returns only entries whose licence is public-domain or CC0-1.0, and `selectClips` returns only clips from that filtered list. The same holds for the Demo_Prepare_Script's clip filter applied to any manifest.

**Validates: Requirements 30.10, 30.14, 30.15**

**Test location:** TypeScript, fast-check, `apps/web/src/demo` and `scripts`

### Property 65: Local clip differs from the remote clip when more than one clip exists

For any clips index with two or more allowed entries and any selected remote clip, `selectClips` returns a local clip whose id differs from the remote id, equal to nasa-apollo11-prelaunch when that id is allowed and differs from the remote id, and otherwise the next entry after the remote in index order.

**Validates: Requirements 30.15**

**Test location:** TypeScript, fast-check, `apps/web/src/demo`

### Property 66: Missing or invalid clips always fall back to the test pattern

For any clips index input that is absent, unparseable, structurally invalid, or empty after licence filtering, and for any clip load error, the demo runtime selects the test pattern for the affected windows, marks every Demo Clip menu item disabled, and gives each the accessible description "Run pnpm demo:prepare".

**Validates: Requirements 30.19**

**Test location:** TypeScript, fast-check, `apps/web` (jsdom)

### Property 67: The authentic clip path applies the transmission settings

For any frame, Color_Mode, and frame rate cap, the frame shown in the remote authentic window equals `encodeFrame(frame, colorMode)`, and the number of frames shown in any one second never exceeds the cap.

**Validates: Requirements 30.17**

**Test location:** TypeScript, fast-check, `apps/web` and `packages/core`
