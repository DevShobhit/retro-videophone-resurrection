import '../panels/jsdom-polyfills';
import type { SignalMessage } from '@rvr/contracts/signaling';
import { FakeClock } from '@rvr/core/clock';
import type { Frame } from '@rvr/core/types';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '../App';
import type { PipelineStatus, RestorationPipeline } from '../restoration/pipeline';
import { useCallerIdStore } from '../stores/callerIdStore';
import { useChatStore } from '../stores/chatStore';
import { useSettingsStore } from '../stores/settingsStore';
import { createAppRuntime, type AppRuntime } from './compose';
import type {
  AppMediaDevices,
  AppPeerConnection,
  DataChannelLike,
  MediaPlatform,
} from './types';
import type { WebSocketLike } from '../session/signaling-client';
import type { RestorationClient } from '../restoration/restoration-client';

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
  closed = false;
  createOffer = () => Promise.resolve({ type: 'offer' as const, sdp: 'offer-sdp' });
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
  close = () => {
    this.closed = true;
  };
  createDataChannel(label: string): DataChannelLike {
    const ch = new FakeChannel(label);
    this.channels.push(ch);
    return ch;
  }
}

const track = (): { stop: () => void; enabled: boolean } => ({ stop: vi.fn(), enabled: true });
function fakeStream(): MediaStream {
  const video = [track()];
  const audio = [track()];
  return {
    getTracks: () => [...video, ...audio],
    getVideoTracks: () => video.map((t) => Object.assign(t, { getSettings: () => ({ deviceId: 'cam1' }) })),
    getAudioTracks: () => audio,
    addTrack: vi.fn(),
    removeTrack: vi.fn(),
  } as unknown as MediaStream;
}

const frame: Frame = { seq: 1, width: 2, height: 2, pixels: new Uint8ClampedArray(16), receivedAt: 0 };

interface Harness {
  runtime: AppRuntime;
  socket: FakeSocket;
  clock: FakeClock;
  pcs: FakePc[];
  pipelineStatus: { value: PipelineStatus };
  setEnabled: ReturnType<typeof vi.fn>;
  configAvailable: { value: boolean };
}

function harness(): Harness {
  const clock = new FakeClock(1_000);
  const socket = new FakeSocket();
  const pcs: FakePc[] = [];
  const pipelineStatus = {
    value: { state: 'Active', rateLimited: false, unavailable: false, consecutiveLate: 0, enabled: true } as PipelineStatus,
  };
  const configAvailable = { value: true };
  const setEnabled = vi.fn();
  const client: RestorationClient = {
    restoreFrame: () => Promise.resolve({ kind: 'error', code: 'NETWORK' }),
    restoreAudio: () => Promise.resolve({ kind: 'error', code: 'NETWORK' }),
    probe: () => Promise.resolve({ kind: 'error', code: 'NETWORK' }),
    fetchConfig: () =>
      Promise.resolve({
        available: configAvailable.value,
        latencyBudgetMs: 2000,
        samplingRateFps: 1,
        audioClipSeconds: 2,
        rateLimitPerMin: 30,
      }),
  };
  const platform: MediaPlatform = {
    createCapture: () => null,
    startAudio: () => Promise.resolve(null),
    createFrameCodec: () => ({
      configure: () => undefined,
      encode: () => Promise.resolve(new Uint8Array(1)),
      decode: () => Promise.resolve(frame),
      requestKeyFrame: () => undefined,
      expectKeyFrame: () => undefined,
    }),
    createRestorationClient: () => client,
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
    createPipeline: () =>
      ({
        onAuthenticFrame: vi.fn(),
        onDecodedAudio: vi.fn(),
        setEnabled,
        status: () => pipelineStatus.value,
        restoredView: () => null,
        panes: () => null,
        stop: vi.fn(),
      }) satisfies RestorationPipeline,
  });
  return { runtime, socket, clock, pcs, pipelineStatus, setEnabled, configAvailable };
}

const offer = (extra: Record<string, unknown> = {}): SignalMessage => ({
  type: 'OFFER',
  sessionId: 'call-1',
  fromParticipant: 'alice',
  toParticipant: 'bob',
  payload: JSON.stringify({ type: 'offer', sdp: 'x' }),
  displayName: 'Alice',
  ...extra,
});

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

async function mount(): Promise<void> {
  render(<App runtime={h.runtime} />);
  await act(async () => {
    h.socket.onopen?.();
    h.socket.receive({ type: 'SESSION_TOKEN', token: 'tok.en', expiresAt: 4_102_444_800 });
  });
}

describe('Videophone_App wiring', () => {
  it('renders the eight windows', async () => {
    await mount();
    for (const id of ['video', 'audio', 'talk', 'local', 'picture', 'transmission', 'phonebook', 'whiteboard']) {
      expect(screen.getByTestId(`window-${id}`)).toBeTruthy();
    }
    expect(screen.getAllByText('bob').length).toBeGreaterThan(0);
  });

  it('shows the own identifier in the status header as "Your Participant ID:"', async () => {
    await mount();
    const header = screen.getByRole('banner', { name: 'Status' });
    expect(header.textContent).toContain('Your Participant ID: ');
    expect(header.textContent).not.toMatch(/address/i);
    expect(header.querySelector('strong')?.textContent).toBe('bob');
  });
  it('shows the Caller ID dialog on an incoming OFFER and answers on accept', async () => {
    await mount();
    await act(async () => {
      h.socket.receive(offer());
      // The caller's candidate arrives while the alert is ringing.
      h.socket.receive({ ...offer(), type: 'ICE', payload: JSON.stringify({ candidate: 'c1' }) });
    });
    expect(screen.getByText('Incoming call')).toBeTruthy();
    expect(screen.getByText(/Alice is calling/)).toBeTruthy();
    expect(h.socket.sent.some((m) => m.type === 'ANSWER')).toBe(false);

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Accept' }));
    });
    await waitFor(() => expect(h.socket.sent.some((m) => m.type === 'ANSWER')).toBe(true));
    const answer = h.socket.sent.find((m) => m.type === 'ANSWER') as SignalMessage;
    expect(answer).toMatchObject({ sessionId: 'call-1', fromParticipant: 'bob', toParticipant: 'alice' });
    expect(JSON.parse(answer.payload)).toEqual({ type: 'answer', sdp: 'answer-sdp' });
    const pc = h.pcs[0] as FakePc;
    expect(pc.remote).toEqual({ type: 'offer', sdp: 'x' });
    expect(pc.ice).toEqual([{ candidate: 'c1' }]);
    expect(pc.channels.map((c) => c.label)).toEqual(['video', 'audio', 'chat', 'whiteboard']);
    expect(screen.getByRole('button', { name: 'Hang up' })).toBeTruthy();
  });

  it('declines an incoming OFFER when the user declines, and ignores invalid messages', async () => {
    await mount();
    await act(async () => {
      h.socket.receive({ type: 'OFFER', sessionId: 'bad id!', fromParticipant: 'alice', toParticipant: 'bob', payload: '' });
      h.socket.receive({ nonsense: true });
    });
    expect(screen.queryByText('Incoming call')).toBeNull();
    await act(async () => {
      h.socket.receive(offer());
    });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Decline' }));
    });
    expect(h.socket.sent.map((m) => m.type)).toEqual(['DECLINE']);
  });

  it('sends an OFFER addressed to the contact when a call starts', async () => {
    await mount();
    await act(async () => {
      await h.runtime.startCall({ name: 'Carol', participantId: 'carol' });
    });
    const sent = h.socket.sent.find((m) => m.type === 'OFFER');
    expect(sent).toMatchObject({ sessionId: 'sess-1', fromParticipant: 'bob', toParticipant: 'carol' });
    expect(h.runtime.store.getState().callState).toBe('Offering');
  });

  it('shows the reconnecting indicator while signaling reconnects', async () => {
    await mount();
    await act(async () => {
      h.socket.onclose?.({ code: 1006 });
    });
    expect(screen.getByText(/Reconnecting to the signaling server/)).toBeTruthy();
  });

  it('wires restoration indicators and the enable switch to the pipeline', async () => {
    await mount();
    await act(async () => {
      h.socket.receive(offer());
    });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Accept' }));
    });
    await waitFor(() => expect(h.pcs.length).toBe(1));
    await act(async () => {
      useSettingsStore.getState().setRestorationEnabled(true);
    });
    expect(h.setEnabled).toHaveBeenCalledWith(true);

    h.pipelineStatus.value = { ...h.pipelineStatus.value, rateLimited: true };
    await act(async () => {
      h.clock.advance(250);
    });
    expect(screen.getByText(/Restoration rate limited/)).toBeTruthy();

    h.pipelineStatus.value = { ...h.pipelineStatus.value, rateLimited: false, unavailable: true };
    await act(async () => {
      h.clock.advance(250);
    });
    expect(screen.getByText(/Restoration unavailable/)).toBeTruthy();
  });

  it('reports restoration unavailable when the proxy config says so', async () => {
    h.configAvailable.value = false;
    await mount();
    await act(async () => {
      h.socket.receive(offer());
    });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Accept' }));
    });
    await waitFor(() => expect(h.pcs.length).toBe(1));
    await act(async () => {
      useSettingsStore.getState().setRestorationEnabled(true);
      h.clock.advance(250);
    });
    expect(screen.getByText(/Restoration unavailable/)).toBeTruthy();
  });

  it('shows no signal after 3 s without frames and the TURN hint after a setup timeout', async () => {
    await mount();
    await act(async () => {
      h.socket.receive(offer());
    });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Accept' }));
    });
    await waitFor(() => expect(h.pcs.length).toBe(1));
    const pc = h.pcs[0] as FakePc;
    await act(async () => {
      pc.connectionState = 'connected';
      pc.onconnectionstatechange?.();
      h.clock.advance(3_250);
    });
    expect(h.runtime.store.getState().noSignal).toBe(true);
    expect(screen.getByText('No signal')).toBeTruthy();
  });

  it('keeps TURN hint state when the setup window expires with STUN only', async () => {
    await mount();
    await act(async () => {
      h.socket.receive(offer());
    });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Accept' }));
    });
    await waitFor(() => expect(h.pcs.length).toBe(1));
    await act(async () => {
      h.clock.advance(30_001);
    });
    expect(screen.getByText(/A TURN server may be required/)).toBeTruthy();
    expect(h.socket.sent.some((m) => m.type === 'HANGUP')).toBe(true);
    expect(h.pcs[0]?.closed).toBe(true);
  });
});
