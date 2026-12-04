import { encodeFrame, quantizeGray16, RESOLUTION } from '@rvr/core/frame';
import { validateTransmission } from '@rvr/core/transmission';
import type { ColorMode, CompressionProfile, Frame } from '@rvr/core/types';

/**
 * FrameCodec: turns captured frames into wire bytes and back.
 *
 * `createFrameCodec()` uses WebCodecs (VP8 through `VideoEncoder` and
 * `VideoDecoder`) when the browser has it and an `OffscreenCanvas` JPEG
 * pipeline otherwise. Both pipelines resize and quantize through
 * `@rvr/core/frame` `encodeFrame`, so Color_Mode and Compression_Profile
 * behave the same.
 *
 * Reconfiguration: `configure()` only records the new settings. The next
 * `encode()` applies them and emits a keyframe, so the Peer_Connection is not
 * renegotiated and the change reaches the wire within one frame interval
 * (at most 1 s at the 1 fps minimum, inside the 2 s requirement).
 *
 * Wire format: a 6-byte header followed by the payload.
 *   byte 0     payload kind (1 = VP8, 2 = JPEG)
 *   byte 1     flags: bit 0 = keyframe, bit 1 = Grayscale_4bit
 *   bytes 2-5  frame seq, big-endian uint32 (seq modulo 2^32)
 */

export interface FrameCodec {
  configure(mode: ColorMode, profile: CompressionProfile, fps: number, kbps: number): void;
  encode(f: Frame): Promise<Uint8Array>;
  decode(bytes: Uint8Array): Promise<Frame>;
  /** Encoder side: the next encode() emits a keyframe. No-op for the JPEG pipeline (every JPEG is a key). */
  requestKeyFrame(): void;
  /** Decoder side: drop deltas until a keyframe arrives. No-op for the JPEG pipeline. */
  expectKeyFrame(): void;
}

export const HEADER_BYTES = 6;
export const KIND_VP8 = 1;
export const KIND_JPEG = 2;
const FLAG_KEY = 1;
const FLAG_GRAY = 2;

export interface Header {
  kind: number;
  key: boolean;
  gray: boolean;
  seq: number;
}

export function writeHeader(h: Header, payload: Uint8Array): Uint8Array {
  const out = new Uint8Array(HEADER_BYTES + payload.length);
  const dv = new DataView(out.buffer);
  dv.setUint8(0, h.kind);
  dv.setUint8(1, (h.key ? FLAG_KEY : 0) | (h.gray ? FLAG_GRAY : 0));
  dv.setUint32(2, h.seq >>> 0);
  out.set(payload, HEADER_BYTES);
  return out;
}

export function readHeader(bytes: Uint8Array): { header: Header; payload: Uint8Array } {
  if (bytes.length < HEADER_BYTES) throw new Error('FrameCodec: truncated frame');
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const flags = dv.getUint8(1);
  return {
    header: {
      kind: dv.getUint8(0),
      key: (flags & FLAG_KEY) !== 0,
      gray: (flags & FLAG_GRAY) !== 0,
      seq: dv.getUint32(2),
    },
    payload: bytes.subarray(HEADER_BYTES),
  };
}

export interface Raster {
  width: number;
  height: number;
  /** RGBA, 4 bytes per pixel. */
  pixels: Uint8ClampedArray;
}

// ---- Injectable browser surface -------------------------------------------

export interface EncodedChunkLike {
  type: 'key' | 'delta';
  byteLength: number;
  copyTo(dest: Uint8Array): void;
}

export interface VideoFrameLike {
  displayWidth: number;
  displayHeight: number;
  copyTo(dest: Uint8ClampedArray, opts: { format: 'RGBA' }): Promise<unknown>;
  close(): void;
}

export interface VideoEncoderConfigLike {
  codec: string;
  width: number;
  height: number;
  bitrate: number;
  framerate: number;
  latencyMode: 'realtime';
}

export interface VideoEncoderLike {
  configure(cfg: VideoEncoderConfigLike): void;
  encode(frame: VideoFrameLike, opts: { keyFrame: boolean }): void;
  close(): void;
}

export interface VideoDecoderLike {
  configure(cfg: { codec: string; optimizeForLatency: boolean }): void;
  decode(chunk: unknown): void;
  close(): void;
}

export interface WebCodecsEnv {
  createEncoder(init: {
    output: (chunk: EncodedChunkLike) => void;
    error: (e: unknown) => void;
  }): VideoEncoderLike;
  createDecoder(init: {
    output: (frame: VideoFrameLike) => void;
    error: (e: unknown) => void;
  }): VideoDecoderLike;
  /** Wraps RGBA pixels in a VideoFrame. The codec closes it after encoding. */
  createVideoFrame(r: Raster, timestampUs: number): VideoFrameLike;
  createChunk(init: { type: 'key' | 'delta'; timestamp: number; data: Uint8Array }): unknown;
}

export interface JpegEnv {
  encodeJpeg(r: Raster, quality: number): Promise<Uint8Array>;
  decodeJpeg(bytes: Uint8Array): Promise<Raster>;
}

export interface CodecEnv {
  /** Present when the browser supports WebCodecs. */
  webCodecs?: WebCodecsEnv;
  jpeg: JpegEnv;
  now(): number;
}

// ---- Shared state ----------------------------------------------------------

interface Config {
  mode: ColorMode;
  profile: CompressionProfile;
  fps: number;
  kbps: number;
}

const DEFAULT_CONFIG: Config = { mode: 'Grayscale_4bit', profile: 'Standard', fps: 15, kbps: 128 };

function sameConfig(a: Config, b: Config): boolean {
  return a.mode === b.mode && a.profile === b.profile && a.fps === b.fps && a.kbps === b.kbps;
}

function checkConfig(fps: number, kbps: number): void {
  const v = validateTransmission(fps, kbps);
  if (!v.ok) throw new RangeError(`FrameCodec: ${v.error}`);
}

function toFrame(r: Raster, seq: number, gray: boolean, receivedAt: number): Frame {
  const pixels = r.pixels;
  if (gray) {
    // Lossy compression drifts off the 16 levels; snap back to them.
    for (let i = 0; i < pixels.length; i += 4) {
      const [v] = quantizeGray16(pixels[i] ?? 0, pixels[i + 1] ?? 0, pixels[i + 2] ?? 0);
      pixels[i] = v;
      pixels[i + 1] = v;
      pixels[i + 2] = v;
    }
  }
  return { seq, width: r.width, height: r.height, pixels, receivedAt };
}

/** Runs async tasks one at a time, in call order. */
function serial(): <T>(task: () => Promise<T>) => Promise<T> {
  let tail: Promise<unknown> = Promise.resolve();
  return <T>(task: () => Promise<T>): Promise<T> => {
    const run = tail.then(task, task);
    tail = run.catch(() => undefined);
    return run;
  };
}

interface Waiter<T> {
  resolve(v: T): void;
  reject(e: unknown): void;
}

// ---- JPEG pipeline ---------------------------------------------------------

const JPEG_QUALITIES = [0.75, 0.55, 0.4, 0.25];

class JpegPipeline {
  private config: Config = { ...DEFAULT_CONFIG };
  private readonly queue = serial();

  constructor(private readonly env: CodecEnv) {}

  configure(c: Config): void {
    this.config = c;
  }

  encode(f: Frame): Promise<Uint8Array> {
    return this.queue(async () => {
      const c = this.config; // every JPEG is self-contained, so a change applies at once
      const scaled = encodeFrame(f, c.mode, c.profile);
      const budget = (c.kbps * 1000) / 8 / c.fps;
      let best: Uint8Array = new Uint8Array(0);
      for (const q of JPEG_QUALITIES) {
        best = await this.env.jpeg.encodeJpeg(scaled, q);
        if (best.length <= budget) break;
      }
      return writeHeader(
        { kind: KIND_JPEG, key: true, gray: c.mode === 'Grayscale_4bit', seq: f.seq },
        best,
      );
    });
  }

  async decode(h: Header, payload: Uint8Array): Promise<Frame> {
    const r = await this.env.jpeg.decodeJpeg(payload);
    return toFrame(r, h.seq, h.gray, this.env.now());
  }
}

// ---- WebCodecs pipeline ----------------------------------------------------

const VP8 = 'vp8';

class WebCodecsPipeline {
  private config: Config = { ...DEFAULT_CONFIG };
  private applied: Config | null = null;
  private encoder: VideoEncoderLike | null = null;
  private decoder: VideoDecoderLike | null = null;
  private readonly encWaiters: Waiter<EncodedChunkLike>[] = [];
  private readonly decWaiters: Waiter<VideoFrameLike>[] = [];
  private readonly encQueue = serial();
  private readonly decQueue = serial();
  private decoderNeedsKey = true;
  private keyRequested = false;
  private timestamp = 0;

  constructor(
    private readonly env: CodecEnv,
    private readonly wc: WebCodecsEnv,
  ) {}

  configure(c: Config): void {
    this.config = c;
  }

  requestKeyFrame(): void {
    this.keyRequested = true;
  }

  expectKeyFrame(): void {
    this.decoderNeedsKey = true;
  }

  private fail(waiters: Waiter<unknown>[], e: unknown): void {
    for (const w of waiters.splice(0)) w.reject(e);
  }

  private getEncoder(): VideoEncoderLike {
    this.encoder ??= this.wc.createEncoder({
      output: (chunk) => this.encWaiters.shift()?.resolve(chunk),
      error: (e) => {
        this.fail(this.encWaiters, e);
        this.encoder = null; // the next encode builds a fresh encoder and keyframe
        this.applied = null;
      },
    });
    return this.encoder;
  }

  encode(f: Frame): Promise<Uint8Array> {
    return this.encQueue(async () => {
      const c = this.config;
      const { w, h } = RESOLUTION[c.profile];
      const scaled = encodeFrame(f, c.mode, c.profile);
      const encoder = this.getEncoder();
      // New settings take effect on a keyframe at the next encoded frame.
      const changed = this.applied === null || !sameConfig(this.applied, c);
      if (changed) {
        encoder.configure({
          codec: VP8,
          width: w,
          height: h,
          bitrate: c.kbps * 1000,
          framerate: c.fps,
          latencyMode: 'realtime',
        });
        this.applied = c;
      }
      const frame = this.wc.createVideoFrame(scaled, this.timestamp);
      this.timestamp += Math.round(1_000_000 / c.fps);
      const pending = new Promise<EncodedChunkLike>((resolve, reject) => {
        this.encWaiters.push({ resolve, reject });
      });
      try {
        encoder.encode(frame, { keyFrame: changed || this.keyRequested });
      } catch (e) {
        this.encWaiters.pop();
        throw e;
      } finally {
        this.keyRequested = false;
        frame.close();
      }
      const chunk = await pending;
      const data = new Uint8Array(chunk.byteLength);
      chunk.copyTo(data);
      return writeHeader(
        { kind: KIND_VP8, key: chunk.type === 'key', gray: c.mode === 'Grayscale_4bit', seq: f.seq },
        data,
      );
    });
  }

  private getDecoder(): VideoDecoderLike {
    if (!this.decoder) {
      this.decoder = this.wc.createDecoder({
        output: (frame) => this.decWaiters.shift()?.resolve(frame),
        error: (e) => {
          this.fail(this.decWaiters, e);
          this.decoder?.close();
          this.decoder = null;
          this.decoderNeedsKey = true;
        },
      });
      this.decoder.configure({ codec: VP8, optimizeForLatency: true });
    }
    return this.decoder;
  }

  decode(h: Header, payload: Uint8Array): Promise<Frame> {
    return this.decQueue(async () => {
      // A delta frame cannot start a stream, so wait for the next keyframe.
      if (this.decoderNeedsKey && !h.key) throw new Error('FrameCodec: waiting for keyframe');
      const decoder = this.getDecoder();
      this.decoderNeedsKey = false;
      const pending = new Promise<VideoFrameLike>((resolve, reject) => {
        this.decWaiters.push({ resolve, reject });
      });
      try {
        decoder.decode(
          this.wc.createChunk({ type: h.key ? 'key' : 'delta', timestamp: h.seq, data: payload }),
        );
      } catch (e) {
        this.decWaiters.pop();
        throw e;
      }
      const vf = await pending;
      try {
        const pixels = new Uint8ClampedArray(vf.displayWidth * vf.displayHeight * 4);
        await vf.copyTo(pixels, { format: 'RGBA' });
        return toFrame(
          { width: vf.displayWidth, height: vf.displayHeight, pixels },
          h.seq,
          h.gray,
          this.env.now(),
        );
      } finally {
        vf.close();
      }
    });
  }
}

// ---- Public factory --------------------------------------------------------

export function createFrameCodec(env: CodecEnv = browserEnv()): FrameCodec {
  const jpeg = new JpegPipeline(env);
  const wc = env.webCodecs ? new WebCodecsPipeline(env, env.webCodecs) : null;
  const encoder = wc ?? jpeg;
  return {
    configure(mode, profile, fps, kbps) {
      checkConfig(fps, kbps);
      const c = { mode, profile, fps, kbps };
      encoder.configure(c);
    },
    encode: (f) => encoder.encode(f),
    async decode(bytes) {
      const { header, payload } = readHeader(bytes);
      if (header.kind === KIND_JPEG) return jpeg.decode(header, payload);
      if (header.kind === KIND_VP8) {
        // A peer without WebCodecs cannot decode VP8. Negotiation is out of scope here.
        if (!wc) throw new Error('FrameCodec: VP8 frames need WebCodecs');
        return wc.decode(header, payload);
      }
      throw new Error(`FrameCodec: unknown payload kind ${header.kind}`);
    },
    requestKeyFrame: () => wc?.requestKeyFrame(),
    expectKeyFrame: () => wc?.expectKeyFrame(),
  };
}

// ---- Real browser bindings (not exercised by jsdom tests) -------------------

function realWebCodecs(): WebCodecsEnv {
  const g = globalThis as unknown as {
    VideoEncoder: new (init: unknown) => VideoEncoderLike;
    VideoDecoder: new (init: unknown) => VideoDecoderLike;
    VideoFrame: new (data: Uint8ClampedArray, init: unknown) => VideoFrameLike;
    EncodedVideoChunk: new (init: unknown) => unknown;
  };
  return {
    createEncoder: (init) => new g.VideoEncoder(init),
    createDecoder: (init) => new g.VideoDecoder(init),
    createVideoFrame: (r, timestamp) =>
      new g.VideoFrame(r.pixels, {
        format: 'RGBA',
        codedWidth: r.width,
        codedHeight: r.height,
        timestamp,
      }),
    createChunk: (init) => new g.EncodedVideoChunk(init),
  };
}

function realJpeg(): JpegEnv {
  return {
    async encodeJpeg(r, quality) {
      const canvas = new OffscreenCanvas(r.width, r.height);
      const ctx = canvas.getContext('2d');
      if (!ctx) throw new Error('FrameCodec: no 2d context');
      ctx.putImageData(new ImageData(new Uint8ClampedArray(r.pixels), r.width, r.height), 0, 0);
      const blob = await canvas.convertToBlob({ type: 'image/jpeg', quality });
      return new Uint8Array(await blob.arrayBuffer());
    },
    async decodeJpeg(bytes) {
      const bitmap = await createImageBitmap(new Blob([new Uint8Array(bytes)], { type: 'image/jpeg' }));
      try {
        const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
        const ctx = canvas.getContext('2d');
        if (!ctx) throw new Error('FrameCodec: no 2d context');
        ctx.drawImage(bitmap, 0, 0);
        const d = ctx.getImageData(0, 0, bitmap.width, bitmap.height);
        return { width: d.width, height: d.height, pixels: d.data };
      } finally {
        bitmap.close();
      }
    },
  };
}

export function browserEnv(): CodecEnv {
  const hasWebCodecs =
    typeof VideoEncoder !== 'undefined' &&
    typeof VideoDecoder !== 'undefined' &&
    typeof VideoFrame !== 'undefined' &&
    typeof EncodedVideoChunk !== 'undefined';
  return {
    ...(hasWebCodecs ? { webCodecs: realWebCodecs() } : {}),
    jpeg: realJpeg(),
    now: () => performance.now(),
  };
}
