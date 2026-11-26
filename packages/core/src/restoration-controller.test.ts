import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { FakeClock } from './clock';
import {
  classify,
  createRestorationScheduler,
  initialCtl,
  mayRequest,
  onProbeResult,
  onRateLimited,
  step,
  type Ctl,
  type Outcome,
} from './restoration-controller';
import { fcOptions, numRuns } from './testing';
import type { ClientResult } from './types';

const outcomeArb: fc.Arbitrary<Outcome> = fc.constantFrom('InBudget', 'Late', 'Error');
const ok: ClientResult<void> = { kind: 'ok', value: undefined, returnedAt: 0 };

describe('classify', () => {
  it('maps results to outcomes', () => {
    expect(classify(ok, 3000, 3000)).toBe('InBudget');
    expect(classify(ok, 3001, 3000)).toBe('Late');
    expect(classify({ kind: 'error', code: 'PROVIDER_TIMEOUT' }, 10, 3000)).toBe('Late');
    expect(classify({ kind: 'error', code: 'NETWORK' }, 3000, 3000)).toBe('Late');
    expect(classify({ kind: 'error', code: 'NETWORK' }, 5, 3000)).toBe('Error');
    expect(classify({ kind: 'error', code: 'RESTORATION_UNAVAILABLE' }, 5, 3000)).toBe('Error');
  });
});

describe('Property 28: controller state machine', () => {
  // Feature: retro-videophone-resurrection, Property 28: Restoration fallback and recovery
  // **Validates: Requirements 16.2, 16.3, 16.6**
  it('follows the Late/InBudget/Error rules for any outcome sequence', () => {
    fc.assert(
      fc.property(fc.array(outcomeArb, { maxLength: 40 }), (outs) => {
        let c = initialCtl();
        let late = 0;
        for (const o of outs) {
          c = step(c, o);
          if (o === 'Late') late++;
          else if (o === 'InBudget') late = 0;
          expect(['Active', 'Degraded', 'Unavailable']).toContain(c.state);
          if (o === 'Error') expect(c.state).toBe('Unavailable');
          if (o === 'InBudget') expect(c).toMatchObject({ state: 'Active', consecutiveLate: 0 });
          if (o === 'Late' && late >= 3) expect(c.state).toBe('Unavailable');
        }
      }),
      { numRuns },
    );
  });

  it('suspends on three consecutive late frames, not on two', () => {
    let c = step(step(initialCtl(), 'Late'), 'Late');
    expect(c.state).toBe('Degraded');
    expect(step(c, 'InBudget').consecutiveLate).toBe(0);
    c = step(c, 'Late');
    expect(c.state).toBe('Unavailable');
    expect(mayRequest(c, true, 0)).toBe(false);
  });

  it('probe: only an in-budget result resumes', () => {
    const u: Ctl = { state: 'Unavailable', consecutiveLate: 3, rateLimitedUntil: 99 };
    expect(onProbeResult(u, 'Late')).toBe(u);
    expect(onProbeResult(u, 'Error')).toBe(u);
    expect(onProbeResult(u, 'InBudget')).toEqual(initialCtl());
  });
});

describe('rate limiting and gating', () => {
  // Feature: retro-videophone-resurrection, Property 31: Rate-limited handling
  // **Validates: Requirements 15.3, 13.8**
  it('keeps the longest window when 429s overlap', () => {
    const first = onRateLimited(initialCtl(), 100, 2); // until 2100
    const second = onRateLimited(first, 200, 1); // 1200 is shorter, keep 2100
    expect(second.rateLimitedUntil).toBe(2100);
    expect(mayRequest(second, true, 2099)).toBe(false);
    expect(mayRequest(second, true, 2100)).toBe(true);
    expect(onRateLimited(second, 300, 5).rateLimitedUntil).toBe(5300); // a longer one extends
  });

  it('blocks requests until now + retryAfter and leaves state unchanged', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 0, max: 1e6 }),
        fc.integer({ min: 1, max: 600 }),
        fc.integer({ min: 0, max: 2 }),
        (t, r, late) => {
          let c = initialCtl();
          for (let i = 0; i < late; i++) c = step(c, 'Late');
          const rl = onRateLimited(c, t, r);
          expect(rl.state).toBe(c.state);
          expect(rl.consecutiveLate).toBe(c.consecutiveLate);
          expect(mayRequest(rl, true, t + r * 1000 - 1)).toBe(false);
          expect(mayRequest(rl, true, t + r * 1000)).toBe(true);
        },
      ),
      { numRuns },
    );
  });

  it('never allows requests when disabled or Unavailable', () => {
    fc.assert(
      fc.property(fc.array(outcomeArb, { maxLength: 10 }), fc.boolean(), (outs, en) => {
        const c = outs.reduce(step, initialCtl());
        const allowed = mayRequest(c, en, 0);
        if (!en || c.state === 'Unavailable') expect(allowed).toBe(false);
        else expect(allowed).toBe(true);
      }),
      { numRuns },
    );
  });
});

describe('scheduler probing', () => {
  const setup = (results: ClientResult<void>[]) => {
    const clock = new FakeClock(0);
    const times: number[] = [];
    const sched = createRestorationScheduler({
      clock,
      budgetMs: 3000,
      probe: async () => {
        times.push(clock.now());
        return results.shift() ?? ok;
      },
    });
    return { clock, sched, times };
  };
  const flush = () => new Promise<void>((r) => setTimeout(r, 0));

  it('probes every 30 s while unavailable and resumes after an in-budget probe', async () => {
    const { clock, sched, times } = setup([
      { kind: 'error', code: 'NETWORK' },
      { kind: 'error', code: 'PROVIDER_TIMEOUT' },
      ok,
    ]);
    sched.report('Error');
    expect(sched.ctl.state).toBe('Unavailable');
    clock.advance(29999);
    expect(times).toEqual([]);
    clock.advance(1);
    await flush();
    expect(sched.ctl.state).toBe('Unavailable');
    clock.advance(30000);
    await flush();
    expect(sched.ctl.state).toBe('Unavailable');
    clock.advance(30000);
    await flush();
    expect(times).toEqual([30000, 60000, 90000]);
    expect(sched.ctl.state).toBe('Active');
    expect(sched.probing).toBe(false);
    expect(clock.pending).toBe(0);
  });

  it('three late reports suspend and gate requests; stop cancels the probe', () => {
    const { clock, sched } = setup([]);
    sched.report('Late');
    sched.report('Late');
    expect(sched.mayRequest(true)).toBe(true);
    sched.report('Late');
    expect(sched.mayRequest(true)).toBe(false);
    sched.stop();
    expect(clock.pending).toBe(0);
  });

  it('rate limiting uses the injected clock and keeps state', () => {
    const { clock, sched } = setup([]);
    clock.advance(1000);
    sched.rateLimited(5);
    expect(sched.mayRequest(true)).toBe(false);
    clock.advance(4999);
    expect(sched.mayRequest(true)).toBe(false);
    clock.advance(1);
    expect(sched.mayRequest(true)).toBe(true);
    expect(sched.ctl.state).toBe('Active');
  });
});

describe('Property 24: restoration fallback state machine (reference model)', () => {
  // Feature: retro-videophone-resurrection, Property 24: Restoration fallback state machine
  // **Validates: Requirements 16.2, 16.3, 16.4, 16.6**
  const BUDGET = 3000;
  type ProbeKind = 'InBudget' | 'Late' | 'Error';
  type Ev =
    | { t: 'frame'; o: Outcome }
    | { t: 'rate'; sec: number }
    | { t: 'advance'; ms: number }
    | { t: 'probe'; k: ProbeKind };
  const evArb: fc.Arbitrary<Ev> = fc.oneof(
    { weight: 4, arbitrary: outcomeArb.map((o): Ev => ({ t: 'frame', o })) },
    { weight: 2, arbitrary: fc.integer({ min: 1, max: 60 }).map((sec): Ev => ({ t: 'rate', sec })) },
    {
      weight: 4,
      arbitrary: fc
        .oneof(fc.integer({ min: 0, max: 70000 }), fc.constantFrom(1, 29999, 30000, 30001))
        .map((ms): Ev => ({ t: 'advance', ms })),
    },
    {
      weight: 3,
      arbitrary: fc.constantFrom<ProbeKind>('InBudget', 'Late', 'Error').map((k): Ev => ({ t: 'probe', k })),
    },
  );
  const probeResult = (k: ProbeKind): ClientResult<void> =>
    k === 'InBudget' ? ok : { kind: 'error', code: k === 'Late' ? 'PROVIDER_TIMEOUT' : 'NETWORK' };
  const settle = async (): Promise<void> => {
    for (let i = 0; i < 10; i++) await Promise.resolve();
  };

  /** Independent model written from the requirements, not from the implementation. */
  interface Model {
    state: 'Active' | 'Degraded' | 'Unavailable';
    late: number;
    limitedUntil: number | null;
    probeAt: number | null;
  }

  it('matches the model over interleaved frames, probes, rate limits and clock advances', async () => {
    await fc.assert(
      fc.asyncProperty(fc.array(evArb, { maxLength: 40 }), async (events) => {
        const clock = new FakeClock(0);
        const probeQueue: ProbeKind[] = [];
        const probeTimes: number[] = [];
        const sched = createRestorationScheduler({
          clock,
          budgetMs: BUDGET,
          probe: async () => {
            probeTimes.push(clock.now());
            return probeResult(probeQueue.shift() ?? 'Error');
          },
        });
        const m: Model = { state: 'Active', late: 0, limitedUntil: null, probeAt: null };
        const expectedProbeTimes: number[] = [];
        const modelMay = (now: number): boolean =>
          m.state !== 'Unavailable' && (m.limitedUntil === null || now >= m.limitedUntil);
        const check = (): void => {
          expect(sched.ctl.state).toBe(m.state);
          expect(sched.ctl.consecutiveLate).toBe(m.late);
          expect(sched.ctl.rateLimitedUntil).toBe(m.limitedUntil);
          expect(sched.mayRequest(true)).toBe(modelMay(clock.now()));
          expect(sched.mayRequest(false)).toBe(false);
          expect(sched.probing).toBe(m.probeAt !== null);
          // a probe is pending exactly while Unavailable, and the late count never reaches 3 otherwise
          expect(m.probeAt !== null).toBe(m.state === 'Unavailable');
          if (m.state !== 'Unavailable') expect(m.late).toBeLessThan(3);
          expect(probeTimes).toEqual(expectedProbeTimes);
        };
        // Advance in pieces that stop at each probe due time so the model can apply the probe.
        const advance = async (ms: number): Promise<void> => {
          let left = ms;
          while (left > 0) {
            const now = clock.now();
            const gap = m.probeAt === null ? Infinity : m.probeAt - now;
            const d = Math.min(left, gap);
            const next = probeQueue[0] ?? 'Error'; // the real probe dequeues it when the timer fires
            clock.advance(d);
            left -= d;
            if (m.probeAt !== null && clock.now() === m.probeAt) {
              expectedProbeTimes.push(m.probeAt);
              if (next === 'InBudget') {
                m.state = 'Active';
                m.late = 0;
                m.limitedUntil = null;
                m.probeAt = null;
              } else {
                m.probeAt = clock.now() + 30000;
              }
              await settle();
            }
          }
        };
        for (const ev of events) {
          switch (ev.t) {
            case 'probe':
              probeQueue.push(ev.k);
              break;
            case 'rate':
              sched.rateLimited(ev.sec);
              m.limitedUntil = Math.max(m.limitedUntil ?? 0, clock.now() + 1000 * ev.sec);
              break;
            case 'frame': {
              if (m.state === 'Unavailable') break; // no frame requests are made while suspended
              sched.report(ev.o);
              if (ev.o === 'InBudget') {
                m.state = 'Active';
                m.late = 0;
              } else if (ev.o === 'Error') {
                m.state = 'Unavailable';
              } else {
                m.late += 1;
                m.state = m.late >= 3 ? 'Unavailable' : 'Degraded';
              }
              if (m.state === 'Unavailable' && m.probeAt === null) m.probeAt = clock.now() + 30000;
              break;
            }
            case 'advance':
              await advance(ev.ms);
              break;
          }
          check();
        }
        sched.stop();
        expect(clock.pending).toBe(0);
      }),
      fcOptions,
    );
  });
});
