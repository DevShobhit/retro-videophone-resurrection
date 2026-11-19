import { encode, type LpcFrame } from './lpc10';

/** `out[i] = clamp(in[i] * gain, -1, 1)`. A NaN result is mapped to 0. */
export function applyGain(samples: Float32Array, gain: number): Float32Array {
  const out = new Float32Array(samples.length);
  for (let i = 0; i < samples.length; i++) {
    const v = (samples[i] as number) * gain;
    out[i] = Number.isNaN(v) ? 0 : Math.max(-1, Math.min(1, v));
  }
  return out;
}

/**
 * Encodes microphone input unless muted. While muted the input never reaches
 * `encode`, so no frames are produced for transmission.
 */
export function encodeMicrophone(
  samples: Float32Array,
  inRate: number,
  muted: boolean,
): LpcFrame[] {
  return muted ? [] : encode(samples, inRate);
}

/** Mute and output volume state for the Audio_Window. */
export class AudioControls {
  private muted = false;
  private gain = 1;

  get isMuted(): boolean {
    return this.muted;
  }

  get volume(): number {
    return this.gain;
  }

  setMuted(muted: boolean): void {
    this.muted = muted;
  }

  /** Sets the playback gain. Negative or non-finite values are rejected. */
  setVolume(gain: number): void {
    if (!Number.isFinite(gain) || gain < 0) {
      throw new RangeError(`volume must be a finite number >= 0, got ${gain}`);
    }
    this.gain = gain;
  }

  encodeMicrophone(samples: Float32Array, inRate: number): LpcFrame[] {
    return encodeMicrophone(samples, inRate, this.muted);
  }

  playback(samples: Float32Array): Float32Array {
    return applyGain(samples, this.gain);
  }
}
