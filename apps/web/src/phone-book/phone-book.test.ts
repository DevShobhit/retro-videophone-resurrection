import 'fake-indexeddb/auto';
import { describe, expect, it } from 'vitest';
import { addContact, deleteContact, editContact } from './validation';
import { createIdbPhoneBook, createPhoneBook } from './idb-store';

const a = { name: 'Ann', address: 'ann@x' };
const b = { name: 'Bob', address: 'bob@x' };
let n = 0;
const fresh = () => createIdbPhoneBook(`test-${n++}`);

describe('validation', () => {
  it('adds, rejects blank and duplicate', () => {
    expect(addContact([], a)).toEqual({ ok: true, book: [a] });
    expect(addContact([], { name: ' ', address: 'x' })).toEqual({ ok: false, error: 'EMPTY' });
    expect(addContact([], { name: 'x', address: '' })).toEqual({ ok: false, error: 'EMPTY' });
    expect(addContact([a], { name: 'Other', address: a.address })).toEqual({
      ok: false,
      error: 'DUPLICATE',
    });
  });
  it('edits excluding itself and deletes', () => {
    expect(editContact([a, b], a.address, { name: 'Anna', address: a.address })).toEqual({
      ok: true,
      book: [{ name: 'Anna', address: a.address }, b],
    });
    expect(editContact([a, b], a.address, { name: 'A', address: b.address })).toMatchObject({
      error: 'DUPLICATE',
    });
    expect(editContact([a], 'nope', a)).toMatchObject({ error: 'NOT_FOUND' });
    expect(deleteContact([a, b], a.address)).toEqual([b]);
  });
});

describe('idb phone book', () => {
  it('persists add/edit/delete across restarts', async () => {
    const name = `persist-${n++}`;
    const pb = createPhoneBook(createIdbPhoneBook(name));
    await pb.load();
    await pb.add(a);
    await pb.add(b);
    await pb.edit(a.address, { name: 'Ann2', address: 'ann2@x' });
    await pb.remove(b.address);
    const again = createPhoneBook(createIdbPhoneBook(name));
    expect(await again.load()).toEqual([{ name: 'Ann2', address: 'ann2@x' }]);
  });
  it('does not persist rejected changes and the store enforces key uniqueness', async () => {
    const store = fresh();
    const pb = createPhoneBook(store);
    await pb.add(a);
    expect((await pb.add(a)).ok).toBe(false);
    expect((await pb.add({ name: '', address: 'z' })).ok).toBe(false);
    expect(await store.list()).toEqual([a]);
  });
  it('records missed calls and resolves by address', async () => {
    const store = fresh();
    const pb = createPhoneBook(store);
    await pb.add(a);
    await pb.recordMissedCall(a.address, 5);
    expect(await store.listMissedCalls()).toMatchObject([{ address: a.address, at: 5 }]);
    expect(pb.findByAddress(a.address)).toEqual(a);
  });
});
