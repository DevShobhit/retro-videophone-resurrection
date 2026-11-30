# Requirements Document

## Introduction

This feature hardens the Python FastAPI server of Retro Videophone Resurrection against three security findings:

1. `GET /ice` returns TURN credentials to any caller that supplies any participant identifier, with no authentication and no rate limit. Static TURN credentials give every caller the same long-lived secret.
2. The signaling WebSocket trusts the `Origin` header (which non-browser clients can forge), does not authenticate the participant identifier, and has no per-connection message rate limit or connection cap. This allows impersonation, call spam, and unbounded queue use.
3. `/docs`, `/redoc`, and `/openapi.json` are enabled by default in production.

The feature adds an environment mode (`APP_ENV`), a signed Session_Token issued by the Signaling_Server, token-protected and rate-limited `/ice`, signaling rate and connection limits, trusted-proxy client IP resolution, and production-only API documentation exposure rules. It extends the product spec in `.kiro/specs/retro-videophone-resurrection/` and stays consistent with Requirement 2 (signaling, close code 1008), Requirement 14 (secrets), Requirement 22 (ICE and TURN configuration), Requirement 23 (deployment and origin allowlist), Requirement 26 (automated tests), Requirement 27 (dependency policy), and Requirement 28 (typed contracts). The existing sliding-window rate limiter used for restoration (Requirement 15) is reused for `/ice`.

Accepted residual risk: participant identifiers stay client-chosen so Phone_Book entries remain stable. An attacker can therefore claim a participant identifier that no connection currently holds, or whose Session_Token has expired. The Origin check remains a browser-only control and is not authentication.

## Glossary

- **Server**: The Python FastAPI application in `apps/server` that hosts the Signaling_Server, the ICE_Endpoint, and the Restoration_Proxy.
- **Signaling_Server**: The component of the Server that exchanges WebRTC session descriptions and ICE candidates over the signaling WebSocket and maintains presence.
- **ICE_Endpoint**: The HTTP endpoint `GET /ice` that returns the ICE server list, including TURN credentials, to the Videophone_App.
- **Videophone_App**: The browser client application in `apps/web`.
- **Restoration_Proxy**: The Server component that calls the Restoration_Provider, as defined in the product spec.
- **App_Env**: The deployment mode of the Server, read from the `APP_ENV` environment variable into `Settings.app_env`. Its values are `production` and `development`. The default is `production`.
- **Production_Mode**: The state in which App_Env is `production`.
- **Development_Mode**: The state in which App_Env is `development`.
- **Settings**: The Server's pydantic-settings configuration object.
- **Startup_Validation**: The checks that the Server runs when it starts, before it accepts any connection.
- **Static_TURN**: TURN credentials configured with `TURN_USERNAME` and `TURN_CREDENTIAL` without `TURN_SHARED_SECRET`, giving every caller the same long-lived credential.
- **HMAC_TURN**: Time-limited TURN credentials derived from `TURN_SHARED_SECRET` with an expiry time.
- **Signing_Secret**: The secret value read from `SIGNING_SECRET` (a `SecretStr`) that signs Session_Tokens.
- **Session_Token**: A token that the Signaling_Server issues, containing a participant identifier and an expiry time, signed with HMAC-SHA256 using the Signing_Secret.
- **Token_Lifetime**: The validity period of a Session_Token. The default is 300 seconds and the value is configurable.
- **Token_Message**: The server-to-client signaling message of the new type that carries a Session_Token and its expiry time. It is defined as a pydantic model and exported through the Contracts_Package.
- **Contracts_Package**: The `packages/contracts` TypeScript package generated from the Python pydantic models.
- **Participant_Id**: The client-chosen identifier of a participant in the signaling protocol.
- **Claimed_Id**: A Participant_Id for which the Signaling_Server has issued a Session_Token.
- **Held_Id**: A Participant_Id that an open signaling connection currently holds.
- **Rate_Limiter**: The existing `SlidingWindowRateLimiter` of the Server.
- **ICE_Rate_Limit**: The per-client-IP limit on ICE_Endpoint requests. The default is 30 requests per 60 seconds with a burst of 10 requests.
- **Message_Rate_Limit**: The per-connection limit on inbound signaling messages. The default is 10 messages per second sustained with a burst of 20 messages.
- **Connection_Cap**: The limit on concurrent signaling connections. The defaults are 5 per client IP and 100 globally.
- **Trusted_Proxy**: The state in which the Server runs behind a reverse proxy it trusts, set by `TRUSTED_PROXY=true`. The default is false.
- **Client_IP**: The address that the Server attributes to a request or connection for rate limiting and connection caps.
- **Origin_Allowlist**: The configured list of origins from which the Signaling_Server accepts WebSocket connections (Requirement 23).
- **API_Docs_Paths**: The paths `/docs`, `/redoc`, and `/openapi.json`.
- **Contract_Generation**: The `pnpm gen:contracts` process that writes `openapi.json`, `signaling.schema.json`, and `src/api.d.ts`.
- **Secret_Value**: Any of the Signing_Secret, TURN credentials, `TURN_SHARED_SECRET`, restoration API keys, or a Session_Token.

## Requirements

### Requirement 1: Application Environment Mode

**User Story:** As an operator, I want the Server to default to production behavior, so that a missing setting never weakens security.

#### Acceptance Criteria

1. THE Settings SHALL provide `app_env` read from the `APP_ENV` environment variable, accepting the values `production` and `development`.
2. WHERE `APP_ENV` is not set, THE Settings SHALL set `app_env` to `production`.
3. IF `APP_ENV` has a value other than `production` or `development`, THEN THE Server SHALL exit with status 1 and print a message naming `APP_ENV`.
4. THE Server SHALL run the local development command, the Playwright end-to-end server, and Contract_Generation with App_Env set to `development` unless `APP_ENV` is already set, and `docs/deploy-server.md` SHALL state how to run the local development command in Production_Mode.
5. THE production start command SHALL disable the uvicorn access log, so that the `token` query parameter of the signaling WebSocket URL is not written to logs.

### Requirement 2: Production Startup Validation

**User Story:** As an operator, I want the Server to refuse to start with insecure production configuration, so that misconfiguration is found at deploy time.

#### Acceptance Criteria

1. WHILE the Server is in Production_Mode, IF `TURN_USERNAME` or `TURN_CREDENTIAL` is set and `TURN_SHARED_SECRET` is not set, THEN THE Server SHALL exit with status 1 during Startup_Validation and print a message naming the variable that configures Static_TURN.
2. WHILE the Server is in Production_Mode, IF `SIGNING_SECRET` is missing or empty, THEN THE Server SHALL exit with status 1 during Startup_Validation and print a message naming `SIGNING_SECRET`.
3. WHILE the Server is in Production_Mode, THE Server SHALL accept HMAC_TURN credentials only.
4. WHILE the Server is in Development_Mode, THE Server SHALL accept Static_TURN credentials.
5. WHILE the Server is in Development_Mode, IF `SIGNING_SECRET` is missing, THEN THE Server SHALL generate an ephemeral Signing_Secret at startup and log a warning that Session_Tokens become invalid on restart.
6. THE Server SHALL exclude every Secret_Value from startup error messages, warnings, and log records.

### Requirement 3: API Documentation Exposure

**User Story:** As an operator, I want the interactive API documentation and schema disabled in production, so that the API surface is not advertised to attackers.

#### Acceptance Criteria

1. WHILE the Server is in Production_Mode, THE Server SHALL create the FastAPI application with `docs_url`, `redoc_url`, and `openapi_url` set to None.
2. WHILE the Server is in Production_Mode, WHEN a client requests an API_Docs_Paths path, THE Server SHALL respond with status 404.
3. WHILE the Server is in Development_Mode, THE Server SHALL serve the API_Docs_Paths.
4. WHILE the Server is in Development_Mode, THE SecurityHeadersMiddleware SHALL apply its Content-Security-Policy exception for `/docs` and `/redoc`.
5. WHILE the Server is in Production_Mode, THE SecurityHeadersMiddleware SHALL apply the standard Content-Security-Policy to every path, including the paths `/docs` and `/redoc`.
6. WHEN Contract_Generation runs, THE Server SHALL produce an `openapi.json` identical to the `openapi.json` produced before this feature, without serving `/openapi.json`.
7. WHEN CI checks that the generated contracts are current, THE Contracts_Package check SHALL pass with App_Env unset in the CI environment.

### Requirement 4: Session Token Issuance

**User Story:** As a caller, I want the Signaling_Server to give me a signed token when I connect, so that I can prove my Participant_Id on later requests.

#### Acceptance Criteria

1. WHEN a signaling connection completes the connect handshake successfully, THE Signaling_Server SHALL send a Token_Message to that connection containing a Session_Token bound to the Participant_Id and an expiry time.
2. THE Signaling_Server SHALL sign each Session_Token with HMAC-SHA256 using the Signing_Secret over the Participant_Id and the expiry time.
3. THE Settings SHALL provide the Token_Lifetime with a default of 300 seconds and SHALL accept any positive integer number of seconds.
4. WHILE a signaling connection is open, THE Signaling_Server SHALL send a new Token_Message with a fresh Session_Token before the previous Session_Token expires.
5. THE Server SHALL define the Token_Message as a pydantic model and SHALL regenerate the Contracts_Package so that the TypeScript types include the Token_Message.
6. THE Server SHALL exclude every Session_Token from log records and error response bodies.

### Requirement 5: Session Token Verification

**User Story:** As an operator, I want tokens verified strictly, so that forged or stale tokens grant nothing.

#### Acceptance Criteria

1. WHEN the Server verifies a Session_Token, THE Server SHALL compare the computed signature with the presented signature in constant time.
2. IF a presented Session_Token has a signature that does not match, THEN THE Server SHALL reject the Session_Token as invalid.
3. IF a presented Session_Token has an expiry time that is not later than the current time, THEN THE Server SHALL reject the Session_Token as expired.
4. IF a presented Session_Token is bound to a Participant_Id other than the requested Participant_Id, THEN THE Server SHALL reject the Session_Token as invalid.
5. IF a presented Session_Token is malformed, THEN THE Server SHALL reject the Session_Token as invalid without raising an unhandled exception.
6. WHEN the Server verifies a Session_Token issued by the Server with the same Signing_Secret before its expiry time and bound to the same Participant_Id, THE Server SHALL accept the Session_Token.

### Requirement 6: Participant Identifier Binding

**User Story:** As a caller, I want my identifier protected against takeover by another caller, so that nobody impersonates me during a call.

#### Acceptance Criteria

1. WHEN a connection requests a Participant_Id that is not a Held_Id and presents no Session_Token, THE Signaling_Server SHALL accept the connection and claim the Participant_Id for it.
2. WHEN a connection requests a Claimed_Id and presents a valid unexpired Session_Token bound to that Participant_Id, THE Signaling_Server SHALL accept the connection.
3. IF a connection requests a Participant_Id that is a Held_Id and presents no Session_Token, or a Session_Token that is invalid, expired, or bound to another Participant_Id, THEN THE Signaling_Server SHALL accept the WebSocket handshake and immediately close the connection with code 1008 and the fixed reason "participant id in use".
4. THE Signaling_Server SHALL build every refusal reason from a fixed text that excludes the presented Session_Token.
5. THE Server documentation SHALL state the accepted residual risk that a caller can claim a Participant_Id that no connection holds or whose Session_Token has expired.
6. THE Server documentation SHALL state that the Origin_Allowlist check is a browser-only control and not authentication.
7. WHERE a request supplies an `Origin` header, THE Signaling_Server SHALL keep applying the Origin_Allowlist check with unchanged behavior (Requirement 23 of the product spec).
8. WHEN a connection requests a Participant_Id that is a Held_Id and presents a valid, unexpired Session_Token bound to that Participant_Id, THE Signaling_Server SHALL close the existing connection for that Participant_Id with code 1008 and the fixed reason "replaced by a new connection", release the connection-cap slot of the existing connection, and register the new connection for that Participant_Id, so that signaling messages addressed to the Participant_Id are routed to the new connection only.
9. WHEN the Signaling_Server replaces a connection under Requirement 6.8, THE Signaling_Server SHALL end the Sessions of that Participant_Id with the same teardown behavior as a closed connection (Requirement 1.6 of the product spec), and SHALL route no further message from the replaced connection.
10. WHEN a connection replaces a Held_Id under Requirement 6.8, THE Signaling_Server SHALL require no free Connection_Cap slot beyond the slot it releases when the replaced connection and the new connection have the same Client_IP, and SHALL apply the normal Connection_Cap check (Requirement 10.3) otherwise, leaving the existing connection untouched when that check refuses the new connection.
11. WHEN the Videophone_App receives a close with code 1008 and the reason "replaced by a new connection", THE Videophone_App SHALL treat the close as terminal, SHALL NOT retry the connection, SHALL NOT display the Reflector_Message_Dialog, and SHALL show the signaling connection as disconnected, because the caller reconnected from another connection.

### Requirement 7: ICE Endpoint Authentication

**User Story:** As an operator, I want TURN credentials issued only to callers with a valid session, so that the relay is not used by anonymous clients.

#### Acceptance Criteria

1. WHEN a client requests `GET /ice` for a Participant_Id, THE ICE_Endpoint SHALL require a Session_Token in the `Authorization: Bearer` header bound to the requested Participant_Id.
2. IF the Session_Token is missing, invalid, or expired, THEN THE ICE_Endpoint SHALL respond with status 401 and a fixed response body that is identical for each of the three causes.
3. IF the ICE_Endpoint responds with status 401, THEN THE ICE_Endpoint SHALL exclude TURN credentials and STUN server details beyond the fixed body from the response.
4. WHEN the Session_Token is valid and unexpired, THE ICE_Endpoint SHALL return the ICE server list with the existing response shape.
5. THE ICE_Endpoint SHALL exclude the Session_Token and TURN credentials from log records.

### Requirement 8: ICE Endpoint Rate Limiting

**User Story:** As an operator, I want `/ice` requests limited per client, so that credential issuance cannot be used for abuse.

#### Acceptance Criteria

1. THE ICE_Endpoint SHALL enforce the ICE_Rate_Limit per Client_IP using the Rate_Limiter, with defaults of 30 requests per 60 seconds and a burst of 10 requests.
2. THE Settings SHALL provide the ICE_Rate_Limit request count, window, and burst as configurable values accepting positive integers.
3. IF a Client_IP exceeds the ICE_Rate_Limit, THEN THE ICE_Endpoint SHALL respond with status 429 and a `Retry-After` header stating the number of seconds until a request is accepted.
4. IF a Client_IP exceeds the ICE_Rate_Limit, THEN THE ICE_Endpoint SHALL return no TURN credentials and SHALL make no call to a TURN provider.
5. WHEN the ICE_Endpoint evaluates a request, THE ICE_Endpoint SHALL apply the ICE_Rate_Limit before it verifies the Session_Token.
6. WHEN the rate limit window no longer contains the limit number of requests for a Client_IP, THE ICE_Endpoint SHALL accept requests from that Client_IP again.

### Requirement 9: Signaling Message Rate Limit

**User Story:** As an operator, I want a cap on message volume per connection, so that call spam and queue growth are bounded.

#### Acceptance Criteria

1. THE Signaling_Server SHALL enforce the Message_Rate_Limit on each signaling connection, with defaults of 10 messages per second sustained and a burst of 20 messages.
2. THE Settings SHALL provide the sustained rate and the burst of the Message_Rate_Limit as configurable values accepting positive integers.
3. IF a connection exceeds the Message_Rate_Limit, THEN THE Signaling_Server SHALL close the connection with code 1008 on the first breach and route no further message from that connection.
4. WHEN a connection stays within the Message_Rate_Limit, THE Signaling_Server SHALL route each message unchanged in behavior from the product spec.

### Requirement 10: Signaling Connection Caps

**User Story:** As an operator, I want caps on concurrent connections, so that one client or an attacker cannot exhaust server resources.

#### Acceptance Criteria

1. THE Signaling_Server SHALL enforce a Connection_Cap of 5 concurrent connections per Client_IP and 100 concurrent connections globally by default.
2. THE Settings SHALL provide the per-Client_IP cap and the global cap as configurable values accepting positive integers.
3. IF a new connection would exceed the per-Client_IP cap or the global cap, THEN THE Signaling_Server SHALL close the connection with code 1008 before routing any message from it.
4. WHEN a connection closes, THE Signaling_Server SHALL release its count against the per-Client_IP cap and the global cap.
5. IF a connection is refused because of a Connection_Cap, THEN THE Videophone_App SHALL display the Reflector_Message_Dialog with the refusal reason received from the Signaling_Server, as specified in Requirement 2 of the product spec, extended from duplicate identifiers and disallowed origins to Connection_Cap refusals.
6. IF the Signaling_Server closes a connection with code 1008 and a non-empty reason because of a Connection_Cap, the Message_Rate_Limit, or a Held_Id refusal (Requirement 6.3), THEN THE Videophone_App SHALL display the Reflector_Message_Dialog with that reason once and SHALL NOT retry the connection, so that the 1008 retry cap of the signaling client is not spent on a refusal that will repeat.
7. IF the signaling connection for one Participant_Id fails with close code 1006 on 5 consecutive attempts without an intervening successful connection, THEN THE Videophone_App SHALL stop retrying and SHALL display the Reflector_Message_Dialog with the message "Could not connect to the signaling server.", so that a client without a stored Session_Token does not retry a refused handshake indefinitely.

### Requirement 11: Client IP Resolution

**User Story:** As an operator, I want client addresses resolved correctly behind a proxy, so that limits apply to real clients and cannot be evaded with forged headers.

#### Acceptance Criteria

1. THE Settings SHALL provide Trusted_Proxy read from `TRUSTED_PROXY`, with a default of false.
2. WHILE Trusted_Proxy is false, THE Server SHALL determine the Client_IP from the socket peer address and SHALL ignore the `X-Forwarded-For` and `Fly-Client-IP` headers.
3. WHILE Trusted_Proxy is true, WHEN a request carries a `Fly-Client-IP` header, THE Server SHALL use the value of the `Fly-Client-IP` header as the Client_IP.
4. WHILE Trusted_Proxy is true, WHEN a request carries no `Fly-Client-IP` header and carries an `X-Forwarded-For` header, THE Server SHALL use the right-most entry of the `X-Forwarded-For` header as the Client_IP.
5. WHILE Trusted_Proxy is true, WHEN a request carries neither header, THE Server SHALL use the socket peer address as the Client_IP.
6. IF the selected header value is not a valid IP address, THEN THE Server SHALL use the socket peer address as the Client_IP.
7. THE `fly.toml` and `render.yaml` files SHALL set `TRUSTED_PROXY` to true.

### Requirement 12: Web Client Compatibility

**User Story:** As a caller, I want the application to keep working after hardening, so that calls connect as before.

#### Acceptance Criteria

1. WHEN the Videophone_App starts a Session in normal mode, THE Videophone_App SHALL connect to the Signaling_Server first and SHALL receive the Token_Message before it requests `/ice`.
2. WHEN the Videophone_App receives a Token_Message, THE Videophone_App SHALL store the Session_Token in `sessionStorage` and replace any earlier stored Session_Token.
3. WHEN the Videophone_App reconnects to the Signaling_Server, THE Videophone_App SHALL present the stored Session_Token.
4. WHEN the Videophone_App requests `/ice`, THE Videophone_App SHALL send the stored Session_Token in the `Authorization: Bearer` header.
5. IF the ICE_Endpoint responds with status 401, THEN THE Videophone_App SHALL continue with the STUN_Server only and display the TURN message of Requirement 22 of the product spec when the Peer_Connection fails.
6. WHILE Demo Mode is on, THE Videophone_App SHALL make no network requests for signaling, `/ice`, or Session_Token handling.
7. THE Playwright end-to-end suite that runs against the real Server SHALL pass with the hardened Server in Development_Mode, with the Connection_Cap and ICE_Rate_Limit settings of the end-to-end server raised so that several browser contexts from one Client_IP are not refused.

### Requirement 13: Secret and Token Confidentiality

**User Story:** As an operator, I want secrets never exposed, so that logs and error bodies cannot leak credentials.

#### Acceptance Criteria

1. THE Server SHALL apply its existing log redaction to the Signing_Secret, Session_Tokens, `TURN_SHARED_SECRET`, `TURN_CREDENTIAL`, and generated TURN credentials.
2. THE Server SHALL exclude every Secret_Value from HTTP error response bodies and WebSocket close reasons.
3. THE Server SHALL exclude every Secret_Value from the browser bundle, as verified by the existing `verify-no-secrets` test.

### Requirement 14: Configuration and Deployment Documentation

**User Story:** As an operator, I want every new setting documented, so that I can deploy securely.

#### Acceptance Criteria

1. THE `docs/deploy-server.md` file SHALL document `APP_ENV`, `SIGNING_SECRET`, `TRUSTED_PROXY`, the Token_Lifetime, the ICE_Rate_Limit, the Message_Rate_Limit, and the Connection_Cap settings with their defaults.
2. THE `apps/server/.env.example` file SHALL list `APP_ENV`, `SIGNING_SECRET`, `TRUSTED_PROXY`, and the limit settings with placeholder values and no real secret.
3. THE `fly.toml` and `render.yaml` files SHALL set `APP_ENV` to `production` and `TRUSTED_PROXY` to true, and SHALL document that `SIGNING_SECRET` is provided as a platform secret.
4. THE `docs/deploy-server.md` file SHALL state the residual risk and the Origin_Allowlist limitation of Requirement 6.

### Requirement 15: Verification and Dependency Constraints

**User Story:** As a developer, I want the hardening verified by tests and kept within project policy, so that regressions are caught.

#### Acceptance Criteria

1. THE Server test suite SHALL include property tests, each running at least 100 generated cases, for Session_Token round trip, tamper and expiry rejection, wrong-identifier rejection, Client_IP resolution, and the sliding-window limits of the ICE_Endpoint and signaling messages, named `test_prop_NN_*` in the numbering scheme chosen by the design.
2. THE Server test suite SHALL include example tests for the production startup errors of Requirement 2, the 404 responses of Requirement 3, the 401 and 429 responses of Requirements 7 and 8, and the close code 1008 cases of Requirements 6, 9, and 10.
3. THE Server SHALL implement Session_Token signing and verification with the Python standard library and SHALL add no third-party package.
4. THE Server SHALL import none of `httpx`, `huggingface_hub`, or `langsmith`.
5. THE Server SHALL pass ruff and mypy in strict mode.
6. WHEN `pnpm audit:deps` runs after this feature, THE Project_Repository SHALL report 0 failures.
