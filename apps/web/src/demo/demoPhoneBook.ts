import { addContact, deleteContact, editContact, type Contact } from '../phone-book/validation';
import type { PhoneBook } from '../phone-book/idb-store';

/** The Phone Book source the panel depends on. */
export type PhoneBookSource = PhoneBook;

/** In-memory Phone Book. It imports no storage code and never opens IndexedDB (Requirement 30.6). */
export function createDemoPhoneBook(seedContacts: readonly Contact[]): PhoneBookSource {
  let book: Contact[] = seedContacts.map((c) => ({ ...c }));
  const missed: Array<{ participantId: string; at: number }> = [];
  return {
    async load() {
      return book;
    },
    contacts: () => book,
    invalidContactIds: () => new Set<string>(),
    async add(c) {
      const r = addContact(book, c);
      if (r.ok) book = r.book;
      return r;
    },
    async edit(participantId, c) {
      const r = editContact(book, participantId, c);
      if (r.ok) book = r.book;
      return r;
    },
    async remove(participantId) {
      book = deleteContact(book, participantId);
      return book;
    },
    findByParticipantId: (participantId) => book.find((x) => x.participantId === participantId),
    async recordMissedCall(participantId, at = 0) {
      missed.push({ participantId, at });
    },
  };
}
