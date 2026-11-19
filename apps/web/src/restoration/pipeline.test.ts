import { FakeClock } from '@rvr/core/clock';
import type { AudioClip, ClientResult, Frame, ViewMode } from '@rvr/core/types';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { createAudioRouter, type AudioSink } from './audio-router';
import { createRestorationPipeline, type PipelineDeps } from './pipeline';
import type { RestorationClient } from './restoration-client';

const BUDGET = 3000;
const mkFrame = (seq: number, receivedAt: number): Frame => ({
  seq,
  width: 1,
  height: 1,
  pixels: new Uint8ClampedArray([seq % 256, 0, 0, 255]),
  receivedAt,
});

interface Pending<T> {
  arg: Frame | AudioClip | null;
  signal: AbortSignal;
  resolve(r: ClientResult<T>): void;
}

/** Fake client: every call stays pending until resolved, and resolves NETWORK on abort. */
function fakeClient(clock: FakeClock) {
  const frames: Pending<Frame>[] = [];
  const audio: Pending<AudioClip>[] = [];
  const probes: Pending<void>[] = [];
  function make<T>(list: Pending<T>[], arg: Frame | AudioClip | null, signal: AbortSignal) {
    return new Promise<ClientResult<T>>((resolve) => {
      list.push({ arg, signal, resolve });
      signal.addEventListener('abort', () => resolve({ kind: 'error', code: 'NETWORK' }));
    });
  }
  const client: Pick<RestorationClient, 'restoreFrame' | 'restoreAudio' | 'probe'> = {
    restoreFrame: (f, s) => make(frames, f, s),
    restoreAudio: (c, s) => make(audio, c, s),
    probe: (s) => make(probes, null, s),
  };
  const ok = <T,>(value: T): ClientResult<T> => ({ kind: 'ok', value, returnedAt: clock.now() });
  return { client, frames, audio, probes, ok };
}

const flush = async () => {
  for (let i = 0; i < 10; i++) await Promise.resolve();
};

function setup(over: Partial<PipelineDeps> = {}, mode: ViewMode = 'Restored_Only') {
  const clock = new FakeClock(0);
  const fc_ = fakeClient(clock);
  const rendered: Frame[] = [];
  const played: Float32Array[] = [];
  const restoredPlayed: AudioClip[] = [];
  const sink: AudioSink = {
    playAuthentic: (s) => played.push(s),
    playRestored: (c) => restoredPlayed.push(c),
  };
  const audioRouter = createAudioRouter({ sink, viewMode: () => mode });
  const pipeline = createRestorationPipeline({
    clock,
    client: fc_.client,
    config: {
      latencyBudgetMs: BUDGET,
      samplingRateFps: 1,
      audioClipSeconds: 2,
      audioSampleRate: 8000,
      ringMaxBytes: 1 << 20,
    },
    audioRouter,
    renderAuthentic: (f) => rendered.push(f),
    viewMode: () => mode,
    enabled: true,
    ...over,
  });
  return { clock, ...fc_, rendered, played, restoredPlayed, audioRouter, pipeline };
}

/** Feeds one frame per second and returns the frame. */
function feed(t: ReturnType<typeof setup>, seq: number): Frame {
  const f = mkFrame(seq, t.clock.now());
  t.pipeline.onAuthenticFrame(f);
  return f;
}

describe('RestorationPipeline', () => {
  it('renders every authentic frame at once even when the client hangs', async () => {
    const t = setup();
    for (let i = 0; i < 5; i++) {
      feed(t, i);
      expect(t.rendered).toHaveLength(i + 1); // synchronous, no await on restoration
      t.clock.advance(1000);
    }
    expect(t.frames.length).toBeGreaterThan(0);
    await flush();
    expect(t.rendered.map((f) => f.seq)).toEqual([0, 1, 2, 3, 4]);
  });

  it('falls back after 3 late frames, shows authentic with lag 0, and stops requesting', async () => {
    const t = setup();
    for (let i = 0; i < 3; i++) {
      feed(t, i);
      t.clock.advance(BUDGET); // abort fires at the budget -> Late
      await flush();
    }
    expect(t.pipeline.status()).toMatchObject({ state: 'Unavailable', unavailable: true, consecutiveLate: 3 });
    const live = feed(t, 3);
    const view = t.pipeline.restoredView();
    expect(view).toMatchObject({ isFallback: true, lagSec: 0, label: 'fallback' });
    expect(view?.pane).toBe(live);
    expect(t.frames).toHaveLength(3); // no fourth request
    expect(t.rendered).toHaveLength(4);
  });

  it('probes every 30 s while Unavailable and resumes after an in-budget probe', async () => {
    const t = setup();
    for (let i = 0; i < 3; i++) {
      feed(t, i);
      t.clock.advance(BUDGET);
      await flush();
    }
    t.clock.advance(30000);
    expect(t.probes).toHaveLength(1);
    t.probes[0]?.resolve({ kind: 'error', code: 'RESTORATION_UNAVAILABLE' });
    await flush();
    t.clock.advance(30000);
    expect(t.probes).toHaveLength(2);
    t.probes[1]?.resolve(t.ok(undefined));
    await flush();
    expect(t.pipeline.status().state).toBe('Active');
    const before = t.frames.length;
    feed(t, 10);
    expect(t.frames.length).toBe(before + 1);
  });

  it('presents an in-budget restored frame labeled delayed with lag from the source frame', async () => {
    const t = setup();
    const f = feed(t, 0);
    t.clock.advance(1500);
    t.frames[0]?.resolve(t.ok({ ...f, pixels: new Uint8ClampedArray([9, 9, 9, 255]) }));
    await flush();
    const view = t.pipeline.restoredView();
    expect(view).toMatchObject({ isFallback: false, label: 'delayed', lagSec: 1.5 });
    expect(view?.pane.pixels[0]).toBe(9);
    expect(t.pipeline.panes()?.[0]?.label).toBe('delayed');
  });

  it('a rate-limited response shows the overlay without changing state or late counter', async () => {
    const t = setup();
    feed(t, 0);
    t.clock.advance(BUDGET);
    await flush(); // one late
    feed(t, 3);
    t.frames[1]?.resolve({ kind: 'rateLimited', retryAfterSec: 5 });
    await flush();
    expect(t.pipeline.status()).toMatchObject({ state: 'Degraded', consecutiveLate: 1, rateLimited: true });
    expect(t.pipeline.restoredView()?.isFallback).toBe(true);
    t.clock.advance(1000);
    feed(t, 4);
    expect(t.frames).toHaveLength(2); // gated until retry-after passes
    t.clock.advance(4000);
    expect(t.pipeline.status().rateLimited).toBe(false);
    feed(t, 5);
    expect(t.frames).toHaveLength(3);
  });

  it('presents by seq: an older result arriving after a newer one is dropped', async () => {
    const t = setup();
    const a = feed(t, 0);
    t.clock.advance(1000);
    const b = feed(t, 1);
    t.clock.advance(100);
    t.frames[1]?.resolve(t.ok({ ...b, pixels: new Uint8ClampedArray([2, 2, 2, 255]) }));
    await flush();
    t.frames[0]?.resolve(t.ok({ ...a, pixels: new Uint8ClampedArray([1, 1, 1, 255]) }));
    await flush();
    expect(t.pipeline.restoredView()?.pane.pixels[0]).toBe(2);
  });

  it('always plays authentic audio and discards a late clip', async () => {
    const t = setup();
    const chunk = new Float32Array(16000); // one 2 s clip at 8 kHz
    t.pipeline.onDecodedAudio(chunk);
    expect(t.played).toEqual([chunk]);
    expect(t.audio).toHaveLength(1);
    t.clock.advance(BUDGET);
    await flush();
    expect(t.restoredPlayed).toHaveLength(0);
    expect(t.audioRouter.discardedLate).toBe(1);
    t.pipeline.onDecodedAudio(chunk);
    expect(t.played).toHaveLength(2);
  });

  it('plays an in-budget restored clip only in Restored_Only', async () => {
    for (const [mode, expected] of [['Restored_Only', 1], ['Side_By_Side', 0]] as const) {
      const t = setup({}, mode);
      t.pipeline.onDecodedAudio(new Float32Array(16000));
      t.audio[0]?.resolve(t.ok(t.audio[0].arg as AudioClip));
      await flush();
      expect(t.restoredPlayed).toHaveLength(expected);
      expect(t.played).toHaveLength(1);
    }
  });

  it('skips audio after a rate limit until a frame request completes', async () => {
    const t = setup();
    feed(t, 0);
    t.frames[0]?.resolve({ kind: 'rateLimited', retryAfterSec: 1 });
    await flush();
    t.clock.advance(1000);
    t.pipeline.onDecodedAudio(new Float32Array(16000));
    expect(t.audio).toHaveLength(0);
    feed(t, 2);
    t.frames[1]?.resolve(t.ok(mkFrame(2, 0)));
    await flush();
    t.pipeline.onDecodedAudio(new Float32Array(16000));
    expect(t.audio).toHaveLength(1);
  });

  it('sends nothing when disabled, aborts in-flight requests, and stops probes', async () => {
    const t = setup({ enabled: false });
    feed(t, 0);
    t.pipeline.onDecodedAudio(new Float32Array(16000));
    expect(t.frames.length + t.audio.length).toBe(0);
    expect(t.rendered).toHaveLength(1);
    expect(t.played).toHaveLength(1);

    const u = setup();
    feed(u, 0);
    u.pipeline.onDecodedAudio(new Float32Array(16000));
    u.pipeline.setEnabled(false);
    expect(u.frames[0]?.signal.aborted).toBe(true);
    expect(u.audio[0]?.signal.aborted).toBe(true);
    u.clock.advance(1000);
    feed(u, 1);
    u.clock.advance(60000);
    expect(u.frames).toHaveLength(1);
    expect(u.probes).toHaveLength(0);
    expect(u.rendered).toHaveLength(2);
    expect(u.pipeline.panes()?.[0]?.label).toBe('Authentic (live)');
    u.pipeline.setEnabled(true);
    feed(u, 2);
    expect(u.frames).toHaveLength(2);
  });

  it('stop() aborts requests, cancels probes, and ignores later input', async () => {
    const t = setup();
    feed(t, 0);
    t.pipeline.stop();
    expect(t.frames[0]?.signal.aborted).toBe(true);
    t.clock.advance(1000);
    feed(t, 1);
    expect(t.rendered).toHaveLength(1);
    await flush();
    expect(t.clock.pending).toBe(0);
  });

  it('property: authentic frames render in arrival order whatever the client does', () => {
    fc.assert(
      fc.property(fc.array(fc.integer({ min: 1, max: 4000 }), { minLength: 1, maxLength: 20 }), (gaps) => {
        const t = setup();
        const seqs: number[] = [];
        gaps.forEach((g, i) => {
          t.clock.advance(g);
          t.pipeline.onAuthenticFrame(mkFrame(i, t.clock.now()));
          seqs.push(i);
          expect(t.rendered.map((f) => f.seq)).toEqual(seqs);
        });
      }),
      { numRuns: 100 },
    );
  });
});
