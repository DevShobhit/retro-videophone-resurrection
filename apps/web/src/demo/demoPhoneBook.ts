import { addContact, deleteContact, editContact, type Contact } from '../phone-book/validation';
import type { PhoneBook } from '../phone-book/idb-store';

/** The Phone Book source the panel depends on. */
export type PhoneBookSource = PhoneBook;

/** In-memory Phone Book. It imports no storage code and never opens IndexedDB (Requirement 30.6). */
export function createDemoPhoneBook(seedContacts: readonly Contact[]): PhoneBookSource {
  let book: Contact[] = seedContacts.map((c) => ({ ...c }));
  const missed: Array<{ address: string; at: number }> = [];
  return {
    async load() {
      return book;
    },
    contacts: () => book,
    async add(c) {
      const r = addContact(book, c);
      if (r.ok) book = r.book;
      return r;
    },
    async edit(address, c) {
      const r = editContact(book, address, c);
      if (r.ok) book = r.book;
      return r;
    },
    async remove(address) {
      book = deleteContact(book, address);
      return book;
    },
    findByAddress: (address) => book.find((x) => x.address === address),
    async recordMissedCall(address, at = 0) {
      missed.push({ address, at });
    },
  };
}
