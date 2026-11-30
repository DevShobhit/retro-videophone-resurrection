import type { LpcFrame } from '@rvr/core/lpc10';
import { LpcNode, type LpcNodeHandlers } from '../audio/lpc-node';
import type { SettingsState } from '../stores/settingsStore';
import type { TalkState } from '../stores/talkStore';
import type { RestoredViewState } from './demoRestoration';

/** Longest restored-side delay (seconds) the delay node can hold. */
export const MAX_RESTORED_DELAY_S = 10;

/** The part of `LpcNode` the demo graph uses. */
export interface LpcNodeLike {
  readonly node: AudioNode;
  pushFrame(frame: LpcFrame | 'LOST'): void;
  setMuted(muted: boolean): void;
  setVolume(gain: number): void;
  close(): void;
}

type Store<T> = { getState(): T; subscribe(fn: (s: T, prev: T) => void): () => void };

export interface DemoAudioOptions {
  talk: Store<Pick<TalkState, 'speakerMuted'>>;
  settings: Store<Pick<SettingsState, 'volume'>>;
  /** Scripted restored-view state, for the lag and fallback of the restored side. */
  restored: {
    readonly state: Pick<RestoredViewState, 'lagSec' | 'fallback'>;
    subscribe(fn: (s: RestoredViewState) => void): () => void;
  };
  /**
   * Audio of a clip element. The default is `captureStream()` of the element: a muted element still
   * yields sound there, while a `MediaElementAudioSourceNode` on a muted element is silent, and an
   * unmuted element would be stopped by the autoplay policy.
   */
  audioStreamOf?: (video: HTMLVideoElement) => MediaStream | null;
  createContext?: () => AudioContext;
  createLpcNode?: (ctx: AudioContext, handlers: LpcNodeHandlers) => Promise<LpcNodeLike>;
}

function captureAudio(video: HTMLVideoElement): MediaStream | null {
  const el = video as HTMLVideoElement & { captureStream?: () => MediaStream; mozCaptureStream?: () => MediaStream };
  const stream = (el.captureStream ?? el.mozCaptureStream)?.call(el) ?? null;
  return stream !== null && stream.getAudioTracks().length > 0 ? stream : null;
}

export interface DemoAudio {
  /** Builds the graph for the remote clip's element, replacing the previous one. Null only tears down. */
  attach(video: HTMLVideoElement | null): Promise<void>;
  /** Calls back with the real output RMS level (0 to 1) of the authentic voice. */
  onLevel(cb: (output: number) => void): () => void;
  dispose(): void;
}

interface Graph {
  source: MediaStreamAudioSourceNode;
  lpc: LpcNodeLike;
  delay: DelayNode;
  restoredGain: GainNode;
}

/**
 * Audio of the remote demo clip. The clip's audio goes through the LPC-10 AudioWorklet (encoder, then
 * decoder fed with the encoded frames) as the authentic voice. The original audio goes through a
 * delay of the restored lag to the restored side, and is silent while the restored view falls back.
 * Speaker mute starts on, so the context stays suspended until the user unmutes. Nothing is built
 * until `attach` gets a clip element, so `?clips=off` and a missing `clips.json` build no graph.
 */
export function createDemoAudio(opts: DemoAudioOptions): DemoAudio {
  const makeContext = opts.createContext ?? ((): AudioContext => new AudioContext());
  const audioOf = opts.audioStreamOf ?? captureAudio;
  const makeNode = opts.createLpcNode ?? ((ctx, h) => LpcNode.create(ctx, h));
  const listeners = new Set<(output: number) => void>();
  let ctx: AudioContext | null = null;
  let graph: Graph | null = null;
  let generation = 0;
  let disposed = false;

  const gain = (): number => (opts.talk.getState().speakerMuted ? 0 : opts.settings.getState().volume);
  const apply = (): void => {
    if (graph === null) return;
    graph.lpc.setVolume(gain());
    const restored = opts.restored.state;
    graph.restoredGain.gain.value = restored.fallback ? 0 : gain();
    graph.delay.delayTime.value = Math.max(0, Math.min(MAX_RESTORED_DELAY_S, restored.lagSec ?? 0));
    if (!opts.talk.getState().speakerMuted) void ctx?.resume().catch(() => undefined);
  };
  const unsubscribers = [
    opts.talk.subscribe(apply),
    opts.settings.subscribe(apply),
    opts.restored.subscribe(apply),
  ];

  const teardown = (): void => {
    const g = graph;
    graph = null;
    if (g === null) return;
    g.source.disconnect();
    g.delay.disconnect();
    g.restoredGain.disconnect();
    g.lpc.close();
    listeners.forEach((cb) => cb(0));
  };

  return {
    async attach(video) {
      const gen = ++generation;
      teardown();
      if (video === null || disposed) return;
      const stream = audioOf(video);
      if (stream === null) return;
      ctx ??= makeContext();
      const context = ctx;
      const lpc = await makeNode(context, {
        // Encoded frames go straight to the decoder: the decoded voice is the authentic one.
        onFrame: (frame) => graph?.lpc.pushFrame(frame),
        onLevel: (_input, output) => listeners.forEach((cb) => cb(output)),
      });
      if (disposed || gen !== generation) {
        lpc.close();
        return;
      }
      const source = context.createMediaStreamSource(stream);
      const delay = context.createDelay(MAX_RESTORED_DELAY_S);
      const restoredGain = context.createGain();
      source.connect(lpc.node);
      lpc.node.connect(context.destination);
      source.connect(delay);
      delay.connect(restoredGain);
      restoredGain.connect(context.destination);
      lpc.setMuted(false);
      graph = { source, lpc, delay, restoredGain };
      apply();
    },
    onLevel(cb) {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
    dispose() {
      disposed = true;
      generation++;
      unsubscribers.forEach((u) => u());
      teardown();
      listeners.clear();
      const closing = ctx;
      ctx = null;
      void closing?.close().catch(() => undefined);
    },
  };
}
