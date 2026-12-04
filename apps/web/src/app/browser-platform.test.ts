import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ViteEnv } from '@rvr/core/ice';
import type { Clock } from '@rvr/core/clock';

vi.mock('../audio/lpc-node', () => ({
  LpcNode: {
    create: () =>
      Promise.resolve({
        node: { connect: vi.fn() },
        pushFrame: vi.fn(),
        setMuted: vi.fn(),
        setVolume: vi.fn(),
        close: vi.fn(),
      }),
  },
}));

import { createBrowserPlatform } from './browser-platform';

interface FakeNode {
  name: string;
  connect: ReturnType<typeof vi.fn>;
  disconnect: ReturnType<typeof vi.fn>;
  gain?: { value: number };
}

describe('browser platform audio refresh', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('swaps the source node and keeps the mic gain and analyser wired', async () => {
    const sources: FakeNode[] = [];
    const gains: FakeNode[] = [];
    const mk = (name: string): FakeNode => ({
      name,
      connect: vi.fn(),
      disconnect: vi.fn(),
    });
    class FakeAudioContext {
      destination = {};
      resume = (): Promise<void> => Promise.resolve();
      close = (): Promise<void> => Promise.resolve();
      createMediaStreamSource = (): FakeNode => {
        const n = mk('source');
        sources.push(n);
        return n;
      };
      createGain = (): FakeNode => {
        const n = { ...mk('gain'), gain: { value: 1 } };
        gains.push(n);
        return n;
      };
      createAnalyser = (): FakeNode & { fftSize: number; getFloatTimeDomainData: () => void } => ({
        ...mk('analyser'),
        fftSize: 0,
        getFloatTimeDomainData: () => undefined,
      });
    }
    vi.stubGlobal('AudioContext', FakeAudioContext);
    vi.stubGlobal('requestAnimationFrame', () => 1);
    vi.stubGlobal('cancelAnimationFrame', () => undefined);

    const platform = createBrowserPlatform({} as ViteEnv, {} as Clock);
    const handle = await platform.startAudio({} as MediaStream, {
      onFrame: () => undefined,
      onLevel: () => undefined,
    });
    expect(handle).not.toBeNull();
    const first = sources[0];
    const micGain = gains[0];
    expect(first?.connect).toHaveBeenCalledWith(micGain);

    handle?.setMicGain(0.5);
    handle?.refresh({} as MediaStream);

    const second = sources[1];
    expect(sources).toHaveLength(2);
    expect(first?.disconnect).toHaveBeenCalledTimes(1);
    expect(second?.connect).toHaveBeenCalledWith(micGain);
    expect(micGain?.disconnect).not.toHaveBeenCalled();
    expect(micGain?.gain?.value).toBe(0.5);

    handle?.refresh({} as MediaStream);
    expect(second?.disconnect).toHaveBeenCalledTimes(1);

    handle?.close();
    expect(sources[2]?.disconnect).toHaveBeenCalledTimes(1);
    handle?.refresh({} as MediaStream);
    expect(sources).toHaveLength(3);
  });
});
