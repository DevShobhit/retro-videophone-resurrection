import type { ContactError, Contact } from '../phone-book/validation';
import { createIdbPhoneBook, createPhoneBook, type PhoneBook } from '../phone-book/idb-store';
import { createStore, useStore, type StoreApi } from 'zustand';

export interface PhoneBookState {
  contacts: readonly Contact[];
  loaded: boolean;
  /** Participant IDs that fail the Peer_ID_Rules, computed at `load()`. */
  invalidContactIds: ReadonlySet<string>;
  /** Last persistence failure, cleared by the next successful change. */
  persistError: string | null;
  /** The underlying book, for `createCallerId` (`findByAddress`, `recordMissedCall`). */
  phoneBook: PhoneBook;
  load(): Promise<void>;
  /** Resolves to the rejection reason, or null when the change was stored. */
  add(c: Contact): Promise<ContactError | null>;
  edit(address: string, c: Contact): Promise<ContactError | null>;
  remove(address: string): Promise<void>;
}

/** Mirrors a PhoneBook (IndexedDB through `createIdbPhoneBook` by default). */
export function createPhoneBookStore(
  book: PhoneBook = createPhoneBook(createIdbPhoneBook()),
): StoreApi<PhoneBookState> {
  return createStore<PhoneBookState>()((set) => {
    const guard = async <T>(fn: () => Promise<T>, fallback: T): Promise<T> => {
      try {
        const r = await fn();
        set({ contacts: book.contacts(), persistError: null });
        return r;
      } catch (e) {
        set({ persistError: e instanceof Error ? e.message : 'Phone book could not be saved' });
        return fallback;
      }
    };
    return {
      contacts: [],
      loaded: false,
      invalidContactIds: new Set<string>(),
      persistError: null,
      phoneBook: book,
      async load() {
        await guard(() => book.load(), []);
        set({ loaded: true, invalidContactIds: book.invalidContactIds() });
      },
      add: (c) => guard(async () => {
        const r = await book.add(c);
        return r.ok ? null : r.error;
      }, null),
      edit: (address, c) => guard(async () => {
        const r = await book.edit(address, c);
        return r.ok ? null : r.error;
      }, null),
      async remove(address) {
        await guard(() => book.remove(address), []);
      },
    };
  });
}

/** App-wide store. IndexedDB opens on first use, so importing this module touches no storage. */
export const phoneBookStore = createPhoneBookStore();

export function usePhoneBookStore<T>(selector: (s: PhoneBookState) => T): T {
  return useStore(phoneBookStore, selector);
}
