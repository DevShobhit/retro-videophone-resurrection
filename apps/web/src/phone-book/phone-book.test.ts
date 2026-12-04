import 'fake-indexeddb/auto';
import { describe, expect, it } from 'vitest';
import { addContact, deleteContact, editContact } from './validation';
import { createIdbPhoneBook, createPhoneBook } from './idb-store';

const a = { name: 'Ann', participantId: 'ann-x' };
const b = { name: 'Bob', participantId: 'bob-x' };
let n = 0;
const fresh = () => createIdbPhoneBook(`test-${n++}`);

describe('validation', () => {
  it('adds, rejects blank and duplicate', () => {
    expect(addContact([], a)).toEqual({ ok: true, book: [a] });
    expect(addContact([], { name: ' ', participantId: 'x' })).toEqual({ ok: false, error: 'EMPTY' });
    expect(addContact([], { name: 'x', participantId: '' })).toEqual({ ok: false, error: 'EMPTY' });
    expect(addContact([a], { name: 'Other', participantId: a.participantId })).toEqual({
      ok: false,
      error: 'DUPLICATE',
    });
  });
  it('edits excluding itself and deletes', () => {
    expect(editContact([a, b], a.participantId, { name: 'Anna', participantId: a.participantId })).toEqual({
      ok: true,
      book: [{ name: 'Anna', participantId: a.participantId }, b],
    });
    expect(editContact([a, b], a.participantId, { name: 'A', participantId: b.participantId })).toMatchObject({
      error: 'DUPLICATE',
    });
    expect(editContact([a], 'nope', a)).toMatchObject({ error: 'NOT_FOUND' });
    expect(deleteContact([a, b], a.participantId)).toEqual([b]);
  });
});

describe('idb phone book', () => {
  it('persists add/edit/delete across restarts', async () => {
    const name = `persist-${n++}`;
    const pb = createPhoneBook(createIdbPhoneBook(name));
    await pb.load();
    await pb.add(a);
    await pb.add(b);
    await pb.edit(a.participantId, { name: 'Ann2', participantId: 'ann2-x' });
    await pb.remove(b.participantId);
    const again = createPhoneBook(createIdbPhoneBook(name));
    expect(await again.load()).toEqual([{ name: 'Ann2', participantId: 'ann2-x' }]);
  });
  it('does not persist rejected changes and the store enforces key uniqueness', async () => {
    const store = fresh();
    const pb = createPhoneBook(store);
    await pb.add(a);
    expect((await pb.add(a)).ok).toBe(false);
    expect((await pb.add({ name: '', participantId: 'z' })).ok).toBe(false);
    expect(await store.list()).toEqual([a]);
  });
  it('records missed calls and resolves by address', async () => {
    const store = fresh();
    const pb = createPhoneBook(store);
    await pb.add(a);
    await pb.recordMissedCall(a.participantId, 5);
    expect(await store.listMissedCalls()).toMatchObject([{ address: a.participantId, at: 5 }]);
    expect(pb.findByParticipantId(a.participantId)).toEqual(a);
  });
});

describe('Participant ID validation (5.4, 5.5)', () => {
  it('rejects an invalid id with INVALID_ID, but a blank one with EMPTY', () => {
    expect(addContact([], { name: 'x', participantId: 'a@b' })).toEqual({ ok: false, error: 'INVALID_ID' });
    expect(addContact([], { name: 'x', participantId: 'a b' })).toEqual({ ok: false, error: 'INVALID_ID' });
    expect(addContact([], { name: 'x', participantId: ' ' })).toEqual({ ok: false, error: 'EMPTY' });
    expect(editContact([a], a.participantId, { name: 'x', participantId: 'bad id' })).toEqual({
      ok: false,
      error: 'INVALID_ID',
    });
  });
});
