import type { z } from 'zod';
import type { components } from './api';
import { SignalErrorSchema, SignalMessageSchema, TokenMessageSchema } from './signaling';

/**
 * Type-level check only (nothing runs): the zod schemas must produce the types that the
 * generated `api.d.ts` declares, so a drift between the pydantic models and the schemas fails `tsc`.
 *
 * openapi-typescript marks fields that have a default as required. The wire accepts those
 * fields as absent, and the zod schemas leave them optional, so the check relaxes exactly those.
 */
type Schemas = components['schemas'];
type WithOptional<T, K extends keyof T> = Omit<T, K> & { [P in K]?: T[P] | undefined };

export const signalMessageCheck = SignalMessageSchema satisfies z.ZodType<
  WithOptional<Schemas['SignalMessage'], 'displayName'>
>;
export const signalErrorCheck = SignalErrorSchema satisfies z.ZodType<
  WithOptional<Schemas['SignalError'], 'sessionId'>
>;
export const tokenMessageCheck = TokenMessageSchema satisfies z.ZodType<
  WithOptional<Schemas['TokenMessage'], 'type'>
>;
