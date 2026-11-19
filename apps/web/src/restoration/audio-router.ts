import type { AudioClip, ViewMode } from '@rvr/core/types';

/** Output side of audio playback, injected so tests need no AudioContext. */
export interface AudioSink {
  /** Plays decoded authentic samples immediately. */
  playAuthentic(samples: Float32Array): void;
  /** Plays an in-budget restored clip over the span it covers. */
  playRestored(clip: AudioClip): void;
}

export interface AudioRouter {
  /** Always plays the authentic audio (Req 13.9, 16.5). */
  playAuthentic(samples: Float32Array): void;
  /** Plays an in-budget restored clip only in Restored_Only. Returns whether it played. */
  enqueueRestored(clip: AudioClip): boolean;
  /** Drops a late clip; authentic audio keeps playing (Req 16.7). */
  discardLate(clipSeq: number): void;
  readonly discardedLate: number;
}

export function createAudioRouter(opts: { sink: AudioSink; viewMode: () => ViewMode }): AudioRouter {
  let discarded = 0;
  return {
    playAuthentic: (samples) => opts.sink.playAuthentic(samples),
    enqueueRestored(clip) {
      if (opts.viewMode() !== 'Restored_Only') return false;
      opts.sink.playRestored(clip);
      return true;
    },
    discardLate() {
      discarded += 1;
    },
    get discardedLate() {
      return discarded;
    },
  };
}
