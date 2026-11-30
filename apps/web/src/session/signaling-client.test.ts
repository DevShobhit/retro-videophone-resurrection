import type { SignalMessage } from '@rvr/contracts/signaling';
import { FakeClock } from '@rvr/core/clock';
import { beforeEach, describe, expect, it } from 'vitest';
import { fetchRuntimeTurn } from './ice-client';
import { SESSION_TOKEN_KEY, getSessionToken, setSessionToken } from './session-token';
import {
  REPLACED_REASON,
  SIGNALING_UNREACHABLE_MESSAGE,
  backoffDelay,
  createSignalingClient,
  type SignalingClient,
  signalingUrl,
  type WebSocketLike,
} from './signaling-client';

class FakeSocket implements WebSocketLike {
  onopen: (() => void) | null = null;
  onmessage: ((ev: { data: unknown }) => void) | null = null;
  onclose: ((ev: { code: number; reason?: string }) => void) | null = null;
  onerror: (() => void) | null = null;
  sent: string[] = [];
  closedWith: number | undefined;
  constructor(readonly url: string) {}
  send(data: string): void {
    this.sent.push(data);
  }
  close(code?: number): void {
    this.closedWith = code;
  }
  open(): void {
    this.onopen?.();
  }
  receive(data: unknown): void {
    this.onmessage?.({ data });
  }
  drop(code = 1006, reason?: string): void {
    this.onclose?.(reason === undefined ? { code } : { code, reason });
  }
}

const msg: SignalMessage = {
  type: 'OFFER',
  sessionId: 's1',
  fromParticipant: 'alice',
  toParticipant: 'bob',
  payload: '{}',
};

function setup(extra: { maxPolicyRetries?: number; onRefusal?: (m: string) => void } = {}): {
  client: SignalingClient;
  clock: FakeClock;
  sockets: FakeSocket[];
} {
  const clock = new FakeClock();
  const sockets: FakeSocket[] = [];
  const client = createSignalingClient({
    url: 'wss://example.test/signal',
    participantId: 'alice',
    clock,
    ...extra,
    createSocket: (url) => {
      const s = new FakeSocket(url);
      sockets.push(s);
      return s;
    },
  });
  return { client, clock, sockets };
}

beforeEach(() => {
  sessionStorage.clear();
});

describe('signalingUrl', () => {
  it('adds the /signal path to a bare host and keeps an explicit path', () => {
    expect(signalingUrl('ws://127.0.0.1:8080', 'a')).toBe('ws://127.0.0.1:8080/signal?participantId=a');
    expect(signalingUrl('wss://h.test/signal', 'a')).toBe('wss://h.test/signal?participantId=a');
  });
});
describe('signaling client', () => {
  it('connects with the participantId query parameter', () => {
    const { client, sockets } = setup();
    client.connect();
    expect(sockets[0]?.url).toBe('wss://example.test/signal?participantId=alice');
    expect(client.status).toBe('connecting');
    sockets[0]?.open();
    expect(client.status).toBe('open');
  });

  it('delivers valid frames and ignores invalid ones', () => {
    const { client, sockets } = setup();
    const got: SignalMessage[] = [];
    client.onMessage((m) => got.push(m));
    client.connect();
    const s = sockets[0]!;
    s.open();
    s.receive('not json');
    s.receive(JSON.stringify({ ...msg, type: 'NOPE' }));
    s.receive(JSON.stringify({ ...msg, extra: 1 }));
    s.receive(new ArrayBuffer(2));
    s.receive(JSON.stringify(msg));
    expect(got).toEqual([msg]);
  });

  it('routes ERROR frames to onError only', () => {
    const { client, sockets } = setup();
    const msgs: SignalMessage[] = [];
    const errs: number[] = [];
    client.onMessage((m) => msgs.push(m));
    client.onError((e) => errs.push(e.errorCode));
    client.connect();
    sockets[0]?.open();
    sockets[0]?.receive(JSON.stringify({ type: 'ERROR', errorCode: 4404, message: 'x' }));
    sockets[0]?.receive(JSON.stringify({ type: 'ERROR', errorCode: 'bad', message: 'x' }));
    expect(msgs).toEqual([]);
    expect(errs).toEqual([4404]);
  });

  it('validates outgoing messages and sends valid ones', () => {
    const { client, sockets } = setup();
    client.connect();
    sockets[0]?.open();
    expect(() => client.send({ ...msg, sessionId: 'bad id!' })).toThrow();
    client.send(msg);
    expect(JSON.parse(sockets[0]!.sent[0]!)).toEqual(msg);
  });

  it('queues while disconnected and flushes after reconnect', () => {
    const { client, clock, sockets } = setup();
    client.connect();
    sockets[0]?.open();
    sockets[0]?.drop();
    expect(client.reconnecting).toBe(true);
    client.send(msg);
    clock.advance(1_000);
    expect(sockets).toHaveLength(2);
    sockets[1]?.open();
    expect(client.reconnecting).toBe(false);
    expect(sockets[1]?.sent).toHaveLength(1);
  });

  it('backs off exponentially and resets after a successful open', () => {
    const { client, clock, sockets } = setup();
    client.connect();
    sockets[0]?.drop();
    clock.advance(999);
    expect(sockets).toHaveLength(1);
    clock.advance(1);
    expect(sockets).toHaveLength(2);
    sockets[1]?.drop();
    clock.advance(1_999);
    expect(sockets).toHaveLength(2);
    clock.advance(1);
    expect(sockets).toHaveLength(3);
    sockets[2]?.open();
    sockets[2]?.drop();
    clock.advance(1_000);
    expect(sockets).toHaveLength(4);
  });

  it('caps the delay at 30 s', () => {
    expect(backoffDelay(0)).toBe(1_000);
    expect(backoffDelay(3)).toBe(8_000);
    expect(backoffDelay(50)).toBe(30_000);
    expect(backoffDelay(50, () => 0.99)).toBe(30_000);
  });

  it('retries after 1008 and records the close code', () => {
    const { client, clock, sockets } = setup();
    client.connect();
    sockets[0]?.drop(1008);
    expect(client.lastCloseCode).toBe(1008);
    clock.advance(1_000);
    expect(sockets).toHaveLength(2);
  });

  it('fails after 5 consecutive 1008 closes by default', () => {
    const { client, clock, sockets } = setup();
    client.connect();
    for (let i = 0; i < 4; i += 1) {
      sockets[i]?.drop(1008);
      expect(client.status).toBe('reconnecting');
      clock.advance(30_000);
    }
    expect(sockets).toHaveLength(5);
    sockets[4]?.drop(1008);
    expect(client.status).toBe('failed');
    expect(client.lastCloseCode).toBe(1008);
    expect(client.failureReason).toBeTruthy();
    clock.advance(120_000);
    expect(sockets).toHaveLength(5);
  });

  it('honours a configured 1008 cap', () => {
    const { client, clock, sockets } = setup({ maxPolicyRetries: 2 });
    client.connect();
    sockets[0]?.drop(1008);
    clock.advance(30_000);
    sockets[1]?.drop(1008);
    expect(client.status).toBe('failed');
    expect(sockets).toHaveLength(2);
  });

  it('resets the 1008 counter after a successful open', () => {
    const { client, clock, sockets } = setup({ maxPolicyRetries: 2 });
    client.connect();
    sockets[0]?.drop(1008);
    clock.advance(30_000);
    sockets[1]?.open();
    sockets[1]?.drop(1006);
    clock.advance(30_000);
    sockets[2]?.drop(1008);
    expect(client.status).toBe('reconnecting');
    expect(client.failureReason).toBeNull();
  });

  it('resets the 1008 counter on an intervening non-1008 close', () => {
    const { client, clock, sockets } = setup({ maxPolicyRetries: 2 });
    client.connect();
    sockets[0]?.drop(1008);
    clock.advance(30_000);
    sockets[1]?.drop(1006);
    clock.advance(30_000);
    sockets[2]?.drop(1008);
    expect(client.status).toBe('reconnecting');
    clock.advance(30_000);
    sockets[3]?.drop(1008);
    expect(client.status).toBe('failed');
  });

  it('keeps reconnecting on 1006 closes that follow a successful open', () => {
    const { client, clock, sockets } = setup();
    client.connect();
    for (let i = 0; i < 20; i += 1) {
      sockets[i]?.open();
      sockets[i]?.drop(1006);
      clock.advance(30_000);
    }
    expect(sockets).toHaveLength(21);
    expect(client.status).toBe('reconnecting');
    expect(client.failureReason).toBeNull();
  });

  it('fails after 5 consecutive 1006 handshake failures and shows the dialog once', () => {
    const shown: string[] = [];
    const { client, clock, sockets } = setup({ onRefusal: (m) => shown.push(m) });
    client.connect();
    for (let i = 0; i < 4; i += 1) {
      sockets[i]?.drop(1006);
      expect(client.status).toBe('reconnecting');
      clock.advance(30_000);
    }
    expect(shown).toEqual([]);
    sockets[4]?.drop(1006);
    expect(client.status).toBe('failed');
    expect(client.failureReason).toBe(SIGNALING_UNREACHABLE_MESSAGE);
    expect(shown).toEqual(['Could not connect to the signaling server.']);
    clock.advance(120_000);
    expect(sockets).toHaveLength(5);
  });

  it('resets the 1006 handshake counter when a socket opens', () => {
    const { client, clock, sockets } = setup();
    client.connect();
    for (let i = 0; i < 4; i += 1) {
      sockets[i]?.drop(1006);
      clock.advance(30_000);
    }
    sockets[4]?.open();
    sockets[4]?.drop(1006);
    clock.advance(30_000);
    for (let i = 5; i < 9; i += 1) {
      sockets[i]?.drop(1006);
      clock.advance(30_000);
    }
    expect(client.status).toBe('reconnecting');
    sockets[9]?.drop(1006);
    expect(client.status).toBe('failed');
  });

  it('treats 1008 with a reason as terminal and shows the dialog once', () => {
    const shown: string[] = [];
    const { client, clock, sockets } = setup({ onRefusal: (m) => shown.push(m) });
    client.connect();
    sockets[0]?.open();
    sockets[0]?.drop(1008, 'participant id in use');
    expect(client.status).toBe('failed');
    expect(client.failureReason).toBe('participant id in use');
    expect(shown).toEqual(['participant id in use']);
    clock.advance(120_000);
    expect(sockets).toHaveLength(1);
  });

  it('treats 1008 "replaced by a new connection" as closed with no dialog and no retry', () => {
    const shown: string[] = [];
    const { client, clock, sockets } = setup({ onRefusal: (m) => shown.push(m) });
    client.connect();
    sockets[0]?.open();
    client.close();
    client.connect();
    sockets[1]?.open();
    sockets[1]?.drop(1008, REPLACED_REASON);
    expect(client.status).toBe('closed');
    expect(client.failureReason).toBeNull();
    expect(client.lastCloseCode).toBe(1008);
    expect(shown).toEqual([]);
    client.send(msg);
    clock.advance(120_000);
    expect(sockets).toHaveLength(2);
  });

  it('keeps the retry cap of 5 for 1008 with an empty reason', () => {
    const { client, clock, sockets } = setup();
    client.connect();
    for (let i = 0; i < 4; i += 1) {
      sockets[i]?.drop(1008, '');
      expect(client.status).toBe('reconnecting');
      clock.advance(30_000);
    }
    sockets[4]?.drop(1008, '');
    expect(client.status).toBe('failed');
  });

  it('stops on 1007 without reconnecting', () => {
    const { client, clock, sockets } = setup();
    client.connect();
    sockets[0]?.open();
    sockets[0]?.drop(1007);
    expect(client.status).toBe('failed');
    clock.advance(60_000);
    expect(sockets).toHaveLength(1);
  });

  it('close() cancels the pending retry and closes the socket', () => {
    const { client, clock, sockets } = setup();
    client.connect();
    sockets[0]?.drop();
    client.close();
    clock.advance(60_000);
    expect(sockets).toHaveLength(1);
    expect(client.status).toBe('closed');
    client.connect();
    sockets[1]?.open();
    client.close();
    expect(sockets[1]?.closedWith).toBe(1000);
  });

  it('notifies status changes', () => {
    const { client, sockets } = setup();
    const seen: string[] = [];
    client.onStatus((s) => seen.push(s));
    client.connect();
    sockets[0]?.open();
    sockets[0]?.drop();
    expect(seen).toEqual(['connecting', 'open', 'reconnecting']);
  });
});

describe('session token', () => {
  const token = { type: 'SESSION_TOKEN', token: 'abc.def', expiresAt: 1_700_000_300 };

  it('stores a SESSION_TOKEN keyed by participant id, notifies, resolves firstToken, and keeps it out of onMessage', async () => {
    const { client, sockets } = setup();
    const seen: string[] = [];
    const msgs: SignalMessage[] = [];
    client.onToken((t) => seen.push(t.token));
    client.onMessage((m) => msgs.push(m));
    client.connect();
    sockets[0]?.open();
    sockets[0]?.receive(JSON.stringify(token));
    await expect(client.firstToken).resolves.toEqual({ token: 'abc.def', expiresAt: 1_700_000_300 });
    expect(seen).toEqual(['abc.def']);
    expect(msgs).toEqual([]);
    expect(client.currentToken()?.token).toBe('abc.def');
    expect(getSessionToken('alice')?.token).toBe('abc.def');
    expect(getSessionToken('bob')).toBeNull();
    expect(localStorage.length).toBe(0);
  });

  it('replaces an earlier token and ignores invalid token frames', () => {
    const { client, sockets } = setup();
    client.connect();
    sockets[0]?.open();
    sockets[0]?.receive(JSON.stringify(token));
    sockets[0]?.receive(JSON.stringify({ ...token, token: 'new.tok' }));
    sockets[0]?.receive(JSON.stringify({ ...token, token: 'bad', expiresAt: 'soon' }));
    expect(getSessionToken('alice')?.token).toBe('new.tok');
  });

  it('sends the stored token as the second query parameter on reconnect only when stored', () => {
    const { client, clock, sockets } = setup();
    client.connect();
    expect(sockets[0]?.url).toBe('wss://example.test/signal?participantId=alice');
    sockets[0]?.open();
    sockets[0]?.receive(JSON.stringify(token));
    sockets[0]?.drop(1006);
    clock.advance(1_000);
    expect(sockets[1]?.url).toBe('wss://example.test/signal?participantId=alice&token=abc.def');
  });

  it('does not send a token stored for another participant id and never logs it', () => {
    setSessionToken('bob', { token: 'bobs', expiresAt: 1 });
    expect(sessionStorage.getItem(SESSION_TOKEN_KEY)).not.toBeNull();
    const { client, sockets } = setup();
    client.connect();
    expect(sockets[0]?.url).toBe('wss://example.test/signal?participantId=alice');
  });
});

describe('fetchRuntimeTurn', () => {
  const ok = (body: unknown) => () => Promise.resolve({ ok: true, json: () => Promise.resolve(body) });

  it('requests /ice with participantId and returns the TURN entry', async () => {
    let requested = '';
    const turn = await fetchRuntimeTurn('https://example.test/', 'alice', (u) => {
      requested = u;
      return ok({
        iceServers: [{ urls: ['turn:t.test:3478'], username: 'u', credential: 'c' }],
      })();
    });
    expect(requested).toBe('https://example.test/ice?participantId=alice');
    expect(turn).toEqual({ urls: ['turn:t.test:3478'], username: 'u', credential: 'c' });
  });

  it('returns null for empty, invalid, failed, or throwing responses', async () => {
    expect(await fetchRuntimeTurn('https://e.test', 'a', ok({ iceServers: [] }))).toBeNull();
    expect(await fetchRuntimeTurn('https://e.test', 'a', ok({ nope: 1 }))).toBeNull();
    expect(
      await fetchRuntimeTurn('https://e.test', 'a', () =>
        Promise.resolve({ ok: false, json: () => Promise.resolve({}) }),
      ),
    ).toBeNull();
    expect(await fetchRuntimeTurn('https://e.test', 'a', () => Promise.reject(new Error('x')))).toBeNull();
  });
});
