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

`apps/server/.env.example` lists every server variable with placeholders. Copy it to `.env` (git-ignored) for local runs only. The container runs in production, so that `.env` needs a `SIGNING_SECRET` and `TRUSTED_PROXY` stays `false` without a proxy.

## Fly.io (`apps/server/fly.toml`)

```
fly launch --no-deploy --copy-config --config apps/server/fly.toml
fly secrets set --config apps/server/fly.toml SIGNING_SECRET=... REPLICATE_API_TOKEN=... ALLOWED_ORIGINS=https://<your-vercel-domain>
fly deploy --config apps/server/fly.toml apps/server
fly scale count 1 --config apps/server/fly.toml
```

The config sets internal port 8080, HTTPS, a machine that is never stopped (`auto_stop_machines = "off"`, `min_machines_running = 1`), and an HTTP check on `/healthz`. Do not add a second machine.

## Render (`render.yaml`)

Create a Blueprint from the repository. The Docker web service uses `dockerfilePath: apps/server/Dockerfile` and `dockerContext: apps/server`, health check `/healthz`, `numInstances: 1`, and `PORT=8080`. Variables marked `sync: false` are prompted for in the dashboard. Render free instances sleep, so use a paid plan (the file says `starter`).

## Security settings
| Variable | Default | Meaning |
| --- | --- | --- |
| `APP_ENV` | `production` | `production` or `development`. Any other value stops startup. |
| `SIGNING_SECRET` | none | HMAC key for Session_Tokens. Required in production. |
| `TOKEN_LIFETIME_SECONDS` | `300` | Lifetime of a Session_Token (>= 1). |
| `TRUSTED_PROXY` | `false` | Read the client IP from forwarded headers. |
| `ICE_RATE_LIMIT_PER_MIN` / `ICE_RATE_LIMIT_WINDOW_S` | `30` / `60` | `/ice` requests per client IP per window. |
| `ICE_RATE_LIMIT_BURST` / `ICE_RATE_LIMIT_BURST_WINDOW_S` | `10` / `10` | Short burst window for `/ice`. |
| `MESSAGE_RATE_LIMIT_PER_S` / `MESSAGE_RATE_LIMIT_BURST` | `10` / `20` | Signaling messages per second and burst size, per connection. |
| `CONNECTION_CAP_PER_IP` / `CONNECTION_CAP_GLOBAL` | `5` / `100` | Concurrent WebSocket connections per client IP and in total. |

### `APP_ENV`
Unset means `production`. The container and both platforms start in production. `uv run python -m rvr_server`, contract generation and the tests set `APP_ENV=development` unless it is already set. Development generates an ephemeral `SIGNING_SECRET` when none is set (tokens stop working on restart), serves `/docs`, `/redoc` and `/openapi.json`, and accepts static TURN variables.

To test production behaviour locally, set the variable explicitly, with a signing secret and no static TURN:
```
cd apps/server
APP_ENV=production SIGNING_SECRET="$(python -c 'import secrets; print(secrets.token_urlsafe(32))')" uv run python -m rvr_server
```
Use `TURN_SHARED_SECRET` (not `TURN_USERNAME` / `TURN_CREDENTIAL`) if you also want TURN.

### `SIGNING_SECRET`
Required in production: the server exits with status 1 without it. Generate a value with `python -c "import secrets; print(secrets.token_urlsafe(32))"`.
- Fly.io: `fly secrets set --config apps/server/fly.toml SIGNING_SECRET=<value>`.
- Render: `render.yaml` sets `generateValue: true`, so Render creates a random value once. The dashboard can override it.

Never commit it. Changing it invalidates every outstanding Session_Token: connected callers keep their open connection, but a reconnect or `/ice` call with an old token fails until the client reconnects without a token and receives a new one. Rotate it when it may have leaked.

### `TRUSTED_PROXY`
Set to `true` in `fly.toml` and `render.yaml`. The server then takes the client IP from a valid `Fly-Client-IP` header, else the right-most `X-Forwarded-For` entry (the one added by the platform proxy). Otherwise it uses the socket peer. Never set it to `true` without a proxy in front of the server: a caller could then send those headers itself and pick its own IP, which defeats the rate limits and connection caps.

### `/ice`
`GET /ice` needs `Authorization: Bearer <Session_Token>` bound to the `participantId` in the request. A missing, malformed, expired or wrong-id token gives 401. Requests are rate limited per client IP (30 per 60 s plus a burst of 10 per 10 s by default); over the limit gives 429 with `Retry-After`. The token comes from the `SESSION_TOKEN` message the signaling server sends right after connect.

### TURN
Production refuses static TURN credentials (`TURN_USERNAME` or `TURN_CREDENTIAL` without `TURN_SHARED_SECRET`) and exits at startup. Use `TURN_URLS` with `TURN_SHARED_SECRET`: `/ice` then returns time-limited HMAC credentials that expire after `TURN_TTL_SECONDS` (default 3600).

### Signaling limits
Every refusal below is an accepted WebSocket closed with code 1008 and a fixed reason that never contains a token.

| Close reason | Cause | What the user sees |
| --- | --- | --- |
| `participant id in use` | The id is held and no valid token for it was sent. | Reflector Message dialog with this reason. |
| `maximum number of users exceeded` | `CONNECTION_CAP_PER_IP` or `CONNECTION_CAP_GLOBAL` reached. | Reflector Message dialog, "Sorry, maximum number of users exceeded." |
| `message rate limit exceeded` | A connection sent more than the burst, or faster than the sustained rate. | Reflector Message dialog with this reason. |
| `replaced by a new connection` | The same caller reconnected with a valid token (takeover). | No dialog. The old tab shows the signaling connection as disconnected and does not retry. |

A disallowed `Origin` is refused before the handshake with HTTP 403.

### Docs and logs
In production `/docs`, `/redoc` and `/openapi.json` return 404. The uvicorn access log is disabled, because the signaling URL carries the `token` query parameter. Application logs redact the signing secret, tokens (by shape), `TURN_SHARED_SECRET`, `TURN_CREDENTIAL` and generated TURN credentials. Keep the access log off in any custom start command (`--no-access-log`).

## Variables

Non-secret variables with defaults (`RESTORATION_*_MODEL`, `*_PARAMS`, `PROVIDER_MAX_ATTEMPTS`, `PROVIDER_MAX_CONCURRENCY`, `HF_PAYLOAD_MODE`, `LATENCY_BUDGET_MS`, `SAMPLING_RATE_FPS`, `RATE_LIMIT_PER_MIN`, `MAX_PAYLOAD_BYTES`, `AUDIO_CLIP_SECONDS`, `STUN_URLS`, `TURN_TTL_SECONDS`, `TOKEN_LIFETIME_SECONDS`, and the rate limit and cap variables above) can be added to `[env]` in `fly.toml` or the Render dashboard when you need non-default values. Secrets: `SIGNING_SECRET`, `REPLICATE_API_TOKEN`, `HF_API_TOKEN`, `TURN_SHARED_SECRET` (`TURN_CREDENTIAL` is for development only). Set `ALLOWED_ORIGINS` to the exact frontend origin, otherwise every WebSocket and CORS request is rejected. See the design's server variable table for meanings.

After deploying, set `VITE_SIGNALING_URL` and `VITE_PROXY_URL` in Vercel and tighten the CSP `connect-src` as described in `deploy-frontend.md`.

## Security notes
- **The Origin allowlist is not authentication.** `ALLOWED_ORIGINS` only stops other websites from using a visitor's browser to reach the server. A script or `curl` can send any `Origin` value, so the allowlist adds nothing against non-browser clients.
- **Accepted residual risk.** Session_Tokens protect a participant id only while a connection holds it. Anyone can claim an id that no connection currently holds, or whose Session_Token has expired (for example after `TOKEN_LIFETIME_SECONDS` plus a disconnect, or after `SIGNING_SECRET` rotation). The per-IP and global caps and the message rate limit bound the abuse, but they do not remove it.
- **Takeover.** A connection that presents a valid, unexpired token for a held id replaces the existing connection: the old one is closed with 1008 `replaced by a new connection`, its sessions end, and later messages go to the new connection only. A takeover from a different client IP still has to pass the per-IP cap. If it is refused, the old connection stays.
- **Tokens in the query string.** A browser WebSocket cannot set headers, so the token travels in the URL query. That is why the access log is off and why log redaction matches the token's shape. A reverse proxy or CDN in front of the server may log URLs; turn that off or strip the query string there.

## Not verified

The image was not built (no network, and the uv image is not cached locally). The `fly.toml` and `render.yaml` field names come from the documented schemas and were checked only for syntax. Build and deploy once to confirm.
