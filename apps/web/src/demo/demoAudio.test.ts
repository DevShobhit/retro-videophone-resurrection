// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';
import { FRAME_BYTES } from '@rvr/core/lpc10';
import { LpcWorkletCore } from '../audio/lpc-worklet-core';
import { createDemoAudio, type LpcNodeLike } from './demoAudio';
import type { RestoredViewState } from './demoRestoration';

interface FakeNode {
  kind: string;
  connections: FakeNode[];
  disconnected: boolean;
  gain?: { value: number };
  delayTime?: { value: number };
  connect(to: FakeNode): void;
  disconnect(): void;
}
const fakeNode = (kind: string): FakeNode => ({
  kind,
  connections: [],
  disconnected: false,
  connect(to) {
    this.connections.push(to);
  },
  disconnect() {
    this.disconnected = true;
  },
});

function setup(initial: { muted?: boolean; lagSec?: number | null; fallback?: boolean } = {}) {
  const created: FakeNode[] = [];
  const make = (kind: string, extra: Partial<FakeNode> = {}): FakeNode => {
    const n = Object.assign(fakeNode(kind), extra);
    created.push(n);
    return n;
  };
  const destination = fakeNode('destination');
  const ctx = {
    destination,
    resume: vi.fn(async () => undefined),
    close: vi.fn(async () => undefined),
    createMediaStreamSource: vi.fn(() => make('source')),
    createDelay: vi.fn(() => make('delay', { delayTime: { value: 0 } })),
    createGain: vi.fn(() => make('gain', { gain: { value: 1 } })),
  };
  const lpcNodes: Array<{
    node: FakeNode;
    like: LpcNodeLike;
    pushed: unknown[];
    volume: number[];
    closed: boolean;
    handlers: { onFrame(f: Uint8Array): void; onLevel(i: number, o: number): void };
  }> = [];
  const createLpcNode = vi.fn(async (_c: unknown, handlers: (typeof lpcNodes)[number]['handlers']) => {
    const node = fakeNode('lpc');
    const rec = {
      node,
      pushed: [] as unknown[],
      volume: [] as number[],
      closed: false,
      handlers,
      like: undefined as unknown as LpcNodeLike,
    };
    rec.like = {
      node: node as unknown as AudioNode,
      pushFrame: (f) => rec.pushed.push(f),
      setMuted: () => undefined,
      setVolume: (g) => rec.volume.push(g),
      close: () => {
        rec.closed = true;
      },
    };
    lpcNodes.push(rec);
    return rec.like;
  });
  const talk = { speakerMuted: initial.muted ?? true };
  const talkListeners = new Set<() => void>();
  const settings = { volume: 1 };
  const restored = { lagSec: initial.lagSec ?? null, fallback: initial.fallback ?? false };
  const restoredListeners = new Set<(s: RestoredViewState) => void>();
  const createContext = vi.fn(() => ctx as unknown as AudioContext);
  const audio = createDemoAudio({
    talk: {
      getState: () => talk,
      subscribe: (fn) => {
        const f = (): void => fn(talk, talk);
        talkListeners.add(f);
        return () => talkListeners.delete(f);
      },
    },
    settings: { getState: () => settings, subscribe: () => () => undefined },
    restored: {
      state: restored,
      subscribe: (fn) => {
        restoredListeners.add(fn);
        return () => restoredListeners.delete(fn);
      },
    },
    audioStreamOf: (v) => (v.dataset.silent === '1' ? null : ({} as MediaStream)),
    createContext,
    createLpcNode: createLpcNode as never,
  });
  const setMuted = (m: boolean): void => {
    talk.speakerMuted = m;
    talkListeners.forEach((f) => f());
  };
  return { audio, ctx, created, lpcNodes, createContext, createLpcNode, setMuted, restored, destination };
}

const video = (): HTMLVideoElement => document.createElement('video');

describe('demo audio graph', () => {
  it('builds nothing until a clip element is attached', () => {
    const t = setup();
    expect(t.createContext).not.toHaveBeenCalled();
    expect(t.createLpcNode).not.toHaveBeenCalled();
  });

  it('routes the clip through the LPC-10 node to the output, and the original through a delay', async () => {
    const t = setup({ lagSec: 1.5 });
    await t.audio.attach(video());
    const [source, delay, gain] = t.created;
    const lpc = t.lpcNodes[0]!;
    expect(source!.connections).toContain(lpc.node);
    expect(source!.connections).not.toContain(t.destination);
    expect(lpc.node.connections).toContain(t.destination);
    expect(source!.connections).toContain(delay);
    expect(delay!.connections).toContain(gain);
    expect(gain!.connections).toContain(t.destination);
    expect(delay!.delayTime!.value).toBe(1.5);
  });

  it('builds no graph for a clip element without an audio stream', async () => {
    const t = setup();
    const v = video();
    v.dataset.silent = '1';
    await t.audio.attach(v);
    expect(t.createContext).not.toHaveBeenCalled();
  });

  it('feeds the encoded frames back to the decoder', async () => {
    const t = setup();
    await t.audio.attach(video());
    const frame = new Uint8Array(FRAME_BYTES);
    t.lpcNodes[0]!.handlers.onFrame(frame);
    expect(t.lpcNodes[0]!.pushed).toEqual([frame]);
  });

  it('starts muted and keeps the context suspended; unmuting plays', async () => {
    const t = setup({ muted: true });
    await t.audio.attach(video());
    const lpc = t.lpcNodes[0]!;
    expect(lpc.volume.at(-1)).toBe(0);
    expect(t.created[2]!.gain!.value).toBe(0);
    expect(t.ctx.resume).not.toHaveBeenCalled();
    t.setMuted(false);
    expect(lpc.volume.at(-1)).toBe(1);
    expect(t.created[2]!.gain!.value).toBe(1);
    expect(t.ctx.resume).toHaveBeenCalled();
  });

  it('silences the restored side while the restored view falls back', async () => {
    const t = setup({ muted: false, fallback: true });
    await t.audio.attach(video());
    expect(t.created[2]!.gain!.value).toBe(0);
    expect(t.lpcNodes[0]!.volume.at(-1)).toBe(1);
  });

  it('reports the real output level and zero after teardown', async () => {
    const t = setup();
    const levels: number[] = [];
    t.audio.onLevel((l) => levels.push(l));
    await t.audio.attach(video());
    t.lpcNodes[0]!.handlers.onLevel(0.2, 0.4);
    await t.audio.attach(null);
    expect(levels).toEqual([0.4, 0]);
  });

  it('cleans up the old graph on a clip switch and everything on dispose', async () => {
    const t = setup();
    await t.audio.attach(video());
    await t.audio.attach(video());
    expect(t.lpcNodes).toHaveLength(2);
    expect(t.lpcNodes[0]!.closed).toBe(true);
    expect(t.created[0]!.disconnected).toBe(true);
    expect(t.createContext).toHaveBeenCalledTimes(1);
    t.audio.dispose();
    expect(t.lpcNodes[1]!.closed).toBe(true);
    expect(t.ctx.close).toHaveBeenCalled();
    await t.audio.attach(video());
    expect(t.lpcNodes).toHaveLength(2);
  });

  it('drops a graph that finishes building after a newer attach', async () => {
    const t = setup();
    const first = t.audio.attach(video());
    const second = t.audio.attach(video());
    await Promise.all([first, second]);
    expect(t.lpcNodes[0]!.closed).toBe(true);
    expect(t.lpcNodes[1]!.closed).toBe(false);
    expect(t.ctx.createMediaStreamSource).toHaveBeenCalledTimes(1);
  });
});

describe('LPC-10 in the authentic path', () => {
  it('encodes a tone and plays the decoded result as non-zero output', () => {
    const rate = 48_000;
    const core = new LpcWorkletCore(rate);
    let phase = 0;
    let peak = 0;
    for (let q = 0; q < 400; q++) {
      const input = new Float32Array(128);
      for (let i = 0; i < 128; i++) input[i] = 0.5 * Math.sin((phase += (2 * Math.PI * 150) / rate));
      const out = new Float32Array(128);
      for (const m of core.process(input, out)) if (m.type === 'frame') core.handleMessage(m);
      peak = Math.max(peak, ...Array.from(out, Math.abs));
    }
    expect(peak).toBeGreaterThan(0);
  });
});
