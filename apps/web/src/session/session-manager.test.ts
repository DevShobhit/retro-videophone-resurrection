import type { SignalMessage } from '@rvr/contracts/signaling';
import { FakeClock } from '@rvr/core/clock';
import { describe, expect, it } from 'vitest';
import {
  createSessionManager,
  type IceCandidateInit,
  type MediaDevicesLike,
  type PeerConnectionConfig,
  type PeerConnectionLike,
  type PeerConnectionState,
  type SessionDescription,
  type SessionManagerDeps,
} from './session-manager';

class FakePc implements PeerConnectionLike {
  closed = false;
  tracks = 0;
  connectionState: PeerConnectionState = 'new';
  onicecandidate: PeerConnectionLike['onicecandidate'] = null;
  onconnectionstatechange: (() => void) | null = null;
  remote: SessionDescription | null = null;
  candidates: IceCandidateInit[] = [];
  constructor(readonly config: PeerConnectionConfig) {}
  createOffer(): Promise<SessionDescription> {
    return Promise.resolve({ type: 'offer', sdp: 'v=0' });
  }
  setLocalDescription(): Promise<void> {
    return Promise.resolve();
  }
  setRemoteDescription(d: SessionDescription): Promise<void> {
    this.remote = d;
    return Promise.resolve();
  }
  addIceCandidate(c: IceCandidateInit): Promise<void> {
    this.candidates.push(c);
    return Promise.resolve();
  }
  addTrack(): void {
    this.tracks++;
  }
  close(): void {
    this.closed = true;
  }
  setState(s: PeerConnectionState): void {
    this.connectionState = s;
    this.onconnectionstatechange?.();
  }
}

function setup(opts: { cameraDenied?: boolean; allDenied?: boolean; turn?: boolean } = {}) {
  const clock = new FakeClock();
  const sent: SignalMessage[] = [];
  const messages: string[] = [];
  const notices: string[] = [];
  const pcs: FakePc[] = [];
  const stopped: string[] = [];
  let handler: ((m: SignalMessage) => void) | null = null;
  let pipelineStops = 0;
  const track = (name: string) => ({ stop: () => stopped.push(name) });
  const mediaDevices: MediaDevicesLike = {
    getUserMedia: (c) => {
      if (opts.allDenied || (c.video && opts.cameraDenied)) {
        return Promise.reject(new Error('NotAllowedError'));
      }
      const tracks = [track('mic'), ...(c.video ? [track('cam')] : [])];
      return Promise.resolve({ getTracks: () => tracks });
    },
  };
  const deps: SessionManagerDeps = {
    selfId: 'me',
    signaling: {
      send: (m) => sent.push(m),
      onMessage: (h) => {
        handler = h;
        return () => {
          handler = null;
        };
      },
    },
    createPeerConnection: (config) => {
      const pc = new FakePc(config);
      pcs.push(pc);
      return pc;
    },
    mediaDevices,
    clock,
    restorationPipeline: { stop: () => pipelineStops++ },
    ui: { showMessage: (t) => messages.push(t), notify: (t) => notices.push(t) },
    iceEnv: {},
    runtimeTurn: opts.turn ? { urls: ['turn:t.example:3478'], username: 'u', credential: 'c' } : null,
    newSessionId: () => 'sess-1',
  };
  const manager = createSessionManager(deps);
  return {
    manager,
    clock,
    sent,
    messages,
    notices,
    pcs,
    stopped,
    pipelineStops: () => pipelineStops,
    deliver: (m: Partial<SignalMessage> & Pick<SignalMessage, 'type'>) =>
      handler?.({
        sessionId: 'sess-1',
        fromParticipant: 'bob',
        toParticipant: 'me',
        payload: '',
        ...m,
      }),
  };
}

const bob = { participantId: 'bob', displayName: 'Bob' };

async function activeCall(s: ReturnType<typeof setup>) {
  const session = await s.manager.startCall(bob);
  s.deliver({ type: 'ANSWER', payload: JSON.stringify({ type: 'answer', sdp: 'x' }) });
  s.pcs[0]!.setState('connected');
  return session;
}

describe('SessionManager', () => {
  it('sends an offer addressed by session and participant id and enters Offering', async () => {
    const s = setup();
    const session = await s.manager.startCall(bob);
    expect(session.state).toBe('Offering');
    expect(session.slotCapacity).toBe(1);
    expect(s.sent).toHaveLength(1);
    expect(s.sent[0]).toMatchObject({
      type: 'OFFER',
      sessionId: 'sess-1',
      fromParticipant: 'me',
      toParticipant: 'bob',
    });
    expect(s.pcs[0]!.config.iceServers).toEqual([{ urls: ['stun:stun.l.google.com:19302'] }]);
  });

  it('rejects a second slot with SLOT_FULL', async () => {
    const s = setup();
    const session = await s.manager.startCall(bob);
    expect(s.manager.addSlot(session, 'carol')).toEqual({ ok: false, error: 'SLOT_FULL' });
    expect(session.slots.size).toBe(1);
  });

  it('becomes Active on answer plus connected, and cancels the setup timeout', async () => {
    const s = setup();
    const session = await activeCall(s);
    expect(session.state).toBe('Active');
    s.clock.advance(60_000);
    expect(session.state).toBe('Active');
  });

  it('fails setup after 30 s with a TURN hint when no TURN server is configured', async () => {
    const s = setup();
    const session = await s.manager.startCall(bob);
    s.clock.advance(29_999);
    expect(session.state).toBe('Offering');
    s.clock.advance(1);
    expect(session.state).toBe('Failed');
    expect(s.messages).toEqual(['Connection failed', 'A TURN server may be required']);
    expect(s.pcs[0]!.closed).toBe(true);
    expect(s.pipelineStops()).toBe(1);
    expect(s.stopped.sort()).toEqual(['cam', 'mic']);
  });

  it('omits the TURN hint when TURN is configured', async () => {
    const s = setup({ turn: true });
    await s.manager.startCall(bob);
    s.clock.advance(30_000);
    expect(s.messages).toEqual(['Connection failed']);
  });

  it('ends an active session 10 s after the connection is lost', async () => {
    const s = setup();
    const session = await activeCall(s);
    s.pcs[0]!.setState('disconnected');
    expect(s.notices).toEqual(['Connection lost']);
    s.clock.advance(9_999);
    expect(session.state).toBe('Active');
    s.clock.advance(1);
    expect(session.state).toBe('Ended');
    expect(s.pcs[0]!.closed).toBe(true);
  });

  it('keeps the session if the connection recovers within 10 s', async () => {
    const s = setup();
    const session = await activeCall(s);
    s.pcs[0]!.setState('disconnected');
    s.pcs[0]!.setState('connected');
    s.clock.advance(20_000);
    expect(session.state).toBe('Active');
  });

  it('endSession closes the peer, stops the pipeline, releases media, and sends HANGUP', async () => {
    const s = setup();
    const session = await activeCall(s);
    s.manager.endSession(session);
    expect(session.state).toBe('Ended');
    expect(s.pcs[0]!.closed).toBe(true);
    expect(s.pipelineStops()).toBe(1);
    expect(s.stopped.sort()).toEqual(['cam', 'mic']);
    expect(s.sent.at(-1)).toMatchObject({ type: 'HANGUP', toParticipant: 'bob' });
    s.manager.endSession(session);
    expect(s.pipelineStops()).toBe(1);
  });

  it('continues with audio only when the camera is denied', async () => {
    const s = setup({ cameraDenied: true });
    const session = await s.manager.startCall(bob);
    expect(session.state).toBe('Offering');
    expect(s.messages).toEqual(['Camera unavailable. Continuing with audio only.']);
    expect(s.pcs[0]!.tracks).toBe(1);
    expect(s.sent[0]?.type).toBe('OFFER');
  });

  it('fails the call when neither camera nor microphone is available', async () => {
    const s = setup({ allDenied: true });
    const session = await s.manager.startCall(bob);
    expect(session.state).toBe('Failed');
    expect(s.sent).toHaveLength(0);
    expect(s.pcs).toHaveLength(0);
  });

  it('ignores signals from other sessions or unknown participants', async () => {
    const s = setup();
    const session = await s.manager.startCall(bob);
    s.deliver({ type: 'ANSWER', sessionId: 'other' });
    s.deliver({ type: 'HANGUP', fromParticipant: 'mallory' });
    expect(session.state).toBe('Offering');
    s.deliver({ type: 'HANGUP' });
    expect(session.state).toBe('Ended');
  });
});
