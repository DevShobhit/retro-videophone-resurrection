import type { Clock } from './clock';
import type { RestoredView } from './view';
import type { Frame, Millis } from './types';

export const DELAYED_LABEL = 'delayed';
export const FALLBACK_LABEL = 'fallback';

/** Restoration_Lag in seconds, rounded to one decimal place. Never negative. */
export function computeLagSec(now: Millis, sourceReceivedAt: Millis): number {
  return Math.round(Math.max(0, now - sourceReceivedAt) / 100) / 10;
}

/** One decimal place with a unit, e.g. `2.4s`. */
export function formatLag(lagSec: number): string {
  return `${lagSec.toFixed(1)}s`;
}

export interface AuthenticRingOptions {
  latencyBudgetMs: Millis;
  samplingRateFps: number;
  /** Upper bound on retained pixel bytes. */
  maxBytes: number;
}

/** Minimum retention: `2 * latencyBudgetMs + 1000 / samplingRateFps`. */
export function retentionMs(latencyBudgetMs: Millis, samplingRateFps: number): Millis {
  return 2 * latencyBudgetMs + 1000 / samplingRateFps;
}

/**
 * Authentic frames kept so the matched-frame option can fetch the frame with
 * the same `seq` as the displayed restored frame. Frames older than the
 * retention window (measured from the newest frame) are dropped, and the
 * oldest frames go first when the byte bound is exceeded. The newest frame is
 * always kept.
 */
export class AuthenticRing {
  readonly retentionMs: Millis;
  private readonly maxBytes: number;
  private readonly frames = new Map<number, Frame>();
  private totalBytes = 0;

  constructor(opts: AuthenticRingOptions) {
    if (!Number.isFinite(opts.latencyBudgetMs) || opts.latencyBudgetMs < 0) {
      throw new RangeError(`latencyBudgetMs must be finite and >= 0, got ${opts.latencyBudgetMs}`);
    }
    if (!Number.isFinite(opts.samplingRateFps) || opts.samplingRateFps <= 0) {
      throw new RangeError(`samplingRateFps must be positive and finite, got ${opts.samplingRateFps}`);
    }
    if (!Number.isFinite(opts.maxBytes) || opts.maxBytes < 0) {
      throw new RangeError(`maxBytes must be finite and >= 0, got ${opts.maxBytes}`);
    }
    this.retentionMs = retentionMs(opts.latencyBudgetMs, opts.samplingRateFps);
    this.maxBytes = opts.maxBytes;
  }

  put(frame: Frame): void {
    const old = this.frames.get(frame.seq);
    if (old !== undefined) {
      this.totalBytes -= old.pixels.byteLength;
      this.frames.delete(frame.seq);
    }
    this.frames.set(frame.seq, frame);
    this.totalBytes += frame.pixels.byteLength;
    this.evict(frame.receivedAt);
  }

  get(seq: number): Frame | undefined {
    return this.frames.get(seq);
  }

  receivedAt(seq: number): Millis | undefined {
    return this.frames.get(seq)?.receivedAt;
  }

  get size(): number {
    return this.frames.size;
  }

  get bytes(): number {
    return this.totalBytes;
  }

  private evict(newestAt: Millis): void {
    for (const [seq, f] of this.frames) {
      if (this.frames.size <= 1) break;
      const tooOld = newestAt - f.receivedAt > this.retentionMs;
      if (!tooOld && this.totalBytes <= this.maxBytes) break;
      this.frames.delete(seq);
      this.totalBytes -= f.pixels.byteLength;
    }
  }
}

export interface PresenterView extends RestoredView {
  isFallback: boolean;
}

export interface RestoredPresenter {
  /** Shows `restored` unless `seq` is not greater than the last shown one. */
  present(seq: number, restored: Frame, returnedAt: Millis): boolean;
  /** Null only when there is nothing to show (no restored and no authentic frame). */
  current(now: Millis): PresenterView | null;
}

export interface RestoredPresenterOptions {
  clock: Clock;
  ring: Pick<AuthenticRing, 'receivedAt'>;
  /** True when the controller is Unavailable, rate limited, or the budget lapsed. */
  fallbackActive(now: Millis): boolean;
  latestAuthentic(): Frame | null;
}

interface Shown {
  frame: Frame;
  sourceReceivedAt: Millis;
  displayedAt: Millis;
}

export function createRestoredPresenter(opts: RestoredPresenterOptions): RestoredPresenter {
  let lastSeq = Number.NEGATIVE_INFINITY;
  let shown: Shown | null = null;
  return {
    present(seq, restored, returnedAt) {
      if (!(seq > lastSeq)) return false;
      lastSeq = seq;
      shown = {
        frame: restored,
        sourceReceivedAt: opts.ring.receivedAt(seq) ?? restored.receivedAt,
        // 17.5: never earlier than the time the proxy returned the frame.
        displayedAt: Math.max(opts.clock.now(), returnedAt),
      };
      return true;
    },
    current(now) {
      const authentic = opts.latestAuthentic();
      if (shown === null || now < shown.displayedAt || opts.fallbackActive(now)) {
        if (authentic === null) return null;
        return { pane: authentic, isFallback: true, lagSec: 0, label: FALLBACK_LABEL };
      }
      return {
        pane: shown.frame,
        isFallback: false,
        lagSec: computeLagSec(now, shown.sourceReceivedAt),
        label: DELAYED_LABEL,
      };
    },
  };
}
