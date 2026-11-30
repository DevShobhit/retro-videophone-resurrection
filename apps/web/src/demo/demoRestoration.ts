import { FakeClock, type Clock } from '@rvr/core/clock';
import {
  classify,
  createRestorationScheduler,
  initialCtl,
  LATE_LIMIT,
  type Ctl,
  type RestorationScheduler,
} from '@rvr/core/restoration-controller';
import type { StripStats } from '@rvr/core/desktop';
import type { AudioClip, ClientResult, Frame } from '@rvr/core/types';
import type { PublicRestorationConfig, RestorationClient } from '../restoration/restoration-client';
import { DEMO_SEED, mulberry32, randInt } from './seed';
import { fakeRestoreFilter, patternPixels, frameIndexAt, PATTERN_HEIGHT, PATTERN_WIDTH } from './testPattern';

/** Default latency budget (3 s), matching the real default. */
export const DEMO_BUDGET_MS = 3000;
/** Interval between sampled frames in the demo. */
export const DEMO_SAMPLE_MS = 1000;
/** Retry interval while a clip is playing but has no degraded frame yet. */
const SOURCE_WAIT_MS = 100;

/**
 * Demo time source. Time moves only through `advance`, which `run` calls from a timer tick, so
 * everything driven by it (test pattern, scripted restoration) is a pure function of its time.
 */
export class DemoClock extends FakeClock {
  private timer: ReturnType<typeof setInterval> | null = null;
  run(tickMs = 100): void {
    if (this.timer === null) this.timer = setInterval(() => this.advance(tickMs), tickMs);
  }
  dispose(): void {
    if (this.timer !== null) clearInterval(this.timer);
    this.timer = null;
  }
}

/**
 * Seeded script of response lags in ms: a run of in-budget results (1.0 to 2.6 s), then
 * LATE_LIMIT late ones. After the late run the controller reaches Unavailable and the 30 s probe
 * (which the client answers in budget) returns it to Active; the script then repeats.
 */
export function buildLagScript(seed: number, budgetMs: number = DEMO_BUDGET_MS): number[] {
  const rand = mulberry32(seed);
  const inBudget = Array.from({ length: 6 }, () => randInt(rand, 1000, 2600));
  const late = Array.from({ length: LATE_LIMIT }, () => budgetMs + randInt(rand, 300, 900));
  return [...inBudget, ...late];
}

export interface DemoRestorationClient extends RestorationClient {
  /** Lags handed out so far, in order. */
  readonly issued: readonly number[];
}

export function createDemoRestorationClient(
  clock: Clock,
  seed: number = DEMO_SEED,
  budgetMs: number = DEMO_BUDGET_MS,
  filter: (frame: Frame) => Frame = (f) => ({ ...f, pixels: fakeRestoreFilter(f.pixels) }),
): DemoRestorationClient {
  const script = buildLagScript(seed, budgetMs);
  const issued: number[] = [];
  let n = 0;
  const after = <T>(lag: number, signal: AbortSignal, value: () => T): Promise<ClientResult<T>> =>
    new Promise((resolve) => {
      if (signal.aborted) return resolve({ kind: 'error', code: 'NETWORK' });
      const h = clock.schedule(lag, () => resolve({ kind: 'ok', value: value(), returnedAt: clock.now() }));
      signal.addEventListener('abort', () => {
        clock.cancel(h);
        resolve({ kind: 'error', code: 'NETWORK' });
      });
    });
  return {
    issued,
    restoreFrame(frame: Frame, signal: AbortSignal) {
      const lag = script[n++ % script.length] as number;
      issued.push(lag);
      return after(lag, signal, () => filter(frame));
    },
    restoreAudio(clip: AudioClip, signal: AbortSignal) {
      return after(1500, signal, () => clip);
    },
    probe(signal: AbortSignal) {
      return after(200, signal, () => undefined);
    },
    async fetchConfig(): Promise<PublicRestorationConfig> {
      throw new Error('Demo Mode makes no network requests');
    },
  };
}

export interface RestoredViewState {
  ctl: Ctl;
  /** Lag of the last in-budget result in seconds, null before the first result. */
  lagSec: number | null;
  fallback: boolean;
  /** The last restored frame (fake filter applied), or null. */
  frame: Frame | null;
}

export interface DemoRestoredView {
  readonly state: RestoredViewState;
  /** Strip stats for the restored window, formatted by `statusStrips`. */
  strip(): StripStats;
  subscribe(fn: (s: RestoredViewState) => void): () => void;
  start(): void;
  stop(): void;
}

/**
 * Runs the real restoration scheduler (`classify`, `step`, probe schedule) on the demo client and
 * clock, sampling one frame per second: the degraded clip frame when `sampleFrame` gives one, else the test pattern.
 */
export function createDemoRestoredView(opts: {
  clock: Clock;
  client?: RestorationClient;
  seed?: number;
  budgetMs?: number;
  /** Frame to restore, e.g. the degraded clip frame. Null or absent means the test-pattern frame. */
  sampleFrame?: () => Frame | null;
  /**
   * True while a clip source is playing. Sampling then waits for its first degraded frame instead
   * of restoring a test-pattern frame, which would linger in the window.
   */
  sourceActive?: () => boolean;
  /** Test-pattern frame index to restore instead of the one at the current time (`?pattern=static`). */
  fixedPatternIndex?: number;
}): DemoRestoredView {
  const { clock } = opts;
  const budgetMs = opts.budgetMs ?? DEMO_BUDGET_MS;
  const client = opts.client ?? createDemoRestorationClient(clock, opts.seed, budgetMs);
  const listeners = new Set<(s: RestoredViewState) => void>();
  let state: RestoredViewState = { ctl: initialCtl(), lagSec: null, fallback: false, frame: null };
  let sched: RestorationScheduler | null = null;
  let timer: number | null = null;
  let seq = 0;
  let running = false;

  const publish = (patch: Partial<RestoredViewState>): void => {
    state = { ...state, ...patch };
    listeners.forEach((l) => l(state));
  };
  const sample = (): void => {
    if (!running || sched === null) return;
    // One request in flight at a time, so late results arrive consecutively (Req 16.2).
    if (!sched.mayRequest(true)) {
      timer = clock.schedule(DEMO_SAMPLE_MS, sample);
      return;
    }
    const startedAt = clock.now();
    const clipSample = opts.sampleFrame?.() ?? null;
    if (clipSample === null && opts.sourceActive?.() === true) {
      timer = clock.schedule(SOURCE_WAIT_MS, sample);
      return;
    }
    const idx = opts.fixedPatternIndex ?? frameIndexAt(startedAt);
    const frame: Frame = clipSample ?? {
      seq: seq++,
      width: PATTERN_WIDTH,
      height: PATTERN_HEIGHT,
      pixels: patternPixels(idx),
      receivedAt: startedAt,
    };
    const abort = new AbortController();
    void client.restoreFrame(frame, abort.signal).then((result) => {
      if (!running || sched === null) return;
      timer = clock.schedule(DEMO_SAMPLE_MS, sample);
      const elapsed = clock.now() - startedAt;
      const outcome = classify(result, elapsed, budgetMs);
      sched.report(outcome);
      const ok = result.kind === 'ok' && outcome === 'InBudget';
      publish({
        ctl: sched.ctl,
        fallback: sched.ctl.state === 'Unavailable',
        lagSec: ok ? Math.round(elapsed / 100) / 10 : state.lagSec,
        frame: ok && result.kind === 'ok' ? result.value : state.frame,
      });
    });
  };
  return {
    get state() {
      return state;
    },
    strip(): StripStats {
      return {
        state: state.fallback ? 'FALLBACK' : 'RESTORED',
        direction: 'receiving',
        restored: { lagSec: state.lagSec, fallback: state.fallback },
      };
    },
    subscribe(fn) {
      listeners.add(fn);
      return () => void listeners.delete(fn);
    },
    start() {
      if (running) return;
      running = true;
      sched = createRestorationScheduler({
        clock,
        budgetMs,
        probe: (s) => client.probe(s),
        onChange: (ctl) => publish({ ctl, fallback: ctl.state === 'Unavailable' }),
      });
      sample();
    },
    stop() {
      running = false;
      if (timer !== null) clock.cancel(timer);
      timer = null;
      sched?.stop();
      sched = null;
    },
  };
}
