import { describe, expect, it } from 'vitest';
import {
  createFrameCodec,
  readHeader,
  type CodecEnv,
  type EncodedChunkLike,
  type Raster,
  type WebCodecsEnv,
} from './frame-codec';
import type { Frame } from '@rvr/core/types';

function frame(seq: number, w = 64, h = 48, v = 100): Frame {
  const pixels = new Uint8ClampedArray(w * h * 4);
  for (let i = 0; i < pixels.length; i += 4) {
    pixels[i] = v;
    pixels[i + 1] = v + 20;
    pixels[i + 2] = v + 40;
    pixels[i + 3] = 255;
  }
  return { seq, width: w, height: h, pixels, receivedAt: 0 };
}

interface FakeLog {
  configures: { width: number; height: number; bitrate: number; framerate: number }[];
  keyFlags: boolean[];
  rasters: Raster[];
  jpegQualities: number[];
}

function makeEnv(withWebCodecs: boolean, jpegSize = (q: number) => Math.round(q * 1000)) {
  const log: FakeLog = { configures: [], keyFlags: [], rasters: [], jpegQualities: [] };
  const wc: WebCodecsEnv = {
    createEncoder: (init) => ({
      configure: (cfg) => log.configures.push(cfg),
      encode: (vf, opts) => {
        log.keyFlags.push(opts.keyFrame);
        const chunk: EncodedChunkLike = {
          type: opts.keyFrame ? 'key' : 'delta',
          byteLength: 3,
          copyTo: (d) => d.set([7, 8, 9]),
        };
        init.output(chunk);
        void vf;
      },
      close: () => undefined,
    }),
    createDecoder: (init) => ({
      configure: () => undefined,
      decode: () => {
        init.output({
          displayWidth: 2,
          displayHeight: 2,
          copyTo: (dest) => {
            dest.fill(130);
            return Promise.resolve();
          },
          close: () => undefined,
        });
      },
      close: () => undefined,
    }),
    createVideoFrame: (r) => {
      log.rasters.push(r);
      return { displayWidth: r.width, displayHeight: r.height, copyTo: () => Promise.resolve(), close: () => undefined };
    },
    createChunk: (init) => init,
  };
  const env: CodecEnv = {
    ...(withWebCodecs ? { webCodecs: wc } : {}),
    jpeg: {
      encodeJpeg: (r, q) => {
        log.rasters.push(r);
        log.jpegQualities.push(q);
        return Promise.resolve(new Uint8Array(jpegSize(q)));
      },
      decodeJpeg: () => Promise.resolve({ width: 2, height: 1, pixels: new Uint8ClampedArray([37, 99, 5, 255, 200, 200, 200, 255]) }),
    },
    now: () => 42,
  };
  return { env, log };
}

describe('FrameCodec with WebCodecs', () => {
  it('forces a keyframe on first encode and after each configure change, not otherwise', async () => {
    const { env, log } = makeEnv(true);
    const codec = createFrameCodec(env);
    codec.configure('Color_24bit', 'Standard', 10, 100);
    const a = await codec.encode(frame(1));
    const b = await codec.encode(frame(2));
    codec.configure('Color_24bit', 'High_Res', 10, 100);
    const c = await codec.encode(frame(3));
    const d = await codec.encode(frame(4));
    expect(log.keyFlags).toEqual([true, false, true, false]);
    expect([a, b, c, d].map((x) => readHeader(x).header.key)).toEqual([true, false, true, false]);
    expect(log.configures).toHaveLength(2);
    expect(log.configures[1]).toMatchObject({ width: 320, height: 240, bitrate: 100_000, framerate: 10 });
    expect(log.rasters[2]).toMatchObject({ width: 320, height: 240 });
  });

  it('does not touch the encoder when configure is called with identical values', async () => {
    const { env, log } = makeEnv(true);
    const codec = createFrameCodec(env);
    codec.configure('Grayscale_4bit', 'Standard', 15, 128);
    await codec.encode(frame(1));
    codec.configure('Grayscale_4bit', 'Standard', 15, 128);
    await codec.encode(frame(2));
    expect(log.keyFlags).toEqual([true, false]);
  });

  it('quantizes to 16 gray levels in Grayscale_4bit and keeps header seq and flags', async () => {
    const { env, log } = makeEnv(true);
    const codec = createFrameCodec(env);
    codec.configure('Grayscale_4bit', 'Standard', 15, 128);
    const bytes = await codec.encode(frame(70000));
    const { header, payload } = readHeader(bytes);
    expect(header).toEqual({ kind: 1, key: true, gray: true, seq: 70000 });
    expect([...payload]).toEqual([7, 8, 9]);
    expect(log.rasters[0]).toMatchObject({ width: 160, height: 120 });
    const px = log.rasters[0]!.pixels;
    expect(px[0]! % 17).toBe(0);
    expect(px[0]).toBe(px[1]);
  });

  it('rejects out-of-range transmission settings', () => {
    const codec = createFrameCodec(makeEnv(true).env);
    expect(() => codec.configure('Color_24bit', 'Standard', 0, 128)).toThrow(RangeError);
    expect(() => codec.configure('Color_24bit', 'Standard', 15, 5000)).toThrow(RangeError);
  });

  it('decodes a VP8 frame to an RGBA Frame carrying seq and arrival time', async () => {
    const { env } = makeEnv(true);
    const codec = createFrameCodec(env);
    codec.configure('Color_24bit', 'Standard', 15, 128);
    const wire = await codec.encode(frame(5));
    const out = await codec.decode(wire);
    expect(out).toMatchObject({ width: 2, height: 2 });
    expect(out.seq).toBe(5);
    expect(out.receivedAt).toBe(42);
  });

  it('refuses a delta frame before any keyframe', async () => {
    const { env } = makeEnv(true);
    const codec = createFrameCodec(env);
    codec.configure('Color_24bit', 'Standard', 15, 128);
    await codec.encode(frame(1));
    const delta = await codec.encode(frame(2));
    await expect(codec.decode(delta)).rejects.toThrow(/keyframe/);
  });
});

describe('FrameCodec keyframe request (Requirement 3.17)', () => {
  it('forces exactly one keyframe on request, then deltas again', async () => {
    const { env } = makeEnv(true);
    const codec = createFrameCodec(env);
    codec.configure('Color_24bit', 'Standard', 15, 128);
    await codec.encode(frame(1));
    expect(readHeader(await codec.encode(frame(2))).header.key).toBe(false);
    codec.requestKeyFrame();
    codec.requestKeyFrame();
    expect(readHeader(await codec.encode(frame(3))).header.key).toBe(true);
    expect(readHeader(await codec.encode(frame(4))).header.key).toBe(false);
  });

  it('drops deltas after expectKeyFrame() until a keyframe decodes', async () => {
    const { env } = makeEnv(true);
    const codec = createFrameCodec(env);
    codec.configure('Color_24bit', 'Standard', 15, 128);
    const key = await codec.encode(frame(1));
    const delta = await codec.encode(frame(2));
    await codec.decode(key);
    await codec.decode(delta);
    codec.expectKeyFrame();
    await expect(codec.decode(delta)).rejects.toThrow(/keyframe/);
    await codec.decode(key);
    await expect(codec.decode(delta)).resolves.toBeDefined();
  });

  it('is a no-op for the JPEG pipeline', async () => {
    const codec = createFrameCodec(makeEnv(false).env);
    codec.configure('Color_24bit', 'Standard', 15, 128);
    codec.requestKeyFrame();
    codec.expectKeyFrame();
    const wire = await codec.encode(frame(1));
    await expect(codec.decode(wire)).resolves.toBeDefined();
  });
});

describe('FrameCodec canvas JPEG fallback', () => {
  it('is chosen when WebCodecs is missing and applies configure on the next frame', async () => {
    const { env, log } = makeEnv(false);
    const codec = createFrameCodec(env);
    codec.configure('Color_24bit', 'Standard', 15, 128);
    await codec.encode(frame(1));
    codec.configure('Grayscale_4bit', 'High_Res', 15, 128);
    const wire = await codec.encode(frame(2));
    expect(log.rasters[0]).toMatchObject({ width: 160, height: 120 });
    expect(log.rasters[1]).toMatchObject({ width: 320, height: 240 });
    expect(readHeader(wire).header).toEqual({ kind: 2, key: true, gray: true, seq: 2 });
  });

  it('lowers JPEG quality until the frame fits the bitrate budget', async () => {
    // 16 kbps at 16 fps is 125 bytes per frame; size = quality * 1000 bytes fits only at 0.1.
    const { env, log } = makeEnv(false, (q) => Math.round(q * 400));
    const codec = createFrameCodec(env);
    codec.configure('Color_24bit', 'Standard', 16, 16);
    await codec.encode(frame(1));
    expect(log.jpegQualities).toEqual([0.75, 0.55, 0.4, 0.25]);
  });

  it('stops at the first quality that fits', async () => {
    const { env, log } = makeEnv(false, () => 10);
    const codec = createFrameCodec(env);
    codec.configure('Color_24bit', 'Standard', 15, 128);
    await codec.encode(frame(1));
    expect(log.jpegQualities).toEqual([0.75]);
  });

  it('decodes JPEG and snaps grayscale output back to 16 levels', async () => {
    const { env } = makeEnv(false);
    const codec = createFrameCodec(env);
    codec.configure('Grayscale_4bit', 'Standard', 15, 128);
    const out = await codec.decode(await codec.encode(frame(9)));
    expect(out).toMatchObject({ seq: 9, width: 2, height: 1, receivedAt: 42 });
    for (const v of out.pixels) expect(v === 255 || v % 17 === 0).toBe(true);
  });

  it('rejects VP8 frames it cannot decode', async () => {
    const wc = createFrameCodec(makeEnv(true).env);
    wc.configure('Color_24bit', 'Standard', 15, 128);
    const vp8 = await wc.encode(frame(1));
    await expect(createFrameCodec(makeEnv(false).env).decode(vp8)).rejects.toThrow(/WebCodecs/);
  });

  it('a WebCodecs peer still decodes JPEG frames from a fallback peer', async () => {
    const fb = createFrameCodec(makeEnv(false).env);
    fb.configure('Color_24bit', 'Standard', 15, 128);
    const jpeg = await fb.encode(frame(3));
    const out = await createFrameCodec(makeEnv(true).env).decode(jpeg);
    expect(out.seq).toBe(3);
  });
});
