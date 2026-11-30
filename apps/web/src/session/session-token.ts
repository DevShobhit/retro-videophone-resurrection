/** Session_Token storage. Tab-scoped `sessionStorage` only, never `localStorage`; never logged. */
export const SESSION_TOKEN_KEY = 'rvr.sessionToken';

export interface StoredSessionToken {
  token: string;
  /** Unix seconds, as sent by the server. */
  expiresAt: number;
}

interface StoredRecord extends StoredSessionToken {
  participantId: string;
}

function storage(): Storage | null {
  try {
    return typeof sessionStorage === 'undefined' ? null : sessionStorage;
  } catch {
    return null;
  }
}

/** Latest token issued for `participantId`, or null when none is stored for that id. */
export function getSessionToken(participantId: string): StoredSessionToken | null {
  const s = storage();
  if (s === null) return null;
  try {
    const raw = s.getItem(SESSION_TOKEN_KEY);
    if (raw === null) return null;
    const rec = JSON.parse(raw) as Partial<StoredRecord> | null;
    if (
      rec === null ||
      typeof rec !== 'object' ||
      rec.participantId !== participantId ||
      typeof rec.token !== 'string' ||
      typeof rec.expiresAt !== 'number'
    ) {
      return null;
    }
    return { token: rec.token, expiresAt: rec.expiresAt };
  } catch {
    return null;
  }
}

/** Stores `value` for `participantId`, replacing any earlier value. */
export function setSessionToken(participantId: string, value: StoredSessionToken): void {
  const rec: StoredRecord = { participantId, token: value.token, expiresAt: value.expiresAt };
  try {
    storage()?.setItem(SESSION_TOKEN_KEY, JSON.stringify(rec));
  } catch {
    // Storage full or blocked: the token is only an optimisation for reconnects.
  }
}

export function clearSessionToken(): void {
  try {
    storage()?.removeItem(SESSION_TOKEN_KEY);
  } catch {
    // ignore
  }
}
