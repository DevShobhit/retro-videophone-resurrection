# Design Document

## Overview

This feature closes three findings in the Server: an unauthenticated and unlimited `/ice` endpoint, an unauthenticated signaling WebSocket with no message or connection limits, and API documentation served by default in production.

The design adds:

- An `app_env` setting (`APP_ENV`, default `production`) that gates Startup_Validation and API_Docs_Paths exposure.
- A Session_Token: an HMAC-SHA256-signed, participant-bound, time-limited token issued by the Signaling_Server over the existing WebSocket and required by `/ice`.
- Two new rate limiters built on the existing `SlidingWindowRateLimiter`/`Clock` primitives: one for `/ice` per Client_IP, one (a token bucket) for inbound signaling messages per connection.
- Connection caps (per-IP and global) enforced in the signaling router before any message is routed.
- A `Client_IP` resolver that is proxy-aware only when `TRUSTED_PROXY=true`.
- No new third-party dependency: token signing uses `hmac`, `hashlib`, `secrets`, and `base64` from the standard library, matching the existing `TurnProvider` implementations in `turn.py`.

The feature touches `apps/server/src/rvr_server/{settings.py, app.py, hub.py, middleware.py, contracts.py, routers/ice.py, routers/signaling.py}`, adds `rvr_server/tokens.py` and `rvr_server/clientip.py`, adds a `Token_Message` to `models/signaling.py`, and makes matching changes in `apps/web/src/session/{signaling-client.ts, ice-client.ts}` and `packages/contracts`.

### Residual risk and scope (carried from requirements)

Participant_Id stays client-chosen. A Session_Token only proves "the Signaling_Server issued this token for this id within the last Token_Lifetime seconds"; it does not reserve an id against future claims once the token expires or the holder disconnects. The `Origin` header check remains a browser-only control, unchanged by this feature, and is documented as such in `docs/deploy-server.md` (Requirement 6.5, 6.6, 14.4).

## Decisions

This section records the open points named in the task, with the chosen design and why.

### Token format

```
base64url(json_payload) + "." + base64url(HMAC-SHA256(signing_secret, base64url(json_payload)))
```

`json_payload` is the compact JSON object `{"pid": "<participant_id>", "exp": <unix_seconds:int>, "v": 1}` with sorted keys and no whitespace, encoded with `base64.urlsafe_b64encode` and no padding (`=` stripped, restored on decode). `v` is the token format version, reserved for a future change; v1 is the only version this design issues or accepts.

Rationale:
- JSON keeps the payload self-describing and lets the server reject malformed tokens by catching `ValueError`/`KeyError`/`UnicodeDecodeError` from a single decode-and-parse step, matching Requirement 5.5 ("reject ... without raising an unhandled exception").
- Signing over the base64url-encoded payload (not the raw JSON bytes) avoids any ambiguity from JSON key ordering or whitespace affecting the signature, and keeps the signed material a simple ASCII string, consistent with `HmacTurnProvider`'s `hmac.new(secret, username.encode(), hashlib.sha1)` pattern in `turn.py` (this design uses SHA-256 per Requirement 4.2).
- A single dot-joined string is a convenient `Authorization: Bearer <token>` value and a convenient WebSocket query parameter or first-message field (see "Token transport" below), with no further escaping needed since base64url is URL- and header-safe.
- No third-party JWT library is added (Requirement 15.3); the format is deliberately simpler than JWT (no header segment, no algorithm negotiation — HMAC-SHA256 is the only algorithm, avoiding the classic JWT "alg: none" class of bugs).

```python
# rvr_server/tokens.py (shape; see Components and Interfaces for the full module)
@dataclass(frozen=True)
class TokenPayload:
    participant_id: str
    expires_at: int  # unix seconds

def issue(secret: SecretStr, participant_id: str, now_s: float, lifetime_s: int) -> str: ...
def verify(secret: SecretStr, token: str, participant_id: str, now_s: float) -> TokenPayload | None: ...
```

### Clock injection

`issue` and `verify` take `now_s: float` (epoch seconds) rather than reading `time.time()` themselves, matching the existing injectable-clock convention (`Clock.now_ms()` in `clock.py`, `now_s: Callable[[], float] = time.time` already a parameter of `create_ice_router`). The signaling router and the token-reissue loop use `AppState.clock.now_ms() / 1000` so a `ManualClock` drives both the rate limiters and the token lifecycle deterministically in tests.

### Constant-time comparison

`verify` recomputes the expected signature and compares with `hmac.compare_digest(expected_sig_bytes, presented_sig_bytes)`, never `==`. This is a code-level requirement (prework: not meaningfully property-testable, since correct and incorrect signatures are expected to differ only in *that* they mismatch, not in *how long* the test suite takes to observe it) and is verified by a single unit test asserting `hmac.compare_digest` is used (via a source check or by patching `hmac.compare_digest` and asserting it is called) rather than by timing.

### Re-issue timing

While a signaling connection is open, the Signaling_Server schedules a reissue at half the Token_Lifetime (default 150 s for a 300 s lifetime) after each issuance, using `Clock.sleep_ms`/a loop task per connection — the same pattern as a `_pump` writer task in `routers/signaling.py`. Reissuing at half-life rather than "just before expiry" leaves a full half-lifetime of margin for the message to be delivered and for the client to store it before the old token expires, tolerating reconnect gaps and slow clients (Requirement 4.4). The loop stops when the connection's writer task is cancelled (same `finally` block that already cancels `writer`).

### Token_Message (new contract type)

```python
class TokenMessage(WireModel):
    type: Literal["SESSION_TOKEN"] = "SESSION_TOKEN"
    token: str
    expires_at: int  # unix seconds, camelCase `expiresAt` on the wire
```

Chosen name: `SESSION_TOKEN` for the wire `type` discriminant (not reusing `SignalType`, since this is a server-to-client-only control message, never routed through `SignalingHub.route`), `TokenMessage` for the Python/TypeScript model name, matching `SignalError`'s pattern of a sibling message type sent outside the `SignalMessage` union. It is serialized the same way as `SignalError` today: `connection.enqueue(msg.model_dump_json(by_alias=True))` straight onto the outbound queue, so it shares the existing single-writer `_pump` and backpressure/overflow behavior.

Contract regeneration: `TokenMessage` is added next to `SignalError` in `contracts.signaling_components()`'s model list and gets fixture vectors in `_valid_vectors()`/`_invalid_vectors()` (one valid token message, one with a non-integer `expiresAt`, one with a wrong `type` literal), so `signaling.schema.json`, the OpenAPI components, and the vectors all pick it up through the existing `pnpm gen:contracts` path with no change to `contracts.py`'s control flow. `packages/contracts/src/signaling.ts` gets a hand-written `TokenMessageSchema` (same hand-written-zod convention as `SignalMessageSchema`), and `signaling.check.ts` is extended to check `TokenMessageSchema`'s inferred type against the regenerated `api.d.ts`.

### Token transport on reconnect and on `/ice`

**Signaling (WebSocket):** the token is sent as a query parameter, `token`, alongside the existing `participantId` query parameter: `GET /signal?participantId=<id>&token=<token>`.

Rationale: browsers cannot set arbitrary headers on a WebSocket handshake (no `Authorization` header is possible from `new WebSocket(url)`), and `Sec-WebSocket-Protocol` is a comma-separated token list meant for subprotocol negotiation — overloading it with a credential is non-standard and several proxies/CDNs log or alter that header. A query parameter is the same mechanism FastAPI's `WebSocket` route already uses for `participantId` (`Query(alias="participantId")`), so the server-side change is a second `Query` parameter of the same kind, and no new client-side transport layer is needed. The cost is that query strings appear in uvicorn access log lines (`GET /signal?participantId=...&token=...`). Mitigation, in three layers:

1. The access log is turned off on every start path: `--no-access-log` in the `Dockerfile` CMD (production starts uvicorn from the CLI, which applies uvicorn's default log config, so `log_config=None` alone does not cover it), `access_log: False` in `uvicorn_options()` of `rvr_server/__main__.py`, and `--no-access-log` in the Playwright server command. Today only `__main__.py` sets `log_config=None`; the Dockerfile and Playwright commands do not, so this is a real change, covered by task 10.1.
2. The redaction processor (`logging.py`) is extended to scrub any string matching the Session_Token shape (two base64url segments joined by one dot) from every structured log event regardless of field, so a token that reaches a log line (for example a traceback echoing the connection URL) is still redacted.
3. Close reasons are built from fixed literal strings, never from the inbound URL (Requirement 6.3).

**`/ice` (HTTP):** `Authorization: Bearer <token>`, the standard mechanism for a bearer credential on an HTTP request, consistent with Requirement 7.1. This keeps the token out of the `/ice` URL and therefore out of any access log.

### Client retry behaviour for 1008 closes

The web client (`signaling-client.ts`) retries up to `DEFAULT_MAX_POLICY_RETRIES = 5` consecutive 1008 closes with backoff, because a duplicate participant id after an unclean drop can clear by itself. That reasoning does not hold for a Connection_Cap refusal or a Message_Rate_Limit breach: retrying five times into the same cap only adds load and delays the dialog. Intended behaviour:

- A 1008 close that carries a non-empty reason (the server sends only four after accept: `"maximum number of users exceeded"`, `"message rate limit exceeded"`, `"participant id in use"`, and `"replaced by a new connection"`) is terminal. For the first three the client shows the Reflector Message dialog once, sets status `failed`, and does not retry; `failureReason` is the server's reason text. The fourth is terminal without a dialog (see the `"replaced by a new connection"` bullet below).
- A 1008 close with an empty reason keeps today's behaviour (retry, capped at 5): this covers the existing queue-overflow close in `_pump`, which closes with 1008 and no reason.
- A held id with a missing, invalid, expired, or wrong-id token is accepted and then closed with 1008 and the fixed reason `"participant id in use"`, so the client shows the Reflector Message dialog with that text and does not retry (Requirements 6.3, 10.6). This replaces the earlier pre-accept 403 for this case only.
- Origin refusals stay pre-accept HTTP 403. A browser reports them as close code 1006 with no reason, so they follow the generic retry path and never reach the 1008 counter.
- Reconnect cap for 1006 (Requirement 10.7): the client counts consecutive 1006 closes that happen before the socket opens, per Participant_Id, and resets the count when a socket opens. On the fifth consecutive failure it stops retrying, sets status `failed`, and shows the Reflector Message dialog with the fixed message `"Could not connect to the signaling server."`. This bounds retries for a client whose `sessionStorage` was cleared and whose id is still held, and for a persistent Origin refusal. The 1008-with-empty-reason retry cap of 5 is a separate counter.
- A 1008 close with the reason `"replaced by a new connection"` (Requirement 6.8) is terminal and is **not** shown in the Reflector Message dialog (Requirement 6.11). The caller reconnected from another connection (for example after a network blip, or from a second tab with the same stored token), so a refusal dialog would be wrong and a retry would evict the newer connection and start a takeover loop between the two. The client sets status `closed` (the existing disconnected state, `failureReason` stays `null`, `lastCloseCode` is 1008), clears the retry counters, queues nothing, and does not call `onRefusal`. The check compares `ev.reason` to the shared constant `REPLACED_REASON` in `signaling-client.ts` before the generic non-empty-reason branch and before `reflectorMessage()`. The stored Session_Token is kept, because the newer connection keeps reissuing tokens for the same id into the same `sessionStorage` when both tabs share it, and the user can reconnect explicitly from the Connect dialog.
- Existing tests that drop with `1008` and an empty reason keep passing. Existing reconnection tests that close with 1006 more than 5 times must be updated in the same task, since they now end in `failed`. New tests cover the non-empty-reason case and the 1006 cap (tasks 8.1, 8.5).

Note: the existing `4404` is an `ERROR` frame error code (unknown participant), not a close code. Queue overflow closes with 1008 and no reason.

### Held-id takeover (`SignalingHub.replace`)

Today `SignalingHub.try_register` returns `None` for any held id, so a reconnect with a valid token (Requirement 6.2) cannot succeed while the old connection is still registered, for example after a network blip before the server notices the dead socket. The hub gains a separate operation instead of a `takeover=True` flag, so `try_register` keeps its "never evicts" contract and existing callers cannot evict by accident:

```python
REPLACED_REASON = "replaced by a new connection"   # models/signaling.py, next to WS_POLICY_VIOLATION

class Connection:
    # existing fields ...
    client_ip: str | None = None     # set by the route when it acquires a cap slot
    slot_held: bool = False          # True while this connection owns one ConnectionCaps slot
    replaced: bool = False           # set by SignalingHub.replace

class SignalingHub:
    def replace(self, participant_id: str) -> tuple[Connection, Connection] | None:
        """Atomically swap in a new connection for a held id: returns (new, old), or None if not held.

        Synchronous (no await), so on the single asyncio event loop no other coroutine observes
        a state between the steps below.
        """
        old = self._connections.get(participant_id)
        if old is None:
            return None
        new = Connection(participant_id, self._max_queue)
        old.replaced = True                              # 1. stop routing from the old connection
        self._connections[participant_id] = new          # 2. route to the new connection from now on
        for session_id in self._registry.sessions_for(participant_id):
            self._registry.close(session_id)             # 3. same teardown as unregister
        return new, old
```

`SignalingHub` also gains a read-only `get(participant_id) -> Connection | None` for the route to read the holder's `client_ip`.

Atomicity: `replace` contains no `await`, and the route runs the whole decision (held check, token verify, cap accounting, `replace`) without an `await` between the held check and the swap, so no other connect, route, or unregister can run in between on the event loop. This also removes the `try_register` race for the takeover path: the route does not call `try_register` when the id is held and the token is valid. If the id is not held at the check, the route calls `try_register` as before, and a `None` there (a concurrent connect won) is still refused with `"participant id in use"`.

Why `replace` closes the sessions itself: `unregister(old)` is a no-op once the dict entry points to the new connection (it checks `self._connections.get(pid) is not connection`), which is correct, but it would then also skip the teardown. Closing the sessions in `replace` gives the replaced connection the same effect as an ordinary close: the registry stops accepting messages for those sessions, and the remote peer ends the call through its own Peer_Connection loss handling within 10 seconds (Requirement 1.6 of the product spec), exactly as when a connection closes today (Requirement 6.9). No new frame is sent to the peer.

Route flow for a held id (`routers/signaling.py`), all steps before the first `await` being synchronous:

1. `token_signer.verify(token, participant_id, now)` is valid and the id is held → takeover path. Invalid, missing, expired, or wrong-id token → refusal `"participant id in use"` as before.
2. Cap accounting (Requirement 6.10), using the old connection's recorded `client_ip`:
   - Same Client_IP as the old connection: the new connection takes over the old slot. The route sets `new.client_ip = client_ip`, `new.slot_held = True`, and `old.slot_held = False`, with no call to `ConnectionCaps`. The counters are unchanged, so no free per-IP or global slot is needed.
   - Different Client_IP: the route calls `caps.try_acquire(client_ip)` for the new connection. On failure it closes the new connection with `"maximum number of users exceeded"` and leaves the old connection fully intact (no takeover). On success it releases the old slot (`caps.release(old.client_ip)`, `old.slot_held = False`) and sets `new.slot_held = True`.
3. `hub.replace(participant_id)` swaps the connections (returns `(new, old)`; if it returns `None` because the old connection unregistered in the meantime, which cannot happen without an `await` but is handled anyway, fall back to `try_register`).
4. First `await`: accept the new socket, enqueue its `TokenMessage`, start its writer and reissue tasks. Then close the old socket with `await asyncio.wait_for(old_close(), timeout=2.0)` where `old_close` sends close code 1008 with reason `REPLACED_REASON`, suppressing `TimeoutError` and any exception. The old socket may be dead (that is the reason for the takeover), so the new connection never depends on this close completing. The old route's own `finally` then runs: it cancels its tasks, calls `hub.unregister(old)` (no-op), and releases a cap slot only if `old.slot_held` is true, which it is not.

Order of effects, as observed by the rest of the server: (a) the old connection can no longer route (`replaced` is checked before every `hub.route` call in the receive loop, so an in-flight inbound frame from the old socket is dropped, not routed with the id as sender); (b) its cap slot is released or transferred; (c) the new connection is registered and receives every message addressed to the id from the next event-loop turn; (d) the close frame is sent to the old socket. The close frame being last matters because it is the only step that can block or fail.

The old connection reaches its close through a per-connection callback: the route stores `connection.close = lambda code, reason: ws.close(code=code, reason=reason)` after accept, and `replace`'s caller invokes `old.close`. A `Connection` that has not been accepted yet (race window between `try_register` and `accept`) has `close = None`, and the caller skips the close; its route then ends through the `replaced` check in the receive loop (which returns immediately) and the `finally` block.

`ConnectionCaps` itself is unchanged. The slot flag on `Connection` makes `release` idempotent per connection, which Property 77 relies on: for any sequence including takeovers, each connection releases at most the slot it owns.

### E2E server limits

The Playwright suite opens several browser contexts from one IP (`call.spec.ts` opens three for the refusal test of product Requirement 2.5). The default per-IP cap is 5, which would fit three contexts, but parallel specs and repeated reconnects from the same IP can exceed it, and a cap refusal would hide the slot-full dialog the test expects. The e2e `webServer` env therefore sets `CONNECTION_CAP_PER_IP=10` and generous ICE limits (`ICE_RATE_LIMIT_PER_MIN=1000`, `ICE_RATE_LIMIT_BURST=100`). Defaults are not changed. The cap tests in `tests/integration/test_live_server.py` start their own live server with a low cap.

### `/ice` authentication and rate-limit ordering

The route applies the ICE_Rate_Limit first (Requirement 8.5), then verifies the Session_Token (Requirement 7.1–7.4):

1. Resolve `Client_IP`.
2. `limiter.try_acquire(client_ip)` on the ICE limiter. On `Rejected`, return 429 with `Retry-After` and make no TURN call, before touching the `Authorization` header at all.
3. Parse `Authorization: Bearer <token>`; call `tokens.verify(signing_secret, token, participant_id, now_s)`. On any failure (missing header, malformed, bad signature, expired, wrong participant), return 401 with the fixed body `{"detail": "invalid or expired session token"}`, identical for every cause, and no `iceServers` field.
4. On success, build `IceServersResponse` exactly as today.

### ICE_Rate_Limit as two limiters

"30 requests per 60 seconds with a burst of 10" is modeled as **two independent `SlidingWindowRateLimiter` instances** sharing one `Clock`, both keyed by `Client_IP` (not participant id, since the rate limit must apply before authentication and an unauthenticated caller has no verified identity yet):

- `ice_sustained = SlidingWindowRateLimiter(limit=30, clock=clock, window_ms=60_000)`
- `ice_burst = SlidingWindowRateLimiter(limit=10, clock=clock, window_ms=10_000)`

A request is accepted only if **both** `try_acquire(client_ip)` calls return `Allowed`; if either returns `Rejected`, the request is rejected and `Retry-After` is the larger of the two `retry_after_sec` values. This reuses `SlidingWindowRateLimiter` unmodified (Requirement 8.1's "using the Rate_Limiter") rather than adding a new limiter class, and composing two independent sliding windows is the simplest way to express "a sustained rate and a shorter burst allowance" without changing the limiter's semantics (it already supports an arbitrary `window_ms`). The 10-second burst window is a design choice (not stated in the requirement, which only gives a request count): it is short enough that 10 requests in 10 s is a real burst allowance distinct from the 60 s sustained rate, and long enough that a page load's handful of `/ice` calls (initial + a few retries) never trips it under normal use.

### Signaling Message_Rate_Limit as a token bucket

"10 messages per second sustained, burst of 20" is a token bucket (not a sliding window): a per-connection bucket holds up to `burst=20` tokens, starts full, refills continuously at `rate=10` tokens/second, and each inbound message consumes one token. A message that arrives when the bucket is empty breaches the limit.

```python
@dataclass
class TokenBucket:
    capacity: int
    rate_per_s: float
    clock: Clock
    tokens: float = field(init=False)
    _last_ms: float = field(init=False)

    def __post_init__(self) -> None:
        self.tokens = float(self.capacity)
        self._last_ms = self.clock.now_ms()

    def try_take(self) -> bool:
        now = self.clock.now_ms()
        elapsed_s = (now - self._last_ms) / 1000.0
        self._last_ms = now
        self.tokens = min(self.capacity, self.tokens + elapsed_s * self.rate_per_s)
        if self.tokens < 1.0:
            return False
        self.tokens -= 1.0
        return True
```

Rationale: a sliding window counts *all* events in a trailing interval and is a poor fit for "sustained rate + burst," because the burst allowance and the sustained rate would need two independent windows exactly like `/ice` above — workable, but a signaling connection's message cadence (one offer, a handful of ICE candidates, chat lines) is bursty by nature, and a token bucket's continuous refill is the conventional model for "allow bursts, then settle to a steady rate" without the SlidingWindowRateLimiter's O(window) deque bookkeeping per message on a hot path. `TokenBucket` lives in `ratelimit.py` beside `SlidingWindowRateLimiter`, is `Clock`-injected the same way, and is **not** used for `/ice` (Requirement 8.2 explicitly calls for the existing Rate_Limiter there) — the two limiter shapes are deliberately different because the two call patterns differ (request bursts from one client's IP vs. message bursts on one connection).

On the first message that returns `try_take() == False`, the signaling router closes the connection with code 1008 and stops iterating `ws.iter_text()` (Requirement 9.3); the message that triggered the breach is not routed (checked before `hub.route`).

### Connection caps: accept-then-close vs close-before-accept

The cap check happens **after** `await ws.accept()`, closing with code 1008 immediately afterward when a cap is exceeded — the same pattern the route already uses for the origin check and `try_register` today, which also close after accepting having first rejected before accept only for the origin header (because `ws.close()` before `.accept()` on Starlette produces an HTTP 403 to the browser's WebSocket handshake, surfacing as a connection error the client's `onerror`/`onclose` handler sees as a low-level failure, not a clean 1008 close).

Concretely, today's flow:
```python
if not origin_allowed(...):
    await ws.close(code=WS_POLICY_VIOLATION)   # before accept -> HTTP 403
    return
connection = hub.try_register(participant_id)
if connection is None:
    await ws.close(code=WS_POLICY_VIOLATION)   # before accept -> HTTP 403 (changing, see below)
    return
...
await ws.accept()
```

Both existing before-accept closes yield HTTP 403 today, and the existing `websockets` client test (`test_app.py::test_signaling_origin_check`, `tests/integration/test_live_server.py::test_disallowed_origin_is_refused`) asserts exactly that (`InvalidStatus` with `response.status_code == 403`). The browser's native `WebSocket` cannot distinguish a 403 at the handshake from any other failed handshake: it only ever sees a `close` event with code `1006` (abnormal closure) and no reason, per the WebSocket spec and `signaling-client.ts`'s existing handling (`ev.code`/`ev.reason` are whatever the browser reports, and 1006 is not treated as the capped-retry `WS_POLICY_VIOLATION` case; it falls into the generic `scheduleRetry()` branch today).

Requirement 10.5, however, requires the Videophone_App to show the Reflector_Message_Dialog **with the refusal reason** for a cap rejection — which is only possible if the close carries an application code and reason, i.e. **after accept**. The same holds for a held participant id: a browser would only see 1006 and could never show the reason. The design therefore keeps only the Origin refusal before accept (unchanged, still 403 at the handshake) and performs the held-id refusal (Requirement 6.3) and the new cap check after accept, closing with `code=1008` and a fixed `reason=` string. Held id with a missing, invalid, expired, or wrong-id token, and the lost-race case where `try_register` returns `None`, both close with `"participant id in use"`. The reason never includes the token. This changes the existing duplicate-id tests that expect HTTP 403 (see tasks 5.9 and 9.1); the Origin 403 tests are unchanged.

```python
await ws.accept()
if not caps.try_acquire(client_ip):
    await ws.close(code=WS_POLICY_VIOLATION, reason="maximum number of users exceeded")
    caps.release(client_ip)  # no-op if try_acquire never incremented; see Components
    return
```

Cap checks, held-id refusal, and rate-limit closes are all ordered after `accept` and before the first `hub.route`.

```python
await ws.accept()
if not caps.try_acquire(client_ip):
    await ws.close(code=WS_POLICY_VIOLATION, reason="maximum number of users exceeded")
    caps.release(client_ip)  # no-op if try_acquire never incremented; see Components
    return
```

`reflectorMessage()` in `packages/core/src/desktop.ts` already renders any non-empty 1008 reason verbatim (existing Property, "reflector message" test), so no web-side change beyond ensuring the reason text is read from `ev.reason`, which `signaling-client.ts` already does.

### Release of cap slots on disconnect

`SignalingHub.unregister(connection)` already runs in the route's `finally` block for every path that reaches `hub.try_register`. The per-IP and global counters are released there as well, in the same `finally`, regardless of whether the connection reached `ws.accept()` — concretely, caps are acquired in `try_register`'s caller (the route) immediately before `await ws.accept()`, and released in the same `finally` that calls `hub.unregister`, so a connection that is rejected after accept (duplicate id discovered late, token invalid) still releases its cap slot. See Components for the exact acquire/release pair.

### Client IP resolver

```python
def resolve_client_ip(
    peer: str | None, headers: Mapping[str, str], trusted_proxy: bool
) -> str | None:
    if not trusted_proxy:
        return peer
    fly = headers.get("fly-client-ip")
    if fly is not None and _is_ip(fly):
        return fly
    xff = headers.get("x-forwarded-for")
    if xff is not None:
        for candidate in reversed([h.strip() for h in xff.split(",")]):
            if _is_ip(candidate):
                return candidate
    return peer
```

`Fly-Client-IP` takes priority over `X-Forwarded-For` per Requirement 11.3–11.4 (Fly.io sets `Fly-Client-IP` itself at the edge, which is harder for a client to spoof than an arbitrary `X-Forwarded-For` hop count; Render and a generic reverse proxy only set `X-Forwarded-For`). The right-most entry of `X-Forwarded-For` is used (Requirement 11.4) because that is the hop closest to the trusted proxy itself (each proxy appends, it does not prepend) — the right-most entry is the one the *directly connected*, trusted hop recorded, whereas earlier entries are client-asserted and unverifiable by this server. Any header value that fails `_is_ip` (using `ipaddress.ip_address`, accepting both IPv4 and IPv6) is skipped in favor of the next fallback, ending at the socket peer address (Requirement 11.6). This function is pure and allocation-light, used for both HTTP requests (`/ice`) and the WebSocket handshake (`ws.client`, `ws.headers`).

### `APP_ENV`-dependent app factory

`create_app` reads `settings.app_env` and passes `docs_url=None, redoc_url=None, openapi_url=None` to `FastAPI(...)` only when `app_env == "production"`; in development the three URLs keep FastAPI's defaults (`/docs`, `/redoc`, `/openapi.json`). `SecurityHeadersMiddleware` already special-cases `_DOCS_PATHS` by omitting the CSP header; this design makes that omission conditional on `app_env == "development"` as well — the middleware is constructed with the resolved `app_env` (a plain `str`, not the full `Settings`, to keep the middleware's constructor minimal and independently testable) — so Requirement 3.5 ("standard CSP on every path, including `/docs` and `/redoc`, in production") holds even though the paths return 404 regardless (defense in depth: a reverse proxy or cache that serves a stale cached `/docs` response in production still gets the strict CSP).

### Startup validation errors

`load_settings`/`startup` in `settings.py` gain two more post-parse checks, run only when `app_env == "production"` (mirroring the existing `key_missing`/`usable_chain` post-parse checks that already run after `Settings.model_validate`):

1. Static TURN configured (`turn_username` or `turn_credential` set) and `turn_shared_secret` not set → log `"static TURN credentials are not allowed in production"` naming `TURN_USERNAME`/`TURN_CREDENTIAL`/`TURN_SHARED_SECRET` as appropriate, then `raise SystemExit(1)`.
2. `signing_secret` missing or empty → log `"SIGNING_SECRET is required in production"` naming `SIGNING_SECRET`, then `raise SystemExit(1)`.

In development, if `signing_secret` is empty, `startup` generates one with `secrets.token_urlsafe(32)` and logs a warning (`"generated an ephemeral SIGNING_SECRET; Session_Tokens become invalid on restart"`) instead of exiting. This mirrors the existing "missing key starts Unavailable mode" warning pattern (`_log.warning("no restoration provider configured")`) rather than introducing a new error-handling shape.

### Contract generation path

Settings' default is `production`, and `_default_app()` in `contracts.py` calls `create_app()`, which runs `startup(...)`. With `APP_ENV` unset that would fail Startup_Validation (no `SIGNING_SECRET`) on CI and on contributor machines. Requirement 1.4 requires the local dev command, the Playwright e2e server, and Contract_Generation to run with `APP_ENV=development`. Each sets it in code or config so the surrounding environment needs nothing, and an explicit `APP_ENV` always wins:

- Contract_Generation: `_default_app()` in `rvr_server/contracts.py` calls `os.environ.setdefault("APP_ENV", "development")`; no `SIGNING_SECRET` is needed because development generates an ephemeral one. Doing this in Python rather than as an `APP_ENV=development` prefix in `apps/server/package.json` keeps the script cross-platform. CI's `pnpm exec turbo run gen:contracts` step therefore needs no change and Requirement 3.7 holds with `APP_ENV` unset in the job.
- Local dev command: `main()` in `rvr_server/__main__.py` calls `os.environ.setdefault("APP_ENV", "development")` before `uvicorn_options()`. Without this, `uv run python -m rvr_server` would exit 1 in production mode for a developer with no `SIGNING_SECRET`. A developer who wants production behaviour locally sets `APP_ENV=production` explicitly. `docs/deploy-server.md` and `.env.example` state this. The production start path (`Dockerfile` CMD, `uvicorn ... --factory`) does not go through `__main__` and keeps the `production` default.
- Playwright: the server `env` in `playwright.config.ts`.
- pytest: `make_app` takes `app_env` explicitly (default `production`), so tests never depend on the ambient `APP_ENV`.

### Web client changes

- `signaling-client.ts`: on receiving a `TokenMessage` (`type === 'SESSION_TOKEN'`), store `{token, expiresAt}` in `sessionStorage` under a fixed key (`rvr.sessionToken`), replacing any previous value (Requirement 12.2). `signalingUrl()` adds `token` as a second query parameter read from `sessionStorage` at connect/reconnect time (Requirement 12.3), defaulting to no `token` parameter when none is stored yet (first-ever connect, matching Requirement 6.1's unauthenticated-claim path).
- `ice-client.ts`: `fetchRuntimeTurn` reads the stored token and sends `Authorization: Bearer <token>` (Requirement 12.4); a `401` response is treated exactly like today's `!res.ok` branch (`return null`), which already drives the existing STUN-only fallback and TURN hint message (Requirement 12.5) — no new branch needed.
- `compose.ts`: no change to call order is required beyond what already exists — `createSignalingClient(...).connect()` happens before the first `fetchRuntimeTurn` call in the current flow (signaling connects, and the TURN refresh is triggered from call setup, which is always after signaling has had a chance to deliver the token) — this design adds an explicit wait for the first `TokenMessage` (or a short timeout) before the first `/ice` call is issued, implemented as a `Promise` resolved by the new `onToken` handler on `SignalingClient`, so Requirement 12.1's ordering is structural, not incidental.
- Demo Mode (`demo/runtime.ts`) is unaffected: it never calls `createSignalingClient`'s real transport and never calls `fetchRuntimeTurn`, so it issues no token-related network traffic by construction (Requirement 12.6).
- `signaling-client.ts` treats a 1008 close with a non-empty reason as terminal and stops after 5 consecutive 1006 closes with the fixed message `"Could not connect to the signaling server."` (see "Client retry behaviour for 1008 closes").
- Playwright `webServer` env gains `APP_ENV=development`, `SIGNING_SECRET=<fixed test value>`, and the raised e2e limits (see "E2E server limits") for the server entry in `playwright.config.ts`, so the e2e server starts without generating an ephemeral secret per run (keeping repeated runs deterministic is not required by the spec, but avoids a spurious warning log on every e2e run).

## Architecture

```
Browser (apps/web)                         Server (apps/server)
┌─────────────────────────┐                ┌───────────────────────────────────────────┐
│ signaling-client.ts      │  ws /signal    │ routers/signaling.py                       │
│  - stores Session_Token  │ ───────────────▶  origin check (unchanged, pre-accept)      │
│    from TokenMessage     │ ◀─ TokenMessage─  accept()                                  │
│  - sends ?token= on      │                │  connection-cap check (post-accept, 1008)  │
│    (re)connect           │                │  token-binding check for held ids (1008)   │
└───────────┬──────────────┘                │  message token-bucket per connection (1008)│
            │                               │  reissue loop: new TokenMessage at T/2      │
            │ /ice Authorization: Bearer    └───────────────┬─────────────────────────────┘
            ▼                                                │ shares
┌─────────────────────────┐                ┌─────────────────▼─────────────────────────┐
│ ice-client.ts            │  GET /ice      │ routers/ice.py                             │
│  - Bearer <token>        │ ───────────────▶  client-IP resolve -> ICE_Rate_Limit        │
└─────────────────────────┘                │  (2x SlidingWindowRateLimiter) -> verify     │
                                            │  token -> TurnProvider (unchanged)           │
                                            └───────────────┬─────────────────────────────┘
                                                              │
                                             ┌────────────────▼────────────────┐
                                             │ tokens.py   clientip.py          │
                                             │ issue/verify (HMAC-SHA256)       │
                                             │ resolve_client_ip                │
                                             └──────────────────────────────────┘
                                             ┌──────────────────────────────────┐
                                             │ ratelimit.py                     │
                                             │ SlidingWindowRateLimiter (exist.) │
                                             │ + TokenBucket (new)              │
                                             │ + ConnectionCaps (new)           │
                                             └──────────────────────────────────┘
```

`AppState` (in `app.py`) gains the new shared objects, all constructed once in `create_app` from `Settings` and the injected `Clock`:

```python
@dataclass
class AppState:
    settings: Settings
    clock: Clock
    registry: SessionRegistry
    hub: SignalingHub
    limiter: SlidingWindowRateLimiter          # existing, restoration
    ice_limiter: IceRateLimiter                # new
    message_limiter_factory: Callable[[], TokenBucket]  # new: one bucket per connection
    connection_caps: ConnectionCaps            # new
    token_signer: TokenSigner                 # new: wraps issue/verify + settings.signing_secret
    ledger: CostLedger
    adapter: Adapter | None
    turn_provider: TurnProvider
    secrets: Callable[[], list[str]]
    session: aiohttp.ClientSession | None = None
```

## Components and Interfaces

### `rvr_server/tokens.py` (new)

```python
"""Session_Token signing and verification (Requirements 4, 5). Stdlib only."""

from __future__ import annotations

import base64
import hashlib
import hmac
import json
from dataclasses import dataclass

from pydantic import SecretStr

TOKEN_VERSION = 1


@dataclass(frozen=True)
class TokenPayload:
    participant_id: str
    expires_at: int  # unix seconds


def _b64url_encode(data: bytes) -> str:
    return base64.urlsafe_b64encode(data).decode().rstrip("=")


def _b64url_decode(text: str) -> bytes:
    pad = "=" * (-len(text) % 4)
    return base64.urlsafe_b64decode(text + pad)


def _sign(secret: SecretStr, signed_part: str) -> str:
    digest = hmac.new(
        secret.get_secret_value().encode(), signed_part.encode(), hashlib.sha256
    ).digest()
    return _b64url_encode(digest)


def issue(secret: SecretStr, participant_id: str, now_s: float, lifetime_s: int) -> TokenPayload:
    """Returns the payload; callers needing the wire string use `encode`."""
    return TokenPayload(participant_id=participant_id, expires_at=int(now_s) + lifetime_s)


def encode(secret: SecretStr, payload: TokenPayload) -> str:
    body = json.dumps(
        {"pid": payload.participant_id, "exp": payload.expires_at, "v": TOKEN_VERSION},
        sort_keys=True,
        separators=(",", ":"),
    )
    signed_part = _b64url_encode(body.encode())
    return f"{signed_part}.{_sign(secret, signed_part)}"


def verify(secret: SecretStr, token: str, participant_id: str, now_s: float) -> TokenPayload | None:
    """None for every failure mode (malformed, bad signature, expired, wrong id); never raises."""
    try:
        signed_part, presented_sig = token.split(".", 1)
        expected_sig = _sign(secret, signed_part)
        if not hmac.compare_digest(expected_sig, presented_sig):
            return None
        data = json.loads(_b64url_decode(signed_part))
        if data.get("v") != TOKEN_VERSION:
            return None
        pid, exp = data["pid"], data["exp"]
        if not isinstance(pid, str) or not isinstance(exp, int):
            return None
    except (ValueError, KeyError, UnicodeDecodeError, TypeError):
        return None
    if pid != participant_id or exp <= int(now_s):
        return None
    return TokenPayload(participant_id=pid, expires_at=exp)
```

`TokenSigner` (a thin wrapper held on `AppState`) binds `secret=settings.signing_secret` and exposes `issue_and_encode(participant_id, now_s) -> tuple[TokenPayload, str]` and `verify(token, participant_id, now_s) -> TokenPayload | None`, so routers never touch `SecretStr` unwrapping directly.

### `rvr_server/clientip.py` (new)

```python
"""Client_IP resolution, trusted-proxy aware (Requirement 11)."""

from __future__ import annotations

import ipaddress
from collections.abc import Mapping


def _is_ip(value: str) -> bool:
    try:
        ipaddress.ip_address(value)
    except ValueError:
        return False
    return True


def resolve_client_ip(
    peer: str | None, headers: Mapping[str, str], trusted_proxy: bool
) -> str | None:
    if not trusted_proxy:
        return peer
    fly = headers.get("fly-client-ip")
    if fly is not None and _is_ip(fly):
        return fly
    xff = headers.get("x-forwarded-for")
    if xff:
        for candidate in reversed([h.strip() for h in xff.split(",")]):
            if _is_ip(candidate):
                return candidate
    return peer
```

Used from both `routers/ice.py` (HTTP: `request.client.host`, `request.headers`) and `routers/signaling.py` (WebSocket: `ws.client.host`, `ws.headers`).

### `rvr_server/ratelimit.py` (extended)

Adds `TokenBucket` (shown above under "Signaling Message_Rate_Limit") and:

```python
class ConnectionCaps:
    """Per-Client_IP and global concurrent-connection caps (Requirement 10)."""

    def __init__(self, per_ip: int, global_cap: int) -> None:
        self._per_ip = per_ip
        self._global_cap = global_cap
        self._lock = threading.Lock()
        self._by_ip: dict[str, int] = {}
        self._total = 0

    def try_acquire(self, client_ip: str) -> bool:
        with self._lock:
            if self._total >= self._global_cap:
                return False
            if self._by_ip.get(client_ip, 0) >= self._per_ip:
                return False
            self._by_ip[client_ip] = self._by_ip.get(client_ip, 0) + 1
            self._total += 1
            return True

    def release(self, client_ip: str) -> None:
        with self._lock:
            count = self._by_ip.get(client_ip, 0)
            if count <= 0:
                return
            if count == 1:
                del self._by_ip[client_ip]
            else:
                self._by_ip[client_ip] = count - 1
            self._total -= 1
```

`release` is a no-op (by the `count <= 0` guard) if `try_acquire` never succeeded for that connection, so the route's `finally` block can call it unconditionally without tracking whether the acquire happened — mirroring `SignalingHub.unregister`'s own "no-op if not registered" shape.

A two-limiter `IceRateLimiter` composes the sustained+burst pair described above:

```python
class IceRateLimiter:
    def __init__(self, sustained: SlidingWindowRateLimiter, burst: SlidingWindowRateLimiter) -> None:
        self._sustained = sustained
        self._burst = burst

    def try_acquire(self, client_ip: str) -> Allowed | Rejected:
        sustained = self._sustained.try_acquire(client_ip)
        burst = self._burst.try_acquire(client_ip)
        if isinstance(sustained, Allowed) and isinstance(burst, Allowed):
            return Allowed(count=sustained.count)
        retry = max(
            sustained.retry_after_sec if isinstance(sustained, Rejected) else 0,
            burst.retry_after_sec if isinstance(burst, Rejected) else 0,
        )
        return Rejected(retry_after_sec=retry)
```

Both `try_acquire` calls run even when the first already rejects, so each limiter's own window always reflects every request it saw — avoiding a bug where a request rejected by the burst limiter never counts against the sustained limiter's window (or vice versa), which would let a client alternate which limiter "sees" each request and dodge both.

### `routers/ice.py` (changed)

```python
def create_ice_router(
    provider: TurnProvider | Callable[[], TurnProvider],
    now_s: Callable[[], float] = time.time,
    *,
    ice_limiter: IceRateLimiter,
    token_signer: TokenSigner,
    trusted_proxy: bool,
) -> APIRouter:
    ...
    @router.get("/ice", response_model=IceServersResponse, response_model_by_alias=True)
    async def get_ice(
        request: Request,
        participant_id: Annotated[Id, Query(alias="participantId")],
    ) -> IceServersResponse | JSONResponse:
        client_ip = resolve_client_ip(request.client.host if request.client else None,
                                       request.headers, trusted_proxy) or "unknown"
        acquired = ice_limiter.try_acquire(client_ip)
        if isinstance(acquired, Rejected):
            return JSONResponse(
                {"detail": "rate limit exceeded"}, status_code=429,
                headers={"Retry-After": str(acquired.retry_after_sec)},
            )
        auth = request.headers.get("authorization", "")
        token = auth.removeprefix("Bearer ").strip() if auth.startswith("Bearer ") else None
        if token is None or token_signer.verify(token, participant_id, now_s()) is None:
            return JSONResponse({"detail": "invalid or expired session token"}, status_code=401)
        return IceServersResponse(ice_servers=current().ice_servers(participant_id, now_s()))
```

### `routers/signaling.py` (changed)

```python
async def signal(
    ws: WebSocket,
    participant_id: Annotated[Id, Query(alias="participantId")],
    token: Annotated[str | None, Query(alias="token")] = None,
) -> None:
    if not origin_allowed(ws.headers.get("origin"), allowed_origins):
        await ws.close(code=WS_POLICY_VIOLATION)     # pre-accept: HTTP 403, unchanged
        return
    client_ip = resolve_client_ip(ws.client.host if ws.client else None, ws.headers, trusted_proxy) or "unknown"
    # No await between the held check and the swap (see "Held-id takeover").
    old: Connection | None = None
    if hub.is_connected(participant_id):
        if token is None or token_signer.verify(token, participant_id, now_s()) is None:
            await ws.accept()                        # post-accept so the client sees the reason (6.3)
            await ws.close(code=WS_POLICY_VIOLATION, reason="participant id in use")
            return
        old = hub.get(participant_id)                # valid bound token: takeover (6.8)
    if old is not None:
        if old.client_ip != client_ip and not caps.try_acquire(client_ip):
            await ws.accept()
            await ws.close(code=WS_POLICY_VIOLATION, reason="maximum number of users exceeded")
            return                                   # old connection untouched (6.10)
        swapped = hub.replace(participant_id)
        assert swapped is not None                   # no await since the held check
        connection, old = swapped
        if old.client_ip == client_ip:
            connection.slot_held, old.slot_held = True, False   # slot transferred, counters unchanged
        else:
            caps.release(old.client_ip or "unknown")
            old.slot_held, connection.slot_held = False, True
        connection.client_ip = client_ip
    else:
        registered = hub.try_register(participant_id)  # None if a concurrent connect won the id
        if registered is None:
            await ws.accept()
            await ws.close(code=WS_POLICY_VIOLATION, reason="participant id in use")
            return
        connection = registered
        if not caps.try_acquire(client_ip):
            await ws.accept()
            await ws.close(code=WS_POLICY_VIOLATION, reason="maximum number of users exceeded")
            hub.unregister(connection)
            return
        connection.client_ip, connection.slot_held = client_ip, True
    bucket = message_limiter_factory()
    writer: asyncio.Task[None] | None = None
    reissue_task: asyncio.Task[None] | None = None
    try:
        await ws.accept()
        connection.close = lambda code, reason: ws.close(code=code, reason=reason)
        if old is not None and old.close is not None:    # last step: the only one that can block
            with contextlib.suppress(Exception):
                await asyncio.wait_for(old.close(WS_POLICY_VIOLATION, REPLACED_REASON), timeout=2.0)
        payload, encoded = token_signer.issue_and_encode(participant_id, now_s())
        connection.enqueue(TokenMessage(token=encoded, expires_at=payload.expires_at).model_dump_json(by_alias=True))
        reissue_task = asyncio.create_task(_reissue_loop(connection, token_signer, clock, lifetime_s))
        writer = asyncio.create_task(_pump(ws, connection))
        async for raw in ws.iter_text():
            if connection.replaced:                  # a late frame from a replaced connection is dropped
                return
            if not bucket.try_take():
                await ws.close(code=WS_POLICY_VIOLATION, reason="message rate limit exceeded")
                return
            try:
                msg = SignalMessage.model_validate_json(raw)
            except ValidationError:
                await ws.close(code=WS_INVALID_PAYLOAD)
                return
            result = hub.route(msg, sender=participant_id)
            if not result.ok and result.error_code is not None:
                err = SignalError(error_code=result.error_code, message=result.reason, session_id=msg.session_id)
                connection.enqueue(err.model_dump_json(by_alias=True))
    except WebSocketDisconnect:
        pass
    finally:
        if reissue_task is not None:
            reissue_task.cancel()
            with contextlib.suppress(asyncio.CancelledError, Exception):
                await reissue_task
        if writer is not None:
            writer.cancel()
            with contextlib.suppress(asyncio.CancelledError, Exception):
                await writer
        hub.unregister(connection)                   # no-op if this connection was replaced
        if connection.slot_held:                     # false for a replaced connection: its slot moved
            connection.slot_held = False
            caps.release(client_ip)
```

Note the connection-cap check happens *after* `try_register` (or as part of the takeover decision) but *before* the loop, so a capped connection never reaches `hub.route`, satisfying Requirement 10.3 ("before routing any message from it"); `caps.try_acquire` is attempted before `ws.accept()` is called in the capped branch, matching the "accept, then immediately close with a reason" shape described above — the `await ws.accept()` inside that branch is deliberate and only reached when the cap check already failed, so the socket is accepted just long enough to deliver a close frame with a reason.

### `middleware.py` (changed)

`SecurityHeadersMiddleware.__init__` takes `app_env: str`; `_DOCS_PATHS` exception to the CSP header is applied only `if path in _DOCS_PATHS and self._app_env == "development"`.

### `models/signaling.py` (changed)

Adds `TokenMessage` (shown above) and keeps it out of the `SignalMessage`/`SignalError` wire union the hub validates — it is constructed and sent directly by the signaling router, never received from a client (there is no inbound `TokenMessage` schema; a client that sends one gets `WS_INVALID_PAYLOAD` like any other unrecognized frame, since `SignalMessage.model_validate_json` will reject its `type` value).

### `settings.py` (changed)

```python
AppEnv = Literal["production", "development"]

class Settings(BaseSettings):
    ...
    app_env: AppEnv = "production"
    signing_secret: SecretStr | None = None
    token_lifetime_seconds: StrictDigitsInt = Field(300, ge=1)
    trusted_proxy: bool = False
    ice_rate_limit_per_min: StrictDigitsInt = Field(30, ge=1)
    ice_rate_limit_window_s: StrictDigitsInt = Field(60, ge=1)
    ice_rate_limit_burst: StrictDigitsInt = Field(10, ge=1)
    ice_rate_limit_burst_window_s: StrictDigitsInt = Field(10, ge=1)
    message_rate_limit_per_s: StrictDigitsInt = Field(10, ge=1)
    message_rate_limit_burst: StrictDigitsInt = Field(20, ge=1)
    connection_cap_per_ip: StrictDigitsInt = Field(5, ge=1)
    connection_cap_global: StrictDigitsInt = Field(100, ge=1)
```

`signing_secret` joins `secret_values()`. `startup()` gains the two production-only checks and the development-only ephemeral-secret generation described in "Decisions."

## Data Models

| Model | Side | Fields | Notes |
| --- | --- | --- | --- |
| `TokenPayload` | Python | `participant_id`, `expires_at` | Internal; never serialized directly, only through `encode`/the wire token string |
| `TokenMessage` | Python + TS (`WireModel`) | `type="SESSION_TOKEN"`, `token`, `expiresAt` | New signaling message, sent server→client only |
| `Allowed` / `Rejected` | Python | existing, reused by `IceRateLimiter` | unchanged shape |
| `TokenBucket` | Python | `capacity`, `rate_per_s`, internal `tokens`, `_last_ms` | One instance per open signaling connection, not shared |
| `ConnectionCaps` | Python | internal `_by_ip`, `_total` | One instance per process, shared across all connections |

## Error Handling

| Condition | Behavior |
| --- | --- |
| `APP_ENV` invalid | `SystemExit(1)`, message names `APP_ENV` (Requirement 1.3) |
| Production, static TURN vars set without `TURN_SHARED_SECRET` | `SystemExit(1)` during Startup_Validation, message names the TURN variable (2.1) |
| Production, `SIGNING_SECRET` missing/empty | `SystemExit(1)` during Startup_Validation, message names `SIGNING_SECRET` (2.2) |
| Development, `SIGNING_SECRET` missing | Ephemeral secret generated, warning logged, startup continues (2.5) |
| Request to `/docs`, `/redoc`, `/openapi.json` in production | HTTP 404 (FastAPI default for an unregistered route once `docs_url`/etc. are `None`) (3.1–3.2) |
| `/ice`: Client_IP over ICE_Rate_Limit | HTTP 429, `Retry-After: <seconds>`, no TURN call (8.3–8.4) |
| `/ice`: missing/malformed/expired/wrong-participant token | HTTP 401, fixed body `{"detail": "invalid or expired session token"}` for every cause (7.2) |
| `/ice`: valid token | HTTP 200, existing `IceServersResponse` shape (7.4) |
| Signaling: Origin not allowed | Close before accept (HTTP 403 at handshake), unchanged (6.7) |
| Signaling: requested id is held and no/invalid/expired/wrong-id token presented | Accept, then close with code 1008 and reason `"participant id in use"`; the token never appears in the reason (6.3, 6.4) |
| Web client: 5 consecutive 1006 closes for one id before the socket opens | Stop retrying, status `failed`, Reflector Message dialog with `"Could not connect to the signaling server."` (10.7) |
| Signaling: requested id is held and a valid token bound to it is presented | Takeover: old connection closed with 1008 and reason `"replaced by a new connection"`, its cap slot released or transferred, new connection registered and accepted, token reissue loop starts (6.2, 6.8, 6.9) |
| Signaling: takeover from a different Client_IP and the normal cap check fails | New connection closed with 1008 `"maximum number of users exceeded"`; old connection untouched (6.10) |
| Web client: close 1008 `"replaced by a new connection"` | Terminal, status `closed`, no retry, no Reflector Message dialog (6.11) |
| Signaling: connection would exceed a Connection_Cap | Accept, then close with code 1008 and reason `"maximum number of users exceeded"` (10.3) |
| Signaling: inbound message exceeds Message_Rate_Limit | Close with code 1008 and reason `"message rate limit exceeded"`, breaching message not routed (9.3) |
| Signaling: malformed frame (existing) | Close with code 1007, unchanged |
| Any surface (log event, HTTP error body, WS close reason): a Secret_Value would appear | Replaced with `[REDACTED]` by the existing `redact()`/`redaction_processor`, extended to cover `signing_secret`, issued Session_Tokens (matched by shape, not just by field name), and generated TURN credentials (13.1–13.2) |

Authentic video/audio paths are untouched by this feature; none of the above affects the restoration proxy's own error handling (unchanged from the product spec).

## Testing Strategy

Two halves, as in the product spec's design: Python (pytest + Hypothesis) for everything in `apps/server`, TypeScript (Vitest + fast-check) for `apps/web` and `packages/core`/`packages/contracts`. Each property below names its test file, continuing the existing `test_prop_NN_*` numbering for Python (the highest existing Python file is `test_prop_47_tracing.py`; Properties 48–67 of the product spec are TypeScript-only, so this spec starts at `test_prop_68_*` and nothing collides) and the existing bare-descriptive-name convention for Vitest property files (`*.property.test.ts`), per `structure.md`'s "Property tests are named after the design property they verify."

- **pytest + Hypothesis**: every new pure function (`tokens.issue/verify`, `clientip.resolve_client_ip`, `ratelimit.TokenBucket`, `ratelimit.ConnectionCaps`, `ratelimit.IceRateLimiter`) takes an injected `Clock` (`ManualClock` in tests) so time-dependent properties (expiry, reissue timing, window resets, bucket refill) are deterministic and run at the project's 100-example Hypothesis profile (`apps/server/tests/conftest.py`'s `"rvr"` profile, unchanged).
- **Example tests** (pytest, no Hypothesis) cover the fixed-shape cases from Requirement 15.2: production startup errors (2.1, 2.2), the 404s of Requirement 3, the 401/429 response bodies and headers of Requirements 7–8, and each 1008 case of Requirements 6, 9, 10 — reusing the existing `tests/support/asgi.py` (`http_request`, `websocket_connect`) and `tests/support/live_server.py` drivers, extending `tests/support/apps.py::make_app` with the new `AppState` members (signing secret, rate limiters, caps) defaulted to test-friendly values the same way it already defaults `restoration_provider`/`allowed_origins`.
- **schemathesis**: the existing `schemathesis==4.33.4` dependency (already in `pyproject.toml`) continues to exercise the OpenAPI schema; this only works when `/openapi.json` is served, i.e. in development mode, so schemathesis-based tests (if any are added) explicitly build the app with `app_env="development"` via `make_app(app_env="development")`, independent of the ambient `APP_ENV`.
- **Vitest + fast-check**: `signaling-client.ts` (token storage, reconnect query parameter, `onToken` ordering), `ice-client.ts` (Bearer header attachment, 401 fallback — mostly already covered, extended), and `packages/contracts/test/signaling.test.ts` (round-trip and schema-shape checks for `TokenMessageSchema` against the fixture vectors).
- **Playwright**: the existing e2e specs, including the three-context refusal test in `call.spec.ts`, are unaffected in intent; `playwright.config.ts`'s server entry gains `APP_ENV=development`, a fixed `SIGNING_SECRET`, `CONNECTION_CAP_PER_IP=10` and raised ICE limits, satisfying Requirement 12.7 and keeping `docs/e2e-web.md` accurate (updated alongside).
- **Contract check**: `pnpm gen:contracts` (run with `APP_ENV=development` per the Decisions section) regenerates `openapi.json`, `signaling.schema.json`, and the vectors including `TokenMessage`; CI's existing `git diff --exit-code -- packages/contracts` step is unchanged and will fail if a contributor forgets to regenerate after adding `TokenMessage`.
- **Dependency policy**: no new runtime dependency is added; `pnpm audit:deps` and the `rejected-packages.json` check are unaffected. `ruff`/`mypy --strict` run over the two new modules (`tokens.py`, `clientip.py`) as part of the existing `uv run ruff check .` / `uv run mypy` steps.

## Correctness Properties

*A property is a characteristic or behavior that should hold true across all valid executions of a system — essentially, a formal statement about what the system should do. Properties serve as the bridge between human-readable specifications and machine-verifiable correctness guarantees.*

This spec's properties are numbered 68–80 (continuing immediately after the product spec's Properties 1–67, of which 48–67 cover the UI and Demo Mode, in `.kiro/specs/retro-videophone-resurrection/design.md`, so the two specs share one global numbering and stay traceable together) and are also the basis for the `test_prop_NN_*` file names in `apps/server/tests`, continuing that package's existing sequence. TypeScript property tests use `*.property.test.ts` in `apps/web`/`packages/contracts`.

### Property 68: `APP_ENV` acceptance

For any string value supplied as `APP_ENV`, `load_settings` accepts it if and only if it is exactly `"production"` or `"development"`; when `APP_ENV` is absent from the environment, `app_env` is `"production"`.

**Validates: Requirements 1.1, 1.2, 1.3**

**Test location:** Python, pytest and Hypothesis, `apps/server/tests/test_prop_68_app_env.py`

### Property 69: Production Startup_Validation is a pure function of four booleans

For any combination of `app_env`, presence of static TURN variables (`TURN_USERNAME`/`TURN_CREDENTIAL`), presence of `TURN_SHARED_SECRET`, and presence of a non-empty `SIGNING_SECRET`, `startup` exits with status 1 if and only if `app_env == "production"` and (static TURN variables are present without `TURN_SHARED_SECRET`, or `SIGNING_SECRET` is absent or empty); in every other combination it returns successfully, and in development with `SIGNING_SECRET` absent it additionally generates a usable ephemeral secret.

**Validates: Requirements 2.1, 2.2, 2.3, 2.4, 2.5**

**Test location:** Python, pytest and Hypothesis, `apps/server/tests/test_prop_69_startup_validation.py`

### Property 70: API_Docs_Paths exposure and CSP exception track `app_env`, not the path alone

For any of the paths `/docs`, `/redoc`, `/openapi.json` and any `app_env`, the response status is 404 if and only if `app_env == "production"`; and for any HTTP path and any `app_env`, the response omits the Content-Security-Policy header if and only if the path is `/docs` or `/redoc` and `app_env == "development"` — every other path, in either mode, carries the standard CSP.

**Validates: Requirements 3.1, 3.2, 3.3, 3.4, 3.5**

**Test location:** Python, pytest and Hypothesis, `apps/server/tests/test_prop_70_docs_exposure.py`

### Property 71: Session_Token round trip and tamper/expiry/binding rejection

For any participant id matching the `Id` pattern, any positive token lifetime, and any time at or after issuance but before expiry, `verify(secret, encode(secret, issue(secret, pid, now, lifetime)), pid, now)` succeeds and returns the same participant id and expiry. For any such token, verification fails (returns `None`, never raises) if the time is at or after the token's expiry, if the requested participant id differs from the token's, if any byte of the signature segment is altered, if a different secret is used to verify than to sign, or if the presented string is an arbitrary byte sequence that is not a well-formed token.

**Validates: Requirements 4.2, 4.3, 5.1, 5.2, 5.3, 5.4, 5.5, 5.6**

**Test location:** Python, pytest and Hypothesis, `apps/server/tests/test_prop_71_token_roundtrip.py`

### Property 72: Reissue precedes expiry

For any token lifetime and any open-connection duration longer than that lifetime, every Session_Token delivered to the connection is issued with an expiry strictly after the issuance time of the next Session_Token delivered to it, and the gap between consecutive issuances never exceeds half the configured lifetime — so the connection is never left holding only a token that has already expired.

**Validates: Requirements 4.1, 4.4**

**Test location:** Python, pytest and Hypothesis (ManualClock), `apps/server/tests/test_prop_72_token_reissue.py`

### Property 73: Participant_Id binding

For any sequence of connect attempts and disconnects, each connect naming a participant id and optionally presenting a token (and possibly a Client_IP), a connect attempt is admitted to routing if and only if the requested id is not currently held, or it is held and the presented token is valid, unexpired, and bound to exactly that id (and the normal cap check passes when the Client_IP differs from the holder's). Every admitted connect for a held id is a takeover: the previously registered connection for that id is closed with code 1008 and the fixed reason `"replaced by a new connection"`, routes no further message, and its sessions are closed in the registry; messages addressed to the id are delivered to the new connection only. Every other combination (held id with no token, or an invalid/expired/wrong-id token) is accepted at the handshake and immediately closed with code 1008 and the fixed reason `"participant id in use"`, routes no message, leaves the holder registered and unchanged, and the close reason never contains the presented token's raw text. After every operation the hub holds exactly one connection per held id.

**Validates: Requirements 6.1, 6.2, 6.3, 6.4, 6.8, 6.9, 6.10**

**Test location:** Python, pytest and Hypothesis (model-based, extending the existing hub routing model), `apps/server/tests/test_prop_73_participant_binding.py`

### Property 74: `/ice` response is a total function of rate-limit state and token validity, checked in that order

For any Client_IP request history and any `Authorization` header value, `/ice` returns 429 whenever the Client_IP's combined sustained-and-burst allowance is exhausted, regardless of whether the `Authorization` header would otherwise be accepted or rejected; otherwise it returns 401 with the fixed body, identical across missing, malformed, expired, and wrong-participant tokens, whenever the token is not valid and bound to the requested participant id; and it returns 200 with the unchanged `IceServersResponse` shape whenever the token is valid and bound to the requested participant id and the rate limit is not exhausted. A rejected (429 or 401) response never includes `iceServers`, and no 429/401 request reaches the TURN provider.

**Validates: Requirements 7.1, 7.2, 7.3, 7.4, 8.1, 8.3, 8.4, 8.5**

**Test location:** Python, pytest and Hypothesis, `apps/server/tests/test_prop_74_ice_auth_and_rate_limit.py`

### Property 75: ICE_Rate_Limit window recovery

For any Client_IP and any request timeline, once the elapsed time since the oldest request inside the current sustained window exceeds the sustained window length (and likewise for the burst window), a subsequent request from that Client_IP is accepted again, consistent with the number of requests still counted in each window.

**Validates: Requirements 8.2, 8.6**

**Test location:** Python, pytest and Hypothesis (ManualClock), `apps/server/tests/test_prop_74_ice_auth_and_rate_limit.py` (same file as Property 74, additional cases)

### Property 76: Signaling Message_Rate_Limit

For any connection and any sequence of message arrival times, every message is routed normally as long as the token bucket (capacity = burst, refill rate = sustained rate) has at least one token at arrival; the first arrival that finds the bucket empty closes the connection with code 1008, and that message and every later message on the same connection is not routed.

**Validates: Requirements 9.1, 9.2, 9.3, 9.4**

**Test location:** Python, pytest and Hypothesis (ManualClock), `apps/server/tests/test_prop_76_message_rate_limit.py`

### Property 77: Connection_Cap invariant and release

For any sequence of connect, takeover, and disconnect operations, each tagged with a Client_IP, the number of connections simultaneously open from any one Client_IP never exceeds the configured per-IP cap and the total number of simultaneously open connections never exceeds the configured global cap; a connect operation that would violate either cap is refused before any message from it is routed; and closing a connection that was counted against a cap frees exactly one slot from that cap and from the global total. A takeover leaves the counters unchanged when the Client_IPs match, moves one slot from the old IP to the new IP otherwise (refusing without any change when the new IP is at its cap), and the replaced connection's later close releases nothing.

**Validates: Requirements 6.10, 10.1, 10.2, 10.3, 10.4**

**Test location:** Python, pytest and Hypothesis (model-based, mirrors the existing single-slot property), `apps/server/tests/test_prop_77_connection_caps.py`

### Property 78: Client_IP resolution

For any socket peer address, any optional `Fly-Client-IP` header value, any optional `X-Forwarded-For` header value (including multiple comma-separated hops and malformed entries), and any `trusted_proxy` flag: when `trusted_proxy` is false, the resolved Client_IP equals the peer address regardless of either header; when true, it equals a valid `Fly-Client-IP` value if present, else the right-most header entry in `X-Forwarded-For` that is a valid IP address, else the peer address when neither header yields a valid address.

**Validates: Requirements 11.1, 11.2, 11.3, 11.4, 11.5, 11.6**

**Test location:** Python, pytest and Hypothesis, `apps/server/tests/test_prop_78_client_ip.py`

### Property 79: Secret exclusion from every observable surface

For any Secret_Value (a signing secret, an issued Session_Token, a TURN shared secret, a static TURN credential, or an HMAC-derived TURN credential) and any surface that might carry server-produced text (a structured log event, an HTTP error response body, or a WebSocket close reason), the secret's raw text and its URL-encoded and base64 forms do not appear in that surface's rendered output.

**Validates: Requirements 2.6, 4.6, 6.3, 7.5, 13.1, 13.2**

**Test location:** Python, pytest and Hypothesis, `apps/server/tests/test_prop_79_secret_exclusion.py`

### Property 80: Token pass-through on the web client

For any token string and any participant id, a `TokenMessage` received by the signaling client is stored verbatim and is the exact value later attached as the `token` query parameter on the next reconnect and as the `Authorization: Bearer` header on the next `/ice` request, until a newer `TokenMessage` replaces it.

**Validates: Requirements 12.2, 12.3, 12.4**

**Test location:** TypeScript, Vitest and fast-check, `apps/web/src/session/session-token.property.test.ts`
