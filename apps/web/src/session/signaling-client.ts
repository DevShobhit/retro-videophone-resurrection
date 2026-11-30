import {
  SignalErrorSchema,
  SignalMessageSchema,
  TokenMessageSchema,
  type SignalError,
  type SignalMessage,
} from '@rvr/contracts/signaling';
import type { Clock } from '@rvr/core/clock';
import { reflectorMessage } from '@rvr/core/desktop';
import { reflectorStore } from '../stores/reflectorStore';
import type { SessionSignaling } from './session-manager';
import { getSessionToken, setSessionToken, type StoredSessionToken } from './session-token';

/** Close codes sent by the Signaling_Server. */
export const WS_INVALID_PAYLOAD = 1007;
export const WS_POLICY_VIOLATION = 1008;
/** Error codes carried in `ERROR` frames. */
export const ERR_SPOOFED_SENDER = 4403;
export const ERR_UNKNOWN_PARTICIPANT = 4404;

export const BACKOFF_BASE_MS = 1_000;
export const BACKOFF_MAX_MS = 30_000;
export const MAX_QUEUED_MESSAGES = 64;
/** Default number of consecutive 1008 closes tolerated before the client gives up. */
export const DEFAULT_MAX_POLICY_RETRIES = 5;

/** Close reason the server sends to a connection displaced by a takeover (Requirement 6.8). */
export const REPLACED_REASON = 'replaced by a new connection';
/** Consecutive 1006 closes before the socket opens that the client tolerates (Requirement 10.7). */
export const MAX_HANDSHAKE_FAILURES = 5;
export const SIGNALING_UNREACHABLE_MESSAGE = 'Could not connect to the signaling server.';

export type SignalingStatus = 'connecting' | 'open' | 'reconnecting' | 'closed' | 'failed';

/** Subset of the browser `WebSocket` used here. */
export interface WebSocketLike {
  onopen: (() => void) | null;
  onmessage: ((ev: { data: unknown }) => void) | null;
  onclose: ((ev: { code: number; reason?: string }) => void) | null;
  onerror: (() => void) | null;
  send(data: string): void;
  close(code?: number): void;
}

export interface SignalingClientOptions {
  /** Base URL of the Signaling_Server, for example `wss://host` or `wss://host/signal`. The client adds the `/signal` path when missing and `participantId`. */
  url: string;
  participantId: string;
  clock: Clock;
  createSocket(url: string): WebSocketLike;
  /** Returns a number in [0, 1). Defaults to no jitter so the delay is deterministic. */
  random?: () => number;
  /**
   * Consecutive 1008 closes (origin rejected or duplicate participant id) allowed before the
   * client fails. Defaults to {@link DEFAULT_MAX_POLICY_RETRIES}. Other closes are never capped.
   */
  maxPolicyRetries?: number;
  /** Receives the text for the Reflector Message dialog on a 1008 close. Defaults to the reflector store. */
  onRefusal?: (message: string) => void;
}

export interface SignalingClient extends SessionSignaling {
  /** True while the client is waiting to reconnect or reconnecting (Requirement 23.5). */
  readonly reconnecting: boolean;
  readonly status: SignalingStatus;
  /** Close code of the most recent close, or null. */
  readonly lastCloseCode: number | null;
  /** User-visible reason once the status is `failed`, otherwise null. */
  readonly failureReason: string | null;
  connect(): void;
  close(): void;
  onStatus(handler: (status: SignalingStatus) => void): () => void;
  /** Called with each `SESSION_TOKEN` the server issues (after it is stored). */
  onToken(handler: (token: StoredSessionToken) => void): () => void;
  /** Resolves with the first token received by this client. Never rejects; callers add their own timeout. */
  readonly firstToken: Promise<StoredSessionToken>;
  /** Latest stored token for this participant id, or null. */
  currentToken(): StoredSessionToken | null;
  /** Server `ERROR` frames (4403, 4404). They never reach `onMessage`. */
  onError(handler: (error: SignalError) => void): () => void;
}

/** Delay before reconnect attempt number `attempt` (0-based): 1 s, 2 s, 4 s, ... capped at 30 s. */
export function backoffDelay(attempt: number, random: () => number = () => 0): number {
  const exp = Math.min(BACKOFF_MAX_MS, BACKOFF_BASE_MS * 2 ** Math.min(attempt, 16));
  // Up to 20 % extra jitter, still within the cap.
  return Math.min(BACKOFF_MAX_MS, Math.round(exp * (1 + 0.2 * random())));
}

export function signalingUrl(base: string, participantId: string, token?: string | null): string {
  const url = new URL(base);
  // VITE_SIGNALING_URL is documented as a bare host (`wss://<host>`); the server route is /signal.
  if (url.pathname === '' || url.pathname === '/') url.pathname = '/signal';
  url.searchParams.set('participantId', participantId);
  if (token) url.searchParams.set('token', token);
  return url.toString();
}

export function createSignalingClient(opts: SignalingClientOptions): SignalingClient {
  const { clock, participantId } = opts;
  const random = opts.random ?? (() => 0);
  const messageHandlers = new Set<(msg: SignalMessage) => void>();
  const statusHandlers = new Set<(status: SignalingStatus) => void>();
  const errorHandlers = new Set<(error: SignalError) => void>();
  const maxPolicyRetries = opts.maxPolicyRetries ?? DEFAULT_MAX_POLICY_RETRIES;
  const tokenHandlers = new Set<(token: StoredSessionToken) => void>();
  let resolveFirstToken: (token: StoredSessionToken) => void = () => undefined;
  const firstToken = new Promise<StoredSessionToken>((resolve) => {
    resolveFirstToken = resolve;
  });
  const queue: string[] = [];
  let socket: WebSocketLike | null = null;
  let retryTimer: number | null = null;
  let attempt = 0;
  let status: SignalingStatus = 'closed';
  let lastCloseCode: number | null = null;
  let stopped = true;
  let failureReason: string | null = null;
  // Consecutive 1008 closes. Reset by a successful open or by any non-1008 close.
  let policyCloses = 0;
  // Consecutive 1006 closes before the socket opened. Reset when a socket opens.
  let handshakeFailures = 0;

  const setStatus = (next: SignalingStatus): void => {
    if (status === next) return;
    status = next;
    for (const h of [...statusHandlers]) h(next);
  };

  const detach = (ws: WebSocketLike): void => {
    ws.onopen = null;
    ws.onmessage = null;
    ws.onclose = null;
    ws.onerror = null;
  };

  const flush = (ws: WebSocketLike): void => {
    while (queue.length > 0) {
      const next = queue.shift();
      if (next !== undefined) ws.send(next);
    }
  };

  const handleFrame = (data: unknown): void => {
    if (typeof data !== 'string') return;
    let json: unknown;
    try {
      json = JSON.parse(data);
    } catch {
      return;
    }
    if (typeof json === 'object' && json !== null && (json as { type?: unknown }).type === 'SESSION_TOKEN') {
      const tok = TokenMessageSchema.safeParse(json);
      if (tok.success) {
        const value = { token: tok.data.token, expiresAt: tok.data.expiresAt };
        setSessionToken(participantId, value);
        resolveFirstToken(value);
        for (const h of [...tokenHandlers]) h(value);
      }
      return;
    }
    const msg = SignalMessageSchema.safeParse(json);
    if (msg.success) {
      for (const h of [...messageHandlers]) h(msg.data);
      return;
    }
    if (typeof json === 'object' && json !== null && (json as { type?: unknown }).type === 'ERROR') {
      const err = SignalErrorSchema.safeParse(json);
      if (err.success) for (const h of [...errorHandlers]) h(err.data);
    }
    // Anything else is invalid and ignored.
  };

  const scheduleRetry = (): void => {
    setStatus('reconnecting');
    const delay = backoffDelay(attempt, random);
    attempt += 1;
    retryTimer = clock.schedule(delay, () => {
      retryTimer = null;
      open();
    });
  };

  function open(): void {
    const ws = opts.createSocket(
      signalingUrl(opts.url, participantId, getSessionToken(participantId)?.token),
    );
    socket = ws;
    let opened = false;
    const fail = (reason: string): void => {
      stopped = true;
      queue.length = 0;
      failureReason = reason;
      setStatus('failed');
    };
    ws.onopen = () => {
      if (socket !== ws) return;
      opened = true;
      attempt = 0;
      policyCloses = 0;
      handshakeFailures = 0;
      setStatus('open');
      flush(ws);
    };
    ws.onmessage = (ev) => {
      if (socket === ws) handleFrame(ev.data);
    };
    ws.onerror = () => {
      // A close event always follows. The close handler decides what happens next.
    };
    ws.onclose = (ev) => {
      if (socket !== ws) return;
      detach(ws);
      socket = null;
      lastCloseCode = ev.code;
      const reason = ev.reason ?? '';
      const show = opts.onRefusal ?? reflectorStore.getState().show;
      if (!stopped && ev.code === WS_POLICY_VIOLATION && reason === REPLACED_REASON) {
        // A newer connection for this id took over. No dialog and no retry (Requirement 6.11).
        stopped = true;
        queue.length = 0;
        attempt = 0;
        policyCloses = 0;
        handshakeFailures = 0;
        failureReason = null;
        setStatus('closed');
        return;
      }
      const refusal = reflectorMessage({ kind: 'closed', code: ev.code, reason });
      if (refusal !== null && !stopped) show(refusal);
      policyCloses = ev.code === WS_POLICY_VIOLATION ? policyCloses + 1 : 0;
      handshakeFailures = ev.code === 1006 && !opened ? handshakeFailures + 1 : 0;
      if (stopped) {
        setStatus('closed');
      } else if (ev.code === WS_POLICY_VIOLATION && reason.length > 0) {
        // Cap, rate limit or held id: retrying cannot help.
        fail(reason);
      } else if (handshakeFailures >= MAX_HANDSHAKE_FAILURES) {
        show(SIGNALING_UNREACHABLE_MESSAGE);
        fail(SIGNALING_UNREACHABLE_MESSAGE);
      } else if (ev.code === WS_INVALID_PAYLOAD) {
        // The server rejected a frame we sent. Retrying would repeat the fault.
        stopped = true;
        queue.length = 0;
        failureReason = 'The signaling server rejected an invalid message.';
        setStatus('failed');
      } else if (policyCloses >= maxPolicyRetries) {
        // Origin rejected or participant id still in use. Retrying forever will not help.
        stopped = true;
        queue.length = 0;
        failureReason =
          'The signaling server keeps rejecting this connection (origin not allowed or participant already connected).';
        setStatus('failed');
      } else {
        // Below the 1008 cap a duplicate participant after an unclean drop can clear on its own.
        scheduleRetry();
      }
    };
  }

  return {
    get reconnecting() {
      return status === 'reconnecting';
    },
    get status() {
      return status;
    },
    get lastCloseCode() {
      return lastCloseCode;
    },
    get failureReason() {
      return failureReason;
    },
    connect() {
      if (!stopped) return;
      stopped = false;
      attempt = 0;
      policyCloses = 0;
      handshakeFailures = 0;
      failureReason = null;
      setStatus('connecting');
      open();
    },
    close() {
      stopped = true;
      queue.length = 0;
      if (retryTimer !== null) {
        clock.cancel(retryTimer);
        retryTimer = null;
      }
      const ws = socket;
      socket = null;
      if (ws !== null) {
        detach(ws);
        ws.close(1000);
      }
      setStatus('closed');
    },
    send(msg) {
      const parsed = SignalMessageSchema.safeParse(msg);
      if (!parsed.success) throw new Error('Invalid signaling message');
      if (stopped) return; // closed or failed: drop
      const text = JSON.stringify(parsed.data);
      if (status === 'open' && socket !== null) {
        socket.send(text);
        return;
      }
      if (queue.length >= MAX_QUEUED_MESSAGES) queue.shift();
      queue.push(text);
    },
    onMessage(handler) {
      messageHandlers.add(handler);
      return () => void messageHandlers.delete(handler);
    },
    onStatus(handler) {
      statusHandlers.add(handler);
      return () => void statusHandlers.delete(handler);
    },
    onToken(handler) {
      tokenHandlers.add(handler);
      return () => void tokenHandlers.delete(handler);
    },
    firstToken,
    currentToken() {
      return getSessionToken(participantId);
    },
    onError(handler) {
      errorHandlers.add(handler);
      return () => void errorHandlers.delete(handler);
    },
  };
}
