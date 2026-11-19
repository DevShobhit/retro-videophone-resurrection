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
import { numRuns } from './testing';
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
