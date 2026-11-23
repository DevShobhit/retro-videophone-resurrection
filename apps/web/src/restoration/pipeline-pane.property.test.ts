import { FakeClock } from '@rvr/core/clock';
import { fcOptions } from '@rvr/core/testing';
import type { ClientResult, Frame, ProxyErrorCode, ViewMode } from '@rvr/core/types';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { createAudioRouter } from './audio-router';
import { createRestorationPipeline } from './pipeline';
import type { RestorationClient } from './restoration-client';

const BUDGET = 3000;
const TICK = 100;
const BUDGET_TICKS = BUDGET / TICK;

/** How the fake proxy answers one call. Latency is in whole ticks (>= 1). */
type Plan =
  | { kind: 'ok'; latency: number }
  | { kind: 'error'; latency: number; code: ProxyErrorCode | 'NETWORK' }
  | { kind: 'rateLimited'; latency: number; retryAfterSec: number }
  | { kind: 'hang' };

type Step =
  | { t: 'frame' }
  | { t: 'tick'; n: number }
  | { t: 'mode'; mode: ViewMode }
  | { t: 'enable'; on: boolean };

const latencyArb = fc.integer({ min: 1, max: BUDGET_TICKS + 15 }); // some at or over the budget
const planArb: fc.Arbitrary<Plan> = fc.oneof(
  { weight: 5, arbitrary: latencyArb.map((latency): Plan => ({ kind: 'ok', latency })) },
  {
    weight: 2,
    arbitrary: fc
      .tuple(latencyArb, fc.constantFrom<ProxyErrorCode | 'NETWORK'>('NETWORK', 'RESTORATION_UNAVAILABLE', 'PROVIDER_TIMEOUT'))
      .map(([latency, code]): Plan => ({ kind: 'error', latency, code })),
  },
  {
    weight: 1,
    arbitrary: fc
      .tuple(latencyArb, fc.integer({ min: 1, max: 10 }))
      .map(([latency, retryAfterSec]): Plan => ({ kind: 'rateLimited', latency, retryAfterSec })),
  },
  { weight: 1, arbitrary: fc.constant<Plan>({ kind: 'hang' }) },
);
const stepArb: fc.Arbitrary<Step> = fc.oneof(
  { weight: 6, arbitrary: fc.constant<Step>({ t: 'frame' }) },
  { weight: 6, arbitrary: fc.integer({ min: 1, max: 40 }).map((n): Step => ({ t: 'tick', n })) },
  {
    weight: 2,
    arbitrary: fc.constantFrom<ViewMode>('Authentic_Only', 'Restored_Only', 'Side_By_Side').map((mode): Step => ({ t: 'mode', mode })),
  },
  { weight: 1, arbitrary: fc.boolean().map((on): Step => ({ t: 'enable', on })) },
);
const scenarioArb = fc.record({
  steps: fc.array(stepArb, { minLength: 1, maxLength: 40 }),
  framePlans: fc.array(planArb, { minLength: 1, maxLength: 12 }),
  probePlans: fc.array(planArb, { minLength: 1, maxLength: 4 }),
  startEnabled: fc.boolean(),
  startMode: fc.constantFrom<ViewMode>('Authentic_Only', 'Restored_Only', 'Side_By_Side'),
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
interface Pending {
  due: number;
  epoch: number;
  entry: Newest;
  restored: Frame;
  sourceReceivedAt: number;
}

describe('restored pane selection and fallback properties', () => {
  // Feature: retro-videophone-resurrection, Property 22: Restored pane selection and fallback
  // **Validates: Requirements 13.6, 16.1, 17.5**
  it('restored pane and panes() follow the fallback rules for any proxy behavior, toggles and time', async () => {
    await fc.assert(
      fc.asyncProperty(scenarioArb, async (sc) => {
        const clock = new FakeClock(0);
        let mode: ViewMode = sc.startMode;

        // ---- reference model state
        let enabled = sc.startEnabled;
        let epoch = 0;
        let latest: Frame | null = null;
        let newest: Newest | null = null;
        let lastSeq = Number.NEGATIVE_INFINITY;
        let shown: { frame: Frame; sourceReceivedAt: number } | null = null;
        let pending: Pending[] = [];

        // ---- fake client: answers after the planned latency; abort resolves NETWORK
        let frameCalls = 0;
        let probeCalls = 0;
        const answer = <T,>(plan: Plan, value: T, signal: AbortSignal, onDue?: (due: number) => void): Promise<ClientResult<T>> =>
          new Promise((resolve) => {
            signal.addEventListener('abort', () => resolve({ kind: 'error', code: 'NETWORK' }));
            if (plan.kind === 'hang') return;
            onDue?.(clock.now() + plan.latency * TICK);
            clock.schedule(plan.latency * TICK, () => {
              if (plan.kind === 'ok') resolve({ kind: 'ok', value, returnedAt: clock.now() });
              else if (plan.kind === 'error') resolve({ kind: 'error', code: plan.code });
              else resolve({ kind: 'rateLimited', retryAfterSec: plan.retryAfterSec });
            });
          });
        const client: Pick<RestorationClient, 'restoreFrame' | 'restoreAudio' | 'probe'> = {
          restoreFrame(sampled, signal) {
            const plan = sc.framePlans[frameCalls++ % sc.framePlans.length] as Plan;
            const restored: Frame = { ...sampled, pixels: new Uint8ClampedArray([1, 2, 3, 255]) };
            const entry: Newest = { seq: sampled.seq, at: clock.now(), satisfied: false };
            newest = entry; // a request is made: it becomes the newest requested frame
            // Strictly under the budget wins against the budget abort timer.
            const inBudget = plan.kind === 'ok' && plan.latency < BUDGET_TICKS;
            return answer(plan, restored, signal, (due) => {
              if (inBudget) {
                pending.push({ due, epoch, entry, restored, sourceReceivedAt: sampled.receivedAt });
              }
            });
          },
          restoreAudio: () => new Promise(() => undefined),
          probe(signal) {
            const plan = sc.probePlans[probeCalls++ % sc.probePlans.length] as Plan;
            return answer(plan, undefined, signal);
          },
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
            viewMode: () => mode,
          }),
          renderAuthentic: () => undefined,
          viewMode: () => mode,
          enabled,
        });

        // ---- model transitions
        const completeDue = (): void => {
          const now = clock.now();
          const due = pending.filter((p) => p.due <= now).sort((a, b) => a.due - b.due);
          pending = pending.filter((p) => p.due > now);
          for (const p of due) {
            if (p.epoch !== epoch) continue; // aborted by a disable
            if (p.entry.seq > lastSeq) {
              lastSeq = p.entry.seq;
              shown = { frame: p.restored, sourceReceivedAt: p.sourceReceivedAt };
              if (newest === p.entry) p.entry.satisfied = true;
            }
          }
        };

        // ---- compare against the reference model
        const check = (): void => {
          const now = clock.now();
          const status = pipeline.status();
          const view = pipeline.restoredView();
          const panes = pipeline.panes();
          if (latest === null) {
            expect(view).toBeNull();
            expect(panes).toBeNull();
            return;
          }
          const fallback =
            !enabled ||
            shown === null ||
            status.state === 'Unavailable' ||
            status.rateLimited ||
            (newest !== null && !newest.satisfied && now - newest.at > BUDGET);
          const exp = fallback
            ? { frame: latest, label: 'fallback', lag: 0 }
            : {
                frame: (shown as NonNullable<typeof shown>).frame,
                label: 'delayed',
                lag: Math.round(Math.max(0, now - (shown as NonNullable<typeof shown>).sourceReceivedAt) / 100) / 10,
              };
          expect(view).not.toBeNull();
          expect(view?.isFallback).toBe(fallback);
          expect(view?.pane).toBe(exp.frame);
          expect(view?.label).toBe(exp.label);
          expect(view?.lagSec).toBe(exp.lag);

          const effective: ViewMode = enabled ? mode : 'Authentic_Only';
          const live = { label: 'Authentic (live)', frame: latest };
          const right = { label: exp.label, frame: exp.frame, lagSec: exp.lag };
          const expected =
            effective === 'Authentic_Only' ? [live] : effective === 'Restored_Only' ? [right] : [live, right];
          expect(panes).toEqual(expected);
          // identity of frames, not just structural equality
          panes?.forEach((p, i) => expect(p.frame).toBe(expected[i]?.frame));
        };

        let seq = 0;
        try {
          check();
          for (const step of sc.steps) {
            switch (step.t) {
              case 'frame': {
                latest = mkFrame(seq++, clock.now());
                pipeline.onAuthenticFrame(latest);
                break;
              }
              case 'mode':
                mode = step.mode;
                break;
              case 'enable':
                if (step.on !== enabled) {
                  enabled = step.on;
                  epoch++;
                  if (enabled) newest = null; // starts fresh
                  else pending = [];
                }
                pipeline.setEnabled(step.on);
                break;
              case 'tick':
                for (let i = 0; i < step.n; i++) {
                  clock.advance(TICK);
                  await flush();
                  completeDue();
                  check();
                }
                break;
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
