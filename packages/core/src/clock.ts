import type { Millis } from './types';

export interface Clock {
  now(): Millis;
  schedule(delay: Millis, cb: () => void): number;
  cancel(handle: number): void;
}

interface Timer {
  handle: number;
  due: Millis;
  cb: () => void;
}

/** Deterministic clock for tests. Time moves only through `advance`. */
export class FakeClock implements Clock {
  private time: Millis;
  private nextHandle = 1;
  private timers: Timer[] = [];

  constructor(start: Millis = 0) {
    this.time = start;
  }

  now(): Millis {
    return this.time;
  }

  schedule(delay: Millis, cb: () => void): number {
    const handle = this.nextHandle++;
    this.timers.push({ handle, due: this.time + Math.max(0, delay), cb });
    return handle;
  }

  cancel(handle: number): void {
    this.timers = this.timers.filter((t) => t.handle !== handle);
  }

  /**
   * Moves time forward by `ms` and fires every due callback in order of due
   * time, then scheduling order. Inside a callback `now()` is its due time.
   * Callbacks scheduled while advancing fire too if they fall in the window.
   */
  advance(ms: Millis): void {
    const target = this.time + ms;
    for (;;) {
      let next: Timer | undefined;
      for (const t of this.timers) {
        if (t.due <= target && (next === undefined || t.due < next.due)) next = t;
      }
      if (next === undefined) break;
      this.timers = this.timers.filter((t) => t !== next);
      this.time = Math.max(this.time, next.due);
      next.cb();
    }
    this.time = target;
  }

  /** Number of callbacks still waiting. */
  get pending(): number {
    return this.timers.length;
  }
}
