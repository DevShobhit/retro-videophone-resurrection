import type { SignalMessage } from '@rvr/contracts/signaling';
import { FakeClock } from '@rvr/core/clock';
import { fcOptions } from '@rvr/core/testing';
import fc from 'fast-check';
import { describe, it, expect } from 'vitest';
import {
  V1_SLOT_CAPACITY,
  createSessionManager,
  type PeerConnectionLike,
  type PeerConnectionState,
  type SessionDescription,
} from './session-manager';

class FakePc implements PeerConnectionLike {
  connectionState: PeerConnectionState = 'new';
  onicecandidate: PeerConnectionLike['onicecandidate'] = null;
  onconnectionstatechange: (() => void) | null = null;
  createOffer = (): Promise<SessionDescription> => Promise.resolve({ type: 'offer', sdp: 'v=0' });
  setLocalDescription = (): Promise<void> => Promise.resolve();
  setRemoteDescription = (): Promise<void> => Promise.resolve();
  addIceCandidate = (): Promise<void> => Promise.resolve();
  addTrack = (): void => undefined;
  close(): void {
    this.connectionState = 'closed';
  }
}

function setup() {
  const clock = new FakeClock();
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
    createPeerConnection: () => new FakePc(),
    mediaDevices: {
      getUserMedia: () => Promise.resolve({ getTracks: () => [{ stop: () => undefined }] }),
    },
    clock,
    restorationPipeline: { stop: () => undefined },
    ui: { showMessage: () => undefined, notify: () => undefined },
    iceEnv: {},
    runtimeTurn: null,
    newSessionId: () => 'sess-1',
  });
  const deliver = (m: SignalMessage): void => handler?.(m);
  return { manager, deliver };
}

const bob = { participantId: 'bob', displayName: 'Bob' };
const pidArb = fc.oneof(
  fc.constant('bob'),
  fc.constantFrom('me', 'carol', 'dave'),
  fc.string({ minLength: 1, maxLength: 8 }),
);

type Op =
  | { kind: 'add'; pid: string }
  | { kind: 'signal'; type: 'ANSWER' | 'ICE' | 'DECLINE' | 'HANGUP'; from: string; sessionId: string };

const opArb: fc.Arbitrary<Op> = fc.oneof(
  fc.record({ kind: fc.constant('add' as const), pid: pidArb }),
  fc.record({
    kind: fc.constant('signal' as const),
    type: fc.constantFrom('ANSWER' as const, 'ICE' as const, 'DECLINE' as const, 'HANGUP' as const),
    from: pidArb,
    sessionId: fc.constantFrom('sess-1', 'sess-1', 'sess-2', 'other'),
  }),
);

describe('Property 5: Single participant slot in v1', () => {
  /**
   * Feature: retro-videophone-resurrection, Property 5: Single participant slot in v1
   * **Validates: Requirements 2.1, 2.3**
   */
  it('holds exactly one slot, rejects later adds with SLOT_FULL unchanged, and only the slot participant of the current session drives state', async () => {
    expect(V1_SLOT_CAPACITY).toBe(1);
    await fc.assert(
      fc.asyncProperty(fc.array(opArb, { maxLength: 25 }), async (ops) => {
        const { manager, deliver } = setup();
        const session = await manager.startCall(bob);
        expect(session.slotCapacity).toBe(1);
        expect([...session.slots.keys()]).toEqual(['bob']);
        // Reference model of the state a signal may cause.
        let expected: 'Offering' | 'Connecting' | 'Ended' = 'Offering';
        for (const op of ops) {
          const slotsBefore = [...session.slots.entries()].map(([k, v]) => [k, { ...v }]);
          const stateBefore = session.state;
          if (op.kind === 'add') {
            expect(manager.addSlot(session, op.pid, 'X')).toEqual({ ok: false, error: 'SLOT_FULL' });
            expect(session.state).toBe(stateBefore);
          } else {
            deliver({
              type: op.type,
              sessionId: op.sessionId,
              fromParticipant: op.from,
              toParticipant: 'me',
              payload: op.type === 'ANSWER' ? JSON.stringify({ type: 'answer', sdp: 'x' }) : '',
            });
            if (op.sessionId === 'sess-1' && op.from === 'bob' && expected !== 'Ended') {
              if (op.type === 'ANSWER' && expected === 'Offering') expected = 'Connecting';
              else if (op.type === 'DECLINE' && expected === 'Offering') expected = 'Ended';
              else if (op.type === 'HANGUP') expected = 'Ended';
            }
            expect(session.state).toBe(expected);
          }
          expect([...session.slots.entries()].map(([k, v]) => [k, { ...v }])).toEqual(slotsBefore);
          expect(session.slots.size).toBe(1);
          expect(session.slots.has('bob')).toBe(true);
        }
      }),
      fcOptions,
    );
  });
});
