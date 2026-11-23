import { SignalMessageSchema, type SignalMessage } from '@rvr/contracts/signaling';
import { FakeClock } from '@rvr/core/clock';
import { fcOptions } from '@rvr/core/testing';
import fc from 'fast-check';
import { describe, it, expect } from 'vitest';
import {
  createSessionManager,
  type PeerConnectionLike,
  type PeerConnectionState,
  type SessionDescription,
} from './session-manager';

class FakePc implements PeerConnectionLike {
  connectionState: PeerConnectionState = 'new';
  onicecandidate: PeerConnectionLike['onicecandidate'] = null;
  onconnectionstatechange: (() => void) | null = null;
  constructor(private readonly description: SessionDescription) {}
  createOffer = (): Promise<SessionDescription> => Promise.resolve(this.description);
  setLocalDescription = (): Promise<void> => Promise.resolve();
  setRemoteDescription = (): Promise<void> => Promise.resolve();
  addIceCandidate = (): Promise<void> => Promise.resolve();
  addTrack = (): void => undefined;
  close(): void {
    this.connectionState = 'closed';
  }
}

function setup(selfId: string, sessionId: string, description: SessionDescription) {
  const sent: SignalMessage[] = [];
  const pcs: FakePc[] = [];
  const manager = createSessionManager({
    selfId,
    signaling: { send: (m) => sent.push(m), onMessage: () => () => undefined },
    createPeerConnection: () => {
      const pc = new FakePc(description);
      pcs.push(pc);
      return pc;
    },
    mediaDevices: {
      getUserMedia: () => Promise.resolve({ getTracks: () => [{ stop: () => undefined }] }),
    },
    clock: new FakeClock(),
    restorationPipeline: { stop: () => undefined },
    ui: { showMessage: () => undefined, notify: () => undefined },
    iceEnv: {},
    runtimeTurn: null,
    newSessionId: () => sessionId,
  });
  return { manager, sent, pcs };
}

const idArb = fc.stringMatching(/^[A-Za-z0-9._:-]{1,64}$/);
const descriptionArb: fc.Arbitrary<SessionDescription> = fc.record({
  type: fc.constant('offer' as const),
  sdp: fc.string({ maxLength: 200 }),
});

describe('Property 1: Offer addressing', () => {
  /**
   * Feature: retro-videophone-resurrection, Property 1: Offer addressing
   * **Validates: Requirements 1.1**
   */
  it('sends exactly one OFFER addressed to the callee for the new session, and every outgoing message is valid and addressed consistently', async () => {
    await fc.assert(
      fc.asyncProperty(
        idArb,
        idArb,
        idArb,
        descriptionArb,
        fc.array(
          fc.record({
            candidate: fc.string({ maxLength: 60 }),
            sdpMid: fc.constant('0'),
            sdpMLineIndex: fc.constant(0),
          }),
          { maxLength: 4 },
        ),
        async (selfId, calleeId, sessionId, description, candidates) => {
          const { manager, sent, pcs } = setup(selfId, sessionId, description);
          const session = await manager.startCall({ participantId: calleeId, displayName: 'Callee' });
          expect(session.id).toBe(sessionId);
          for (const candidate of candidates) pcs[0]?.onicecandidate?.({ candidate });

          const offers = sent.filter((m) => m.type === 'OFFER');
          expect(offers).toHaveLength(1);
          expect(JSON.parse(offers[0]?.payload ?? '')).toEqual(description);
          expect(sent.filter((m) => m.type === 'ICE')).toHaveLength(candidates.length);
          for (const m of sent) {
            expect(SignalMessageSchema.safeParse(m).success).toBe(true);
            expect(m.sessionId).toBe(sessionId);
            expect(m.fromParticipant).toBe(selfId);
            expect(m.toParticipant).toBe(calleeId);
          }
        },
      ),
      fcOptions,
    );
  });
});
