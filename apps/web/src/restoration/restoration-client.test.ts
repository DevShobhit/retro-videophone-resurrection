import { FakeClock } from '@rvr/core/clock';
import { classify } from '@rvr/core/restoration-controller';
import type { AudioClip, Frame } from '@rvr/core/types';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  createRestorationClient,
  decodeWav,
  encodeWav,
  parseRetryAfter,
  type FetchFn,
  type ImageCodec,
} from './restoration-client';

const frame: Frame = { seq: 7, width: 1, height: 1, pixels: new Uint8ClampedArray([1, 2, 3, 255]), receivedAt: 5 };
const clip: AudioClip = { startSeq: 3, sampleRate: 8000, samples: new Float32Array([0, 0.5, -0.5]), receivedAt: 9 };
const codec: ImageCodec = {
  encodePng: async () => new Uint8Array([9, 9]),
  decodePng: async () => ({ width: 1, height: 1, pixels: new Uint8ClampedArray([4, 5, 6, 255]) }),
};
const json = (status: number, body: unknown, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers });

function setup(handler: (url: string, init: RequestInit) => Promise<Response> | Response) {
  const calls: { url: string; init: RequestInit }[] = [];
  const fetchFn: FetchFn = async (url, init = {}) => {
    calls.push({ url, init });
    return handler(url, init);
  };
  const clock = new FakeClock(100);
  const client = createRestorationClient({
    baseUrl: 'http://proxy.test',
    sessionId: () => 'sess-1',
    clock,
    fetchFn,
    imageCodec: codec,
  });
  return { client, calls, clock };
}

describe('RestorationClient', () => {
  it('posts a frame with session and sequence headers and decodes the restored frame', async () => {
    const { client, calls } = setup(() => new Response(new Uint8Array([1]), { status: 200 }));
    const r = await client.restoreFrame(frame, new AbortController().signal);
    expect(calls[0]?.url).toBe('http://proxy.test/restore/frame');
    const h = calls[0]?.init.headers as Record<string, string>;
    expect(h).toMatchObject({ 'Content-Type': 'image/png', 'X-Session-Id': 'sess-1', 'X-Frame-Seq': '7' });
    expect(r).toMatchObject({ kind: 'ok', returnedAt: 100, value: { seq: 7, receivedAt: 5 } });
  });

  it('posts audio as WAV with X-Clip-Seq and decodes the restored clip', async () => {
    const { client, calls } = setup(
      () => new Response(encodeWav(new Float32Array([0.25]), 8000) as BodyInit, { status: 200 }),
    );
    const r = await client.restoreAudio(clip, new AbortController().signal);
    const h = calls[0]?.init.headers as Record<string, string>;
    expect(h).toMatchObject({ 'Content-Type': 'audio/wav', 'X-Clip-Seq': '3', 'X-Session-Id': 'sess-1' });
    expect(r.kind).toBe('ok');
    if (r.kind === 'ok') expect(r.value).toMatchObject({ startSeq: 3, sampleRate: 8000, receivedAt: 9 });
  });

  it('maps 429 to rateLimited using the body, then the Retry-After header', async () => {
    const a = setup(() => json(429, { code: 'RATE_LIMITED', message: 'x', retryAfterSec: 4 }, { 'Retry-After': '9' }));
    expect(await a.client.restoreFrame(frame, new AbortController().signal)).toEqual({ kind: 'rateLimited', retryAfterSec: 4 });
    const b = setup(() => new Response('', { status: 429, headers: { 'Retry-After': '7' } }));
    expect(await b.client.restoreAudio(clip, new AbortController().signal)).toEqual({ kind: 'rateLimited', retryAfterSec: 7 });
  });

  it.each([
    [400, 'MALFORMED_REQUEST'],
    [404, 'UNKNOWN_SESSION'],
    [413, 'PAYLOAD_TOO_LARGE'],
    [502, 'PROVIDER_ERROR'],
    [503, 'RESTORATION_UNAVAILABLE'],
    [504, 'PROVIDER_TIMEOUT'],
    [500, 'INTERNAL_ERROR'],
  ])('maps status %i to %s from the body or status', async (status, code) => {
    const withBody = setup(() => json(status, { code, message: 'm' }));
    expect(await withBody.client.restoreFrame(frame, new AbortController().signal)).toEqual({ kind: 'error', code });
    const noBody = setup(() => new Response('oops', { status }));
    expect(await noBody.client.probe(new AbortController().signal)).toEqual({ kind: 'error', code });
  });

  it('returns NETWORK when fetch fails, and the controller classifies a budget abort as Late', async () => {
    const { client } = setup((_u, init) => new Promise((_res, rej) => {
      const fail = () => rej(new DOMException('aborted', 'AbortError'));
      if (init.signal?.aborted) fail();
      else init.signal?.addEventListener('abort', fail);
    }));
    const ac = new AbortController();
    const p = client.restoreFrame(frame, ac.signal);
    ac.abort();
    const r = await p;
    expect(r).toEqual({ kind: 'error', code: 'NETWORK' });
    expect(classify(r, 300, 300)).toBe('Late');
    expect(classify(r, 10, 300)).toBe('Error');
  });

  it('sends exactly one request per call (no retry past the budget)', async () => {
    const { client, calls } = setup(() => json(503, { code: 'RESTORATION_UNAVAILABLE', message: 'm' }));
    await client.restoreFrame(frame, new AbortController().signal);
    expect(calls).toHaveLength(1);
  });

  it('probe uses GET /restore/health with the session header', async () => {
    const { client, calls } = setup(() => json(200, {}));
    expect(await client.probe(new AbortController().signal)).toMatchObject({ kind: 'ok' });
    expect(calls[0]?.url).toBe('http://proxy.test/restore/health');
    expect(calls[0]?.init.method).toBe('GET');
  });

  it('fetchConfig returns the public config and rejects on failure or a malformed body', async () => {
    const cfg = { audioClipSeconds: 2, available: true, latencyBudgetMs: 1500, rateLimitPerMin: 30, samplingRateFps: 2 };
    expect(await setup(() => json(200, cfg)).client.fetchConfig()).toEqual(cfg);
    await expect(setup(() => json(500, {})).client.fetchConfig()).rejects.toThrow();
    await expect(setup(() => json(200, { available: true })).client.fetchConfig()).rejects.toThrow();
  });

  it('parses Retry-After delta-seconds only', () => {
    expect(parseRetryAfter('3')).toBe(3);
    expect(parseRetryAfter('1.2')).toBe(2);
    expect(parseRetryAfter('0')).toBeNull();
    expect(parseRetryAfter('Wed, 21 Oct 2026 07:28:00 GMT')).toBeNull();
    expect(parseRetryAfter(null)).toBeNull();
  });

  it('WAV encode/decode round-trips within 16-bit quantization', () => {
    fc.assert(
      fc.property(fc.float32Array({ min: -1, max: 1, noNaN: true, maxLength: 200 }), (samples) => {
        const out = decodeWav(encodeWav(samples, 8000));
        expect(out.sampleRate).toBe(8000);
        expect(out.samples.length).toBe(samples.length);
        samples.forEach((s, i) => expect(Math.abs((out.samples[i] ?? 0) - s)).toBeLessThan(1 / 16000));
      }),
      { numRuns: 100 },
    );
  });
});
