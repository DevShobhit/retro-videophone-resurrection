import type { Clock } from './clock';
import type { ClientResult, Millis, RestorationState } from './types';

export type Outcome = 'InBudget' | 'Late' | 'Error';

export interface Ctl {
  state: RestorationState;
  consecutiveLate: number;
  rateLimitedUntil: Millis | null;
}

/** Consecutive late sampled frames that suspend restoration (Req 16.2). */
export const LATE_LIMIT = 3;
/** Probe period while suspended (Req 16.4). */
export const PROBE_INTERVAL_MS = 30000;

export const initialCtl = (): Ctl => ({
  state: 'Active',
  consecutiveLate: 0,
  rateLimitedUntil: null,
});

/**
 * Maps a client result to an outcome. A result that arrives after the budget
 * is Late, as is a proxy PROVIDER_TIMEOUT. A NETWORK error that took at least
 * the budget is the client's own budget abort, so it is Late too. Everything
 * else (including rateLimited, which callers handle before classifying) is Error.
 */
export function classify(result: ClientResult<unknown>, elapsed: Millis, budget: Millis): Outcome {
  if (result.kind === 'ok') return elapsed <= budget ? 'InBudget' : 'Late';
  if (result.kind === 'error') {
    if (result.code === 'PROVIDER_TIMEOUT') return 'Late';
    if (result.code === 'NETWORK' && elapsed >= budget) return 'Late';
  }
  return 'Error';
}

export function step(c: Ctl, o: Outcome): Ctl {
  switch (o) {
    case 'InBudget':
      return { state: 'Active', consecutiveLate: 0, rateLimitedUntil: c.rateLimitedUntil };
    case 'Error':
      return { ...c, state: 'Unavailable' };
    case 'Late': {
      const n = c.consecutiveLate + 1;
      return { ...c, state: n >= LATE_LIMIT ? 'Unavailable' : 'Degraded', consecutiveLate: n };
    }
  }
}

/**
 * Rate limiting is an overlay: state and late counter are unchanged (Req 15.3).
 * Overlapping 429s keep the longest window, so no request is sent before any received `t + r`.
 */
export function onRateLimited(c: Ctl, now: Millis, retryAfterSec: number): Ctl {
  const until = now + 1000 * retryAfterSec;
  const keep = c.rateLimitedUntil !== null && c.rateLimitedUntil > until;
  return { ...c, rateLimitedUntil: keep ? c.rateLimitedUntil : until };
}

export function mayRequest(c: Ctl, enabled: boolean, now: Millis): boolean {
  return (
    enabled && c.state !== 'Unavailable' && (c.rateLimitedUntil === null || now >= c.rateLimitedUntil)
  );
}

export function onProbeResult(c: Ctl, o: Outcome): Ctl {
  return o === 'InBudget' ? initialCtl() : c;
}

export interface RestorationScheduler {
  readonly ctl: Ctl;
  /** Applies a frame or clip outcome; schedules the 30 s probe on entering Unavailable. */
  report(o: Outcome): void;
  /** Records a RATE_LIMITED response at `clock.now()`. */
  rateLimited(retryAfterSec: number): void;
  mayRequest(enabled: boolean): boolean;
  /** True while a probe timer or an in-flight probe exists. */
  readonly probing: boolean;
  stop(): void;
}

export interface SchedulerOptions {
  clock: Clock;
  budgetMs: Millis;
  probe: (signal: AbortSignal) => Promise<ClientResult<unknown>>;
  onChange?: (ctl: Ctl) => void;
}

/** Thin clock-injected shell around the pure transition functions. */
export function createRestorationScheduler(opts: SchedulerOptions): RestorationScheduler {
  const { clock, budgetMs, probe, onChange } = opts;
  let ctl = initialCtl();
  let timer: number | null = null;
  let inFlight: AbortController | null = null;
  let stopped = false;

  const set = (next: Ctl): void => {
    if (next.state === ctl.state && next.consecutiveLate === ctl.consecutiveLate
      && next.rateLimitedUntil === ctl.rateLimitedUntil) return;
    ctl = next;
    onChange?.(ctl);
  };

  const scheduleProbe = (): void => {
    if (stopped || timer !== null || inFlight !== null) return;
    timer = clock.schedule(PROBE_INTERVAL_MS, () => {
      timer = null;
      void runProbe();
    });
  };

  const runProbe = async (): Promise<void> => {
    if (stopped) return;
    const abort = new AbortController();
    inFlight = abort;
    const start = clock.now();
    const abortTimer = clock.schedule(budgetMs, () => abort.abort());
    let result: ClientResult<unknown>;
    try {
      result = await probe(abort.signal);
    } catch {
      result = { kind: 'error', code: 'NETWORK' };
    }
    clock.cancel(abortTimer);
    if (inFlight !== abort) return;
    inFlight = null;
    if (stopped) return;
    set(onProbeResult(ctl, classify(result, clock.now() - start, budgetMs)));
    if (ctl.state === 'Unavailable') scheduleProbe();
  };

  return {
    get ctl() {
      return ctl;
    },
    get probing() {
      return timer !== null || inFlight !== null;
    },
    report(o) {
      if (stopped) return;
      set(step(ctl, o));
      if (ctl.state === 'Unavailable') scheduleProbe();
    },
    rateLimited(retryAfterSec) {
      if (!stopped) set(onRateLimited(ctl, clock.now(), retryAfterSec));
    },
    mayRequest: (enabled) => !stopped && mayRequest(ctl, enabled, clock.now()),
    stop() {
      stopped = true;
      if (timer !== null) clock.cancel(timer);
      timer = null;
      inFlight?.abort();
      inFlight = null;
    },
  };
}
