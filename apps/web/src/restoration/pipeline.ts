import type { Clock } from '@rvr/core/clock';
import {
  classify,
  createRestorationScheduler,
  type RestorationScheduler,
} from '@rvr/core/restoration-controller';
import {
  AuthenticRing,
  createRestoredPresenter,
  type PresenterView,
  type RestoredPresenter,
} from '@rvr/core/presenter';
import { createAudioClipper, createSampler, type AudioClipper, type Sampler } from '@rvr/core/sampler';
import type { AudioClip, ClientResult, Frame, Millis, RestorationState, ViewMode } from '@rvr/core/types';
import { allowedViewModes, compose, type PaneSpec } from '@rvr/core/view';
import type { AudioRouter } from './audio-router';
import type { RestorationClient } from './restoration-client';

export interface PipelineConfig {
  latencyBudgetMs: Millis;
  samplingRateFps: number;
  audioClipSeconds: number;
  /** 8000 for decoded LPC-10 audio. */
  audioSampleRate: number;
  /** Byte bound for the AuthenticRing. */
  ringMaxBytes: number;
}

export interface PipelineDeps {
  clock: Clock;
  client: Pick<RestorationClient, 'restoreFrame' | 'restoreAudio' | 'probe'>;
  config: PipelineConfig;
  audioRouter: AudioRouter;
  /** Draws the authentic frame in the authentic pane. Called first, synchronously. */
  renderAuthentic(frame: Frame): void;
  viewMode(): ViewMode;
  /** Side-by-side matched-frame option (18.4). */
  matchedFrame?(): boolean;
  /** Initial restoration setting. Later changes go through `setEnabled`. */
  enabled: boolean;
  /** Called when state, indicators, or the restored pane may have changed. */
  onUpdate?(): void;
}

export interface PipelineStatus {
  state: RestorationState;
  /** Show the rate-limited indicator (15.3). Controller state is unchanged. */
  rateLimited: boolean;
  /** Show the restoration-unavailable indicator (16.3). */
  unavailable: boolean;
  consecutiveLate: number;
  enabled: boolean;
}

export interface RestorationPipeline {
  /** Renders first, then samples and requests off the render path. Never awaits restoration. */
  onAuthenticFrame(frame: Frame): void;
  /** Plays authentic audio first, then submits any completed clips. */
  onDecodedAudio(samples: Float32Array): void;
  /** On false: aborts in-flight requests, stops probes, sends nothing. On true: starts fresh. */
  setEnabled(on: boolean): void;
  status(): PipelineStatus;
  /** Restored pane content (Restored_Only/Side_By_Side), or null before any authentic frame. */
  restoredView(): PresenterView | null;
  /** Panes for the effective View_Mode, or null before any authentic frame. */
  panes(): PaneSpec[] | null;
  /** Permanent shutdown: aborts requests, cancels timers, drops later input. */
  stop(): void;
}

export function createRestorationPipeline(deps: PipelineDeps): RestorationPipeline {
  const { clock, client, config, audioRouter } = deps;
  const budget = config.latencyBudgetMs;
  const ring = new AuthenticRing({
    latencyBudgetMs: budget,
    samplingRateFps: config.samplingRateFps,
    maxBytes: config.ringMaxBytes,
  });
  const sampler: Sampler = createSampler(config.samplingRateFps);
  const clipper: AudioClipper = createAudioClipper(config.audioClipSeconds, config.audioSampleRate);

  let enabled = deps.enabled;
  let stopped = false;
  let scheduler: RestorationScheduler | null = null;
  let latest: Frame | null = null;
  /** Newest requested sampled frame and whether its restored frame arrived in budget. */
  let newest: { seq: number; at: Millis; satisfied: boolean } | null = null;
  /** After a rate limit, audio stays paused until a frame request completes without one (13.x). */
  let audioPaused = false;
  const inFlight = new Set<AbortController>();
  const update = (): void => deps.onUpdate?.();

  const budgetLapsed = (now: Millis): boolean =>
    newest !== null && !newest.satisfied && now - newest.at > budget;

  const presenter: RestoredPresenter = createRestoredPresenter({
    clock,
    ring,
    latestAuthentic: () => latest,
    fallbackActive(now) {
      const ctl = scheduler?.ctl;
      return (
        !enabled ||
        ctl === undefined ||
        ctl.state === 'Unavailable' ||
        (ctl.rateLimitedUntil !== null && now < ctl.rateLimitedUntil) ||
        budgetLapsed(now)
      );
    },
  });

  function startScheduler(): void {
    scheduler = createRestorationScheduler({
      clock,
      budgetMs: budget,
      probe: (signal) => client.probe(signal),
      onChange: update,
    });
  }

  function haltRequests(): void {
    scheduler?.stop();
    scheduler = null;
    for (const a of inFlight) a.abort();
    inFlight.clear();
  }

  /** Runs one request under the Latency_Budget abort timer. */
  async function timed<T>(
    run: (signal: AbortSignal) => Promise<ClientResult<T>>,
  ): Promise<{ result: ClientResult<T>; elapsed: Millis; abort: AbortController }> {
    const abort = new AbortController();
    inFlight.add(abort);
    const start = clock.now();
    const timer = clock.schedule(budget, () => abort.abort());
    let result: ClientResult<T>;
    try {
      result = await run(abort.signal);
    } catch {
      result = { kind: 'error', code: 'NETWORK' };
    }
    clock.cancel(timer);
    inFlight.delete(abort);
    return { result, elapsed: clock.now() - start, abort };
  }

  async function restoreFrame(sampled: Frame, sched: RestorationScheduler): Promise<void> {
    const entry = { seq: sampled.seq, at: clock.now(), satisfied: false };
    newest = entry;
    const { result, elapsed } = await timed((s) => client.restoreFrame(sampled, s));
    if (stopped || scheduler !== sched) return; // disabled or stopped meanwhile
    if (result.kind === 'rateLimited') {
      sched.rateLimited(result.retryAfterSec);
      audioPaused = true;
      update();
      return;
    }
    audioPaused = false;
    const outcome = classify(result, elapsed, budget);
    sched.report(outcome);
    if (outcome === 'InBudget' && result.kind === 'ok') {
      if (presenter.present(sampled.seq, result.value, result.returnedAt) && newest === entry) {
        entry.satisfied = true;
      }
    } // else: a late result is dropped and the pane keeps the authentic fallback (16.1)
    update();
  }

  async function restoreAudio(clip: AudioClip, sched: RestorationScheduler): Promise<void> {
    const { result, elapsed } = await timed((s) => client.restoreAudio(clip, s));
    if (stopped || scheduler !== sched) return;
    if (result.kind === 'rateLimited') {
      sched.rateLimited(result.retryAfterSec);
      audioPaused = true;
      update();
      return;
    }
    if (classify(result, elapsed, budget) === 'InBudget' && result.kind === 'ok') {
      audioRouter.enqueueRestored(result.value);
    } else {
      audioRouter.discardLate(clip.startSeq); // 16.7
    }
  }

  if (enabled) startScheduler();

  return {
    onAuthenticFrame(frame) {
      if (stopped) return;
      deps.renderAuthentic(frame); // first, unconditionally
      latest = frame;
      ring.put(frame);
      if (!enabled) return;
      const sampled = sampler.offer(frame);
      const sched = scheduler;
      if (sampled === null || sched === null || !sched.mayRequest(enabled)) return;
      void restoreFrame(sampled, sched).catch(() => undefined);
    },

    onDecodedAudio(samples) {
      if (stopped) return;
      audioRouter.playAuthentic(samples); // always, immediately
      if (!enabled) return;
      const clips = clipper.push(samples, clock.now());
      const sched = scheduler;
      if (sched === null) return;
      for (const clip of clips) {
        if (audioPaused || !sched.mayRequest(enabled)) continue; // audio is skipped first
        void restoreAudio(clip, sched).catch(() => undefined);
      }
    },

    setEnabled(on) {
      if (stopped || on === enabled) return;
      enabled = on;
      if (on) {
        sampler.reset();
        newest = null;
        audioPaused = false;
        startScheduler();
      } else {
        haltRequests();
      }
      update();
    },

    status() {
      const now = clock.now();
      const ctl = scheduler?.ctl;
      return {
        state: ctl?.state ?? 'Active',
        rateLimited: ctl?.rateLimitedUntil != null && now < ctl.rateLimitedUntil,
        unavailable: enabled && ctl?.state === 'Unavailable',
        consecutiveLate: ctl?.consecutiveLate ?? 0,
        enabled,
      };
    },

    restoredView: () => presenter.current(clock.now()),

    panes() {
      const view = presenter.current(clock.now());
      if (view === null || latest === null) return null;
      const requested = deps.viewMode();
      const mode = allowedViewModes(enabled).includes(requested) ? requested : 'Authentic_Only';
      return compose(mode, latest, view, ring.get(view.pane.seq) ?? null, deps.matchedFrame?.() ?? false);
    },

    stop() {
      stopped = true;
      haltRequests();
    },
  };
}
