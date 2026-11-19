import type { components } from '@rvr/contracts/api';
import type { Clock } from '@rvr/core/clock';
import type { AudioClip, ClientResult, Frame, ProxyErrorCode } from '@rvr/core/types';

export type ProxyErrorBody = components['schemas']['ProxyErrorBody'];
export type PublicRestorationConfig = components['schemas']['PublicRestorationConfig'];

/** Raw RGBA raster. */
export interface Raster {
  width: number;
  height: number;
  pixels: Uint8ClampedArray;
}

/** PNG conversion, injected so tests run without canvas. */
export interface ImageCodec {
  encodePng(frame: Frame): Promise<Uint8Array>;
  decodePng(bytes: Uint8Array): Promise<Raster>;
}

export type FetchFn = (input: string, init?: RequestInit) => Promise<Response>;

export interface RestorationClientDeps {
  /** Base URL of the Restoration_Proxy. The client never contacts any other host. */
  baseUrl: string;
  /** Session id sent as `X-Session-Id`. */
  sessionId: () => string;
  clock: Clock;
  fetchFn?: FetchFn;
  imageCodec?: ImageCodec;
}

export interface RestorationClient {
  restoreFrame(frame: Frame, signal: AbortSignal): Promise<ClientResult<Frame>>;
  restoreAudio(clip: AudioClip, signal: AbortSignal): Promise<ClientResult<AudioClip>>;
  probe(signal: AbortSignal): Promise<ClientResult<void>>;
  fetchConfig(signal?: AbortSignal): Promise<PublicRestorationConfig>;
}

const ERROR_CODES: readonly ProxyErrorCode[] = [
  'MALFORMED_REQUEST',
  'PAYLOAD_TOO_LARGE',
  'UNKNOWN_SESSION',
  'RATE_LIMITED',
  'RESTORATION_UNAVAILABLE',
  'PROVIDER_ERROR',
  'PROVIDER_TIMEOUT',
  'INTERNAL_ERROR',
];

const isErrorCode = (v: unknown): v is ProxyErrorCode =>
  typeof v === 'string' && (ERROR_CODES as readonly string[]).includes(v);

/** Fallback when the body carries no usable code: derived from the HTTP status. */
export function codeFromStatus(status: number): ProxyErrorCode {
  switch (status) {
    case 400:
      return 'MALFORMED_REQUEST';
    case 404:
      return 'UNKNOWN_SESSION';
    case 413:
      return 'PAYLOAD_TOO_LARGE';
    case 429:
      return 'RATE_LIMITED';
    case 502:
      return 'PROVIDER_ERROR';
    case 503:
      return 'RESTORATION_UNAVAILABLE';
    case 504:
      return 'PROVIDER_TIMEOUT';
    default:
      return 'INTERNAL_ERROR';
  }
}

/** Parses a `Retry-After` header holding delta-seconds. Returns null when absent or invalid. */
export function parseRetryAfter(value: string | null): number | null {
  if (value === null || !/^\s*\d+(\.\d+)?\s*$/.test(value)) return null;
  const n = Math.ceil(Number(value));
  return n > 0 ? n : null;
}

async function readErrorBody(res: Response): Promise<Partial<ProxyErrorBody>> {
  try {
    const body: unknown = await res.json();
    return typeof body === 'object' && body !== null ? (body as Partial<ProxyErrorBody>) : {};
  } catch {
    return {};
  }
}

async function mapFailure(res: Response): Promise<ClientResult<never>> {
  const body = await readErrorBody(res);
  if (res.status === 429 || body.code === 'RATE_LIMITED') {
    const fromBody =
      typeof body.retryAfterSec === 'number' && body.retryAfterSec > 0
        ? Math.ceil(body.retryAfterSec)
        : null;
    const retryAfterSec = fromBody ?? parseRetryAfter(res.headers.get('Retry-After')) ?? 1;
    return { kind: 'rateLimited', retryAfterSec };
  }
  return { kind: 'error', code: isErrorCode(body.code) ? body.code : codeFromStatus(res.status) };
}

// ---- WAV (PCM16 mono) -------------------------------------------------------

export function encodeWav(samples: Float32Array, sampleRate: number): Uint8Array {
  const out = new Uint8Array(44 + samples.length * 2);
  const dv = new DataView(out.buffer);
  const tag = (o: number, s: string) => {
    for (let i = 0; i < 4; i++) dv.setUint8(o + i, s.charCodeAt(i));
  };
  tag(0, 'RIFF');
  dv.setUint32(4, 36 + samples.length * 2, true);
  tag(8, 'WAVE');
  tag(12, 'fmt ');
  dv.setUint32(16, 16, true);
  dv.setUint16(20, 1, true);
  dv.setUint16(22, 1, true);
  dv.setUint32(24, sampleRate, true);
  dv.setUint32(28, sampleRate * 2, true);
  dv.setUint16(32, 2, true);
  dv.setUint16(34, 16, true);
  tag(36, 'data');
  dv.setUint32(40, samples.length * 2, true);
  for (let i = 0; i < samples.length; i++) {
    const s = Math.max(-1, Math.min(1, samples[i] ?? 0));
    dv.setInt16(44 + i * 2, Math.round(s < 0 ? s * 0x8000 : s * 0x7fff), true);
  }
  return out;
}

/** Decodes a PCM16 mono WAV. Throws on any other layout. */
export function decodeWav(bytes: Uint8Array): { sampleRate: number; samples: Float32Array } {
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const tag = (o: number) => String.fromCharCode(...bytes.subarray(o, o + 4));
  if (bytes.length < 12 || tag(0) !== 'RIFF' || tag(8) !== 'WAVE') throw new Error('not a WAV file');
  let sampleRate = 0;
  let pos = 12;
  while (pos + 8 <= bytes.length) {
    const id = tag(pos);
    const size = dv.getUint32(pos + 4, true);
    const body = pos + 8;
    if (id === 'fmt ') {
      if (dv.getUint16(body, true) !== 1 || dv.getUint16(body + 2, true) !== 1) {
        throw new Error('unsupported WAV format');
      }
      if (dv.getUint16(body + 14, true) !== 16) throw new Error('unsupported WAV bit depth');
      sampleRate = dv.getUint32(body + 4, true);
    } else if (id === 'data') {
      if (sampleRate === 0) throw new Error('WAV data before fmt');
      const n = Math.floor(Math.min(size, bytes.length - body) / 2);
      const samples = new Float32Array(n);
      for (let i = 0; i < n; i++) {
        const v = dv.getInt16(body + i * 2, true);
        samples[i] = v < 0 ? v / 0x8000 : v / 0x7fff;
      }
      return { sampleRate, samples };
    }
    pos = body + size + (size % 2);
  }
  throw new Error('WAV has no data chunk');
}

// ---- Default browser PNG codec ----------------------------------------------

export function browserImageCodec(): ImageCodec {
  return {
    async encodePng(frame) {
      const canvas = new OffscreenCanvas(frame.width, frame.height);
      const ctx = canvas.getContext('2d');
      if (ctx === null) throw new Error('2d context unavailable');
      ctx.putImageData(new ImageData(new Uint8ClampedArray(frame.pixels), frame.width, frame.height), 0, 0);
      const blob = await canvas.convertToBlob({ type: 'image/png' });
      return new Uint8Array(await blob.arrayBuffer());
    },
    async decodePng(bytes) {
      const bitmap = await createImageBitmap(new Blob([new Uint8Array(bytes)], { type: 'image/png' }));
      try {
        const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
        const ctx = canvas.getContext('2d');
        if (ctx === null) throw new Error('2d context unavailable');
        ctx.drawImage(bitmap, 0, 0);
        const img = ctx.getImageData(0, 0, bitmap.width, bitmap.height);
        return { width: img.width, height: img.height, pixels: img.data };
      } finally {
        bitmap.close();
      }
    },
  };
}

// ---- Client -----------------------------------------------------------------

/**
 * Talks only to the Restoration_Proxy. Each call is a single request with no retry, so nothing
 * runs past the caller's Latency_Budget abort. An aborted or failed request is `NETWORK`, which
 * `classify` treats as Late when it took at least the budget.
 */
export function createRestorationClient(deps: RestorationClientDeps): RestorationClient {
  const fetchFn: FetchFn = deps.fetchFn ?? ((input, init) => fetch(input, init));
  const codec = deps.imageCodec ?? browserImageCodec();
  const url = (path: string) => new URL(path, deps.baseUrl).toString();

  async function call<T>(
    path: string,
    init: RequestInit,
    signal: AbortSignal,
    decode: (res: Response) => Promise<T>,
  ): Promise<ClientResult<T>> {
    try {
      const res = await fetchFn(url(path), { ...init, signal });
      if (!res.ok) return await mapFailure(res);
      let value: T;
      try {
        value = await decode(res);
      } catch (err) {
        if (signal.aborted) throw err;
        return { kind: 'error', code: 'PROVIDER_ERROR' };
      }
      return { kind: 'ok', value, returnedAt: deps.clock.now() };
    } catch {
      return { kind: 'error', code: 'NETWORK' };
    }
  }

  return {
    async restoreFrame(frame, signal) {
      let body: Uint8Array;
      try {
        body = await codec.encodePng(frame);
      } catch {
        return { kind: 'error', code: 'NETWORK' };
      }
      return call(
        '/restore/frame',
        {
          method: 'POST',
          headers: {
            'Content-Type': 'image/png',
            'X-Session-Id': deps.sessionId(),
            'X-Frame-Seq': String(frame.seq),
          },
          body: body as BodyInit,
        },
        signal,
        async (res) => {
          const r = await codec.decodePng(new Uint8Array(await res.arrayBuffer()));
          return { seq: frame.seq, ...r, receivedAt: frame.receivedAt };
        },
      );
    },
    restoreAudio(clip, signal) {
      return call(
        '/restore/audio',
        {
          method: 'POST',
          headers: {
            'Content-Type': 'audio/wav',
            'X-Session-Id': deps.sessionId(),
            'X-Clip-Seq': String(clip.startSeq),
          },
          body: encodeWav(clip.samples, clip.sampleRate) as BodyInit,
        },
        signal,
        async (res) => {
          const w = decodeWav(new Uint8Array(await res.arrayBuffer()));
          return {
            startSeq: clip.startSeq,
            sampleRate: w.sampleRate,
            samples: w.samples,
            receivedAt: clip.receivedAt,
          };
        },
      );
    },
    probe(signal) {
      return call(
        '/restore/health',
        { method: 'GET', headers: { 'X-Session-Id': deps.sessionId() } },
        signal,
        async () => undefined,
      );
    },
    async fetchConfig(signal) {
      const res = await fetchFn(url('/restore/config'), signal ? { signal } : {});
      if (!res.ok) throw new Error(`restoration config request failed: ${res.status}`);
      const c = (await res.json()) as Partial<PublicRestorationConfig>;
      if (
        typeof c.available !== 'boolean' ||
        typeof c.latencyBudgetMs !== 'number' ||
        typeof c.samplingRateFps !== 'number' ||
        typeof c.audioClipSeconds !== 'number' ||
        typeof c.rateLimitPerMin !== 'number'
      ) {
        throw new Error('restoration config response is malformed');
      }
      return c as PublicRestorationConfig;
    },
  };
}
