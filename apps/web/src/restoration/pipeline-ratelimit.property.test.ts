import { FakeClock } from '@rvr/core/clock';
import { fcOptions } from '@rvr/core/testing';
import type { ClientResult, Frame, RestorationState } from '@rvr/core/types';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { createAudioRouter } from './audio-router';
import { createRestorationPipeline } from './pipeline';
import type { RestorationClient } from './restoration-client';

const BUDGET = 3000;
const TICK = 100;
const BUDGET_TICKS = BUDGET / TICK;
const CLIP_SAMPLES = 16000; // 2 s at 8 kHz
const LATE_LIMIT = 3;

/** How the fake proxy answers one call. Latency is in whole ticks. */
type Plan =
  | { kind: 'ok'; latency: number }
  | { kind: 'late' } // never answers; the budget abort fires at the budget
  | { kind: 'rl'; latency: number; retryAfterSec: number };

type Step =
  | { t: 'frame' }
  | { t: 'audio'; samples: number }
  | { t: 'tick'; n: number };

const planArb: fc.Arbitrary<Plan> = fc.oneof(
  {
    weight: 4,
    arbitrary: fc.integer({ min: 1, max: BUDGET_TICKS - 1 }).map((latency): Plan => ({ kind: 'ok', latency })),
  },
  { weight: 2, arbitrary: fc.constant<Plan>({ kind: 'late' }) },
  {
    weight: 3,
    arbitrary: fc
      .tuple(fc.integer({ min: 1, max: 10 }), fc.integer({ min: 1, max: 8 }))
      .map(([latency, retryAfterSec]): Plan => ({ kind: 'rl', latency, retryAfterSec })),
  },
);

const stepArb: fc.Arbitrary<Step> = fc.oneof(
  { weight: 6, arbitrary: fc.constant<Step>({ t: 'frame' }) },
  {
    weight: 5,
    arbitrary: fc.constantFrom(8000, 16000, 24000).map((samples): Step => ({ t: 'audio', samples })),
  },
  { weight: 8, arbitrary: fc.integer({ min: 1, max: 30 }).map((n): Step => ({ t: 'tick', n })) },
);

const scenarioArb = fc.record({
  steps: fc.array(stepArb, { minLength: 5, maxLength: 60 }),
  framePlans: fc.array(planArb, { minLength: 1, maxLength: 12 }),
  audioPlans: fc.array(planArb, { minLength: 1, maxLength: 8 }),
});

const flush = async (): Promise<void> => {
  for (let i = 0; i < 12; i++) await Promise.resolve();
};

const mkFrame = (seq: number, receivedAt: number): Frame => ({
  seq,
  width: 1,
  height: 1,
  pixels: new Uint8ClampedArray([seq % 256, 0, 0, 255]),
  receivedAt,
});

interface Newest {
  seq: number;
  at: number;
  satisfied: boolean;
}

interface Event {
  due: number;
  idx: number;
  kind: 'frame' | 'audio';
  outcome: 'ok' | 'late' | 'rl';
  retryAfterSec: number;
  entry?: Newest;
  restored?: Frame;
  sourceReceivedAt?: number;
}

describe('rate-limited fallback and resume properties', () => {
  // Feature: retro-videophone-resurrection, Property 32: Rate-limited fallback and resume
  // **Validates: Requirements 15.3**
  it('a 429 pauses requests, shows the authentic fallback with the indicator, and leaves controller state unchanged', async () => {
    await fc.assert(
      fc.asyncProperty(scenarioArb, async (sc) => {
        const clock = new FakeClock(0);

        // ---- reference model
        let state: RestorationState = 'Active';
        let late = 0;
        let until: number | null = null;
        let audioPaused = false;
        let lastSampledAt: number | null = null;
        let audioBuffered = 0;
        let latest: Frame | null = null;
        let newest: Newest | null = null;
        let lastSeq = Number.NEGATIVE_INFINITY;
        let shown: Frame | null = null;
        let events: Event[] = [];
        let issued = 0;

        // ---- fake client
        let frameCalls = 0;
        let audioCalls = 0;
        const calls: { kind: 'frame' | 'audio'; at: number }[] = [];
        const settle = <T,>(plan: Plan, value: T, signal: AbortSignal): Promise<ClientResult<T>> =>
          new Promise((resolve) => {
            signal.addEventListener('abort', () => resolve({ kind: 'error', code: 'NETWORK' }));
            if (plan.kind === 'late') return;
            clock.schedule(plan.latency * TICK, () => {
              if (plan.kind === 'ok') resolve({ kind: 'ok', value, returnedAt: clock.now() });
              else resolve({ kind: 'rateLimited', retryAfterSec: plan.retryAfterSec });
            });
          });
        const eventFor = (kind: 'frame' | 'audio', plan: Plan): Event => ({
          due: clock.now() + (plan.kind === 'late' ? BUDGET : plan.latency * TICK),
          idx: issued++,
          kind,
          outcome: plan.kind,
          retryAfterSec: plan.kind === 'rl' ? plan.retryAfterSec : 0,
        });
        const client: Pick<RestorationClient, 'restoreFrame' | 'restoreAudio' | 'probe'> = {
          restoreFrame(sampled, signal) {
            const plan = sc.framePlans[frameCalls++ % sc.framePlans.length] as Plan;
            calls.push({ kind: 'frame', at: clock.now() });
            const restored: Frame = { ...sampled, pixels: new Uint8ClampedArray([1, 2, 3, 255]) };
            const entry: Newest = { seq: sampled.seq, at: clock.now(), satisfied: false };
            newest = entry;
            events.push({ ...eventFor('frame', plan), entry, restored, sourceReceivedAt: sampled.receivedAt });
            return settle(plan, restored, signal);
          },
          restoreAudio(clip, signal) {
            const plan = sc.audioPlans[audioCalls++ % sc.audioPlans.length] as Plan;
            calls.push({ kind: 'audio', at: clock.now() });
            events.push(eventFor('audio', plan));
            return settle(plan, { ...clip, samples: new Float32Array(clip.samples.length) }, signal);
          },
          probe: () => Promise.resolve({ kind: 'error', code: 'NETWORK' }),
        };

        const pipeline = createRestorationPipeline({
          clock,
          client,
          config: {
            latencyBudgetMs: BUDGET,
            samplingRateFps: 1,
            audioClipSeconds: 2,
            audioSampleRate: 8000,
            ringMaxBytes: 1 << 20,
          },
          audioRouter: createAudioRouter({
            sink: { playAuthentic: () => undefined, playRestored: () => undefined },
            viewMode: () => 'Side_By_Side',
          }),
          renderAuthentic: () => undefined,
          viewMode: () => 'Side_By_Side',
          enabled: true,
        });

        const limited = (): boolean => until !== null && clock.now() < until;
        const allowed = (): boolean => state !== 'Unavailable' && !limited();

        /** Applies every response whose time has come, in time then issue order. */
        const complete = (): void => {
          const now = clock.now();
          const due = events.filter((e) => e.due <= now).sort((a, b) => a.due - b.due || a.idx - b.idx);
          events = events.filter((e) => e.due > now);
          for (const e of due) {
            if (e.outcome === 'rl') {
              // Overlay only: state and the late counter stay as they are. Each 429 sets the window to
              // now + retryAfterSec (the newest proxy answer wins, as in onRateLimited).
              until = e.due + 1000 * e.retryAfterSec;
              audioPaused = true;
              continue;
            }
            if (e.kind === 'audio') continue; // audio outcomes do not touch the controller
            audioPaused = false; // a frame request finished without a rate limit
            if (e.outcome === 'ok') {
              state = 'Active';
              late = 0;
              if ((e.entry as Newest).seq > lastSeq) {
                lastSeq = (e.entry as Newest).seq;
                shown = e.restored as Frame;
                if (newest === e.entry) (e.entry as Newest).satisfied = true;
              }
            } else {
              late += 1;
              state = late >= LATE_LIMIT ? 'Unavailable' : 'Degraded';
            }
          }
        };

        const check = (): void => {
          const now = clock.now();
          const status = pipeline.status();
          expect(status.state).toBe(state);
          expect(status.consecutiveLate).toBe(late);
          expect(status.rateLimited).toBe(limited());
          const view = pipeline.restoredView();
          const panes = pipeline.panes();
          if (latest === null) {
            expect(view).toBeNull();
            expect(panes).toBeNull();
            return;
          }
          expect(view).not.toBeNull();
          if (limited()) {
            expect(view?.isFallback).toBe(true);
            expect(view?.pane).toBe(latest);
            expect(view?.label).toBe('fallback');
            expect(view?.lagSec).toBe(0);
            expect(panes?.[1]?.frame).toBe(latest);
            expect(panes?.[1]?.lagSec).toBe(0);
            return;
          }
          const lapsed = newest !== null && !newest.satisfied && now - newest.at > BUDGET;
          if (shown === null || state === 'Unavailable' || lapsed) {
            expect(view?.isFallback).toBe(true);
            expect(view?.pane).toBe(latest);
          } else {
            // Window over and an in-budget frame was accepted: the pane is restored again.
            expect(view?.isFallback).toBe(false);
            expect(view?.pane).toBe(shown);
            expect(view?.label).toBe('delayed');
          }
        };

        let seq = 0;
        try {
          for (const step of sc.steps) {
            const before = calls.length;
            const now = clock.now();
            if (step.t === 'frame') {
              latest = mkFrame(seq++, now);
              const sampled = lastSampledAt === null || now - lastSampledAt >= 1000;
              if (sampled) lastSampledAt = now;
              pipeline.onAuthenticFrame(latest);
              const expected = sampled && allowed() ? 1 : 0; // requests resume once the window has passed
              expect(calls.slice(before).filter((c) => c.kind === 'frame')).toHaveLength(expected);
              expect(calls.length - before).toBe(expected);
            } else if (step.t === 'audio') {
              const clips = Math.floor((audioBuffered + step.samples) / CLIP_SAMPLES);
              audioBuffered = (audioBuffered + step.samples) % CLIP_SAMPLES;
              pipeline.onDecodedAudio(new Float32Array(step.samples));
              const expected = !audioPaused && allowed() ? clips : 0; // audio waits for a clean frame response
              expect(calls.slice(before).filter((c) => c.kind === 'audio')).toHaveLength(expected);
              expect(calls.length - before).toBe(expected);
            } else {
              for (let i = 0; i < step.n; i++) {
                clock.advance(TICK);
                await flush();
                complete();
                check();
              }
            }
            // No request of any kind starts inside a rate-limit window.
            for (const c of calls.slice(before)) {
              expect(c.at).toBe(clock.now());
              expect(limited()).toBe(false);
            }
            check();
          }
        } finally {
          pipeline.stop();
        }
      }),
      fcOptions,
    );
  });
});
