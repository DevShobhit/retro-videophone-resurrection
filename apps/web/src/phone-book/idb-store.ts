import { parsePeerId } from '@rvr/core/desktop';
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
export const DB_VERSION = 2;

/** True when the id passes the Peer_ID_Rules (computed on demand, never stored). */
export const isValidContactId = (participantId: string): boolean =>
  parsePeerId(participantId) !== null;

/**
 * v1 -> v2 record transform: keeps `name`, renames `address` to `participantId` and drops every other
 * field. Ids that fail the Peer_ID_Rules are kept unchanged (flagged at load time, not here).
 */
export function migrateContacts(records: readonly unknown[]): Contact[] {
  const out: Contact[] = [];
  for (const r of records) {
    if (typeof r !== 'object' || r === null) continue;
    const { name, address } = r as { name?: unknown; address?: unknown };
    if (typeof address !== 'string') continue;
    out.push({ name: typeof name === 'string' ? name : '', participantId: address });
  }
  return out;
}

export function createIdbPhoneBook(name: string = DB_NAME): PhoneBookStore {
  let dbPromise: Promise<IDBPDatabase<PhoneBookDB>> | undefined;
  const db = () =>
    (dbPromise ??= openDB<PhoneBookDB>(name, DB_VERSION, {
      async upgrade(d, oldVersion, _newVersion, tx) {
        if (oldVersion === 0) {
          d.createObjectStore('contacts', { keyPath: 'participantId' });
          d.createObjectStore('missedCalls', { keyPath: 'id', autoIncrement: true });
          return;
        }
        if (oldVersion < 2) {
          // Read the old address-keyed records first, then recreate the store keyed by participantId.
          const old = (await tx.objectStore('contacts' as never).getAll()) as unknown[];
          d.deleteObjectStore('contacts');
          const next = d.createObjectStore('contacts', { keyPath: 'participantId' });
          for (const c of migrateContacts(old)) await next.put(c);
        }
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
  /** Participant IDs that fail the Peer_ID_Rules, computed at `load()`. */
  invalidContactIds(): ReadonlySet<string>;
  add(c: Contact): Promise<ContactResult>;
  edit(participantId: string, c: Contact): Promise<ContactResult>;
  remove(participantId: string): Promise<Contact[]>;
  findByParticipantId(participantId: string): Contact | undefined;
  recordMissedCall(address: string, at?: number): Promise<void>;
}

/** Pure validation plus persistence after every accepted change. Rejected changes never touch the store. */
export function createPhoneBook(store: PhoneBookStore): PhoneBook {
  let book: Contact[] = [];
  let invalid: ReadonlySet<string> = new Set();
  return {
    async load() {
      book = await store.list();
      invalid = new Set(book.filter((c) => !isValidContactId(c.participantId)).map((c) => c.participantId));
      return book;
    },
    contacts: () => book,
    invalidContactIds: () => invalid,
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
