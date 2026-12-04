/** Task 6.4: Local_Source selection without a Session (Requirements 1.9, 1.12, 1.14, 1.17). */
import { FakeClock } from '@rvr/core/clock';
import { describe, expect, it, vi } from 'vitest';
import { createAppRuntime } from './compose';
import { LocalSourceFailure, type LocalSource } from './local-source';
import type { AppMediaDevices, MediaPlatform } from './types';

function setup(create: () => Promise<LocalSource>, file: File | null) {
  const mediaDevices: AppMediaDevices = {
    getUserMedia: () => Promise.reject(new Error('no media in test')),
    enumerateDevices: () => Promise.resolve([]),
  };
  const close = vi.fn();
  const runtime = createAppRuntime({
    env: {},
    selfId: 'bob',
    clock: new FakeClock(1_000),
    createSocket: () => {
      throw new Error('no socket in test');
    },
    createPeerConnection: () => {
      throw new Error('no peer connection in test');
    },
    mediaDevices,
    fetchFn: () => Promise.reject(new Error('no network')),
    platform: {} as unknown as MediaPlatform,
    ui: { showMessage: vi.fn(), notify: vi.fn() },
    newSessionId: () => 's-1',
    chooseFile: () => Promise.resolve(file),
    createFileSource: () => create().then((s) => ({ ...s, close })),
  });
  return { runtime, close };
}

const okSource = (): Promise<LocalSource> =>
  Promise.resolve({ kind: 'file', label: 'a.webm', stream: {} as MediaStream, error: null, close: () => undefined });

describe('compose: Local_Source without a Session', () => {
  it('remembers a playable file for the next Session and releases the checked source', async () => {
    const { runtime, close } = setup(okSource, new File([], 'a.webm'));
    await runtime.useVideoFile();
    expect(runtime.localSourceLabel()).toBe('a.webm');
    expect(runtime.store.getState().localSourceKind).toBe('file');
    expect(close).toHaveBeenCalledTimes(1);
    await runtime.useCamera();
    expect(runtime.localSourceLabel()).toBeNull();
    expect(runtime.store.getState().localSourceKind).toBe('camera');
  });

  it('keeps the previous source and shows the Source_Message for an unplayable file', async () => {
    const { runtime } = setup(() => Promise.reject(new LocalSourceFailure('unplayable')), new File([], 'bad.bin'));
    await runtime.useVideoFile();
    expect(runtime.localSourceLabel()).toBeNull();
    expect(runtime.store.getState().sourceMessage).toBe('This file cannot be played.');
  });

  it('does nothing when the file chooser is cancelled', async () => {
    const { runtime } = setup(okSource, null);
    await runtime.useVideoFile();
    expect(runtime.store.getState().localSourceKind).toBe('camera');
  });
});
