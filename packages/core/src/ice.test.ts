import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { DEFAULT_GOOGLE_STUN, buildIceServers, readViteEnv } from './ice';
import { fcOptions } from './testing';

describe('buildIceServers', () => {
  it('defaults to Google STUN only when no TURN is available', () => {
    expect(buildIceServers({}, null)).toEqual([{ urls: [DEFAULT_GOOGLE_STUN] }]);
  });

  it('appends the runtime TURN entry after STUN', () => {
    const turn = { urls: ['turn:t.example:3478'], username: 'u', credential: 'c' };
    expect(buildIceServers({}, turn)).toEqual([{ urls: [DEFAULT_GOOGLE_STUN] }, turn]);
  });

  it('uses configured STUN URLs, split on commas', () => {
    expect(buildIceServers({ stunUrls: 'stun:a:1, stun:b:2' }, null)).toEqual([
      { urls: ['stun:a:1', 'stun:b:2'] },
    ]);
  });

  it('falls back to the default for a blank STUN value', () => {
    expect(buildIceServers({ stunUrls: ' , ' }, null)[0]?.urls).toEqual([DEFAULT_GOOGLE_STUN]);
  });
});

describe('readViteEnv', () => {
  it('reads only the three public variables', () => {
    const env = readViteEnv({
      VITE_SIGNALING_URL: 'wss://s.example/signal',
      VITE_PROXY_URL: 'https://s.example',
      VITE_STUN_URLS: 'stun:a:1',
      VITE_TURN_SECRET: 'nope',
      MODE: 'production',
    });
    expect(env).toEqual({
      signalingUrl: 'wss://s.example/signal',
      proxyUrl: 'https://s.example',
      stunUrls: 'stun:a:1',
    });
  });

  it('omits missing, empty, and non-string values', () => {
    expect(readViteEnv({ VITE_PROXY_URL: '', VITE_STUN_URLS: 5 })).toEqual({});
  });
});

describe('ICE server list construction (property)', () => {
  // Feature: retro-videophone-resurrection, Property 36: ICE server list construction
  // **Validates: Requirements 22.1, 22.2, 22.3, 22.5**
  it('starts with configured STUN (Google default) and has TURN iff /ice provides it', () => {
    const stunUrl = fc.stringMatching(/^stun:[a-z0-9.]{1,12}:[0-9]{2,5}$/);
    const turn = fc.record({
      urls: fc.array(fc.stringMatching(/^turn:[a-z0-9.]{1,12}:[0-9]{2,5}$/), {
        minLength: 1,
        maxLength: 3,
      }),
      username: fc.string({ minLength: 1 }),
      credential: fc.string({ minLength: 1 }),
    });
    const stunEnv = fc.oneof(
      fc.constant(undefined),
      fc.constantFrom('', '  ', ' , ,'),
      fc.array(stunUrl, { minLength: 1, maxLength: 4 }).map((a) => a.join(', ')),
    );
    fc.assert(
      fc.property(stunEnv, fc.option(turn, { nil: null }), (stunUrls, runtimeTurn) => {
        const env = stunUrls === undefined ? {} : { stunUrls };
        const list = buildIceServers(env, runtimeTurn);
        const expected = (stunUrls ?? '')
          .split(',')
          .map((u) => u.trim())
          .filter((u) => u !== '');
        expect(list[0]).toEqual({ urls: expected.length > 0 ? expected : [DEFAULT_GOOGLE_STUN] });
        if (runtimeTurn === null) {
          expect(list).toHaveLength(1);
        } else {
          expect(list).toHaveLength(2);
          expect(list[1]).toEqual(runtimeTurn);
        }
      }),
      fcOptions,
    );
  });
});
