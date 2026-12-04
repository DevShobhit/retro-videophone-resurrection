import 'fake-indexeddb/auto';
import { openDB } from 'idb';
import { describe, expect, it } from 'vitest';
import { createPhoneBookStore } from '../stores/phoneBookStore';
import { createIdbPhoneBook, createPhoneBook, DB_VERSION, migrateContacts } from './idb-store';

describe('phone book v1 to v2 migration', () => {
  it('migrateContacts renames address, drops removed fields and keeps invalid ids', () => {
    expect(
      migrateContacts([
        { name: 'Ann', address: 'ann-x', conferenceId: 'c', password: 'p', sendVideo: true },
        { name: 'Bad', address: '10.0.0.1:80 !' },
      ]),
    ).toEqual([
      { name: 'Ann', participantId: 'ann-x' },
      { name: 'Bad', participantId: '10.0.0.1:80 !' },
    ]);
  });

  it('upgrades a real v1 database without losing records', async () => {
    expect(DB_VERSION).toBe(2);
    const name = 'migration-test';
    const v1 = await openDB(name, 1, {
      upgrade(d) {
        d.createObjectStore('contacts', { keyPath: 'address' });
        d.createObjectStore('missedCalls', { keyPath: 'id', autoIncrement: true });
      },
    });
    await v1.put('contacts', { name: 'Ann', address: 'ann-x', password: 'secret', sendVideo: true });
    await v1.put('contacts', { name: 'Bob', address: 'bob-x' });
    await v1.put('contacts', { name: 'Old', address: 'not a valid id!' });
    await v1.add('missedCalls', { address: 'ann-x', at: 5 });
    v1.close();

    const store = createIdbPhoneBook(name);
    const list = (await store.list()).sort((a, b) => a.name.localeCompare(b.name));
    expect(list).toEqual([
      { name: 'Ann', participantId: 'ann-x' },
      { name: 'Bob', participantId: 'bob-x' },
      { name: 'Old', participantId: 'not a valid id!' },
    ]);
    expect(await store.listMissedCalls()).toEqual([{ id: 1, address: 'ann-x', at: 5 }]);

    const ps = createPhoneBookStore(createPhoneBook(store));
    await ps.getState().load();
    expect([...ps.getState().invalidContactIds]).toEqual(['not a valid id!']);
  });
});
