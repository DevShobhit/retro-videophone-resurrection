import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { SignalErrorSchema, SignalMessageSchema, TokenMessageSchema } from '../src/signaling';

interface Vector {
  name: string;
  schema: 'SignalMessage' | 'SignalError' | 'TokenMessage';
  value: unknown;
}

const load = (file: string): Vector[] =>
  JSON.parse(readFileSync(new URL(`../vectors/${file}`, import.meta.url), 'utf8')) as Vector[];

const schemas = { SignalMessage: SignalMessageSchema, SignalError: SignalErrorSchema,
  TokenMessage: TokenMessageSchema,
};

describe('signaling zod schemas against the exported fixtures', () => {
  it.each(load('signaling-valid.json'))('accepts $name', ({ schema, value }) => {
    expect(schemas[schema].safeParse(value).success).toBe(true);
  });

  it.each(load('signaling-invalid.json'))('rejects $name', ({ schema, value }) => {
    expect(schemas[schema].safeParse(value).success).toBe(false);
  });

  it('counts astral characters as one character, like pydantic', () => {
    const value = { type: 'OFFER', sessionId: 's', fromParticipant: 'a', toParticipant: 'b', payload: '😀'.repeat(65_536) };
    expect(SignalMessageSchema.safeParse(value).success).toBe(true);
  });
});
