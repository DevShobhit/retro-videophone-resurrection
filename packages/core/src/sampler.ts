import type { AudioClip, Frame, Millis } from './types';

export interface Sampler {
  offer(f: Frame): Frame | null;
  reset(): void;
}

/**
 * Selects frames spaced at least `1000 / rateFps` ms apart by `receivedAt`.
 * The first offered frame is always selected.
 */
export function createSampler(rateFps: number): Sampler {
  if (!Number.isFinite(rateFps) || rateFps <= 0) {
    throw new RangeError(`rateFps must be a positive finite number, got ${rateFps}`);
  }
  const interval = 1000 / rateFps;
  let lastSampledAt: Millis | null = null;
  return {
    offer(frame) {
      if (lastSampledAt === null || frame.receivedAt - lastSampledAt >= interval) {
        lastSampledAt = frame.receivedAt;
        return frame;
      }
      return null;
    },
    reset() {
      lastSampledAt = null;
    },
  };
}

export interface AudioClipper {
  push(samples: Float32Array, now: Millis): AudioClip[];
}

/**
 * Cuts a sample stream into contiguous clips of exactly
 * `round(clipSeconds * sampleRate)` samples. Leftover samples are kept for the
 * next push. `startSeq` is the clip index; `receivedAt` is the arrival time of
 * the clip's last sample, derived from `now` (the arrival of the newest sample).
 */
export function createAudioClipper(clipSeconds: number, sampleRate: number): AudioClipper {
  if (!Number.isFinite(clipSeconds) || clipSeconds <= 0) {
    throw new RangeError(`clipSeconds must be a positive finite number, got ${clipSeconds}`);
  }
  if (!Number.isFinite(sampleRate) || sampleRate <= 0) {
    throw new RangeError(`sampleRate must be a positive finite number, got ${sampleRate}`);
  }
  const clipLen = Math.max(1, Math.round(clipSeconds * sampleRate));
  let buffer = new Float32Array(0);
  let nextIndex = 0;
  return {
    push(samples, now) {
      if (samples.length > 0) {
        const merged = new Float32Array(buffer.length + samples.length);
        merged.set(buffer);
        merged.set(samples, buffer.length);
        buffer = merged;
      }
      const clips: AudioClip[] = [];
      let offset = 0;
      while (buffer.length - offset >= clipLen) {
        const end = offset + clipLen;
        const trailing = buffer.length - end;
        clips.push({
          startSeq: nextIndex++,
          sampleRate,
          samples: buffer.slice(offset, end),
          receivedAt: now - (trailing / sampleRate) * 1000,
        });
        offset = end;
      }
      if (offset > 0) buffer = buffer.slice(offset);
      return clips;
    },
  };
}
