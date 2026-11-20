import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  type ChatMessage,
  type Visibility,
  MAX_CHARS,
  formatMessage,
  paneFor,
  routeChat,
  sendChat,
  validateMessage,
} from './chat';
import { fcOptions } from './testing';

const idArb = fc.string({ minLength: 1, maxLength: 8 });
const visibilityArb: fc.Arbitrary<Visibility> = fc.oneof(
  fc.constant<Visibility>({ kind: 'Public' }),
  idArb.map((target): Visibility => ({ kind: 'Private', target })),
);
const messageArb: fc.Arbitrary<ChatMessage> = fc.record({
  id: idArb,
  sender: idArb,
  text: fc.string({ maxLength: 50 }),
  timestamp: fc.integer({ min: 0, max: 4_000_000_000_000 }),
  visibility: visibilityArb,
  status: fc.constant<'Sent'>('Sent'),
});
const slotsArb = fc
  .uniqueArray(idArb, { maxLength: 6 })
  .map((ids) => new Map(ids.map((id) => [id, { participantId: id, displayName: id }])));

const msg = (over: Partial<ChatMessage> = {}): ChatMessage => ({
  id: '1',
  sender: 'alice',
  text: 'hi',
  timestamp: Date.UTC(2025, 9, 31, 13, 5, 9),
  visibility: { kind: 'Public' },
  status: 'Sent',
  ...over,
});

describe('chat', () => {
  it('formats sender and timestamp', () => {
    expect(formatMessage(msg())).toBe('[13:05:09] alice: hi');
  });

  it('counts code points against the limit', () => {
    expect(validateMessage('😀'.repeat(MAX_CHARS)).ok).toBe(true);
    expect(validateMessage('a'.repeat(MAX_CHARS + 1))).toEqual({ ok: false, error: 'Limit is 1000 characters' });
  });

  it('marks Undelivered when transmit fails or throws', () => {
    expect(sendChat(msg(), () => false)).toMatchObject({ kind: 'undelivered', message: { status: 'Undelivered' } });
    expect(
      sendChat(msg(), () => {
        throw new Error('closed');
      }),
    ).toMatchObject({ kind: 'undelivered' });
    expect(sendChat(msg(), () => true)).toMatchObject({ kind: 'sent', message: { status: 'Sent' } });
  });

  it('does not transmit an over-length message', () => {
    let calls = 0;
    const out = sendChat(msg({ text: 'x'.repeat(1001) }), () => {
      calls++;
    });
    expect(out.kind).toBe('rejected');
    expect(calls).toBe(0);
  });

  it('routes and displays by visibility (property)', () => {
    fc.assert(
      fc.property(messageArb, slotsArb, (m, slots) => {
        const routed = routeChat(m, slots);
        if (m.visibility.kind === 'Public') {
          expect([...routed].sort()).toEqual([...slots.keys()].sort());
          expect(paneFor(m)).toBe('PublicPane');
        } else {
          const t = m.visibility.target;
          expect([...routed]).toEqual(slots.has(t) ? [t] : []);
          expect(paneFor(m)).toBe('PrivatePane');
        }
        expect(formatMessage(m)).toContain(m.sender);
      }),
      { numRuns: 100 },
    );
  });

  it('accepts iff length is at most 1000 code points (property)', () => {
    fc.assert(
      fc.property(fc.string({ unit: 'binary', maxLength: 1100 }), (text) => {
        expect(validateMessage(text).ok).toBe(Array.from(text).length <= MAX_CHARS);
      }),
      { numRuns: 100 },
    );
  });
});

describe('chat routing and display, full statement', () => {
  // Feature: retro-videophone-resurrection, Property 10: Chat routing and display
  it('**Validates: Requirements 6.1, 6.2, 6.3**', () => {
    fc.assert(
      fc.property(messageArb, slotsArb, idArb, (m, slots, other) => {
        const routed = routeChat(m, slots);
        const pane = paneFor(m);
        if (m.visibility.kind === 'Public') {
          // every slot receives it, nothing else does
          for (const id of slots.keys()) expect(routed.has(id)).toBe(true);
          expect(routed.size).toBe(slots.size);
          expect(pane).toBe('PublicPane');
        } else {
          const t = m.visibility.target;
          // only the target slot, and no other slot, receives it
          for (const id of routed) expect(id).toBe(t);
          expect(routed.size).toBe(slots.has(t) ? 1 : 0);
          if (other !== t) expect(routed.has(other)).toBe(false);
          expect(pane).toBe('PrivatePane');
        }
        // sender name and timestamp (UTC HH:MM:SS) both appear in the formatted text
        const text = formatMessage(m);
        const time = new Date(m.timestamp).toISOString().slice(11, 19);
        expect(text).toContain(m.sender);
        expect(text).toContain(time);
        expect(text).toBe(`[${time}] ${m.sender}: ${m.text}`);
        // routing does not depend on the sender or text, and does not mutate the slot map
        const before = [...slots.keys()];
        routeChat({ ...m, sender: 'x', text: '' }, slots);
        expect([...slots.keys()]).toEqual(before);
      }),
      fcOptions,
    );
  });
});
