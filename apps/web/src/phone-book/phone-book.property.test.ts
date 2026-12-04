import 'fake-indexeddb/auto';
import { fcOptions } from '@rvr/core/testing';
import fc from 'fast-check';
import { describe, it, expect } from 'vitest';
import { createIdbPhoneBook, createPhoneBook } from './idb-store';
import { addContact, ContactSchema, type Contact } from './validation';

// Small address alphabet so duplicates and NOT_FOUND cases occur often.
const addressArb = fc.constantFrom('a-x', 'b-x', 'c-x', 'd-x', '', '  ');
const nameArb = fc.constantFrom('Ann', 'Bob', 'Cy', '', ' ', '\t');
const contactArb: fc.Arbitrary<Contact> = fc.record({ name: nameArb, participantId: addressArb });

type Op =
  | { kind: 'add'; c: Contact }
  | { kind: 'edit'; participantId: string; c: Contact }
  | { kind: 'remove'; participantId: string }
  | { kind: 'restart' };

const opArb: fc.Arbitrary<Op> = fc.oneof(
  fc.record({ kind: fc.constant('add' as const), c: contactArb }),
  fc.record({ kind: fc.constant('edit' as const), participantId: addressArb, c: contactArb }),
  fc.record({ kind: fc.constant('remove' as const), participantId: addressArb }),
  fc.record({ kind: fc.constant('restart' as const) }),
);

const blank = (s: string) => s.trim() === '';
const byAddress = (l: readonly Contact[]) =>
  [...l].sort((x, y) => (x.participantId < y.participantId ? -1 : x.participantId > y.participantId ? 1 : 0));

/** Reference model: an ordered list with the rules of Requirements 19.1, 19.5, 19.6. */
function modelStep(model: Contact[], op: Op): { model: Contact[]; ok?: boolean } {
  switch (op.kind) {
    case 'add': {
      const ok =
        !blank(op.c.name) && !blank(op.c.participantId) && !model.some((x) => x.participantId === op.c.participantId);
      return { model: ok ? [...model, op.c] : model, ok };
    }
    case 'edit': {
      const i = model.findIndex((x) => x.participantId === op.participantId);
      const ok =
        i >= 0 &&
        !blank(op.c.name) &&
        !blank(op.c.participantId) &&
        !model.some((x, j) => j !== i && x.participantId === op.c.participantId);
      return { model: ok ? model.map((x, j) => (j === i ? op.c : x)) : model, ok };
    }
    case 'remove':
      return { model: model.filter((x) => x.participantId !== op.participantId) };
    case 'restart':
      return { model };
  }
}

let runId = 0;

describe('Phone_Book properties', () => {
  // Feature: retro-videophone-resurrection, Property 33: Phone book invariants
  // **Validates: Requirements 19.1, 19.2, 19.4, 19.5, 19.6**
  it('add is accepted iff both fields are non-blank and the address is new', () => {
    fc.assert(
      fc.property(fc.array(contactArb, { maxLength: 6 }), contactArb, (seed, c) => {
        // Build a valid book without duplicates by folding accepted adds.
        const book = seed.reduce<Contact[]>((b, x) => {
          const r = addContact(b, x);
          return r.ok ? r.book : b;
        }, []);
        const r = addContact(book, c);
        const expected = !blank(c.name) && !blank(c.participantId) && !book.some((x) => x.participantId === c.participantId);
        expect(r.ok).toBe(expected);
        expect(ContactSchema.safeParse(c).success).toBe(!blank(c.name) && !blank(c.participantId));
      }),
      fcOptions,
    );
  });

  // Feature: retro-videophone-resurrection, Property 33: Phone book invariants
  // **Validates: Requirements 19.1, 19.2, 19.4, 19.5, 19.6**
  it('stays equal to the reference model, has unique addresses, and reloads equal after restart', async () => {
    await fc.assert(
      fc.asyncProperty(fc.array(opArb, { maxLength: 15 }), async (ops) => {
        const name = `prop-${runId++}`; // fresh database per run on one shared fake-indexeddb factory
        let store = createIdbPhoneBook(name);
        let pb = createPhoneBook(store);
        await pb.load();
        let model: Contact[] = [];
        for (const op of ops) {
          const step = modelStep(model, op);
          if (op.kind === 'add') expect((await pb.add(op.c)).ok).toBe(step.ok);
          else if (op.kind === 'edit') expect((await pb.edit(op.participantId, op.c)).ok).toBe(step.ok);
          else if (op.kind === 'remove') await pb.remove(op.participantId);
          else {
            store = createIdbPhoneBook(name);
            pb = createPhoneBook(store);
            const loaded = await pb.load();
            expect(byAddress(loaded)).toEqual(byAddress(model));
            // Display order after a reload is the store's key order; the requirements do not fix it.
            step.model = loaded;
          }
          model = step.model;
          expect(pb.contacts()).toEqual(model);
          expect(new Set(model.map((x) => x.participantId)).size).toBe(model.length);
        }
        // Simulated restart: persisted contents equal the model (store order is key order).
        const reloaded = createPhoneBook(createIdbPhoneBook(name));
        expect(byAddress(await reloaded.load())).toEqual(byAddress(model));
      }),
      fcOptions,
    );
  });
});
