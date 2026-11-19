import {
  SignalErrorSchema,
  SignalMessageSchema,
  type SignalError,
  type SignalMessage,
} from '@rvr/contracts/signaling';
import type { Clock } from '@rvr/core/clock';
import type { SessionSignaling } from './session-manager';

/** Close codes sent by the Signaling_Server. */
export const WS_INVALID_PAYLOAD = 1007;
export const WS_POLICY_VIOLATION = 1008;
/** Error codes carried in `ERROR` frames. */
export const ERR_SPOOFED_SENDER = 4403;
export const ERR_UNKNOWN_PARTICIPANT = 4404;

export const BACKOFF_BASE_MS = 1_000;
export const BACKOFF_MAX_MS = 30_000;
export const MAX_QUEUED_MESSAGES = 64;

export type SignalingStatus = 'connecting' | 'open' | 'reconnecting' | 'closed' | 'failed';

/** Subset of the browser `WebSocket` used here. */
export interface WebSocketLike {
  onopen: (() => void) | null;
  onmessage: ((ev: { data: unknown }) => void) | null;
  onclose: ((ev: { code: number }) => void) | null;
  onerror: (() => void) | null;
  send(data: string): void;
  close(code?: number): void;
}

export interface SignalingClientOptions {
  /** Base URL of the Signaling_Server, for example `wss://host/signal`. The client adds `participantId`. */
  url: string;
  participantId: string;
  clock: Clock;
  createSocket(url: string): WebSocketLike;
  /** Returns a number in [0, 1). Defaults to no jitter so the delay is deterministic. */
  random?: () => number;
}

export interface SignalingClient extends SessionSignaling {
  /** True while the client is waiting to reconnect or reconnecting (Requirement 23.5). */
  readonly reconnecting: boolean;
  readonly status: SignalingStatus;
  /** Close code of the most recent close, or null. */
  readonly lastCloseCode: number | null;
  connect(): void;
  close(): void;
  onStatus(handler: (status: SignalingStatus) => void): () => void;
  /** Server `ERROR` frames (4403, 4404). They never reach `onMessage`. */
  onError(handler: (error: SignalError) => void): () => void;
}

/** Delay before reconnect attempt number `attempt` (0-based): 1 s, 2 s, 4 s, ... capped at 30 s. */
export function backoffDelay(attempt: number, random: () => number = () => 0): number {
  const exp = Math.min(BACKOFF_MAX_MS, BACKOFF_BASE_MS * 2 ** Math.min(attempt, 16));
  // Up to 20 % extra jitter, still within the cap.
  return Math.min(BACKOFF_MAX_MS, Math.round(exp * (1 + 0.2 * random())));
}

export function signalingUrl(base: string, participantId: string): string {
  const url = new URL(base);
  url.searchParams.set('participantId', participantId);
  return url.toString();
}

export function createSignalingClient(opts: SignalingClientOptions): SignalingClient {
  const { clock, participantId } = opts;
  const random = opts.random ?? (() => 0);
  const messageHandlers = new Set<(msg: SignalMessage) => void>();
  const statusHandlers = new Set<(status: SignalingStatus) => void>();
  const errorHandlers = new Set<(error: SignalError) => void>();
  const queue: string[] = [];
  let socket: WebSocketLike | null = null;
  let retryTimer: number | null = null;
  let attempt = 0;
  let status: SignalingStatus = 'closed';
  let lastCloseCode: number | null = null;
  let stopped = true;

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
    const ws = opts.createSocket(signalingUrl(opts.url, participantId));
    socket = ws;
    ws.onopen = () => {
      if (socket !== ws) return;
      attempt = 0;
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
      if (stopped) {
        setStatus('closed');
      } else if (ev.code === WS_INVALID_PAYLOAD) {
        // The server rejected a frame we sent. Retrying would repeat the fault.
        stopped = true;
        queue.length = 0;
        setStatus('failed');
      } else {
        // Includes 1008 (duplicate participant after an unclean drop clears on its own).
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
    connect() {
      if (!stopped) return;
      stopped = false;
      attempt = 0;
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
    onError(handler) {
      errorHandlers.add(handler);
      return () => void errorHandlers.delete(handler);
    },
  };
}
