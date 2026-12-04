import type { SignalMessage } from '@rvr/contracts/signaling';
import { FakeClock } from '@rvr/core/clock';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import type { Contact } from '../phone-book/validation';
import {
  CALLER_ID_TIMEOUT_MS,
  createCallerId,
  resolveDisplayName,
  type PendingAlert,
} from './caller-id';

const offer = (from = 'alice', displayName?: string, sessionId = 's1'): SignalMessage => ({
  type: 'OFFER',
  sessionId,
  fromParticipant: from,
  toParticipant: 'me',
  payload: JSON.stringify({ type: 'offer', sdp: 'v=0' }),
  ...(displayName !== undefined ? { displayName } : {}),
});

function setup(contacts: Contact[] = []) {
  const clock = new FakeClock();
  const sent: SignalMessage[] = [];
  const shown: { name: string; at: number }[] = [];
  const dismissed: PendingAlert[] = [];
  const missed: { address: string; at: number | undefined }[] = [];
  const answered: SignalMessage[] = [];
  let sounds = 0;
  const callerId = createCallerId({
    selfId: 'me',
    clock,
    signaling: { send: (m) => sent.push(m) },
    phoneBook: {
      findByParticipantId: (a) => contacts.find((c) => c.participantId === a),
      recordMissedCall: (address, at) => {
        missed.push({ address, at });
        return Promise.resolve();
      },
    },
    ui: {
      showCallerIdAlert: (name) => shown.push({ name, at: clock.now() }),
      dismissCallerIdAlert: (a) => dismissed.push(a),
    },
    audio: { playHalloweenAlert: () => void sounds++ },
    answerer: {
      answerOffer: (o) => {
        answered.push(o);
        return Promise.resolve();
      },
    },
  });
  return { clock, sent, shown, dismissed, missed, answered, callerId, sounds: () => sounds };
}

describe('caller id', () => {
  it('shows the alert immediately with the phone book name and plays the sound', () => {
    const t = setup([{ name: 'Alice B', participantId: 'alice' }]);
    const alert = t.callerId.onIncomingOffer(offer('alice', 'announced'));
    expect(t.shown).toEqual([{ name: 'Alice B', at: 0 }]);
    expect(t.sounds()).toBe(1);
    expect(alert?.state).toBe('Ringing');
  });

  it('falls back to the announced name, then the address', () => {
    const t = setup();
    expect(t.callerId.onIncomingOffer(offer('bob', 'Bobby', 's2'))?.displayName).toBe('Bobby');
    expect(t.callerId.onIncomingOffer(offer('carol', undefined, 's3'))?.displayName).toBe('carol');
  });

  it('accept answers the offer and cancels the timeout', () => {
    const t = setup();
    const alert = t.callerId.onIncomingOffer(offer());
    void alert?.accept();
    expect(t.answered).toHaveLength(1);
    expect(alert?.state).toBe('Accepted');
    t.clock.advance(CALLER_ID_TIMEOUT_MS * 2);
    expect(t.sent).toEqual([]);
    expect(t.missed).toEqual([]);
    expect(t.dismissed).toHaveLength(1);
  });

  it('decline sends DECLINE to the caller without recording a missed call', () => {
    const t = setup();
    const alert = t.callerId.onIncomingOffer(offer());
    alert?.decline();
    alert?.decline();
    expect(t.sent).toEqual([
      { type: 'DECLINE', sessionId: 's1', fromParticipant: 'me', toParticipant: 'alice', payload: '' },
    ]);
    t.clock.advance(CALLER_ID_TIMEOUT_MS * 2);
    expect(t.missed).toEqual([]);
  });

  it('declines and records exactly one missed call after 30 s', () => {
    const t = setup();
    const alert = t.callerId.onIncomingOffer(offer());
    t.clock.advance(CALLER_ID_TIMEOUT_MS - 1);
    expect(t.sent).toEqual([]);
    t.clock.advance(1);
    t.clock.advance(CALLER_ID_TIMEOUT_MS);
    expect(t.sent.map((m) => m.type)).toEqual(['DECLINE']);
    expect(t.missed).toEqual([{ address: 'alice', at: CALLER_ID_TIMEOUT_MS }]);
    expect(alert?.state).toBe('Missed');
    void alert?.accept();
    expect(t.answered).toEqual([]);
  });

  it('ignores non-offers and offers for someone else; cancel records nothing', () => {
    const t = setup();
    expect(t.callerId.onIncomingOffer({ ...offer(), type: 'ICE' })).toBeNull();
    expect(t.callerId.onIncomingOffer({ ...offer(), toParticipant: 'x' })).toBeNull();
    t.callerId.onIncomingOffer(offer());
    t.callerId.onCallerCancelled('s1');
    t.clock.advance(CALLER_ID_TIMEOUT_MS);
    expect(t.sent).toEqual([]);
    expect(t.missed).toEqual([]);
    expect(t.callerId.pending()).toEqual([]);
  });

  it('property: name resolution prefers the phone book', () => {
    fc.assert(
      fc.property(
        fc.string({ minLength: 1 }),
        fc.string({ minLength: 1 }),
        fc.string({ minLength: 1 }),
        fc.boolean(),
        (address, bookName, announced, inBook) => {
          const book = { findByParticipantId: () => (inBook ? { name: bookName, participantId: address } : undefined) };
          expect(resolveDisplayName(address, announced, book)).toBe(inBook ? bookName : announced);
        },
      ),
    );
  });
});
