import { z } from 'zod';

export interface Contact {
  name: string;
  address: string;
}

export type ContactError = 'EMPTY' | 'DUPLICATE' | 'NOT_FOUND';
export type ContactResult =
  | { ok: true; book: Contact[] }
  | { ok: false; error: ContactError };

/** Schema shared with react-hook-form (via zodResolver); messages are shown in the form. */
export const ContactSchema = z.object({
  name: z.string().refine((s) => s.trim() !== '', { message: 'Name is required' }),
  address: z.string().refine((s) => s.trim() !== '', { message: 'Address is required' }),
});

function isValid(c: Contact): boolean {
  return ContactSchema.safeParse(c).success;
}

/** Requirements 19.1, 19.5, 19.6. */
export function addContact(book: readonly Contact[], c: Contact): ContactResult {
  if (!isValid(c)) return { ok: false, error: 'EMPTY' };
  if (book.some((x) => x.address === c.address)) return { ok: false, error: 'DUPLICATE' };
  return { ok: true, book: [...book, c] };
}

/** Same validation as add, excluding the edited entry. The entry keeps its position. */
export function editContact(
  book: readonly Contact[],
  address: string,
  newContact: Contact,
): ContactResult {
  const index = book.findIndex((x) => x.address === address);
  if (index < 0) return { ok: false, error: 'NOT_FOUND' };
  if (!isValid(newContact)) return { ok: false, error: 'EMPTY' };
  if (book.some((x, i) => i !== index && x.address === newContact.address)) {
    return { ok: false, error: 'DUPLICATE' };
  }
  return { ok: true, book: book.map((x, i) => (i === index ? newContact : x)) };
}

export function deleteContact(book: readonly Contact[], address: string): Contact[] {
  return book.filter((x) => x.address !== address);
}

export const VALIDATION_MESSAGES: Record<'EMPTY' | 'DUPLICATE' | 'NOT_FOUND', string> = {
  EMPTY: 'Name and address are required',
  DUPLICATE: 'A contact with this address already exists',
  NOT_FOUND: 'Contact not found',
};
