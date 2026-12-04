/**
 * Task 19.3 integration tests: the app runtime, stores, and panels wired to a fake signaling socket,
 * peer connection, data channels, and media platform, with timing targets asserted on a FakeClock.
 * Covers Requirements 1.3, 5.1, 8.1, 9.3, 10.4, 11.4, 18.3, 20.1. Server-side offer forwarding
 * (1.2) and the real-browser call (26.4) are covered by test_live_server.py and e2e/call.spec.ts.
 */
import { levelToSegments } from '@rvr/core/desktop';
import '../panels/jsdom-polyfills';
import type { SignalMessage } from '@rvr/contracts/signaling';
import { FakeClock } from '@rvr/core/clock';
import type { Frame, ColorMode, CompressionProfile } from '@rvr/core/types';
import { allowedViewModes, compose } from '@rvr/core/view';
import { act, cleanup, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '../App';
import type { RestorationPipeline } from '../restoration/pipeline';
import type { WebSocketLike } from '../session/signaling-client';
import { useCallerIdStore } from '../stores/callerIdStore';
import { useChatStore } from '../stores/chatStore';
import { useSettingsStore } from '../stores/settingsStore';
import { createWhiteboardSync, type WbElement, type WbMessage } from '../whiteboard/sync';
import { createAppRuntime, type AppRuntime } from './compose';
import type {
  AppMediaDevices,
  AppPeerConnection,
  AudioHandlers,
  CaptureSource,
  DataChannelLike,
  MediaPlatform,
} from './types';

// Excalidraw needs a real canvas; the sync wrapper under test is independent of it.
vi.mock('../whiteboard/ExcalidrawBoard', () => ({ default: () => null }));
vi.mock('sonner', () => ({ toast: Object.assign(vi.fn(), { warning: vi.fn() }), Toaster: () => null }));

class FakeSocket implements WebSocketLike {
  onopen: (() => void) | null = null;
  onmessage: ((ev: { data: unknown }) => void) | null = null;
  onclose: ((ev: { code: number }) => void) | null = null;
  onerror: (() => void) | null = null;
  sent: SignalMessage[] = [];
  send(data: string): void {
    this.sent.push(JSON.parse(data) as SignalMessage);
  }
  close(): void {}
  receive(msg: unknown): void {
    this.onmessage?.({ data: JSON.stringify(msg) });
  }
}

class FakeChannel implements DataChannelLike {
  readyState = 'open';
  bufferedAmount = 0;
  binaryType = 'blob';
  onmessage: ((ev: { data: unknown }) => void) | null = null;
  sent: unknown[] = [];
  constructor(readonly label: string) {}
  addEventListener(): void {}
  removeEventListener(): void {}
  send(data: unknown): void {
    this.sent.push(data);
  }
  close(): void {}
}

class FakePc implements AppPeerConnection {
  onicecandidate: AppPeerConnection['onicecandidate'] = null;
  onconnectionstatechange: (() => void) | null = null;
  connectionState: AppPeerConnection['connectionState'] = 'new';
  channels: FakeChannel[] = [];
  remote: unknown = null;
  ice: unknown[] = [];
  offersCreated = 0;
  createOffer = () => {
    this.offersCreated += 1;
    return Promise.resolve({ type: 'offer' as const, sdp: 'offer-sdp' });
  };
  createAnswer = () => Promise.resolve({ type: 'answer' as const, sdp: 'answer-sdp' });
  setLocalDescription = () => Promise.resolve();
  setRemoteDescription = (d: unknown) => {
    this.remote = d;
    return Promise.resolve();
  };
  addIceCandidate = (c: unknown) => {
    this.ice.push(c);
    return Promise.resolve();
  };
  addTrack = vi.fn();
  close = () => undefined;
  createDataChannel(label: string): DataChannelLike {
    const ch = new FakeChannel(label);
    this.channels.push(ch);
    return ch;
  }
  channel(label: string): FakeChannel {
    return this.channels.find((c) => c.label === label) as FakeChannel;
  }
  setConnected(): void {
    this.connectionState = 'connected';
    this.onconnectionstatechange?.();
  }
}

const frame = (seq: number): Frame => ({
  seq,
  width: 2,
  height: 2,
  pixels: new Uint8ClampedArray(16),
  receivedAt: 0,
});

function fakeStream(): MediaStream {
  const mk = () => [{ stop: vi.fn(), enabled: true }];
  const video = mk().map((t) => Object.assign(t, { getSettings: () => ({ deviceId: 'cam1' }) }));
  const audio = mk();
  return {
    getTracks: () => [...video, ...audio],
    getVideoTracks: () => video,
    getAudioTracks: () => audio,
    addTrack: vi.fn(),
    removeTrack: vi.fn(),
  } as unknown as MediaStream;
}

interface Harness {
  runtime: AppRuntime;
  socket: FakeSocket;
  clock: FakeClock;
  pcs: FakePc[];
  configured: { mode: ColorMode; profile: CompressionProfile; fps: number; kbps: number; at: number }[];
  grabs: number[];
  audioHandlers: { value: AudioHandlers | null };
}

function harness(): Harness {
  const clock = new FakeClock(1_000);
  const socket = new FakeSocket();
  const pcs: FakePc[] = [];
  const configured: Harness['configured'] = [];
  const grabs: number[] = [];
  const audioHandlers: Harness['audioHandlers'] = { value: null };
  const capture: CaptureSource = {
    grab: (seq, now) => {
      grabs.push(now);
      return frame(seq);
    },
    refresh: () => undefined,
    close: () => undefined,
  };
  const platform: MediaPlatform = {
    createCapture: () => capture,
    startAudio: (_stream, handlers) => {
      audioHandlers.value = handlers;
      return Promise.resolve({
        pushFrame: () => undefined,
        setMuted: () => undefined,
        setVolume: () => undefined,
        setMicGain: () => undefined,
        refresh: () => undefined,
        playRestored: () => undefined,
        close: () => undefined,
      });
    },
    createFrameCodec: () => ({
      configure: (mode, profile, fps, kbps) => {
        configured.push({ mode, profile, fps, kbps, at: clock.now() });
      },
      encode: () => Promise.resolve(new Uint8Array(1)),
      decode: () => Promise.resolve(frame(1)),
      requestKeyFrame: () => undefined,
      expectKeyFrame: () => undefined,
    }),
    createRestorationClient: () => ({
      restoreFrame: () => Promise.resolve({ kind: 'error', code: 'NETWORK' }),
      restoreAudio: () => Promise.resolve({ kind: 'error', code: 'NETWORK' }),
      probe: () => Promise.resolve({ kind: 'error', code: 'NETWORK' }),
      fetchConfig: () =>
        Promise.resolve({
          available: true,
          latencyBudgetMs: 2000,
          samplingRateFps: 1,
          audioClipSeconds: 2,
          rateLimitPerMin: 30,
        }),
    }),
    playHalloweenAlert: vi.fn(),
  };
  const mediaDevices: AppMediaDevices = {
    getUserMedia: () => Promise.resolve(fakeStream()),
    enumerateDevices: () => Promise.resolve([{ kind: 'videoinput', deviceId: 'cam1', label: 'Cam One' }]),
  };
  let n = 0;
  const runtime = createAppRuntime({
    env: { signalingUrl: 'wss://sig.test/signal', proxyUrl: 'https://proxy.test' },
    selfId: 'bob',
    clock,
    createSocket: () => socket,
    createPeerConnection: () => {
      const pc = new FakePc();
      pcs.push(pc);
      return pc;
    },
    mediaDevices,
    fetchFn: () => Promise.resolve({ ok: true, json: () => Promise.resolve({ iceServers: [] }) }),
    platform,
    ui: { showMessage: vi.fn(), notify: vi.fn() },
    newSessionId: () => `sess-${++n}`,
    // The real pipeline composes panes the same way, from the live setting at call time.
    createPipeline: (deps) => {
      let live: Frame | null = null;
      return {
        onAuthenticFrame: (f) => {
          live = f;
        },
        onDecodedAudio: vi.fn(),
        setEnabled: vi.fn(),
        status: () => ({
          state: 'Active',
          rateLimited: false,
          unavailable: false,
          consecutiveLate: 0,
          enabled: true,
        }),
        restoredView: () => null,
        panes: () => {
          if (live === null) return null;
          const enabled = true;
          const requested = deps.viewMode();
          const mode = allowedViewModes(enabled).includes(requested) ? requested : 'Authentic_Only';
          return compose(mode, live, { label: 'Restored (delayed)', pane: live, lagSec: 1 }, null, false);
        },
        stop: vi.fn(),
      } satisfies RestorationPipeline;
    },
  });
  return { runtime, socket, clock, pcs, configured, grabs, audioHandlers };
}

let h: Harness;

beforeEach(() => {
  HTMLCanvasElement.prototype.getContext = (() => null) as never;
  localStorage.clear();
  useSettingsStore.getState().reset();
  useChatStore.getState().clear();
  useCallerIdStore.setState({ alerts: [] });
  h = harness();
});
afterEach(() => cleanup());

/** Mounts the app and runs an outgoing call until Active. */
async function activeCall(): Promise<FakePc> {
  render(<App runtime={h.runtime} />);
  await act(async () => {
    h.socket.onopen?.();
    h.socket.receive({ type: 'SESSION_TOKEN', token: 'tok.en', expiresAt: 4_102_444_800 });
  });
  await act(async () => {
    await h.runtime.startCall({ name: 'Carol', participantId: 'carol' });
  });
  const offer = h.socket.sent.find((m) => m.type === 'OFFER') as SignalMessage;
  await act(async () => {
    h.socket.receive({
      type: 'ANSWER',
      sessionId: offer.sessionId,
      fromParticipant: 'carol',
      toParticipant: 'bob',
      payload: JSON.stringify({ type: 'answer', sdp: 'carol-sdp' }),
    });
    h.socket.receive({
      type: 'ICE',
      sessionId: offer.sessionId,
      fromParticipant: 'carol',
      toParticipant: 'bob',
      payload: JSON.stringify({ candidate: 'c1' }),
    });
  });
  const pc = h.pcs[0] as FakePc;
  await act(async () => {
    pc.setConnected();
    h.clock.advance(250);
  });
  return pc;
}

const meter = (label: string): number =>
  Number(screen.getByRole('meter', { name: label }).getAttribute('aria-valuenow'));

describe('Requirement 1.3: Peer_Connection establishment', () => {
  it('exchanges descriptions and candidates, then reaches Active with the four data channels', async () => {
    const pc = await activeCall();
    const offer = h.socket.sent.find((m) => m.type === 'OFFER') as SignalMessage;
    expect(offer).toMatchObject({ fromParticipant: 'bob', toParticipant: 'carol' });
    expect(pc.remote).toEqual({ type: 'answer', sdp: 'carol-sdp' });
    expect(pc.ice).toEqual([{ candidate: 'c1' }]);
    expect(pc.channels.map((c) => c.label)).toEqual(['video', 'audio', 'chat', 'whiteboard']);
    expect(h.runtime.store.getState().callState).toBe('Active');
    expect(screen.getByRole('status', { name: 'Call status' }).textContent).toContain('Active');
  });
});

describe('Requirement 5.1: level meter refresh', () => {
  it('shows every level report from the audio path at the 10 Hz reporting rate', async () => {
    await activeCall();
    const handlers = h.audioHandlers.value as AudioHandlers;
    expect(handlers).not.toBeNull();
    const reports: [number, number][] = [
      [0.1, 0.9],
      [0.4, 0.6],
      [0.7, 0.3],
      [0.2, 0.0],
    ];
    for (const [input, output] of reports) {
      await act(async () => {
        handlers.onLevel(input, output);
        h.clock.advance(100);
      });
      expect(meter('Input level')).toBe(levelToSegments(input));
      expect(meter('Output level')).toBe(levelToSegments(output));
    }
  });
});

describe('Requirements 9.3, 10.4, 11.4: encoder reconfiguration within 2 s', () => {
  it('applies color mode, profile, bitrate, and frame rate changes without renegotiating', async () => {
    const pc = await activeCall();
    const sentBefore = h.socket.sent.length;
    const t0 = h.clock.now();
    await act(async () => {
      const s = useSettingsStore.getState();
      s.setColorMode('Color_24bit');
      s.setCompressionProfile('High_Res');
      s.setTransmission(5, 300);
      h.clock.advance(1_999);
    });
    const last = h.configured[h.configured.length - 1];
    expect(last).toMatchObject({ mode: 'Color_24bit', profile: 'High_Res', fps: 5, kbps: 300 });
    expect(last?.at).toBeLessThanOrEqual(t0 + 2_000);
    // Same Peer_Connection, no new offer, no hang-up.
    expect(h.pcs).toHaveLength(1);
    expect(pc.offersCreated).toBe(1);
    expect(h.socket.sent.slice(sentBefore).map((m) => m.type)).toEqual([]);
    expect(h.runtime.store.getState().callState).toBe('Active');
  });

  it('changes the capture rate within 2 s even when the previous rate was 1 fps', async () => {
    await activeCall();
    await act(async () => {
      useSettingsStore.getState().setTransmission(1, 100);
      h.clock.advance(1_500);
    });
    await act(async () => {
      useSettingsStore.getState().setTransmission(20, 100);
    });
    const changedAt = h.clock.now();
    h.grabs.length = 0;
    // Step in 10 ms increments so each encode settles, as it does between real timer callbacks.
    for (let t = 0; t < 200; t++) {
      await act(async () => {
        h.clock.advance(10);
      });
    }
    // The old 1 s interval finishes at most once, then the 50 ms interval applies.
    expect(h.grabs[0]).toBeLessThanOrEqual(changedAt + 1_000);
    const settled = h.grabs.filter((t) => t > changedAt + 1_000);
    const gaps = settled.slice(1).map((t, i) => t - (settled[i] as number));
    expect(settled.length).toBeGreaterThan(10);
    expect(Math.max(...gaps)).toBeLessThanOrEqual(60);
  });
});

describe('Requirement 8.1: picture adjust within 100 ms', () => {
  it('re-renders the Video_Window filter on the same tick as the change, with no clock time elapsed', async () => {
    await activeCall();
    const filterOf = (): string => screen.getByTestId('video-filter').style.filter;
    const before = filterOf();
    const t0 = h.clock.now();
    await act(async () => {
      useSettingsStore.getState().setPictureField('brightness', 80);
      useSettingsStore.getState().setPictureField('contrast', 20);
    });
    expect(h.clock.now() - t0).toBeLessThan(100);
    expect(filterOf()).not.toBe(before);
    expect(filterOf()).toContain('brightness(1.6)');
    expect(filterOf()).toContain('contrast(0.4)');
  });
});

describe('Requirement 18.3: view-mode switch within 200 ms', () => {
  const windowOpen = (id: string): boolean => screen.getByTestId(`window-${id}`).getAttribute('data-open') === 'true';
  it('shows the new View_Mode panes within 200 ms of the change, at any point in the UI tick', async () => {
    await activeCall();
    const call = h.pcs[0] as FakePc;
    await act(async () => {
      useSettingsStore.getState().setRestorationEnabled(true);
      call.channel('video').onmessage?.({ data: new Uint8Array([1]) });
      await new Promise((r) => setTimeout(r, 0));
      h.clock.advance(250);
    });
    expect(h.runtime.store.getState().panes.map((p) => p.label)).toEqual(['Authentic (live)']);
    for (const offset of [0, 100, 200]) {
      // Move to a different phase of the 250 ms UI tick, then switch mode.
      await act(async () => {
        h.clock.advance(offset);
        useSettingsStore.getState().setViewMode('Side_By_Side');
        h.clock.advance(200);
      });
      // The restored window opens next to the remote window and holds the restored canvas.
      expect(h.runtime.store.getState().panes.map((p) => p.label)).toEqual(['Authentic (live)', 'Restored (delayed)']);
      expect(windowOpen('remote')).toBe(true);
      expect(windowOpen('restored')).toBe(true);
      expect(within(screen.getByTestId('window-restored')).getByRole('img', { name: 'Restored video' })).toBeTruthy();
      expect(within(screen.getByTestId('window-restored')).getByTestId('video-strip-2').textContent).toBe('Lag 1.0s');
      await act(async () => {
        h.clock.advance(offset);
        useSettingsStore.getState().setViewMode('Authentic_Only');
        h.clock.advance(200);
      });
      expect(h.runtime.store.getState().panes.map((p) => p.label)).toEqual(['Authentic (live)']);
      expect(windowOpen('restored')).toBe(false);
    }
    await act(async () => {
      useSettingsStore.getState().setViewMode('Restored_Only');
      h.clock.advance(200);
    });
    expect(windowOpen('restored')).toBe(true);
    expect(screen.getByTestId('window-remote').querySelector('[data-collapsed="true"]')).not.toBeNull();
  });
});

describe('Requirement 20.1: whiteboard delivery within 500 ms over a fake data channel', () => {
  const element = (id: string, version: number, isDeleted = false): WbElement => ({
    id,
    version,
    versionNonce: version,
    isDeleted,
    index: null,
    updated: version,
  });
  /** Last-writer-wins by version, enough for delivery timing. */
  const reconcile = (local: readonly WbElement[], remote: readonly WbElement[]): WbElement[] => {
    const byId = new Map(local.map((e) => [e.id, e]));
    for (const r of remote) {
      const l = byId.get(r.id);
      if (l === undefined || r.version > l.version) byId.set(r.id, r);
    }
    return [...byId.values()];
  };

  it('delivers add, modify, delete, and clear to the peer within 500 ms of the local change', async () => {
    const pc = await activeCall();
    const wire = pc.channel('whiteboard');
    const WIRE_DELAY_MS = 300;
    // The remote caller: its own sync, fed by the local call's whiteboard channel after a wire delay.
    let remote: WbElement[] = [];
    const bob = createWhiteboardSync({ clock: h.clock, send: () => undefined });
    bob.attachScene({
      reconcile: (l, r) => reconcile(l, r),
      readScene: () => ({ elements: remote, appState: {} }),
      applyScene: (els) => {
        remote = els;
      },
    });
    let delivered = 0;
    const pump = (): void => {
      while (delivered < wire.sent.length) {
        const raw = JSON.parse(wire.sent[delivered++] as string) as WbMessage;
        h.clock.schedule(WIRE_DELAY_MS, () => bob.onRemoteMessage(raw));
      }
    };
    let local: WbElement[] = [];
    h.runtime.whiteboardSync.attachScene({
      reconcile: (l, r) => reconcile(l, r),
      readScene: () => ({ elements: local, appState: {} }),
      applyScene: (els) => {
        local = els;
      },
    });
    const change = async (next: WbElement[]): Promise<void> => {
      local = next;
      h.runtime.whiteboardSync.onLocalChange(next);
      // 50 ms coalescing flush plus the wire delay must fit inside 500 ms.
      for (let t = 0; t < 449; t++) {
        await act(async () => {
          h.clock.advance(1);
        });
        pump();
      }
    };
    await change([element('a', 1)]);
    expect(remote.map((e) => [e.id, e.version, e.isDeleted])).toEqual([['a', 1, false]]);
    await change([element('a', 2), element('b', 1)]);
    expect(remote.map((e) => [e.id, e.version])).toEqual([
      ['a', 2],
      ['b', 1],
    ]);
    await change([element('a', 3, true), element('b', 1)]);
    expect(remote.find((e) => e.id === 'a')?.isDeleted).toBe(true);
    h.runtime.whiteboardSync.clear();
    for (let t = 0; t < 449; t++) {
      await act(async () => {
        h.clock.advance(1);
      });
      pump();
    }
    expect(remote.every((e) => e.isDeleted)).toBe(true);
  });
});
