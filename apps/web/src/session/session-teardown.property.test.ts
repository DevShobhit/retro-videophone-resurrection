import type { SignalMessage } from '@rvr/contracts/signaling';
import { FakeClock } from '@rvr/core/clock';
import { fcOptions } from '@rvr/core/testing';
import fc from 'fast-check';
import { describe, it, expect } from 'vitest';
import {
  CONNECTION_LOST_TIMEOUT_MS,
  SETUP_TIMEOUT_MS,
  createSessionManager,
  type PeerConnectionLike,
  type PeerConnectionState,
  type SessionDescription,
} from './session-manager';

class FakePc implements PeerConnectionLike {
  closeCount = 0;
  connectionState: PeerConnectionState = 'new';
  onicecandidate: PeerConnectionLike['onicecandidate'] = null;
  onconnectionstatechange: (() => void) | null = null;
  createOffer = (): Promise<SessionDescription> => Promise.resolve({ type: 'offer', sdp: 'v=0' });
  setLocalDescription = (): Promise<void> => Promise.resolve();
  setRemoteDescription = (): Promise<void> => Promise.resolve();
  addIceCandidate = (): Promise<void> => Promise.resolve();
  addTrack = (): void => undefined;
  close(): void {
    this.closeCount += 1;
  }
  setState(s: PeerConnectionState): void {
    this.connectionState = s;
    this.onconnectionstatechange?.();
  }
}

function setup(trackCount: number) {
  const clock = new FakeClock();
  const sent: SignalMessage[] = [];
  const pcs: FakePc[] = [];
  const trackStops: number[] = Array.from({ length: trackCount }, () => 0);
  const pipeline = { stopCount: 0 };
  let handler: ((m: SignalMessage) => void) | null = null;
  const manager = createSessionManager({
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
    createPeerConnection: () => {
      const pc = new FakePc();
      pcs.push(pc);
      return pc;
    },
    mediaDevices: {
      getUserMedia: () =>
        Promise.resolve({
          getTracks: () =>
            trackStops.map((_, i) => ({
              stop: () => {
                trackStops[i] = (trackStops[i] ?? 0) + 1;
              },
            })),
        }),
    },
    clock,
    restorationPipeline: {
      stop: () => {
        pipeline.stopCount += 1;
      },
    },
    ui: { showMessage: () => undefined, notify: () => undefined },
    iceEnv: {},
    runtimeTurn: null,
    newSessionId: () => 'sess-1',
  });
  const remote = (type: 'ANSWER' | 'DECLINE' | 'HANGUP', payload = ''): void =>
    handler?.({
      type,
      sessionId: 'sess-1',
      fromParticipant: 'bob',
      toParticipant: 'me',
      payload,
    });
  return { manager, clock, sent, pcs, trackStops, pipeline, remote, isSubscribed: () => handler !== null };
}

const bob = { participantId: 'bob', displayName: 'Bob' };

type Stage = 'offering' | 'connecting' | 'active';
type Reason = 'hangup' | 'remote-hangup' | 'decline' | 'setup-timeout' | 'connection-lost';
interface Path {
  stage: Stage;
  reason: Reason;
  /** Milliseconds spent in the stage before the session ends (kept below any timeout). */
  dwell: number;
  trackCount: number;
}

const pathArb: fc.Arbitrary<Path> = fc
  .oneof(
    fc.constantFrom<[Stage, Reason]>(
      ['offering', 'hangup'],
      ['offering', 'remote-hangup'],
      ['offering', 'decline'],
      ['offering', 'setup-timeout'],
      ['connecting', 'hangup'],
      ['connecting', 'remote-hangup'],
      ['connecting', 'setup-timeout'],
      ['active', 'hangup'],
      ['active', 'remote-hangup'],
      ['active', 'connection-lost'],
    ),
  )
  .chain(([stage, reason]) =>
    fc.record({
      stage: fc.constant(stage),
      reason: fc.constant(reason),
      dwell: fc.integer({ min: 0, max: Math.min(SETUP_TIMEOUT_MS, CONNECTION_LOST_TIMEOUT_MS) - 1 }),
      trackCount: fc.integer({ min: 0, max: 3 }),
    }),
  );

describe('Property 3: Teardown releases resources', () => {
  /**
   * Feature: retro-videophone-resurrection, Property 3: Teardown releases resources
   * **Validates: Requirements 1.7**
   */
  it('every end path closes the connection, stops the pipeline and every track once, and leaves no timers', async () => {
    await fc.assert(
      fc.asyncProperty(pathArb, async ({ stage, reason, dwell, trackCount }) => {
        const s = setup(trackCount);
        const session = await s.manager.startCall(bob);
        expect(session.state).toBe('Offering');
        if (stage !== 'offering') s.remote('ANSWER', JSON.stringify({ type: 'answer', sdp: 'x' }));
        if (stage === 'active') s.pcs[0]!.setState('connected');
        s.clock.advance(dwell);
        expect(session.state).toBe(
          stage === 'offering' ? 'Offering' : stage === 'connecting' ? 'Connecting' : 'Active',
        );

        let expectedFinal: 'Ended' | 'Failed' = 'Ended';
        let hangupsSent = 1;
        switch (reason) {
          case 'hangup':
            s.manager.endSession(session);
            break;
          case 'remote-hangup':
            s.remote('HANGUP');
            hangupsSent = 0;
            break;
          case 'decline':
            s.remote('DECLINE');
            hangupsSent = 0;
            break;
          case 'setup-timeout':
            s.clock.advance(SETUP_TIMEOUT_MS - s.clock.now());
            expectedFinal = 'Failed';
            break;
          case 'connection-lost':
            s.pcs[0]!.setState('disconnected');
            s.clock.advance(CONNECTION_LOST_TIMEOUT_MS);
            break;
        }

        expect(session.state).toBe(expectedFinal);
        expect(s.pcs).toHaveLength(1);
        expect(s.pcs[0]!.closeCount).toBe(1);
        expect(s.pcs[0]!.onicecandidate).toBeNull();
        expect(s.pcs[0]!.onconnectionstatechange).toBeNull();
        expect(s.pipeline.stopCount).toBe(1);
        expect(s.trackStops.every((n) => n === 1)).toBe(true);
        expect(s.isSubscribed()).toBe(false);
        const hangups = s.sent.filter((m) => m.type === 'HANGUP');
        expect(hangups).toHaveLength(hangupsSent);
        for (const h of hangups) expect(h.toParticipant).toBe('bob');
        expect(s.clock.pending).toBe(0);

        // Later ends, timeouts and the passage of time release nothing a second time.
        s.manager.endSession(session);
        s.manager.onSetupTimeout(session);
        s.manager.onConnectionLost(session);
        s.clock.advance(SETUP_TIMEOUT_MS * 2);
        expect(session.state).toBe(expectedFinal);
        expect(s.pcs[0]!.closeCount).toBe(1);
        expect(s.pipeline.stopCount).toBe(1);
        expect(s.trackStops.every((n) => n === 1)).toBe(true);
        expect(s.sent.filter((m) => m.type === 'HANGUP')).toHaveLength(hangupsSent);
        expect(s.clock.pending).toBe(0);
      }),
      fcOptions,
    );
  });
});
