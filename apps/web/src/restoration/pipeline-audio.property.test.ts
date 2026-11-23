import { FakeClock } from '@rvr/core/clock';
import { fcOptions } from '@rvr/core/testing';
import type { AudioClip, ClientResult, ViewMode } from '@rvr/core/types';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { createAudioRouter } from './audio-router';
import { createRestorationPipeline } from './pipeline';
import type { RestorationClient } from './restoration-client';

const BUDGET = 3000;
const SAMPLE_RATE = 8000;
const CLIP_SAMPLES = 80; // audioClipSeconds 0.01 at 8 kHz

const flush = async (): Promise<void> => {
  for (let i = 0; i < 12; i++) await Promise.resolve();
};

/** How the fake proxy answers one clip request. Latency is in milliseconds. */
type Plan = { kind: 'ok'; latency: number } | { kind: 'rateLimited'; latency: number; retryAfterSec: number };

interface Chunk {
  len: number;
  gap: number;
  mode: ViewMode;
}

const latencyArb = fc.oneof(
  fc.constantFrom(1, BUDGET - 1, BUDGET, BUDGET + 1, BUDGET + 500), // around and exactly at the budget
  fc.integer({ min: 1, max: 2 * BUDGET }),
);
const planArb: fc.Arbitrary<Plan> = fc.oneof(
  { weight: 8, arbitrary: latencyArb.map((latency): Plan => ({ kind: 'ok', latency })) },
  {
    weight: 1,
    arbitrary: fc
      .tuple(latencyArb, fc.integer({ min: 1, max: 10 }))
      .map(([latency, retryAfterSec]): Plan => ({ kind: 'rateLimited', latency, retryAfterSec })),
  },
);
const chunkArb: fc.Arbitrary<Chunk> = fc.record({
  len: fc.integer({ min: 1, max: 400 }),
  gap: fc.integer({ min: 0, max: 5000 }),
  mode: fc.constantFrom<ViewMode>('Authentic_Only', 'Restored_Only', 'Side_By_Side'),
});
const scenarioArb = fc.record({
  chunks: fc.array(chunkArb, { minLength: 1, maxLength: 25 }),
  plans: fc.array(planArb, { minLength: 1, maxLength: 10 }),
});

describe('late audio clip properties', () => {
  // Feature: retro-videophone-resurrection, Property 25: Late audio clips are discarded
  // **Validates: Requirements 16.7**
  it('late clips are discarded and counted, in-budget clips play only in Restored_Only, authentic audio always plays', async () => {
    await fc.assert(
      fc.asyncProperty(scenarioArb, async (sc) => {
        const clock = new FakeClock(0);
        let mode: ViewMode = 'Authentic_Only';
        const authentic: Float32Array[] = [];
        const restored: AudioClip[] = [];
        const requested: number[] = [];
        let calls = 0;

        // Fake client: answers after the planned latency and ignores the budget abort, so a
        // result at exactly the budget is classified by elapsed time alone.
        const client: Pick<RestorationClient, 'restoreFrame' | 'restoreAudio' | 'probe'> = {
          restoreFrame: () => new Promise(() => undefined),
          probe: () => new Promise(() => undefined),
          restoreAudio(clip) {
            requested.push(clip.startSeq);
            const plan = sc.plans[calls++ % sc.plans.length] as Plan;
            return new Promise<ClientResult<AudioClip>>((resolve) => {
              clock.schedule(plan.latency, () => {
                if (plan.kind === 'ok') resolve({ kind: 'ok', value: { ...clip }, returnedAt: clock.now() });
                else resolve({ kind: 'rateLimited', retryAfterSec: plan.retryAfterSec });
              });
            });
          },
        };
        const audioRouter = createAudioRouter({
          sink: { playAuthentic: (s) => authentic.push(s), playRestored: (c) => restored.push(c) },
          viewMode: () => mode,
        });
        const pipeline = createRestorationPipeline({
          clock,
          client,
          config: {
            latencyBudgetMs: BUDGET,
            samplingRateFps: 1,
            audioClipSeconds: CLIP_SAMPLES / SAMPLE_RATE,
            audioSampleRate: SAMPLE_RATE,
            ringMaxBytes: 1 << 20,
          },
          audioRouter,
          renderAuthentic: () => undefined,
          viewMode: () => mode,
          enabled: true,
        });

        // ---- reference model
        const sent: Float32Array[] = [];
        const expectedRequested: number[] = [];
        const expectedPlayed: number[] = [];
        let expectedDiscarded = 0;
        let paused = false;
        let rlUntil: number | null = null;
        let totalSamples = 0;
        let clipsMade = 0;
        let planIdx = 0;

        for (const chunk of sc.chunks) {
          clock.advance(chunk.gap);
          mode = chunk.mode;
          const samples = new Float32Array(chunk.len).fill(0.5);
          sent.push(samples);
          totalSamples += chunk.len;
          const newClips = Math.floor(totalSamples / CLIP_SAMPLES) - clipsMade;
          const events: { due: number; plan: Plan }[] = [];
          for (let i = 0; i < newClips; i++) {
            const seq = clipsMade++;
            const mayRequest = !paused && (rlUntil === null || clock.now() >= rlUntil);
            if (!mayRequest) continue;
            const plan = sc.plans[planIdx++ % sc.plans.length] as Plan;
            expectedRequested.push(seq);
            events.push({ due: clock.now() + plan.latency, plan });
            if (plan.kind === 'ok') {
              if (plan.latency > BUDGET) expectedDiscarded += 1;
              else if (mode === 'Restored_Only') expectedPlayed.push(seq);
            }
          }
          pipeline.onDecodedAudio(samples);
          // Resolve in due order. A stable sort keeps request order for equal due times.
          const ordered = events.map((e, i) => ({ ...e, i })).sort((a, b) => a.due - b.due || a.i - b.i);
          for (const e of ordered) {
            clock.advance(e.due - clock.now());
            await flush();
            // Clips due at the same instant all resolve in one advance, so apply every
            // rate-limit response due by now before checking the overlay.
            for (const f of ordered) {
              if (f.due <= e.due && f.plan.kind === 'rateLimited') {
                paused = true;
                rlUntil = Math.max(rlUntil ?? 0, f.due + f.plan.retryAfterSec * 1000);
              }
            }
            const status = pipeline.status();
            expect(status.state).toBe('Active');
            expect(status.consecutiveLate).toBe(0);
            expect(status.unavailable).toBe(false);
            expect(status.rateLimited).toBe(rlUntil !== null && clock.now() < rlUntil);
          }
        }
        await flush();

        // authentic audio: every chunk, in order, regardless
        expect(authentic).toHaveLength(sent.length);
        authentic.forEach((s, i) => expect(s).toBe(sent[i]));
        // requests made match the model (paused audio is skipped)
        expect(requested).toEqual(expectedRequested);
        // each late clip is discarded and counted exactly once
        expect(audioRouter.discardedLate).toBe(expectedDiscarded);
        // restored playback: exactly the in-budget clips in Restored_Only, never a late clip
        expect(restored.map((c) => c.startSeq).sort((a, b) => a - b)).toEqual(
          [...expectedPlayed].sort((a, b) => a - b),
        );
        // controller state and late counter unchanged by audio results
        const final = pipeline.status();
        expect(final.state).toBe('Active');
        expect(final.consecutiveLate).toBe(0);
        pipeline.stop();
      }),
      fcOptions,
    );
  });
});
