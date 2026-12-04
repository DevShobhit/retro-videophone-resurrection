/**
 * Task 21.16: the whole App in Demo Mode makes no network call and no IndexedDB open
 * (Requirements 30.7, 30.9, 29.50).
 * **Validates: Requirements 30.7**
 */
import 'fake-indexeddb/auto';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '../App';
import type { AppRuntime } from '../app/compose';
import * as restorationModule from '../restoration/restoration-client';
import * as signalingModule from '../session/signaling-client';
import { demoStore } from '../stores/demoStore';
import { dialogStore } from '../stores/dialogStore';

const counts = { fetch: 0, xhr: 0, ws: 0, beacon: 0, es: 0, rtc: 0 };
/** Requests the Property 60 filter allows: same-origin GETs under /demo/ (prepared clips). */
const demoGets: string[] = [];
const restore: Array<() => void> = [];

function stubGlobal(name: string, value: unknown): void {
  const g = globalThis as unknown as Record<string, unknown>;
  const had = name in g;
  const old = g[name];
  g[name] = value;
  restore.push(() => {
    if (had) g[name] = old;
    else delete g[name];
  });
}

beforeEach(() => {
  for (const k of Object.keys(counts)) (counts as Record<string, number>)[k] = 0;
  demoGets.length = 0;
  stubGlobal('fetch', (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input), 'http://localhost/');
    if (url.origin === 'http://localhost' && url.pathname.startsWith('/demo/') && (init?.method ?? 'GET') === 'GET') {
      demoGets.push(url.pathname);
      return Promise.resolve(new Response('', { status: 404 }));
    }
    counts.fetch++;
    throw new Error('network');
  });
  stubGlobal('XMLHttpRequest', function () {
    counts.xhr++;
  });
  stubGlobal('WebSocket', function () {
    counts.ws++;
  });
  stubGlobal('EventSource', function () {
    counts.es++;
  });
  stubGlobal('RTCPeerConnection', function () {
    counts.rtc++;
  });
  stubGlobal(
    'ResizeObserver',
    class {
      observe(): void {}
      unobserve(): void {}
      disconnect(): void {}
    },
  );
  const beacon = Object.getOwnPropertyDescriptor(navigator, 'sendBeacon');
  Object.defineProperty(navigator, 'sendBeacon', {
    configurable: true,
    value: () => {
      counts.beacon++;
      return false;
    },
  });
  restore.push(() => {
    if (beacon) Object.defineProperty(navigator, 'sendBeacon', beacon);
    else delete (navigator as unknown as Record<string, unknown>).sendBeacon;
  });
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
  (HTMLCanvasElement.prototype as unknown as { captureStream: unknown }).captureStream = () => ({
    getTracks: () => [],
    getVideoTracks: () => [],
    getAudioTracks: () => [],
  });
  demoStore.setState({ enabled: true });
});

afterEach(() => {
  cleanup();
  restore.splice(0).forEach((undo) => undo());
  vi.restoreAllMocks();
  delete (HTMLCanvasElement.prototype as unknown as { captureStream?: unknown }).captureStream;
  demoStore.setState({ enabled: false });
});

describe('Demo Mode in the App makes no network or storage calls', () => {
  it('starts, connects and shows demo data with zero requests, no clients and no IndexedDB open', async () => {
    const open = vi.spyOn(indexedDB, 'open');
    const signalingSpy = vi.spyOn(signalingModule, 'createSignalingClient');
    const restorationSpy = vi.spyOn(restorationModule, 'createRestorationClient');
    const createReal = vi.fn((): AppRuntime => {
      throw new Error('the real runtime must not be built in Demo Mode');
    });

    render(<App createRuntime={createReal} />);
    await waitFor(() => expect(screen.getByTestId('demo-label').textContent).toBe('Demo'));

    act(() => dialogStore.getState().openConnect());
    const field = screen.getByRole('textbox', { name: /participant id/i });
    fireEvent.change(field, { target: { value: 'carol' } });
    fireEvent.keyDown(field, { key: 'Enter' });
    await act(async () => {
      await Promise.resolve();
    });

    expect(createReal).not.toHaveBeenCalled();
    expect(signalingSpy).not.toHaveBeenCalled();
    expect(restorationSpy).not.toHaveBeenCalled();
    expect(counts).toEqual({ fetch: 0, xhr: 0, ws: 0, beacon: 0, es: 0, rtc: 0 });
    expect(open).not.toHaveBeenCalled();
    // Only the clips index is requested, and a missing index leaves the test pattern.
    expect(demoGets).toEqual(['/demo/clips.json']);
  });
});
