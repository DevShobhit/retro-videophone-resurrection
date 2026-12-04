import type { SignalMessage } from '@rvr/contracts/signaling';
import { FakeClock } from '@rvr/core/clock';
import { fcOptions } from '@rvr/core/testing';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import type { Contact } from '../phone-book/validation';
import { CALLER_ID_TIMEOUT_MS, createCallerId, type PendingAlert } from './caller-id';

const SELF = 'me';
const ADDRESSES = ['a', 'b', 'c', 'd'] as const;
const SESSIONS = ['s0', 's1', 's2'] as const;

type Op =
  | {
      kind: 'offer';
      from: string;
      session: string;
      to: 'self' | 'other';
      type: 'OFFER' | 'ANSWER' | 'ICE';
      announced: string | null | undefined;
    }
  | { kind: 'accept' | 'decline' | 'cancel'; session: string }
  | { kind: 'advance'; ms: number };

const announcedArb = fc.oneof(
  fc.string({ minLength: 1, maxLength: 8 }),
  fc.constant(''),
  fc.constant(undefined),
);
const sessionArb = fc.constantFrom(...SESSIONS);
const opArb: fc.Arbitrary<Op> = fc.oneof(
  {
    weight: 4,
    arbitrary: fc.record({
      kind: fc.constant('offer' as const),
      from: fc.constantFrom(...ADDRESSES),
      session: sessionArb,
      to: fc.constantFrom('self' as const, 'self' as const, 'self' as const, 'other' as const),
      type: fc.constantFrom('OFFER' as const, 'OFFER' as const, 'OFFER' as const, 'ANSWER' as const, 'ICE' as const),
      announced: announcedArb,
    }),
  },
  {
    weight: 3,
    arbitrary: fc.record({
      kind: fc.constantFrom('accept' as const, 'decline' as const, 'cancel' as const),
      session: sessionArb,
    }),
  },
  {
    weight: 3,
    arbitrary: fc.record({
      kind: fc.constant('advance' as const),
      ms: fc.constantFrom(0, 1, 1000, 15_000, 29_999, 30_000, 30_001, 45_000),
    }),
  },
);

const bookArb = fc.uniqueArray(
  fc.record({
    participantId: fc.constantFrom(...ADDRESSES),
    name: fc.string({ minLength: 1, maxLength: 8 }),
  }),
  { selector: (c) => c.participantId, maxLength: ADDRESSES.length },
);

type Outcome = 'Ringing' | 'Accepted' | 'Declined' | 'Missed' | 'Cancelled';

interface ModelAlert {
  sessionId: string;
  from: string;
  name: string;
  startedAt: number;
  outcome: Outcome;
}

describe('Caller ID properties', () => {
  // Feature: retro-videophone-resurrection, Property 6: Caller ID name resolution and unanswered timeout
  // **Validates: Requirements 3.5, 3.6**
  it('matches the reference model for any interleaving of offers, answers, cancels and time', async () => {
    await fc.assert(
      fc.asyncProperty(bookArb, fc.array(opArb, { maxLength: 40 }), async (contacts: Contact[], ops) => {
        const clock = new FakeClock();
        const sent: SignalMessage[] = [];
        const shown: { name: string; alert: PendingAlert }[] = [];
        const dismissed: PendingAlert[] = [];
        const missed: { address: string; at: number | undefined }[] = [];
        const answered: SignalMessage[] = [];
        const callerId = createCallerId({
          selfId: SELF,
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
            showCallerIdAlert: (name, alert) => shown.push({ name, alert }),
            dismissCallerIdAlert: (a) => dismissed.push(a),
          },
          audio: { playHalloweenAlert: () => undefined },
          answerer: {
            answerOffer: (o) => {
              answered.push(o);
              return Promise.resolve();
            },
          },
        });

        // Reference model.
        const alerts: ModelAlert[] = [];
        const handles: { model: ModelAlert; alert: PendingAlert }[] = [];
        const ringing = (s: string) => alerts.find((a) => a.sessionId === s && a.outcome === 'Ringing');
        const lastHandle = (s: string) => [...handles].reverse().find((h) => h.model.sessionId === s);
        const expSent: { sessionId: string; to: string }[] = [];
        const expMissed: { address: string; at: number }[] = [];
        const expAnswered: string[] = [];
        let time = 0;

        for (const op of ops) {
          if (op.kind === 'offer') {
            const msg: SignalMessage = {
              type: op.type,
              sessionId: op.session,
              fromParticipant: op.from,
              toParticipant: op.to === 'self' ? SELF : 'someone-else',
              payload: '{}',
              ...(op.announced !== undefined ? { displayName: op.announced } : {}),
            };
            const res = callerId.onIncomingOffer(msg);
            const accepted = op.type === 'OFFER' && op.to === 'self' && ringing(op.session) === undefined;
            if (!accepted) {
              expect(res).toBeNull();
              continue;
            }
            const entry = contacts.find((c) => c.participantId === op.from);
            const name = entry?.name ?? (op.announced ? op.announced : op.from);
            const model: ModelAlert = {
              sessionId: op.session,
              from: op.from,
              name,
              startedAt: time,
              outcome: 'Ringing',
            };
            alerts.push(model);
            expect(res).not.toBeNull();
            handles.push({ model, alert: res as PendingAlert });
            // Shown synchronously, before any clock movement.
            expect(shown).toHaveLength(alerts.length);
            expect(shown[shown.length - 1]?.name).toBe(name);
            expect(res?.displayName).toBe(name);
          } else if (op.kind === 'advance') {
            clock.advance(op.ms);
            time += op.ms;
            for (const a of alerts) {
              if (a.outcome === 'Ringing' && a.startedAt + CALLER_ID_TIMEOUT_MS <= time) {
                a.outcome = 'Missed';
                expSent.push({ sessionId: a.sessionId, to: a.from });
                expMissed.push({ address: a.from, at: a.startedAt + CALLER_ID_TIMEOUT_MS });
              }
            }
          } else {
            const h = lastHandle(op.session);
            if (h === undefined) {
              callerId.onCallerCancelled(op.session);
              continue;
            }
            const live = h.model.outcome === 'Ringing';
            if (op.kind === 'accept') {
              await h.alert.accept();
              if (live) {
                h.model.outcome = 'Accepted';
                expAnswered.push(h.model.sessionId);
              }
            } else if (op.kind === 'decline') {
              h.alert.decline();
              if (live) {
                h.model.outcome = 'Declined';
                expSent.push({ sessionId: h.model.sessionId, to: h.model.from });
              }
            } else {
              callerId.onCallerCancelled(op.session);
              if (live) h.model.outcome = 'Cancelled';
            }
          }
        }

        // Mid-run agreement: ringing set matches.
        expect(callerId.pending().map((p) => p.sessionId).sort()).toEqual(
          alerts.filter((a) => a.outcome === 'Ringing').map((a) => a.sessionId).sort(),
        );

        // Settle everything: leave the rest unanswered past the timeout.
        clock.advance(CALLER_ID_TIMEOUT_MS);
        for (const a of alerts) {
          if (a.outcome === 'Ringing') {
            a.outcome = 'Missed';
            expSent.push({ sessionId: a.sessionId, to: a.from });
            expMissed.push({ address: a.from, at: a.startedAt + CALLER_ID_TIMEOUT_MS });
          }
        }
        await Promise.resolve();

        // Every alert ended in exactly one terminal state and was dismissed once.
        expect(callerId.pending()).toHaveLength(0);
        expect(clock.pending).toBe(0);
        expect(shown.map((s) => s.name)).toEqual(alerts.map((a) => a.name));
        expect(dismissed).toHaveLength(alerts.length);
        for (const h of handles) {
          expect(dismissed.filter((d) => d === h.alert)).toHaveLength(1);
          const expectedState = { Accepted: 'Accepted', Declined: 'Declined', Missed: 'Missed', Cancelled: 'Declined' }[
            h.model.outcome as Exclude<Outcome, 'Ringing'>
          ];
          expect(h.alert.state).toBe(expectedState);
        }

        // DECLINE exactly for declines and timeouts; none for accepts or cancels.
        const sortKey = (x: { sessionId: string; to: string }) => `${x.sessionId}|${x.to}`;
        expect(sent.every((m) => m.type === 'DECLINE' && m.fromParticipant === SELF)).toBe(true);
        expect(sent.map((m) => ({ sessionId: m.sessionId, to: m.toParticipant })).map(sortKey).sort()).toEqual(
          expSent.map(sortKey).sort(),
        );
        expect(sent).toHaveLength(
          alerts.filter((a) => a.outcome === 'Declined' || a.outcome === 'Missed').length,
        );

        // Exactly one missed call per timed-out alert, stamped with the timeout instant.
        expect(missed).toHaveLength(alerts.filter((a) => a.outcome === 'Missed').length);
        const missKey = (m: { address: string; at: number | undefined }) => `${m.address}@${m.at}`;
        expect(missed.map(missKey).sort()).toEqual(expMissed.map(missKey).sort());

        // answerOffer exactly for accepts.
        expect(answered.map((m) => m.sessionId).sort()).toEqual([...expAnswered].sort());
        expect(answered).toHaveLength(alerts.filter((a) => a.outcome === 'Accepted').length);
      }),
      fcOptions,
    );
  });
});
