# Deploying the server to Fly.io or Render

The signaling and restoration service (`apps/server`) is a long-running Python container. WebSockets need a persistent connection, so it does not run on Vercel (Requirement 23.2). The frontend is deployed separately, see `deploy-frontend.md`.

## Rules that apply to both hosts

- **One instance, one worker.** The session registry and the rate limiter live in memory. A second instance or worker would split sessions and rate limits. Never enable autoscaling.
- **Health check is `GET /healthz`.** Never use `/restore/health`: it counts toward the rate limit.
- **No secrets in the image or in committed files.** Provider tokens and TURN secrets are set as platform secrets. The image contains only code and locked dependencies.
- **No `ffmpeg`.** Only the dataset curation script and the eval harness use it, so the image does not install it.
- **No tracing.** Leave every `LANGSMITH_*` and `LANGCHAIN_*` variable unset. A tracing variable stops startup.

## The image (`apps/server/Dockerfile`)

Build context is `apps/server`. `.dockerignore` lets only `pyproject.toml`, `uv.lock`, and `src/` into the context.

1. Builder stage: `python:3.13-slim` plus the `uv` 0.13.9 binary from `ghcr.io/astral-sh/uv:0.13.9`. It runs `uv sync --frozen --no-dev --no-install-project` (cached dependency layer), copies `src`, then `uv sync --frozen --no-dev --no-editable` to install the project into `/app/.venv`.
2. Runtime stage: `python:3.13-slim`, a non-root user (`rvr`, uid 10001), and only `/app/.venv` copied over.

The `eval` extra (numpy, pillow, scikit-image) is optional and is not requested, so the runtime image does not contain it. The wheel does include the `rvr_eval` source package (`pyproject.toml` lists it), but its third-party imports are absent and the server never imports it.

Start command (one worker, no reload; `python -m rvr_server` is the development entry point and reloads):

```
uvicorn rvr_server.app:create_app --factory --host 0.0.0.0 --port ${PORT:-8080} --ws websockets-sansio --ws-max-size 65536 --workers 1
```

Local build and run:

```
docker build -t rvr-server apps/server
docker run --rm -p 8080:8080 --env-file apps/server/.env rvr-server
```

`apps/server/.env.example` lists every server variable with placeholders. Copy it to `.env` (git-ignored) for local runs only.

## Fly.io (`apps/server/fly.toml`)

```
fly launch --no-deploy --copy-config --config apps/server/fly.toml
fly secrets set --config apps/server/fly.toml REPLICATE_API_TOKEN=... ALLOWED_ORIGINS=https://<your-vercel-domain>
fly deploy --config apps/server/fly.toml apps/server
fly scale count 1 --config apps/server/fly.toml
```

The config sets internal port 8080, HTTPS, a machine that is never stopped (`auto_stop_machines = "off"`, `min_machines_running = 1`), and an HTTP check on `/healthz`. Do not add a second machine.

## Render (`render.yaml`)

Create a Blueprint from the repository. The Docker web service uses `dockerfilePath: apps/server/Dockerfile` and `dockerContext: apps/server`, health check `/healthz`, `numInstances: 1`, and `PORT=8080`. Variables marked `sync: false` are prompted for in the dashboard. Render free instances sleep, so use a paid plan (the file says `starter`).

## Variables

Non-secret variables with defaults (`RESTORATION_*_MODEL`, `*_PARAMS`, `PROVIDER_MAX_ATTEMPTS`, `PROVIDER_MAX_CONCURRENCY`, `HF_PAYLOAD_MODE`, `LATENCY_BUDGET_MS`, `SAMPLING_RATE_FPS`, `RATE_LIMIT_PER_MIN`, `MAX_PAYLOAD_BYTES`, `AUDIO_CLIP_SECONDS`, `STUN_URLS`, `TURN_TTL_SECONDS`) can be added to `[env]` in `fly.toml` or the Render dashboard when you need non-default values. Secrets: `REPLICATE_API_TOKEN`, `HF_API_TOKEN`, `TURN_CREDENTIAL`, `TURN_SHARED_SECRET`. Set `ALLOWED_ORIGINS` to the exact frontend origin, otherwise every WebSocket and CORS request is rejected. See the design's server variable table for meanings.

After deploying, set `VITE_SIGNALING_URL` and `VITE_PROXY_URL` in Vercel and tighten the CSP `connect-src` as described in `deploy-frontend.md`.

## Not verified

The image was not built (no network, and the uv image is not cached locally). The `fly.toml` and `render.yaml` field names come from the documented schemas and were checked only for syntax. Build and deploy once to confirm.
