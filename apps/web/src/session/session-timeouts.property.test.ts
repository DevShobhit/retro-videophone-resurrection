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
  type Session,
  type SessionDescription,
} from './session-manager';

class FakePc implements PeerConnectionLike {
  closed = false;
  connectionState: PeerConnectionState = 'new';
  onicecandidate: PeerConnectionLike['onicecandidate'] = null;
  onconnectionstatechange: (() => void) | null = null;
  createOffer = (): Promise<SessionDescription> => Promise.resolve({ type: 'offer', sdp: 'v=0' });
  setLocalDescription = (): Promise<void> => Promise.resolve();
  setRemoteDescription = (): Promise<void> => Promise.resolve();
  addIceCandidate = (): Promise<void> => Promise.resolve();
  addTrack = (): void => undefined;
  close(): void {
    this.closed = true;
  }
  setState(s: PeerConnectionState): void {
    this.connectionState = s;
    this.onconnectionstatechange?.();
  }
}

function setup() {
  const clock = new FakeClock();
  const messages: string[] = [];
  const notices: string[] = [];
  const pcs: FakePc[] = [];
  let handler: ((m: SignalMessage) => void) | null = null;
  const manager = createSessionManager({
    selfId: 'me',
    signaling: {
      send: () => undefined,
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
      getUserMedia: () => Promise.resolve({ getTracks: () => [{ stop: () => undefined }] }),
    },
    clock,
    restorationPipeline: { stop: () => undefined },
    ui: { showMessage: (t) => messages.push(t), notify: (t) => notices.push(t) },
    iceEnv: {},
    runtimeTurn: null,
    newSessionId: () => 'sess-1',
  });
  const answer = (): void =>
    handler?.({
      type: 'ANSWER',
      sessionId: 'sess-1',
      fromParticipant: 'bob',
      toParticipant: 'me',
      payload: JSON.stringify({ type: 'answer', sdp: 'x' }),
    });
  return { manager, clock, messages, notices, pcs, answer };
}

const bob = { participantId: 'bob', displayName: 'Bob' };
const countOf = (xs: string[], x: string): number => xs.filter((m) => m === x).length;

type SetupEvent = { at: number; kind: 'answer' | 'connected' };
type LossEvent = { at: number; kind: 'lost-disconnected' | 'lost-failed' | 'recover' };

describe('Property 2: Session timeouts', () => {
  /**
   * Feature: retro-videophone-resurrection, Property 2: Session timeouts
   * **Validates: Requirements 1.5, 1.6**
   */
  it('a session not Active 30 s after the offer is Failed with a connection-failed message', async () => {
    const eventArb: fc.Arbitrary<SetupEvent> = fc.record({
      at: fc.integer({ min: 0, max: SETUP_TIMEOUT_MS + 5_000 }),
      kind: fc.constantFrom('answer' as const, 'connected' as const),
    });
    await fc.assert(
      fc.asyncProperty(
        fc.array(eventArb, { maxLength: 6 }),
        fc.integer({ min: 0, max: 20_000 }),
        async (rawEvents, tail) => {
          const events = [...rawEvents].sort((a, b) => a.at - b.at);
          const s = setup();
          const session: Session = await s.manager.startCall(bob);
          expect(session.state).toBe('Offering');
          // The timer fires before an event due at the same instant.
          const firstConnect = events.find((e) => e.kind === 'connected')?.at;
          const connectsInTime = firstConnect !== undefined && firstConnect < SETUP_TIMEOUT_MS;

          for (const e of events) {
            s.clock.advance(e.at - s.clock.now());
            if (e.kind === 'answer') s.answer();
            else s.pcs[0]?.setState('connected');
          }
          s.clock.advance(Math.max(0, SETUP_TIMEOUT_MS + tail - s.clock.now()));

          if (connectsInTime) {
            expect(session.state).toBe('Active');
            expect(s.messages).not.toContain('Connection failed');
            expect(s.pcs[0]?.closed).toBe(false);
          } else {
            expect(session.state).toBe('Failed');
            expect(countOf(s.messages, 'Connection failed')).toBe(1);
            expect(s.pcs[0]?.closed).toBe(true);
          }
        },
      ),
      fcOptions,
    );
  });

  /**
   * Feature: retro-videophone-resurrection, Property 2: Session timeouts
   * **Validates: Requirements 1.5, 1.6**
   */
  it('an Active session whose connection is lost is Ended within 10 s unless it recovers first', async () => {
    const eventArb: fc.Arbitrary<LossEvent> = fc.record({
      at: fc.integer({ min: 1, max: 40_000 }),
      kind: fc.constantFrom(
        'lost-disconnected' as const,
        'lost-failed' as const,
        'recover' as const,
      ),
    });
    await fc.assert(
      fc.asyncProperty(
        fc.array(eventArb, { maxLength: 10 }),
        fc.integer({ min: 0, max: 15_000 }),
        async (rawEvents, tail) => {
          const events = [...rawEvents].sort((a, b) => a.at - b.at);
          const s = setup();
          const session = await s.manager.startCall(bob);
          s.answer();
          s.pcs[0]!.setState('connected');
          expect(session.state).toBe('Active');

          let lossStart: number | null = null; // model: time of the unrecovered loss
          let ended = false;
          const check = (): void => {
            if (ended) {
              expect(session.state).toBe('Ended');
              expect(s.pcs[0]?.closed).toBe(true);
            } else {
              expect(session.state).toBe('Active');
              expect(s.pcs[0]?.closed).toBe(false);
            }
          };
          const advanceTo = (t: number): void => {
            s.clock.advance(t - s.clock.now());
            if (!ended && lossStart !== null && t >= lossStart + CONNECTION_LOST_TIMEOUT_MS) {
              ended = true;
            }
            check();
          };

          for (const e of events) {
            advanceTo(e.at);
            if (ended) continue;
            if (e.kind === 'recover') {
              s.pcs[0]!.setState('connected');
              lossStart = null;
            } else {
              s.pcs[0]!.setState(e.kind === 'lost-failed' ? 'failed' : 'disconnected');
              lossStart ??= e.at;
            }
            check();
          }
          const end = Math.max(s.clock.now(), 40_000) + tail;
          advanceTo(end);
        },
      ),
      fcOptions,
    );
  });

  /**
   * Feature: retro-videophone-resurrection, Property 2: Session timeouts
   * **Validates: Requirements 1.5, 1.6**
   */
  it('ends exactly at 10 s after an unrecovered loss and not before', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.integer({ min: 0, max: 30_000 }),
        fc.integer({ min: 0, max: CONNECTION_LOST_TIMEOUT_MS - 1 }),
        async (lossAt, early) => {
          const s = setup();
          const session = await s.manager.startCall(bob);
          s.answer();
          s.pcs[0]!.setState('connected');
          s.clock.advance(lossAt);
          s.pcs[0]!.setState('disconnected');
          s.clock.advance(early);
          expect(session.state).toBe('Active');
          s.clock.advance(CONNECTION_LOST_TIMEOUT_MS - early);
          expect(session.state).toBe('Ended');
        },
      ),
      fcOptions,
    );
  });
});
