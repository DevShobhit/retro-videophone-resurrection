/**
 * Task 8.3: the first /ice fetch waits for the first SESSION_TOKEN (Requirements 12.1, 12.6).
 * Uses a fake socket and a recording fetch; the call itself is allowed to fail after /ice.
 */
import { FakeClock } from '@rvr/core/clock';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { FetchLike } from '../session/ice-client';
import type { WebSocketLike } from '../session/signaling-client';
import { createAppRuntime } from './compose';
import type { AppMediaDevices, MediaPlatform } from './types';

class FakeSocket implements WebSocketLike {
  onopen: (() => void) | null = null;
  onmessage: ((ev: { data: unknown }) => void) | null = null;
  onclose: ((ev: { code: number }) => void) | null = null;
  onerror: (() => void) | null = null;
  send(): void {}
  close(): void {}
  receive(msg: unknown): void {
    this.onmessage?.({ data: JSON.stringify(msg) });
  }
}
const tokenMsg = (token: string) => ({ type: 'SESSION_TOKEN', token, expiresAt: 4_102_444_800 });
const tick = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

function setup(firstTokenWaitMs: number) {
  const socket = new FakeSocket();
  const calls: Array<{ url: string; auth: string | undefined }> = [];
  const fetchFn: FetchLike = (url, init) => {
    calls.push({ url, auth: init?.headers?.Authorization });
    return Promise.resolve({ ok: true, json: () => Promise.resolve({ iceServers: [] }) });
  };
  const mediaDevices: AppMediaDevices = {
    getUserMedia: () => Promise.reject(new Error('no media in test')),
    enumerateDevices: () => Promise.resolve([]),
  };
  let n = 0;
  const runtime = createAppRuntime({
    env: { signalingUrl: 'wss://sig.test/signal', proxyUrl: 'https://proxy.test' },
    selfId: 'bob',
    clock: new FakeClock(1_000),
    createSocket: () => socket,
    createPeerConnection: () => {
      throw new Error('no peer connection in test');
    },
    mediaDevices,
    fetchFn,
    platform: {} as unknown as MediaPlatform,
    ui: { showMessage: vi.fn(), notify: vi.fn() },
    newSessionId: () => `s-${++n}`,
    firstTokenWaitMs,
  });
  runtime.start();
  socket.onopen?.();
  const call = async (): Promise<void> => {
    await runtime.startCall({ name: 'Carol', participantId: 'carol' }).catch(() => undefined);
    runtime.hangUp();
  };
  return { runtime, socket, calls, call };
}

describe('compose: signaling before /ice', () => {
  beforeEach(() => sessionStorage.clear());

  it('sends no /ice request before the first token, then sends it with that token', async () => {
    const { socket, calls, call } = setup(2_000);
    const pending = call();
    await tick(20);
    expect(calls).toHaveLength(0);
    socket.receive(tokenMsg('first.tok'));
    await pending;
    expect(calls).toHaveLength(1);
    expect(calls[0]?.auth).toBe('Bearer first.tok');
  });

  it('skips /ice when no token arrives within the wait (STUN-only fallback)', async () => {
    const { runtime, calls, call } = setup(30);
    await call();
    expect(calls).toHaveLength(0);
    expect(runtime.store.getState().turnHint).toBe(false);
  });

  it('uses a token that arrives after the timeout on the next call', async () => {
    const { socket, calls, call } = setup(30);
    await call();
    expect(calls).toHaveLength(0);
    socket.receive(tokenMsg('late.tok'));
    await call();
    expect(calls).toHaveLength(1);
    expect(calls[0]?.auth).toBe('Bearer late.tok');
  });

  it('uses the newest token after a re-issue', async () => {
    const { socket, calls, call } = setup(30);
    socket.receive(tokenMsg('one'));
    await call();
    socket.receive(tokenMsg('two'));
    await call();
    expect(calls.map((c) => c.auth)).toEqual(['Bearer one', 'Bearer two']);
  });
});
