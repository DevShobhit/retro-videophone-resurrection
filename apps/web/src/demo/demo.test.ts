// @vitest-environment jsdom
import 'fake-indexeddb/auto';
import { filterChat, parsePeerId, statusStrips, looksLikeIp, participantRows, windowTitle } from '@rvr/core/desktop';
import { FakeClock } from '@rvr/core/clock';
import { PROBE_INTERVAL_MS } from '@rvr/core/restoration-controller';
import fc from 'fast-check';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { demoFromSearch, demoStore } from '../stores/demoStore';
import { bandwidthWarning } from '@rvr/core/transmission';
import { DEMO_AVAILABLE_KBPS } from './demoAppRuntime';
import { buildDemoData, DEMO_MARKER } from './demoData';
import { createDemoPhoneBook } from './demoPhoneBook';
import { buildLagScript, createDemoRestoredView, DemoClock } from './demoRestoration';
import { createRuntime } from './runtime';
import { DEMO_SEED, mulberry32 } from './seed';
import {
  createTestPattern,
  frameIndexAt,
  patternPixels,
  PATTERN_HEIGHT,
  PATTERN_WIDTH,
} from './testPattern';

const allStrings = (d: ReturnType<typeof buildDemoData>): string[] => [
  ...d.participants.flatMap((p) => [p.id, p.displayName ?? '']),
  ...d.chat.flatMap((m) => [m.sender, m.text]),
  ...d.phoneBook.flatMap((c) => [c.name, c.participantId]),
];

describe('seed and demo data', () => {
  it('mulberry32 is deterministic and in [0,1)', () => {
    fc.assert(
      fc.property(fc.integer(), (seed) => {
        const a = mulberry32(seed);
        const b = mulberry32(seed);
        for (let i = 0; i < 45; i++) {
          const v = a();
          expect(v).toBe(b());
          expect(v >= 0 && v < 1).toBe(true);
        }
      }),
      { numRuns: 100 },
    );
  });

  it('buildDemoData is deterministic for a seed', () => {
    fc.assert(
      fc.property(fc.integer(), (seed) => {
        expect(buildDemoData(seed)).toEqual(buildDemoData(seed));
      }),
      { numRuns: 100 },
    );
    expect(buildDemoData()).toEqual(buildDemoData(DEMO_SEED));
  });

  it('carries the fictional marker and never looks like an IP', () => {
    fc.assert(
      fc.property(fc.integer(), (seed) => {
        const d = buildDemoData(seed);
        for (const p of d.participants) expect(p.displayName).toContain(DEMO_MARKER);
        for (const c of d.phoneBook) expect(c.name).toContain(DEMO_MARKER);
        for (const m of d.chat) expect(m.sender).toContain(DEMO_MARKER);
        for (const s of allStrings(d)) expect(looksLikeIp(s)).toBe(false);
      }),
      { numRuns: 100 },
    );
  });

  it('feeds the normal formatting functions', () => {
    const d = buildDemoData();
    expect(statusStrips(d.stats[0]!.remote).strip1).toMatch(/fps/);
    expect(participantRows(d.participants).groups[0]?.count).toBe(2);
    expect(windowTitle('remote', { displayName: 'Demo Caller 2' })).toBe('Demo Caller 2');
    expect(filterChat(d.chat, 'private').length).toBeGreaterThan(0);
    expect(filterChat(d.chat, 'public').length).toBeGreaterThan(0);
  });
});

describe('test pattern', () => {
  it('frame index and pixels are pure functions of time', () => {
    expect(frameIndexAt(1234)).toBe(frameIndexAt(1234));
    expect(patternPixels(7)).toEqual(patternPixels(7));
    expect(patternPixels(7)).not.toEqual(patternPixels(8));
    expect(patternPixels(0)).toHaveLength(PATTERN_WIDTH * PATTERN_HEIGHT * 4);
  });

  it('draws on the clock with smoothing off and exposes a stream', () => {
    const ctx = {
      imageSmoothingEnabled: true,
      createImageData: (w: number, h: number) => ({ data: new Uint8ClampedArray(w * h * 4) }),
      putImageData: vi.fn(),
    };
    const stream = {} as MediaStream;
    const canvas = {
      width: 0,
      height: 0,
      getContext: () => ctx,
      captureStream: vi.fn(() => stream),
    } as unknown as HTMLCanvasElement;
    const clock = new FakeClock();
    const p = createTestPattern({ clock, canvas });
    p.start();
    expect(ctx.imageSmoothingEnabled).toBe(false);
    expect(p.stream).toBe(stream);
    expect(canvas.width).toBe(160);
    expect(canvas.height).toBe(120);
    clock.advance(1000);
    expect(p.lastIndex).toBe(frameIndexAt(1000));
    expect(ctx.putImageData.mock.calls.length).toBeGreaterThan(5);
    p.stop();
  });
  it('draws one fixed frame with fixedIndex, whatever the clock says', () => {
    const ctx = { imageSmoothingEnabled: true, createImageData: (w: number, h: number) => ({ data: new Uint8ClampedArray(w * h * 4) }),
      putImageData: vi.fn(),
    };
    const canvas = {
      getContext: () => ctx,
      captureStream: () => ({}) as MediaStream,
    } as unknown as HTMLCanvasElement;
    const clock = new FakeClock();
    const p = createTestPattern({ clock, canvas, fixedIndex: 25 });
    p.start();
    clock.advance(5000);
    expect(p.lastIndex).toBe(25);
    p.stop();
  });
});

describe('fake restored view', () => {
  it('lags in budget, falls back after late results, then recovers by probe', async () => {
    const clock = new FakeClock();
    const view = createDemoRestoredView({ clock });
    const states: string[] = [];
    view.subscribe((s) => states.push(s.ctl.state));
    view.start();
    for (let i = 0; i < 45; i++) {
      clock.advance(1000);
      await Promise.resolve();
      await Promise.resolve();
    }
    expect(view.state.lagSec).not.toBeNull();
    expect(view.state.lagSec!).toBeGreaterThanOrEqual(1);
    expect(view.state.lagSec!).toBeLessThanOrEqual(2.6);
    expect(states).toContain('Degraded');
    expect(view.state.fallback).toBe(true);
    expect(view.strip().restored?.fallback).toBe(true);
    expect(statusStrips(view.strip()).strip2).toContain('fallback');

    for (let t = 0; t < PROBE_INTERVAL_MS + 2000; t += 100) {
      clock.advance(100);
      for (let i = 0; i < 4; i++) await Promise.resolve();
    }
    expect(view.state.ctl.state).toBe('Active');
    expect(view.state.fallback).toBe(false);
    view.stop();
  });

  it('script lags are seeded and in range', () => {
    expect(buildLagScript(1)).toEqual(buildLagScript(1));
    const [a, ...rest] = buildLagScript(DEMO_SEED);
    expect(a!).toBeGreaterThanOrEqual(1000);
    expect(rest.slice(-3).every((l) => l > 3000)).toBe(true);
  });

  it('DemoClock moves only through advance', () => {
    const c = new DemoClock();
    expect(c.now()).toBe(0);
    c.advance(250);
    expect(c.now()).toBe(250);
  });
});

describe('demo phone book', () => {
  it('seeds only valid Participant IDs', () => {
    for (const c of buildDemoData().phoneBook) expect(parsePeerId(c.participantId)).toBe(c.participantId);
  });
  it('works in memory and never opens IndexedDB', async () => {
    const open = vi.spyOn(indexedDB, 'open');
    const book = createDemoPhoneBook(buildDemoData().phoneBook);
    expect((await book.load()).length).toBe(3);
    expect((await book.add({ name: 'Demo Caller 9', participantId: 'demo-9' })).ok).toBe(true);
    expect((await book.add({ name: 'Demo Caller 9', participantId: 'demo-9' })).ok).toBe(false);
    expect((await book.edit('demo-9', { name: 'Demo Caller 9b', participantId: 'demo-9' })).ok).toBe(true);
    expect((await book.remove('demo-9')).length).toBe(3);
    await book.recordMissedCall('demo-2');
    expect(open).not.toHaveBeenCalled();
    open.mockRestore();
  });
});

describe('Demo Mode makes no network requests', () => {
  const spies: Array<() => void> = [];
  const counts = { fetch: 0, xhr: 0, ws: 0, beacon: 0, es: 0, rtc: 0 };
  const demoGets: string[] = [];
  beforeEach(() => {
    demoGets.length = 0;
    Object.keys(counts).forEach((k) => ((counts as Record<string, number>)[k] = 0));
    const stub = (name: string, key: keyof typeof counts, fn: unknown): void => {
      const g = globalThis as unknown as Record<string, unknown>;
      const had = name in g;
      const old = g[name];
      g[name] = fn;
      spies.push(() => (had ? (g[name] = old) : delete g[name]));
      void key;
    };
    // Property 60: only same-origin GETs under /demo/ (the prepared clips) are allowed.
    stub('fetch', 'fetch', (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(input), location.href);
      if (url.origin === location.origin && url.pathname.startsWith('/demo/') && (init?.method ?? 'GET') === 'GET') {
        demoGets.push(url.pathname);
        return Promise.resolve(new Response('', { status: 404 }));
      }
      counts.fetch++;
      throw new Error('network');
    });
    stub('XMLHttpRequest', 'xhr', function () { counts.xhr++; });
    stub('WebSocket', 'ws', function () { counts.ws++; });
    stub('EventSource', 'es', function () { counts.es++; });
    stub('RTCPeerConnection', 'rtc', function () { counts.rtc++; });
    const old = Object.getOwnPropertyDescriptor(navigator, 'sendBeacon');
    Object.defineProperty(navigator, 'sendBeacon', { configurable: true, value: () => { counts.beacon++; return false; } });
    spies.push(() => (old ? Object.defineProperty(navigator, 'sendBeacon', old) : delete (navigator as unknown as Record<string, unknown>).sendBeacon));
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
    (HTMLCanvasElement.prototype as unknown as { captureStream: unknown }).captureStream = () => ({
      getTracks: () => [],
    });
  });
  afterEach(() => {
    spies.splice(0).forEach((u) => u());
    vi.restoreAllMocks();
    delete (HTMLCanvasElement.prototype as unknown as { captureStream?: unknown }).captureStream;
  });

  it('runs the whole demo with zero requests and zero IndexedDB opens', async () => {
    const open = vi.spyOn(indexedDB, 'open');
    demoStore.getState().setEnabled(true);
    const rt = await createRuntime(demoStore.getState().enabled);
    expect(rt.demo).toBe(true);
    expect(rt.restorationClient).toBeNull();
    rt.signaling.connect();
    rt.signaling.send({} as never);
    await rt.media.getLocalStream();
    await rt.phoneBook.load();
    await rt.phoneBook.add({ name: 'Demo Caller 7', participantId: 'demo-7' });
    rt.demoParts!.clock.advance(60_000);
    await Promise.resolve();
    rt.dispose();
    demoStore.getState().setEnabled(false);
    expect(counts).toEqual({ fetch: 0, xhr: 0, ws: 0, beacon: 0, es: 0, rtc: 0 });
    expect(open).not.toHaveBeenCalled();
  });

  it('does not load the real clients in demo mode', async () => {
    const real = await import('../session/signaling-client');
    const spy = vi.spyOn(real, 'createSignalingClient');
    await createRuntime(true);
    expect(spy).not.toHaveBeenCalled();
  });
});

describe('demoStore', () => {
  it('reads ?demo=1 and toggles without persisting', () => {
    expect(demoFromSearch('?demo=1')).toBe(true);
    expect(demoFromSearch('?demo=0')).toBe(false);
    expect(demoFromSearch('')).toBe(false);
    const seen: boolean[] = [];
    const un = demoStore.subscribe((s) => seen.push(s.enabled));
    demoStore.getState().setEnabled(false);
    demoStore.getState().toggle();
    demoStore.getState().toggle();
    un();
    expect(seen).toEqual([false, true, false]);
    expect(localStorage.length).toBe(0);
  });
});

describe('demo bandwidth', () => {
  it('is above every demo send rate and any configurable cap, so no low-bandwidth warning shows', () => {
    const d = buildDemoData();
    for (const st of d.stats) expect(bandwidthWarning(DEMO_AVAILABLE_KBPS, st.local.kbps ?? 0)).toBe(false);
    expect(bandwidthWarning(DEMO_AVAILABLE_KBPS, 2100)).toBe(false);
  });
});
