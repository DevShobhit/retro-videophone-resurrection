import { describe, expect, it } from 'vitest';
import { DEFAULT_GOOGLE_STUN, buildIceServers, readViteEnv } from './ice';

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
