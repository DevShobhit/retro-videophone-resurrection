import { parsePeerId } from '@rvr/core/desktop';
import { z } from 'zod';

export interface Contact {
  name: string;
  participantId: string;
}

export type ContactError = 'EMPTY' | 'DUPLICATE' | 'NOT_FOUND' | 'INVALID_ID';
export type ContactResult =
  | { ok: true; book: Contact[] }
  | { ok: false; error: ContactError };

/** Schema shared with react-hook-form (via zodResolver); messages are shown in the form. */
export const ContactSchema = z.object({
  name: z.string().refine((s) => s.trim() !== '', { message: 'Name is required' }),
  participantId: z
    .string()
    .refine((s) => s.trim() !== '', { message: 'Participant ID is required' })
    .refine((s) => s.trim() === '' || parsePeerId(s) !== null, {
      message: 'Participant ID is not valid',
    }),
});

/** `null` when the contact is acceptable, else the reason. A blank field wins over an invalid id. */
function rejection(c: Contact): 'EMPTY' | 'INVALID_ID' | null {
  if (c.name.trim() === '' || c.participantId.trim() === '') return 'EMPTY';
  return parsePeerId(c.participantId) === null ? 'INVALID_ID' : null;
}

/** Requirements 5.3 to 5.6. */
export function addContact(book: readonly Contact[], c: Contact): ContactResult {
  const bad = rejection(c);
  if (bad !== null) return { ok: false, error: bad };
  if (book.some((x) => x.participantId === c.participantId)) {
    return { ok: false, error: 'DUPLICATE' };
  }
  return { ok: true, book: [...book, c] };
}

/** Same validation as add, excluding the edited entry. The entry keeps its position. */
export function editContact(
  book: readonly Contact[],
  participantId: string,
  newContact: Contact,
): ContactResult {
  const index = book.findIndex((x) => x.participantId === participantId);
  if (index < 0) return { ok: false, error: 'NOT_FOUND' };
  const bad = rejection(newContact);
  if (bad !== null) return { ok: false, error: bad };
  if (book.some((x, i) => i !== index && x.participantId === newContact.participantId)) {
    return { ok: false, error: 'DUPLICATE' };
  }
  return { ok: true, book: book.map((x, i) => (i === index ? newContact : x)) };
}

export function deleteContact(book: readonly Contact[], participantId: string): Contact[] {
  return book.filter((x) => x.participantId !== participantId);
}

export const VALIDATION_MESSAGES: Record<ContactError, string> = {
  EMPTY: 'Name and Participant ID are required',
  DUPLICATE: 'A contact with this Participant ID already exists',
  NOT_FOUND: 'Contact not found',
  INVALID_ID: 'Participant ID is not valid',
};
