import { FakeClock } from '@rvr/core/clock';
import { fcOptions } from '@rvr/core/testing';
import type { AudioClip, ClientResult, Frame, ViewMode } from '@rvr/core/types';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { createAudioRouter, type AudioSink } from './audio-router';
import { createRestorationPipeline } from './pipeline';
import type { RestorationClient } from './restoration-client';

type Behaviour = 'hang' | 'slow' | 'error' | 'rateLimited';

const mkFrame = (seq: number, receivedAt: number): Frame => ({
  seq,
  width: 1,
  height: 1,
  pixels: new Uint8ClampedArray([seq % 256, 0, 0, 255]),
  receivedAt,
});

type Op =
  | { t: 'frame'; gap: number }
  | { t: 'audio'; len: number; gap: number }
  | { t: 'toggle' }
  | { t: 'mode'; mode: ViewMode }
  | { t: 'flush' };

const behaviourArb = fc.constantFrom<Behaviour>('hang', 'slow', 'error', 'rateLimited');
/** A client policy: one behaviour for every call, or a per-call mix. */
const policyArb = fc.oneof(
  behaviourArb.map((b) => [b]),
  fc.array(behaviourArb, { minLength: 2, maxLength: 8 }),
);
const modeArb = fc.constantFrom<ViewMode>('Authentic_Only', 'Restored_Only', 'Side_By_Side');
const opArb: fc.Arbitrary<Op> = fc.oneof(
  { weight: 5, arbitrary: fc.record({ t: fc.constant('frame' as const), gap: fc.integer({ min: 0, max: 2500 }) }) },
  {
    weight: 5,
    arbitrary: fc.record({
      t: fc.constant('audio' as const),
      len: fc.integer({ min: 1, max: 20000 }),
      gap: fc.integer({ min: 0, max: 2500 }),
    }),
  },
  { weight: 2, arbitrary: fc.constant({ t: 'toggle' as const }) },
  { weight: 2, arbitrary: modeArb.map((mode) => ({ t: 'mode' as const, mode })) },
  { weight: 2, arbitrary: fc.constant({ t: 'flush' as const }) },
);

const flush = async (): Promise<void> => {
  for (let i = 0; i < 10; i++) await Promise.resolve();
};

function build(policy: Behaviour[], enabled: boolean, initialMode: ViewMode) {
  const clock = new FakeClock(0);
  let mode = initialMode;
  let calls = 0;
  const respond = <T>(value: T, signal: AbortSignal): Promise<ClientResult<T>> => {
    const behaviour = policy[calls++ % policy.length];
    return new Promise<ClientResult<T>>((resolve) => {
      signal.addEventListener('abort', () => resolve({ kind: 'error', code: 'NETWORK' }));
      switch (behaviour) {
        case 'hang':
          return;
        case 'slow':
          clock.schedule(1500, () => resolve({ kind: 'ok', value, returnedAt: clock.now() }));
          return;
        case 'error':
          resolve({ kind: 'error', code: 'NETWORK' });
          return;
        case 'rateLimited':
          resolve({ kind: 'rateLimited', retryAfterSec: 2 });
          return;
      }
    });
  };
  const client: Pick<RestorationClient, 'restoreFrame' | 'restoreAudio' | 'probe'> = {
    restoreFrame: (f, s) => respond(f, s),
    restoreAudio: (c, s) => respond<AudioClip>(c, s),
    probe: (s) => respond<void>(undefined, s),
  };
  const rendered: Frame[] = [];
  const played: Float32Array[] = [];
  const sink: AudioSink = { playAuthentic: (s) => played.push(s), playRestored: () => undefined };
  const audioRouter = createAudioRouter({ sink, viewMode: () => mode });
  const pipeline = createRestorationPipeline({
    clock,
    client,
    config: {
      latencyBudgetMs: 3000,
      samplingRateFps: 1,
      audioClipSeconds: 2,
      audioSampleRate: 8000,
      ringMaxBytes: 1 << 20,
    },
    audioRouter,
    renderAuthentic: (f) => rendered.push(f),
    viewMode: () => mode,
    enabled,
  });
  return { clock, pipeline, rendered, played, setMode: (m: ViewMode) => (mode = m) };
}

describe('Authentic path is never delayed (pipeline)', () => {
  /**
   * Feature: retro-videophone-resurrection, Property 21: Authentic path is never delayed
   * **Validates: Requirements 13.9, 16.5**
   */
  it('renders every authentic frame and plays every authentic audio buffer synchronously, once, in order, whatever the client and restoration state', async () => {
    await fc.assert(
      fc.asyncProperty(
        policyArb,
        fc.boolean(),
        modeArb,
        fc.array(opArb, { minLength: 1, maxLength: 40 }),
        async (policy, enabled, initialMode, ops) => {
          const t = build(policy, enabled, initialMode);
          let on = enabled;
          const frames: Frame[] = [];
          const buffers: Float32Array[] = [];
          for (const op of ops) {
            if (op.t === 'frame') {
              t.clock.advance(op.gap);
              const f = mkFrame(frames.length, t.clock.now());
              frames.push(f);
              const before = t.rendered.length;
              t.pipeline.onAuthenticFrame(f);
              // Rendered before onAuthenticFrame returned, exactly once.
              expect(t.rendered.length).toBe(before + 1);
              expect(t.rendered[before]).toBe(f);
            } else if (op.t === 'audio') {
              t.clock.advance(op.gap);
              const b = new Float32Array(op.len);
              buffers.push(b);
              const before = t.played.length;
              t.pipeline.onDecodedAudio(b);
              expect(t.played.length).toBe(before + 1);
              expect(t.played[before]).toBe(b);
            } else if (op.t === 'toggle') {
              on = !on;
              t.pipeline.setEnabled(on);
            } else if (op.t === 'mode') {
              t.setMode(op.mode);
            } else {
              await flush();
            }
            expect(t.rendered).toEqual(frames);
            expect(t.played).toEqual(buffers);
          }
          await flush();
          t.clock.advance(10_000);
          await flush();
          expect(t.rendered.length).toBe(frames.length);
          expect(t.played.length).toBe(buffers.length);
          t.rendered.forEach((f, i) => expect(f).toBe(frames[i]));
          t.played.forEach((b, i) => expect(b).toBe(buffers[i]));
        },
      ),
      fcOptions,
    );
  });

  /**
   * Feature: retro-videophone-resurrection, Property 21: Authentic path is never delayed
   * **Validates: Requirements 13.9, 16.5**
   */
  it('stop() never drops an authentic frame or audio buffer delivered before it', async () => {
    await fc.assert(
      fc.asyncProperty(
        policyArb,
        fc.boolean(),
        fc.array(fc.integer({ min: 0, max: 2500 }), { minLength: 1, maxLength: 20 }),
        fc.integer({ min: 1, max: 5000 }),
        async (policy, enabled, gaps, len) => {
          const t = build(policy, enabled, 'Restored_Only');
          const frames: Frame[] = [];
          const buffers: Float32Array[] = [];
          gaps.forEach((g, i) => {
            t.clock.advance(g);
            const f = mkFrame(i, t.clock.now());
            frames.push(f);
            t.pipeline.onAuthenticFrame(f);
            const b = new Float32Array(len + i);
            buffers.push(b);
            t.pipeline.onDecodedAudio(b);
          });
          t.pipeline.stop();
          await flush();
          t.clock.advance(10_000);
          await flush();
          expect(t.rendered).toEqual(frames);
          expect(t.played).toEqual(buffers);
          t.rendered.forEach((f, i) => expect(f).toBe(frames[i]));
          t.played.forEach((b, i) => expect(b).toBe(buffers[i]));
        },
      ),
      fcOptions,
    );
  });
});
