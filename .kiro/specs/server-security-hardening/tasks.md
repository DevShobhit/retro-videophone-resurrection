# Implementation Plan: Server Security Hardening

## Overview

The server is Python (FastAPI, pytest, Hypothesis, ruff, mypy strict) and the web client is TypeScript (Vitest, fast-check, Playwright). The plan builds bottom-up: settings and startup validation, the app factory (docs exposure), the pure modules (`tokens.py`, `clientip.py`, `ratelimit.py` additions, log redaction), the signaling router, the `/ice` router, the web client, the e2e and test fixtures, and finally deployment config and docs.

Conventions that apply to every task:

- Property tests follow the design's numbering, Properties 68 to 80. Python files are `apps/server/tests/test_prop_NN_*.py` and do not collide with the existing `test_prop_01..47` files, because the product spec's Properties 48 to 67 are TypeScript-only. Each property test runs at least 100 generated cases (the `rvr` Hypothesis profile in `apps/server/tests/conftest.py`, `numRuns: 100` for fast-check).
- Time-dependent code takes an injected clock (`ManualClock` in tests). No new third-party dependency is added. `httpx`, `huggingface_hub`, and `langsmith` stay banned. Code must pass `uv run ruff check .`, `uv run ruff format --check .`, and `uv run mypy`.
- Never read or edit any `.env` file. Only `apps/server/.env.example` is edited.
- Generated files (`packages/contracts/openapi.json`, `signaling.schema.json`, `src/api.d.ts`, vectors) are only changed by `pnpm gen:contracts`.

## Tasks

- [x] 1. Settings and startup validation
  - [x] 1.1 Add the new settings and startup checks in `apps/server/src/rvr_server/settings.py`
    - Add `AppEnv = Literal["production", "development"]` and the fields `app_env` (default `production`), `signing_secret: SecretStr | None`, `token_lifetime_seconds` (default 300), `trusted_proxy` (default false), `ice_rate_limit_per_min` (30), `ice_rate_limit_window_s` (60), `ice_rate_limit_burst` (10), `ice_rate_limit_burst_window_s` (10), `message_rate_limit_per_s` (10), `message_rate_limit_burst` (20), `connection_cap_per_ip` (5), `connection_cap_global` (100). Integer settings use the existing `StrictDigitsInt` with `ge=1`.
    - An invalid `APP_ENV` makes `load_settings` exit with status 1 and a message naming `APP_ENV`.
    - In `startup`, when `app_env == "production"`: exit 1 naming `TURN_USERNAME`/`TURN_CREDENTIAL` when static TURN is set without `TURN_SHARED_SECRET`; exit 1 naming `SIGNING_SECRET` when it is missing or empty. In development with no `SIGNING_SECRET`, generate `secrets.token_urlsafe(32)` and log a warning that Session_Tokens become invalid on restart. Production accepts HMAC_TURN only, development accepts static TURN.
    - Add `signing_secret` (and the generated ephemeral value) to `secret_values()` so redaction covers it. No error message or log record contains a secret value.
    - _Requirements: 1.1, 1.2, 1.3, 2.1, 2.2, 2.3, 2.4, 2.5, 2.6, 4.3, 8.2, 9.2, 10.2, 11.1_
  - [x] 1.2 Document the new variables in `apps/server/.env.example`
    - List `APP_ENV`, `SIGNING_SECRET`, `TRUSTED_PROXY`, `TOKEN_LIFETIME_SECONDS`, the ICE rate limit variables, the message rate limit variables, and the connection cap variables with defaults and placeholder values (`CONNECTION_CAP_PER_IP=5`, `CONNECTION_CAP_GLOBAL=100`). No real secret.
    - Do not open or edit `.env`, `.env.local`, or any other real env file.
    - _Requirements: 14.2_
  - [ ]* 1.3 Write property test for `APP_ENV` acceptance
    - **Property 68: `APP_ENV` acceptance**
    - File: `apps/server/tests/test_prop_68_app_env.py`
    - **Validates: Requirements 1.1, 1.2, 1.3**
  - [ ]* 1.4 Write property test for production startup validation
    - **Property 69: Production Startup_Validation is a pure function of four booleans**
    - File: `apps/server/tests/test_prop_69_startup_validation.py`
    - **Validates: Requirements 2.1, 2.2, 2.3, 2.4, 2.5**
  - [ ]* 1.5 Write example tests for startup errors and secret-free messages
    - Extend `apps/server/tests/test_settings.py`: production static TURN exit naming the variable, production missing `SIGNING_SECRET` exit, development ephemeral secret warning, no secret value in captured output, invalid `APP_ENV` exit.
    - _Requirements: 1.3, 2.1, 2.2, 2.5, 2.6_

- [x] 2. App factory: API documentation exposure
  - [x] 2.1 Gate docs paths and the CSP exception on `app_env`
    - In `apps/server/src/rvr_server/app.py`, pass `docs_url=None, redoc_url=None, openapi_url=None` to `FastAPI(...)` only when `app_env == "production"`.
    - In `apps/server/src/rvr_server/middleware.py`, give `SecurityHeadersMiddleware` an `app_env: str` argument and omit the CSP header for `/docs` and `/redoc` only when `app_env == "development"`.
    - Use `os.environ.setdefault("APP_ENV", "development")` in `_default_app()` of `rvr_server/contracts.py` (Contract_Generation) and in `main()` of `rvr_server/__main__.py` (local dev command), so an explicit `APP_ENV` still wins and nothing needs to be set in CI. Leave the rest of `contracts.py` unchanged so `openapi.json` is byte-identical to the pre-feature output and CI (`pnpm exec turbo run gen:contracts`, then the git diff check) passes with `APP_ENV` unset in the job environment.
    - Add a test that `uvicorn_options()`/`main()` leave an explicit `APP_ENV=production` untouched.
    - _Requirements: 1.4, 3.1, 3.2, 3.3, 3.4, 3.5, 3.6, 3.7_
  - [ ]* 2.2 Write property test for docs exposure and CSP exception
    - **Property 70: API_Docs_Paths exposure and CSP exception track `app_env`, not the path alone**
    - File: `apps/server/tests/test_prop_70_docs_exposure.py`
    - **Validates: Requirements 3.1, 3.2, 3.3, 3.4, 3.5**
  - [ ]* 2.3 Write example tests for docs 404s and contract stability
    - Extend `apps/server/tests/test_app.py` for 404 on `/docs`, `/redoc`, `/openapi.json` in production and 200 in development. Extend `apps/server/tests/test_contracts_artifacts.py` to assert generated `openapi.json` is unchanged from the committed file when `APP_ENV` is unset in the test environment.
    - _Requirements: 3.2, 3.3, 3.6, 3.7_

- [ ] 3. Checkpoint - settings and app factory
  - Ensure all tests pass, ask the user if questions arise.

- [x] 4. Pure security modules: tokens, redaction, client IP, limiters
  - [x] 4.1 Create `apps/server/src/rvr_server/tokens.py`
    - Implement `TokenPayload`, `issue`, `encode`, `verify`, and the `TokenSigner` wrapper (`issue_and_encode`, `verify`) exactly as the design specifies: base64url JSON payload `{"exp","pid","v":1}` with sorted keys, HMAC-SHA256 signature over the encoded payload, `hmac.compare_digest`, injected `now_s`, `None` for every failure and no unhandled exception on malformed input.
    - Standard library only.
    - _Requirements: 4.2, 4.3, 5.1, 5.2, 5.3, 5.4, 5.5, 5.6, 15.3_
  - [ ]* 4.2 Write property test for token round trip and rejection
    - **Property 71: Session_Token round trip and tamper/expiry/binding rejection**
    - File: `apps/server/tests/test_prop_71_token_roundtrip.py`
    - Include a unit test asserting `hmac.compare_digest` is called during verification.
    - **Validates: Requirements 4.2, 4.3, 5.1, 5.2, 5.3, 5.4, 5.5, 5.6**
  - [x] 4.3 Extend redaction by token shape in `apps/server/src/rvr_server/logging.py`
    - Redact any string matching the Session_Token shape (two base64url segments joined by one dot) from every structured log event regardless of field name, in addition to the existing secret-value redaction.
    - _Requirements: 4.6, 7.5, 13.1_
  - [x] 4.4 Create `apps/server/src/rvr_server/clientip.py`
    - Implement `resolve_client_ip(peer, headers, trusted_proxy)`: peer address when `trusted_proxy` is false; otherwise a valid `Fly-Client-IP`, else the right-most valid `X-Forwarded-For` entry, else the peer. Validate with `ipaddress.ip_address`.
    - _Requirements: 11.2, 11.3, 11.4, 11.5, 11.6_
  - [ ]* 4.5 Write property test for Client_IP resolution
    - **Property 78: Client_IP resolution**
    - File: `apps/server/tests/test_prop_78_client_ip.py`
    - **Validates: Requirements 11.1, 11.2, 11.3, 11.4, 11.5, 11.6**
  - [x] 4.6 Add `TokenBucket`, `ConnectionCaps`, and `IceRateLimiter` to `apps/server/src/rvr_server/ratelimit.py`
    - `TokenBucket(capacity, rate_per_s, clock)` with `try_take()`. `ConnectionCaps(per_ip, global_cap)` with lock-guarded `try_acquire`/`release` (release is a no-op when nothing was acquired). `IceRateLimiter(sustained, burst)` that always calls both limiters and returns `Rejected` with the larger `retry_after_sec`. `SlidingWindowRateLimiter` stays unchanged.
    - _Requirements: 8.1, 8.3, 9.1, 10.1, 10.4_
  - [ ]* 4.7 Write example tests for the new limiters
    - Extend `apps/server/tests/test_ratelimit.py`: bucket starts full and refills, release without acquire is a no-op, both ICE windows count every request, `Retry-After` is the maximum.
    - _Requirements: 8.1, 9.1, 10.1, 10.4_

- [ ] 5. Signaling hardening
  - [x] 5.1 Add `TokenMessage` to the signaling models and regenerate contracts
    - In `apps/server/src/rvr_server/models/signaling.py`, add `TokenMessage(WireModel)` with `type: Literal["SESSION_TOKEN"]`, `token: str`, `expires_at: int` (wire name `expiresAt`). Keep it out of the inbound `SignalMessage` union.
    - In `apps/server/src/rvr_server/contracts.py`, add it next to `SignalError` in `signaling_components()` and add one valid and two invalid vectors (non-integer `expiresAt`, wrong `type`) to `_valid_vectors()` and `_invalid_vectors()`.
    - Run `pnpm gen:contracts` and commit the regenerated `packages/contracts/openapi.json`, `signaling.schema.json`, `src/api.d.ts`, and vectors.
    - _Requirements: 4.5_
  - [x] 5.2 Add `TokenMessageSchema` to `packages/contracts`
    - In `packages/contracts/src/signaling.ts`, add a hand-written zod `TokenMessageSchema`. In `packages/contracts/src/signaling.check.ts`, check its inferred type against `api.d.ts`. Extend `packages/contracts/test/signaling.test.ts` with the new fixture vectors.
    - _Requirements: 4.5_
  - [x] 5.3 Wire the new members into `AppState` and `create_app`
    - In `apps/server/src/rvr_server/app.py`, add `ice_limiter`, `message_limiter_factory`, `connection_caps`, and `token_signer` to `AppState`, built once from `Settings` and the injected `Clock` (ICE limiter from two `SlidingWindowRateLimiter` instances, 30 per 60 s and 10 per 10 s by default). Pass them to the ICE and signaling router factories.
    - In `apps/server/tests/support/apps.py`, extend `make_app` with a test signing secret, test-friendly limits, `app_env` (default `production`), and `trusted_proxy` parameters.
    - _Requirements: 4.1, 8.1, 9.1, 10.1, 11.1_
  - [ ] 5.4 Harden `apps/server/src/rvr_server/routers/signaling.py`
    - Add the `token` query parameter. Keep the Origin check unchanged and pre-accept. Resolve Client_IP. When the id is held and the token is missing, invalid, expired, or bound to another id, accept then immediately close with 1008 and the fixed reason `"participant id in use"` (the same for a lost `try_register` race). Then `caps.try_acquire` with accept-then-close 1008 and reason `"maximum number of users exceeded"` when a cap is exceeded.
    - After accept, enqueue the first `TokenMessage` and start `_reissue_loop` (new token every half Token_Lifetime, driven by `AppState.clock`). Build one `TokenBucket` per connection and close with 1008 and reason `"message rate limit exceeded"` on the first breach, before `hub.route`.
    - In the `finally` block, cancel the reissue task and the writer, then `hub.unregister(connection)` and `caps.release(client_ip)`. Close reasons are fixed literals and never contain the token.
    - Implement the held-id takeover flow of the design ("Held-id takeover"): when the id is held and the token is valid and bound to it, do the cap accounting (transfer the slot when the old connection has the same Client_IP, otherwise `try_acquire` and, only on success, release the old slot), call `hub.replace`, then after `ws.accept()` close the old socket with 1008 and `REPLACED_REASON` under a 2 s `asyncio.wait_for`, suppressing errors. There is no `await` between the held check and `hub.replace`. Drop any frame from a connection whose `replaced` flag is set before `hub.route`, and release a cap slot in `finally` only when `connection.slot_held` is true.
    - Depends on task 5.10.
    - _Requirements: 4.1, 4.4, 6.1, 6.2, 6.3, 6.4, 6.7, 6.8, 6.9, 6.10, 9.3, 9.4, 10.3, 10.4, 13.2_
  - [ ]* 5.5 Write property test for token reissue
    - **Property 72: Reissue precedes expiry**
    - File: `apps/server/tests/test_prop_72_token_reissue.py`
    - **Validates: Requirements 4.1, 4.4**
  - [ ]* 5.6 Write property test for Participant_Id binding
    - **Property 73: Participant_Id binding**
    - File: `apps/server/tests/test_prop_73_participant_binding.py`
    - Refusals are accept-then-close 1008 with reason `"participant id in use"`, not a pre-accept 403.
    - Extend the model to takeovers: held id plus a valid bound token is admitted, the old connection is closed with reason `"replaced by a new connection"`, receives no later routed message, and the hub holds exactly one connection per id after every operation. Wrong-id, expired, invalid, and missing tokens leave the holder unchanged.
    - **Validates: Requirements 6.1, 6.2, 6.3, 6.4, 6.8, 6.9, 6.10**
  - [ ]* 5.7 Write property test for the signaling message rate limit
    - **Property 76: Signaling Message_Rate_Limit**
    - File: `apps/server/tests/test_prop_76_message_rate_limit.py`
    - **Validates: Requirements 9.1, 9.2, 9.3, 9.4**
  - [ ]* 5.8 Write property test for connection caps
    - **Property 77: Connection_Cap invariant and release**
    - File: `apps/server/tests/test_prop_77_connection_caps.py`
    - Include takeover operations (same and different Client_IP, refused takeover at a full per-IP cap) and assert the replaced connection's later close releases nothing.
    - **Validates: Requirements 6.10, 10.1, 10.2, 10.3, 10.4**
  - [ ]* 5.9 Write example tests for signaling 1008 cases
    - Extend `apps/server/tests/test_signaling.py` and `apps/server/tests/test_app.py` using `tests/support/asgi.py`: token message delivered on connect, held id with no, invalid, or expired token accepted then closed with 1008 and reason `"participant id in use"`, valid token on reconnect accepted, wrong-id token closed the same way, per-IP cap (sixth connection from one IP with the default of 5) and global cap closed with 1008 and the cap reason, slot freed after close, first message over the limit closes with 1008, unchanged Origin refusal (403), and no token text in any close reason. Change the "valid token on reconnect accepted" case to the takeover case: the old connection is still open, the new connection is accepted and receives a `SESSION_TOKEN`, the old connection is closed with 1008 and reason `"replaced by a new connection"`, and a message sent to the id afterwards reaches the new connection only. Add a takeover from a different Client_IP at a full per-IP cap (refused with the cap reason, old connection still open and still routed) and a late frame from the replaced connection that is not routed.
    - Update the existing duplicate-id test `test_duplicate_id_rejected_and_reconnect_after_close` in `apps/server/tests/test_signaling.py`: it now expects the handshake to be accepted and the connection closed with 1008 and reason `"participant id in use"` instead of a pre-accept 403. The Origin 403 tests (`test_disallowed_origin_is_refused`, and the Origin test in `test_app.py`) stay unchanged.
    - _Requirements: 4.1, 6.1, 6.2, 6.3, 6.4, 6.7, 6.8, 6.9, 6.10, 9.3, 10.3, 10.4_
  - [x] 5.10 Add the takeover operation to `apps/server/src/rvr_server/hub.py` and `models/signaling.py`
    - Add `REPLACED_REASON = "replaced by a new connection"` next to `WS_POLICY_VIOLATION` in `apps/server/src/rvr_server/models/signaling.py`.
    - Add `client_ip`, `slot_held`, `replaced`, and an optional `close` callback to `Connection`. Add `SignalingHub.get(participant_id)` and `SignalingHub.replace(participant_id) -> tuple[Connection, Connection] | None` exactly as in the design: synchronous, marks the old connection `replaced`, swaps the registry entry, and closes the registry sessions of the id. `try_register` is unchanged.
    - Do not close the socket inside the hub. The route does it (task 5.4).
    - _Requirements: 6.8, 6.9, 6.10_
  - [ ]* 5.11 Write tests for the takeover operation
    - File: `apps/server/tests/test_hub_replace.py` (new): `replace` on an unheld id returns `None`; on a held id returns `(new, old)` with `old.replaced` set, one connection per id, messages routed to the new connection only, the registry sessions of the id closed (same effect as `unregister`), a later `unregister(old)` a no-op, and `try_register` still returns `None` for a held id.
    - Cap-slot transfer tests in `apps/server/tests/test_ratelimit.py`: same-IP takeover leaves the `ConnectionCaps` counters unchanged, different-IP takeover moves one slot, and the replaced connection's `finally` does not release (via the `slot_held` flag).
    - _Requirements: 6.8, 6.9, 6.10_

- [ ] 6. `/ice` authentication and rate limiting
  - [ ] 6.1 Change `apps/server/src/rvr_server/routers/ice.py`
    - Take `ice_limiter`, `token_signer`, and `trusted_proxy`. Order: resolve Client_IP, apply the ICE rate limit (429, `Retry-After`, no TURN call), then verify `Authorization: Bearer <token>` against `participantId` (401 with the fixed body `{"detail": "invalid or expired session token"}` for every cause), then return the unchanged `IceServersResponse`. No token or TURN credential is logged.
    - _Requirements: 7.1, 7.2, 7.3, 7.4, 7.5, 8.1, 8.3, 8.4, 8.5, 8.6_
  - [ ]* 6.2 Write property test for `/ice` ordering and response
    - **Property 74: `/ice` response is a total function of rate-limit state and token validity, checked in that order**
    - File: `apps/server/tests/test_prop_74_ice_auth_and_rate_limit.py`
    - **Validates: Requirements 7.1, 7.2, 7.3, 7.4, 8.1, 8.3, 8.4, 8.5**
  - [ ]* 6.3 Write property test for ICE rate limit window recovery
    - **Property 75: ICE_Rate_Limit window recovery**
    - File: `apps/server/tests/test_prop_74_ice_auth_and_rate_limit.py` (same file as Property 74, additional cases)
    - **Validates: Requirements 8.2, 8.6**
  - [ ]* 6.4 Write property test for secret exclusion
    - **Property 79: Secret exclusion from every observable surface**
    - File: `apps/server/tests/test_prop_79_secret_exclusion.py`
    - Cover log events, `/ice` and error response bodies, and WebSocket close reasons.
    - **Validates: Requirements 2.6, 4.6, 6.3, 7.5, 13.1, 13.2**
  - [ ]* 6.5 Write example tests for `/ice` responses
    - Update `apps/server/tests/test_security_ice.py`: 401 fixed body is byte-identical for missing, malformed, expired, and wrong-participant tokens and has no `iceServers`; 429 carries `Retry-After` and makes no TURN provider call; 200 shape is unchanged with a valid token; forged `X-Forwarded-For` is ignored while `trusted_proxy` is false.
    - _Requirements: 7.2, 7.3, 7.4, 8.3, 8.4, 8.5, 11.2_

- [ ] 7. Checkpoint - server complete
  - Ensure all tests pass, ask the user if questions arise.

- [ ] 8. Web client
  - [ ] 8.1 Add token storage and send it on signaling reconnect
    - Create `apps/web/src/session/session-token.ts` with get/set/clear for `{token, expiresAt}` in `sessionStorage` under `rvr.sessionToken`, replacing any earlier value.
    - In `apps/web/src/session/signaling-client.ts`, handle a `SESSION_TOKEN` message (validate with `TokenMessageSchema` from `@rvr/contracts`), store it, expose an `onToken` callback and a promise for the first token, and add `token` as a second query parameter on (re)connect when one is stored. Pass the 1008 close reason from `ev.reason` to the existing Reflector Message path so cap and rate-limit refusals show the dialog. Treat a 1008 close with a non-empty reason as terminal: status `failed`, no retry, `failureReason` is the reason text. A 1008 with an empty reason keeps the existing retry cap of 5. Add `REPLACED_REASON = 'replaced by a new connection'` and handle it before the generic branch: a 1008 close with that reason is terminal with status `closed`, `failureReason` stays `null`, no retry, queue cleared, retry counters reset, and `onRefusal` / `reflectorMessage()` are not called (no dialog).
    - Add a separate counter of consecutive 1006 closes that happen before the socket opens, per Participant_Id, reset when a socket opens. On the fifth consecutive failure stop retrying, set status `failed`, and show the Reflector Message dialog with the fixed message `"Could not connect to the signaling server."`.
    - Update existing reconnection tests in `apps/web/src/session/signaling-client.test.ts` that close with 1006 more than 5 times in a row, so they still pass under the new cap.
    - _Requirements: 6.11, 10.5, 10.6, 10.7, 12.1, 12.2, 12.3_
  - [ ] 8.2 Send the Bearer token on `/ice` and handle 401 and 429
    - In `apps/web/src/session/ice-client.ts`, attach `Authorization: Bearer <stored token>`. A 401 or 429 response returns `null` through the existing `!res.ok` branch, which keeps the STUN-only fallback and the TURN hint message.
    - _Requirements: 12.4, 12.5_
  - [ ] 8.3 Order signaling before `/ice` in `apps/web/src/app/compose.ts`
    - Wait for the first `SESSION_TOKEN` (or a short timeout) before the first `fetchRuntimeTurn` call in normal mode. Demo Mode keeps making no signaling, `/ice`, or token requests.
    - _Requirements: 12.1, 12.6_
  - [ ]* 8.4 Write property test for token pass-through
    - **Property 80: Token pass-through on the web client**
    - File: `apps/web/src/session/session-token.property.test.ts`
    - **Validates: Requirements 12.2, 12.3, 12.4**
  - [ ]* 8.5 Write unit tests for the client behavior
    - Extend `apps/web/src/session/signaling-client.test.ts` (token stored and replaced, `token` query parameter on reconnect, 1008 reason reaches the Reflector Message, a 1008 with a non-empty reason makes exactly one attempt and fails without retry, a 1008 with an empty reason still retries up to 5 times, the reason `"participant id in use"` shows the dialog once without retry, 5 consecutive 1006 closes stop retrying and show `"Could not connect to the signaling server."`, and the 1006 count resets after a socket opens, and a 1008 close with reason `"replaced by a new connection"` makes exactly one attempt, ends in status `closed` with `failureReason` null, never calls `onRefusal`, and shows no Reflector Message dialog), add `ice-client` tests (Bearer header, 401 and 429 return `null`), and extend the Demo Mode test that asserts no network requests so it also covers token handling.
    - _Requirements: 6.11, 10.5, 10.6, 10.7, 12.2, 12.3, 12.4, 12.5, 12.6_

- [ ] 9. Test fixtures, e2e, and schemathesis
  - [ ] 9.1 Update the live-server and e2e configuration
    - In `apps/web/playwright.config.ts`, set `APP_ENV=development`, a fixed test `SIGNING_SECRET`, `CONNECTION_CAP_PER_IP=10`, `ICE_RATE_LIMIT_PER_MIN=1000`, and `ICE_RATE_LIMIT_BURST=100` in the server `webServer` env, and add `--no-access-log` to the server command. The raised cap (default is 5) keeps parallel specs and the three-context refusal test in `apps/web/e2e/call.spec.ts` from hitting a cap refusal that would hide the slot-full dialog. Defaults stay unchanged.
    - In `apps/server/tests/support/live_server.py` and `apps/server/tests/integration/conftest.py`, start the live server with `APP_ENV=development` and a test `SIGNING_SECRET`. Update `apps/server/tests/integration/test_live_server.py` so `/ice` calls send a token obtained from the signaling connection, and change `test_duplicate_participant_id_is_rejected` there to expect an accepted handshake followed by a 1008 close with reason `"participant id in use"` (no `InvalidStatus` 403).
    - Make any schemathesis-based tests build the app with `make_app(app_env="development")`.
    - Update `docs/e2e-web.md` with the new server environment.
    - _Requirements: 1.4, 12.7, 15.2_
  - [ ]* 9.2 Write live-server integration tests for the hardened flow
    - In `apps/server/tests/integration/test_live_server.py`: token delivered over a real WebSocket, `/ice` returns 401 without a token and 200 with it, and the per-IP cap closes the third connection with 1008.
    - _Requirements: 4.1, 7.1, 7.2, 7.4, 10.3, 12.7_

- [ ] 10. Deployment configuration and documentation
  - [ ] 10.1 Update deploy config files
    - Add `--no-access-log` to the `CMD` in `apps/server/Dockerfile` and set `access_log: False` in `uvicorn_options()` of `apps/server/src/rvr_server/__main__.py`, so the `token` query parameter never reaches an access log line. Check any start command in `render.yaml` or `fly.toml` that bypasses the Dockerfile CMD.
    - In `apps/server/fly.toml` and `render.yaml`, set `APP_ENV=production` and `TRUSTED_PROXY=true`, and comment that `SIGNING_SECRET` is a platform secret (`fly secrets set`, Render secret env var) and is never committed.
    - _Requirements: 1.5, 11.7, 14.3_
  - [ ] 10.2 Document the settings and the security notes in `docs/deploy-server.md`
    - Document `APP_ENV`, `SIGNING_SECRET`, `TRUSTED_PROXY`, Token_Lifetime, the ICE rate limit, the message rate limit, and the connection caps with defaults, plus that docs paths return 404 in production, that the access log is disabled so the `token` query parameter is not logged, and that `uv run python -m rvr_server` defaults to `APP_ENV=development` (set `APP_ENV=production` explicitly, with `SIGNING_SECRET` and `TURN_SHARED_SECRET` rather than static TURN, to test production behaviour locally). Mention the same in `.env.example`.
    - Add a short "Security notes" section that states the residual risk (a caller can claim a participant id that no connection holds or whose Session_Token has expired) and that the Origin allowlist is a browser-only control, not authentication.
    - _Requirements: 1.4, 6.5, 6.6, 14.1, 14.4_
  - [ ]* 10.3 Write a test for deploy config and documentation
    - Add `apps/server/tests/test_deploy_config.py`: parse `apps/server/fly.toml` and `render.yaml` for `APP_ENV=production` and `TRUSTED_PROXY=true`, assert no `SIGNING_SECRET` value is committed in either, and assert `docs/deploy-server.md` and `apps/server/.env.example` mention every new setting and the two security statements.
    - _Requirements: 11.7, 14.1, 14.2, 14.3, 14.4_

- [ ] 11. Final checkpoint - full verification
  - Run `uv run ruff check .`, `uv run ruff format --check .`, `uv run mypy`, `uv run pytest` in `apps/server`; `pnpm gen:contracts` then confirm `git diff --exit-code -- packages/contracts`; `pnpm typecheck`, `pnpm lint`, `pnpm test`; `pnpm audit:deps` reports 0 failures; the `verify-no-secrets` test passes; the e2e suite passes against the Development_Mode server. Ensure all tests pass, ask the user if questions arise.
  - _Requirements: 3.7, 12.7, 13.3, 15.1, 15.2, 15.4, 15.5, 15.6_

## Notes

- Tasks marked with `*` are optional and can be skipped for a faster MVP.
- Checkpoints follow the settings and app factory group (3), the server groups (7), and the end (11).
- Property 75 shares its test file with Property 74. Property 80 is TypeScript-only.
- Origin remains a browser-only control. The accepted residual risk is documented in task 10.2.

## Task Dependency Graph

```json
{
  "waves": [
    { "id": 0, "tasks": ["1.1", "4.1", "4.4"] },
    { "id": 1, "tasks": ["1.2", "2.1", "4.3", "4.2", "4.5", "4.6"] },
    { "id": 2, "tasks": ["1.3", "1.4", "1.5", "2.2", "2.3", "4.7", "5.1"] },
    { "id": 3, "tasks": ["5.2", "5.3", "5.10"] },
    { "id": 4, "tasks": ["5.4", "5.11", "6.1", "8.1"] },
    { "id": 5, "tasks": ["5.5", "5.6", "5.7", "5.8", "5.9", "6.2", "6.4", "6.5", "8.2"] },
    { "id": 6, "tasks": ["6.3", "8.3", "8.4"] },
    { "id": 7, "tasks": ["8.5", "9.1", "10.1"] },
    { "id": 8, "tasks": ["9.2", "10.2"] },
    { "id": 9, "tasks": ["10.3"] }
  ]
}
```
