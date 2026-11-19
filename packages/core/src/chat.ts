import type { Millis } from './types';

export const MAX_CHARS = 1000;

export type Visibility = { kind: 'Public' } | { kind: 'Private'; target: string };
export type ChatStatus = 'Sent' | 'Undelivered';
export type Pane = 'PublicPane' | 'PrivatePane';

export interface ChatMessage {
  id: string;
  sender: string;
  text: string;
  timestamp: Millis;
  visibility: Visibility;
  status: ChatStatus;
}

export type ValidationResult = { ok: true } | { ok: false; error: string };

/** Length is counted in code points, matching the signaling schemas. */
export function codePointLength(text: string): number {
  return Array.from(text).length;
}

export function validateMessage(text: string): ValidationResult {
  if (codePointLength(text) > MAX_CHARS) {
    return { ok: false, error: `Limit is ${MAX_CHARS} characters` };
  }
  return { ok: true };
}

/** Participant ids that receive the message. Only the keys of `slots` are read. */
export function routeChat(msg: ChatMessage, slots: ReadonlyMap<string, unknown>): Set<string> {
  if (msg.visibility.kind === 'Public') return new Set(slots.keys());
  return slots.has(msg.visibility.target) ? new Set([msg.visibility.target]) : new Set();
}

export function paneFor(msg: Pick<ChatMessage, 'visibility'>): Pane {
  return msg.visibility.kind === 'Public' ? 'PublicPane' : 'PrivatePane';
}

const pad = (n: number, width = 2): string => String(n).padStart(width, '0');

/** UTC `HH:MM:SS`, so output does not depend on the host time zone. */
export function formatTime(timestamp: Millis): string {
  const d = new Date(timestamp);
  return `${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}:${pad(d.getUTCSeconds())}`;
}

export function formatMessage(msg: ChatMessage): string {
  return `[${formatTime(msg.timestamp)}] ${msg.sender}: ${msg.text}`;
}

export function markUndelivered(msg: ChatMessage): ChatMessage {
  return { ...msg, status: 'Undelivered' };
}

export type SendOutcome =
  | { kind: 'sent'; message: ChatMessage }
  | { kind: 'undelivered'; message: ChatMessage }
  | { kind: 'rejected'; error: string };

/**
 * Validates, then transmits through `transmit`. An over-length message is
 * rejected and never transmitted. A throw or `false` from `transmit` marks
 * the message Undelivered.
 */
export function sendChat(msg: ChatMessage, transmit: (msg: ChatMessage) => boolean | void): SendOutcome {
  const v = validateMessage(msg.text);
  if (!v.ok) return { kind: 'rejected', error: v.error };
  const sent: ChatMessage = { ...msg, status: 'Sent' };
  try {
    if (transmit(sent) === false) return { kind: 'undelivered', message: markUndelivered(msg) };
  } catch {
    return { kind: 'undelivered', message: markUndelivered(msg) };
  }
  return { kind: 'sent', message: sent };
}
