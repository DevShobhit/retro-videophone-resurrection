import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { FakeClock } from './clock';
import {
  classify,
  initialCtl,
  LATE_LIMIT,
  mayRequest,
  onProbeResult,
  onRateLimited,
  PROBE_INTERVAL_MS,
  step,
  type Ctl,
  type Outcome,
} from './restoration-controller';
import type { ClientResult } from './types';

/**
 * Replays packages/contracts/vectors/fallback-scenarios.json (written by the
 * Python harness, rvr_eval.fallback) through the pure restoration controller
 * (Req 25.5, 16.1 to 16.4).
 */

interface Expected {
  outcome: Outcome | 'RateLimited' | null;
  state: Ctl['state'];
  consecutiveLate: number;
  rateLimitedUntilMs: number | null;
  mayRequest: boolean;
  nextProbeAtMs: number | null;
  pane: 'restored' | 'authentic';
  indicator: null | 'restoration-unavailable' | 'rate-limited';
}
interface Response {
  status: number;
  code: string | null;
  retryAfterSec: number | null;
  elapsedMs: number;
}
type Step =
  | { op: 'frame' | 'probe'; response: Response; atMs: number; expected: Expected }
  | { op: 'advance'; ms: number; atMs: number; expected: Expected };
interface Scenario {
  name: string;
  description: string;
  budgetMs: number;
  rateLimitPerMin: number;
  available: boolean;
  steps: Step[];
}
interface ScenarioFile {
  schemaVersion: number;
  lateLimit: number;
  probeIntervalMs: number;
  scenarios: Scenario[];
}

const file: ScenarioFile = JSON.parse(
  readFileSync(new URL('../../contracts/vectors/fallback-scenarios.json', import.meta.url), 'utf8'),
);

/** Maps a recorded proxy response to the client result the browser would see. */
function toResult(r: Response, returnedAt: number): ClientResult<unknown> {
  if (r.status === 200) return { kind: 'ok', value: null, returnedAt };
  if (r.status === 429) return { kind: 'rateLimited', retryAfterSec: r.retryAfterSec ?? 0 };
  return { kind: 'error', code: r.code ?? 'NETWORK' };
}

type Observed = Expected;

/** Replays one scenario and returns the observed state after every step. */
function replay(s: Scenario): Observed[] {
  const clock = new FakeClock(0);
  let ctl = initialCtl();
  let nextProbeAtMs: number | null = null;
  let pane: Expected['pane'] = 'restored';
  const out: Observed[] = [];
  for (const st of s.steps) {
    let outcome: Observed['outcome'] = null;
    if (st.op === 'advance') {
      clock.advance(st.ms);
    } else {
      clock.advance(st.atMs - clock.now());
      const now = clock.now();
      const result = toResult(st.response, now);
      const wasUnavailable = ctl.state === 'Unavailable';
      if (result.kind === 'rateLimited') {
        outcome = 'RateLimited';
        ctl = onRateLimited(ctl, now, result.retryAfterSec);
        pane = 'authentic';
      } else {
        const o = classify(result, st.response.elapsedMs, s.budgetMs);
        outcome = o;
        ctl = st.op === 'probe' ? onProbeResult(ctl, o) : step(ctl, o);
        pane = o === 'InBudget' ? 'restored' : 'authentic';
        if (ctl.state === 'Unavailable' && (!wasUnavailable || st.op === 'probe')) {
          nextProbeAtMs = now + PROBE_INTERVAL_MS;
        }
        if (ctl.state !== 'Unavailable') nextProbeAtMs = null;
      }
    }
    const indicator: Observed['indicator'] =
      ctl.state === 'Unavailable'
        ? 'restoration-unavailable'
        : outcome === 'RateLimited'
          ? 'rate-limited'
          : null;
    out.push({
      outcome,
      state: ctl.state,
      consecutiveLate: ctl.consecutiveLate,
      rateLimitedUntilMs: ctl.rateLimitedUntil,
      mayRequest: mayRequest(ctl, true, clock.now()),
      nextProbeAtMs,
      pane,
      indicator,
    });
  }
  return out;
}

describe('fallback scenario replay (Req 25.5, 16.1 to 16.4)', () => {
  it('uses the controller constants recorded in the file', () => {
    expect(file.schemaVersion).toBe(1);
    expect(file.lateLimit).toBe(LATE_LIMIT);
    expect(file.probeIntervalMs).toBe(PROBE_INTERVAL_MS);
    expect(file.scenarios.length).toBeGreaterThan(0);
  });

  for (const s of file.scenarios) {
    it(`replays ${s.name}`, () => {
      const observed = replay(s);
      s.steps.forEach((st, i) => {
        expect(observed[i], `${s.name} step ${i} (${st.op} @${st.atMs})`).toEqual(st.expected);
      });
    });
  }
});
