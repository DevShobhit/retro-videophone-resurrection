/** Task 21.8: restored video window, view-mode bridge, and the Demo Mode restored view. */
import './jsdom-polyfills';
import type { ViewMode } from '@rvr/core/types';
import { cleanup, render, screen } from '@testing-library/react';
import fc from 'fast-check';
import { createStore } from 'zustand/vanilla';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createDemoAppRuntime } from '../demo/demoAppRuntime';
import { createRuntime } from '../demo/runtime';
import { installRemoteWindowBridge } from '../stores/remoteWindowBridge';
import { useSettingsStore } from '../stores/settingsStore';
import { installViewModeBridge } from '../stores/viewModeBridge';
import { useLayoutStore } from '../windows/layoutStore';
import { RestoredVideoPanel, restoredState } from './RestoredVideoPanel';

beforeEach(() => {
  HTMLCanvasElement.prototype.getContext = (() => null) as never;
  localStorage.clear();
  useSettingsStore.getState().reset();
  useLayoutStore.getState().reset();
});
afterEach(cleanup);

const frame = { seq: 1, width: 2, height: 2, pixels: new Uint8ClampedArray(16), receivedAt: 0 };

describe('RestoredVideoPanel', () => {
  it('shows the lag in strip 2 and RESTORED in strip 1', () => {
    render(<RestoredVideoPanel frame={frame} lagSec={2.44} fpsCap={45} />);
    expect(screen.getByTestId('video-strip-2').textContent).toBe('Lag 2.4s');
    expect(screen.getByTestId('video-strip-1').textContent).toContain('*RESTORED*');
    expect(screen.getByRole('img', { name: 'Restored video' })).toBeTruthy();
  });
  it('shows fallback, rate-limited and unavailable indicators', () => {
    const { rerender } = render(<RestoredVideoPanel frame={frame} fallback lagSec={0} />);
    expect(screen.getByTestId('video-strip-2').textContent).toBe('fallback');
    expect(screen.getByTestId('video-strip-1').textContent).toContain('*FALLBACK*');
    rerender(<RestoredVideoPanel frame={frame} rateLimited />);
    expect(screen.getByTestId('video-strip-1').textContent).toContain('*RATE LIMITED*');
    expect(screen.getByText(/Restoration rate limited/)).toBeTruthy();
    rerender(<RestoredVideoPanel unavailable />);
    expect(screen.getByTestId('video-strip-1').textContent).toContain('*UNAVAILABLE*');
    expect(screen.getByText(/Restoration unavailable/)).toBeTruthy();
  });
  it('shows WAITING and 0 values before any frame', () => {
    render(<RestoredVideoPanel />);
    expect(screen.getByTestId('video-strip-1').textContent).toBe('0 fps  *WAITING*  (0 cap)');
    expect(screen.getByTestId('video-strip-2').textContent).toBe('Lag 0.0s');
  });
  it('restoredState gives rate limited priority over unavailable over fallback', () => {
    expect(restoredState({ hasFrame: true, fallback: true, rateLimited: true, unavailable: true })).toBe('RATE LIMITED');
    expect(restoredState({ hasFrame: true, fallback: true, rateLimited: false, unavailable: true })).toBe('UNAVAILABLE');
  });
});

describe('viewModeBridge (Requirements 18.1 to 18.3, 29.23)', () => {
  beforeEach(() => useLayoutStore.getState().closeRemoteWindow());
  it('maps every view mode to the window set, in any order of changes', () => {
    const stop = installViewModeBridge();
    useLayoutStore.getState().openRemoteWindow();
    const modes = fc.constantFrom<ViewMode>('Authentic_Only', 'Side_By_Side', 'Restored_Only');
    fc.assert(
      fc.property(fc.array(modes, { minLength: 1, maxLength: 8 }), (seq) => {
        for (const m of seq) useSettingsStore.setState({ viewMode: m });
        const { open, layout } = useLayoutStore.getState();
        const mode = seq[seq.length - 1];
        expect(open.includes('remote')).toBe(true);
        expect(open.includes('restored')).toBe(mode !== 'Authentic_Only');
        expect(layout.remote.collapsed).toBe(mode === 'Restored_Only');
      }),
      { numRuns: 100 },
    );
    stop();
  });
  it('does not apply a saved non-default mode at start and keeps remote closed without a call', () => {
    useSettingsStore.setState({ viewMode: 'Side_By_Side' });
    const stop = installViewModeBridge();
    expect(useLayoutStore.getState().open).not.toContain('restored');
    expect(useLayoutStore.getState().open).not.toContain('remote');
    stop();
    useSettingsStore.setState({ viewMode: 'Authentic_Only' });
    expect(useLayoutStore.getState().open).not.toContain('remote');
  });
  it('stops applying changes after unsubscribe', () => {
    const stop = installViewModeBridge();
    stop();
    useSettingsStore.setState({ viewMode: 'Side_By_Side' });
    expect(useLayoutStore.getState().open).not.toContain('restored');
  });
});
describe('installRemoteWindowBridge (Requirements 2.2, 2.3, 2.6, 2.8)', () => {
  beforeEach(() => useLayoutStore.getState().closeRemoteWindow());
  const fake = (callState: string) => createStore<{ callState: string }>(() => ({ callState }));
  const install = (s: ReturnType<typeof fake>) =>
    installRemoteWindowBridge(s as unknown as Parameters<typeof installRemoteWindowBridge>[0]);
  it('opens remote and applies the saved view mode when the call becomes Active, closes both on end', () => {
    const s = fake('None');
    const stop = install(s);
    useSettingsStore.setState({ viewMode: 'Side_By_Side' });
    expect(useLayoutStore.getState().open).not.toContain('remote');
    s.setState({ callState: 'Active' });
    expect(useLayoutStore.getState().open).toEqual(expect.arrayContaining(['remote', 'restored']));
    s.setState({ callState: 'Closed' });
    const { open } = useLayoutStore.getState();
    expect(open).not.toContain('remote');
    expect(open).not.toContain('restored');
    expect(useSettingsStore.getState().viewMode).toBe('Authentic_Only');
    stop();
  });
  it('opens the window at install when the store is already Active (Demo Mode)', () => {
    const stop = install(fake('Active'));
    expect(useLayoutStore.getState().open).toContain('remote');
    stop();
  });
  it('closes a stale window at install when the store is not Active', () => {
    useLayoutStore.getState().openRemoteWindow();
    const stop = install(fake('None'));
    expect(useLayoutStore.getState().open).not.toContain('remote');
    stop();
  });
});
describe('Demo Mode restored view in the app store', () => {
  it('feeds the restored pane, lag and fallback flag through the store fields', async () => {
    (HTMLCanvasElement.prototype as unknown as { captureStream: unknown }).captureStream = () => ({
      getTracks: () => [],
    });
    const rt = await createRuntime(true);
    const demo = createDemoAppRuntime(rt);
    const parts = rt.demoParts!;
    for (let i = 0; i < 45; i++) {
      parts.clock.advance(1000);
      await Promise.resolve();
      await Promise.resolve();
    }
    const s = demo.store.getState();
    expect(s.panes.some((p) => p.lagSec !== undefined)).toBe(true);
    expect(s.fallback).toBe(true);
    rt.dispose();
    delete (HTMLCanvasElement.prototype as unknown as { captureStream?: unknown }).captureStream;
  });
});
