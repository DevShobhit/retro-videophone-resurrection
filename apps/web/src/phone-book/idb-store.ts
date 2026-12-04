import { openDB, type DBSchema, type IDBPDatabase } from 'idb';
import {
  addContact,
  deleteContact,
  editContact,
  type Contact,
  type ContactResult,
} from './validation';

export interface MissedCall {
  address: string;
  at: number;
}

export interface PhoneBookStore {
  list(): Promise<Contact[]>;
  put(c: Contact): Promise<void>;
  delete(participantId: string): Promise<void>;
  /** Atomically removes `oldParticipantId` and stores `c` (used when an edit changes the Participant ID). */
  replace(oldParticipantId: string, c: Contact): Promise<void>;
  recordMissedCall(call: MissedCall): Promise<void>;
  listMissedCalls(): Promise<MissedCall[]>;
}

interface PhoneBookDB extends DBSchema {
  contacts: { key: string; value: Contact };
  missedCalls: { key: number; value: MissedCall };
}

export const DB_NAME = 'rvr-phone-book';
const DB_VERSION = 1;

export function createIdbPhoneBook(name: string = DB_NAME): PhoneBookStore {
  let dbPromise: Promise<IDBPDatabase<PhoneBookDB>> | undefined;
  const db = () =>
    (dbPromise ??= openDB<PhoneBookDB>(name, DB_VERSION, {
      upgrade(d) {
        d.createObjectStore('contacts', { keyPath: 'participantId' });
        d.createObjectStore('missedCalls', { keyPath: 'id', autoIncrement: true });
      },
    }));
  return {
    async list() {
      return (await db()).getAll('contacts');
    },
    async put(c) {
      await (await db()).put('contacts', c);
    },
    async delete(participantId) {
      await (await db()).delete('contacts', participantId);
    },
    async replace(oldParticipantId, c) {
      const tx = (await db()).transaction('contacts', 'readwrite');
      await Promise.all([tx.store.delete(oldParticipantId), tx.store.put(c), tx.done]);
    },
    async recordMissedCall(call) {
      await (await db()).add('missedCalls', { ...call });
    },
    async listMissedCalls() {
      return (await db()).getAll('missedCalls');
    },
  };
}

export interface PhoneBook {
  /** Loads persisted contacts (call at startup). */
  load(): Promise<Contact[]>;
  contacts(): Contact[];
  add(c: Contact): Promise<ContactResult>;
  edit(participantId: string, c: Contact): Promise<ContactResult>;
  remove(participantId: string): Promise<Contact[]>;
  findByParticipantId(participantId: string): Contact | undefined;
  recordMissedCall(address: string, at?: number): Promise<void>;
}

/** Pure validation plus persistence after every accepted change. Rejected changes never touch the store. */
export function createPhoneBook(store: PhoneBookStore): PhoneBook {
  let book: Contact[] = [];
  return {
    async load() {
      book = await store.list();
      return book;
    },
    contacts: () => book,
    async add(c) {
      const r = addContact(book, c);
      if (r.ok) {
        await store.put(c);
        book = r.book;
      }
      return r;
    },
    async edit(participantId, c) {
      const r = editContact(book, participantId, c);
      if (r.ok) {
        if (c.participantId === participantId) await store.put(c);
        else await store.replace(participantId, c);
        book = r.book;
      }
      return r;
    },
    async remove(participantId) {
      const next = deleteContact(book, participantId);
      if (next.length !== book.length) {
        await store.delete(participantId);
        book = next;
      }
      return book;
    },
    findByParticipantId: (participantId) => book.find((x) => x.participantId === participantId),
    recordMissedCall: (address, at = Date.now()) => store.recordMissedCall({ address, at }),
  };
}
