import { FRAME_BYTES, FRAME_SAMPLES, decode, isCorrupt } from '@rvr/core/lpc10';
import { describe, expect, it } from 'vitest';
import {
  LPC_PROCESSOR_NAME,
  LpcWorkletCore,
  type FromWorkletMessage,
} from './lpc-worklet-core';

const QUANTUM = 128;
const tone = (n: number, rate: number, amp = 0.5): Float32Array =>
  Float32Array.from({ length: n }, (_, i) => amp * Math.sin((2 * Math.PI * 200 * i) / rate));

/** Feeds `input` through the core one render quantum at a time. */
function run(core: LpcWorkletCore, input: Float32Array): { msgs: FromWorkletMessage[]; out: Float32Array } {
  const msgs: FromWorkletMessage[] = [];
  const out = new Float32Array(input.length);
  for (let i = 0; i + QUANTUM <= input.length; i += QUANTUM) {
    const o = new Float32Array(QUANTUM);
    msgs.push(...core.process(input.subarray(i, i + QUANTUM), o));
    out.set(o, i);
  }
  return { msgs, out };
}

describe('LpcWorkletCore', () => {
  it('encodes 48 kHz input into valid 54-bit frames at one per 22.5 ms', () => {
    const rate = 48000;
    const seconds = 1;
    const { msgs } = run(new LpcWorkletCore(rate), tone(rate * seconds, rate));
    const frames = msgs.filter((m) => m.type === 'frame');
    expect(Math.abs(frames.length - seconds / 0.0225)).toBeLessThanOrEqual(1);
    for (const m of frames) {
      expect(m.frame.length).toBe(FRAME_BYTES);
      expect(isCorrupt(m.frame)).toBe(false);
    }
  });

  it('produces no frames while muted and resumes after unmute', () => {
    const rate = 48000;
    const core = new LpcWorkletCore(rate);
    core.handleMessage({ type: 'mute', muted: true });
    expect(run(core, tone(rate / 2, rate)).msgs.filter((m) => m.type === 'frame')).toHaveLength(0);
    core.handleMessage({ type: 'mute', muted: false });
    expect(run(core, tone(rate / 2, rate)).msgs.some((m) => m.type === 'frame')).toBe(true);
  });

  it('reports levels at least 10 times per second, with the input RMS', () => {
    const rate = 48000;
    const { msgs } = run(new LpcWorkletCore(rate), tone(rate, rate, 0.5));
    const levels = msgs.filter((m) => m.type === 'level');
    expect(levels.length).toBeGreaterThanOrEqual(10);
    expect(levels[1]?.input).toBeCloseTo(0.5 / Math.SQRT2, 1);
  });

  it('plays decoded frames at the context rate with volume applied', () => {
    const rate = 48000;
    const frames = run(new LpcWorkletCore(8000), tone(8000, 8000)).msgs.flatMap((m) =>
      m.type === 'frame' ? [m.frame] : [],
    );
    const play = (volume: number): number => {
      const core = new LpcWorkletCore(rate);
      core.handleMessage({ type: 'volume', gain: volume });
      for (const f of frames.slice(0, 20)) core.handleMessage({ type: 'frame', frame: f });
      const { out } = run(core, new Float32Array(QUANTUM * 40));
      return out.reduce((s, v) => s + v * v, 0);
    };
    const full = play(1);
    expect(full).toBeGreaterThan(0);
    expect(play(0)).toBe(0);
    expect(play(0.5)).toBeLessThan(full);
  });

  it('conceals a lost frame without producing NaN and reports output level', () => {
    const rate = 8000;
    const frames = run(new LpcWorkletCore(rate), tone(rate, rate)).msgs.flatMap((m) =>
      m.type === 'frame' ? [m.frame] : [],
    );
    const core = new LpcWorkletCore(rate);
    for (const f of frames.slice(0, 5)) core.handleMessage({ type: 'frame', frame: f });
    core.handleMessage({ type: 'frame', frame: 'LOST' });
    core.handleMessage({ type: 'frame', frame: new Uint8Array(3) });
    const { msgs, out } = run(core, new Float32Array(FRAME_SAMPLES * 7 + 20));
    expect(out.every(Number.isFinite)).toBe(true);
    expect(msgs.some((m) => m.type === 'level' && m.output > 0)).toBe(true);
    expect(decode(frames.slice(0, 5)).length).toBe(5 * FRAME_SAMPLES);
  });

  it('ignores invalid volume values and rejects a bad sample rate', () => {
    const core = new LpcWorkletCore(8000);
    expect(() => core.handleMessage({ type: 'volume', gain: -1 })).not.toThrow();
    expect(() => core.handleMessage({ type: 'volume', gain: Number.NaN })).not.toThrow();
    expect(() => new LpcWorkletCore(0)).toThrow(RangeError);
    expect(LPC_PROCESSOR_NAME).toBe('lpc-worklet-processor');
  });
});
