import { z } from 'zod';

/**
 * Browser validators for signaling messages. They mirror the pydantic models in
 * `apps/server/src/rvr_server/models/signaling.py` and are written by hand (no
 * `z.fromJSONSchema`). Task 4.4 adds `signaling.check.ts`, which checks their inferred
 * types against the generated `api.d.ts`. The shared fixtures in `vectors/` keep both sides aligned.
 */

export const SIGNAL_TYPES = ['OFFER', 'ANSWER', 'ICE', 'DECLINE', 'HANGUP'] as const;

/** Pydantic counts code points, `String.length` counts UTF-16 units. */
const codePointLength = (value: string): number => Array.from(value).length;

const maxCodePoints = (max: number) => (value: string) => codePointLength(value) <= max;

const Id = z
  .string()
  .regex(/^[A-Za-z0-9._:-]+$/)
  .refine(maxCodePoints(64), { message: 'at most 64 characters' });

export const SignalTypeSchema = z.enum(SIGNAL_TYPES);

export const SignalMessageSchema = z.strictObject({
  type: SignalTypeSchema,
  sessionId: Id,
  fromParticipant: Id,
  toParticipant: Id,
  payload: z.string().refine(maxCodePoints(65_536), { message: 'at most 65536 characters' }),
  displayName: z
    .string()
    .refine(maxCodePoints(64), { message: 'at most 64 characters' })
    .nullable()
    .optional(),
});

export const SignalErrorSchema = z.strictObject({
  type: z.literal('ERROR').default('ERROR'),
  errorCode: z.number().int(),
  message: z.string(),
  sessionId: z.string().nullable().optional(),
});

export const TokenMessageSchema = z.strictObject({
  type: z.literal('SESSION_TOKEN').default('SESSION_TOKEN'),
  token: z.string(),
  expiresAt: z.number().int(),
});

export type SignalMessage = z.infer<typeof SignalMessageSchema>;
export type SignalError = z.infer<typeof SignalErrorSchema>;
export type TokenMessage = z.infer<typeof TokenMessageSchema>;
