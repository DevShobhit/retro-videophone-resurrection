import { AudioControls } from '@rvr/core/audio-controls';
import {
  FRAME_SAMPLES,
  SAMPLE_RATE,
  decode,
  type LpcFrame,
  type LpcInput,
} from '@rvr/core/lpc10';

/** Messages from the main thread to the worklet. */
export type ToWorkletMessage =
  | { type: 'frame'; frame: LpcFrame | 'LOST' }
  | { type: 'mute'; muted: boolean }
  | { type: 'volume'; gain: number };

/** Messages from the worklet to the main thread. */
export type FromWorkletMessage =
  | { type: 'frame'; frame: LpcFrame }
  | { type: 'level'; input: number; output: number };

/** Level reports are sent at least this often (10 Hz minimum; 20 Hz used). */
export const LPC_PROCESSOR_NAME = 'lpc-worklet-processor';

export const LEVEL_INTERVAL_S = 0.05;
/** Decoder frames of history re-decoded per output frame to warm the synthesis filter. */
const DECODE_HISTORY = 4;
/** Cap on queued playback samples at 8 kHz (about 1 s) so latency stays bounded. */
const MAX_PLAYBACK_SAMPLES = SAMPLE_RATE;

export function rms(samples: Float32Array): number {
  if (samples.length === 0) return 0;
  let e = 0;
  for (let i = 0; i < samples.length; i++) e += (samples[i] as number) ** 2;
  return Math.sqrt(e / samples.length);
}

/**
 * Pure LPC-10 worklet logic. The AudioWorklet shell forwards each render
 * quantum to `process` and relays the messages it returns.
 */
export class LpcWorkletCore {
  private readonly controls = new AudioControls();
  private readonly inFrameLen: number;
  private inBuf: number[] = [];
  private history: LpcInput[] = [];
  private playback: number[] = [];
  /** Fractional read position into `playback` (8 kHz samples). */
  private readPos = 0;
  private lastSample = 0;
  private sinceLevel = 0;
  private inEnergy = 0;
  private inCount = 0;
  private outEnergy = 0;
  private outCount = 0;

  constructor(private readonly sampleRate: number) {
    if (!Number.isFinite(sampleRate) || sampleRate <= 0) {
      throw new RangeError('sampleRate must be positive');
    }
    this.inFrameLen = Math.max(1, Math.round((FRAME_SAMPLES * sampleRate) / SAMPLE_RATE));
  }

  /** Applies a main-thread message. Invalid volume values are ignored. */
  handleMessage(msg: ToWorkletMessage): void {
    if (msg.type === 'mute') {
      this.controls.setMuted(msg.muted === true);
      if (msg.muted === true) this.inBuf = [];
    } else if (msg.type === 'volume') {
      if (Number.isFinite(msg.gain) && msg.gain >= 0) this.controls.setVolume(msg.gain);
    } else if (msg.type === 'frame') {
      this.history.push(msg.frame);
      if (this.history.length > DECODE_HISTORY + 1) this.history.shift();
      const window = this.history.slice();
      const pcm = decode(window);
      const last = pcm.subarray((window.length - 1) * FRAME_SAMPLES);
      for (let i = 0; i < last.length; i++) this.playback.push(last[i] as number);
      if (this.playback.length > MAX_PLAYBACK_SAMPLES) {
        const drop = this.playback.length - MAX_PLAYBACK_SAMPLES;
        this.playback.splice(0, drop);
        this.readPos = Math.max(0, this.readPos - drop);
      }
    }
  }

  /**
   * Handles one render quantum. Fills `output` with gain-adjusted playback and
   * returns the messages to post (encoded frames, and level reports).
   */
  process(input: Float32Array, output: Float32Array): FromWorkletMessage[] {
    const out: FromWorkletMessage[] = [];
    this.inEnergy += input.reduce((s, v) => s + v * v, 0);
    this.inCount += input.length;
    if (!this.controls.isMuted) {
      for (let i = 0; i < input.length; i++) this.inBuf.push(input[i] as number);
      while (this.inBuf.length >= this.inFrameLen) {
        const chunk = Float32Array.from(this.inBuf.splice(0, this.inFrameLen));
        for (const frame of this.controls.encodeMicrophone(chunk, this.sampleRate)) {
          out.push({ type: 'frame', frame });
        }
      }
    }

    this.render(output);
    const played = this.controls.playback(output);
    output.set(played);
    for (let i = 0; i < played.length; i++) this.outEnergy += (played[i] as number) ** 2;
    this.outCount += played.length;

    this.sinceLevel += Math.max(input.length, output.length) / this.sampleRate;
    if (this.sinceLevel >= LEVEL_INTERVAL_S) {
      out.push({
        type: 'level',
        input: this.inCount > 0 ? Math.sqrt(this.inEnergy / this.inCount) : 0,
        output: this.outCount > 0 ? Math.sqrt(this.outEnergy / this.outCount) : 0,
      });
      this.sinceLevel = 0;
      this.inEnergy = this.inCount = this.outEnergy = this.outCount = 0;
    }
    return out;
  }

  /** Linear-interpolating 8 kHz to context-rate playback; holds the last sample on underrun. */
  private render(output: Float32Array): void {
    const step = SAMPLE_RATE / this.sampleRate;
    for (let i = 0; i < output.length; i++) {
      const a = Math.floor(this.readPos);
      if (a + 1 >= this.playback.length) {
        output[i] = this.lastSample;
        continue;
      }
      const f = this.readPos - a;
      const v = (this.playback[a] as number) * (1 - f) + (this.playback[a + 1] as number) * f;
      output[i] = v;
      this.lastSample = v;
      this.readPos += step;
    }
    const consumed = Math.floor(this.readPos);
    if (consumed > 0) {
      this.playback.splice(0, consumed);
      this.readPos -= consumed;
    }
  }
}
