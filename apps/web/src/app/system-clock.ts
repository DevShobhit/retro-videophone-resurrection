import type { Clock } from '@rvr/core/clock';

/** Wall-clock `Clock` backed by `setTimeout`. */
export const systemClock: Clock = {
  now: () => Date.now(),
  schedule: (delay, cb) => window.setTimeout(cb, delay),
  cancel: (handle) => window.clearTimeout(handle),
};
