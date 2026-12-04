import { FakeClock } from '@rvr/core/clock';
import type { Frame } from '@rvr/core/types';
import fc from 'fast-check';
import { describe, expect, it, vi } from 'vitest';
import { useSettingsStore } from '../stores/settingsStore';
import { createAppStore } from './app-store';
import { AUDIO_MESSAGE_BYTES, createCallMedia } from './call-media';
import type { CallChannels, DataChannelLike, MediaPlatform } from './types';

function channel(label: string): DataChannelLike {
  return {
    label,
    bufferedAmount: 0,
    binaryType: 'blob',
    readyState: 'open',
    onmessage: null,
    send: () => undefined,
    close: () => undefined,
  } as unknown as DataChannelLike;
}

function setup() {
  const clock = new FakeClock(0);
  const channels: CallChannels = {
    video: channel('video'),
    audio: channel('audio'),
    chat: channel('chat'),
    whiteboard: channel('whiteboard'),
  };
  const decode = vi.fn(
    async (b: Uint8Array): Promise<Frame> => ({
      seq: b[0] as number,
      width: 1,
      height: 1,
      pixels: new Uint8ClampedArray(4),
      receivedAt: 0,
    }),
  );
  const authentic = vi.fn();
  const audioPush = vi.fn();
  const platform = {
    createCapture: () => null,
    startAudio: async () => null,
    createFrameCodec: () => ({ configure: () => undefined, encode: async () => new Uint8Array(), decode }),
    createRestorationClient: () => ({
      fetchConfig: async () => ({
        available: true,
        latencyBudgetMs: 3000,
        samplingRateFps: 1,
        audioClipSeconds: 2,
      }),
    }),
    playHalloweenAlert: () => undefined,
  } as unknown as MediaPlatform;
  const store = createAppStore('self', false);
  const hidden = { value: false };
  const media = createCallMedia({
    clock,
    store,
    settings: useSettingsStore,
    platform,
    channels,
    stream: null,
    sessionId: 's',
    selfId: 'self',
    isHidden: () => hidden.value,
    createPipeline: () =>
      ({
        onAuthenticFrame: authentic,
        onDecodedAudio: audioPush,
        setEnabled: () => undefined,
        status: () => ({}),
        restoredView: () => null,
        panes: () => null,
        stop: () => undefined,
      }) as never,
  });
  const send = (): void => channels.video.onmessage?.({ data: new Uint8Array([1, 2, 3]) });
  return { media, channels, decode, authentic, audioPush, hidden, send, store };
}

const flush = async (): Promise<void> => {
  for (let i = 0; i < 5; i++) await Promise.resolve();
};

describe('call-media hidden gating (Requirements 3.7, 3.8, 3.9)', () => {
  it('decodes and draws frames while shown', async () => {
    const t = setup();
    await flush();
    t.send();
    await flush();
    expect(t.decode).toHaveBeenCalledTimes(1);
    expect(t.authentic).toHaveBeenCalledTimes(1);
    t.media.stop();
  });

  it('skips decoding and sampling while hidden, and resumes with the next frame', async () => {
    const t = setup();
    await flush();
    t.hidden.value = true;
    t.send();
    t.send();
    await flush();
    expect(t.decode).not.toHaveBeenCalled();
    expect(t.authentic).not.toHaveBeenCalled();
    t.hidden.value = false;
    t.send();
    await flush();
    expect(t.decode).toHaveBeenCalledTimes(1);
    expect(t.authentic).toHaveBeenCalledTimes(1);
    t.media.stop();
  });

  it('drops a frame that finishes decoding after the participant was hidden', async () => {
    const t = setup();
    await flush();
    t.send();
    t.hidden.value = true;
    await flush();
    expect(t.authentic).not.toHaveBeenCalled();
    t.media.stop();
  });

  it('keeps receiving audio while hidden', async () => {
    const t = setup();
    await flush();
    t.hidden.value = true;
    const msg = new Uint8Array(AUDIO_MESSAGE_BYTES);
    for (let i = 0; i < 8; i++) {
      msg[1] = i;
      t.channels.audio.onmessage?.({ data: msg.slice() });
    }
    expect(t.audioPush).toHaveBeenCalledTimes(1);
    t.media.stop();
  });

  it('decodes exactly the frames sent while shown (property)', async () => {
    await fc.assert(
      fc.asyncProperty(fc.array(fc.boolean(), { maxLength: 30 }), async (pattern) => {
        const t = setup();
        await flush();
        for (const hide of pattern) {
          t.hidden.value = hide;
          t.send();
        }
        await flush();
        expect(t.decode).toHaveBeenCalledTimes(pattern.filter((h) => !h).length);
        t.media.stop();
      }),
      { numRuns: 100 },
    );
  });
});

describe('call-media refreshAudioSource (Requirements 1.10, 1.16)', () => {
  it('refreshes the audio handle and applies the transmit state to the new tracks', async () => {
    const refresh = vi.fn();
    const handle = {
      setMuted: vi.fn(),
      setVolume: vi.fn(),
      setMicGain: vi.fn(),
      refresh,
      pushFrame: vi.fn(),
      playRestored: vi.fn(),
      close: vi.fn(),
    };
    const track = (): { enabled: boolean } => ({ enabled: true });
    const first = track();
    const stream = { getAudioTracks: () => [first] } as unknown as MediaStream;
    const startAudio = vi.fn(async () => handle);
    const createCapture = vi.fn(() => null);
    const platform = {
      createCapture,
      startAudio,
      createFrameCodec: () => ({ configure: () => undefined, encode: async () => new Uint8Array(), decode: async () => ({}) }),
      createRestorationClient: () => null,
      playHalloweenAlert: () => undefined,
    } as unknown as MediaPlatform;
    const channels = {
      video: channel('video'),
      audio: channel('audio'),
      chat: channel('chat'),
      whiteboard: channel('whiteboard'),
    } as CallChannels;
    useSettingsStore.setState({ muted: true });
    const media = createCallMedia({
      clock: new FakeClock(0),
      store: createAppStore('self', false),
      settings: useSettingsStore,
      platform,
      channels,
      stream,
      sessionId: 's',
      selfId: 'self',
    });
    await flush();
    const replacement = track();
    media.refreshAudioSource({ getAudioTracks: () => [replacement] } as unknown as MediaStream);
    expect(refresh).toHaveBeenCalledTimes(1);
    expect(replacement.enabled).toBe(false);
    expect(startAudio).toHaveBeenCalledTimes(1);
    expect(createCapture).toHaveBeenCalledTimes(1);
    media.stop();
    media.refreshAudioSource(stream);
    expect(refresh).toHaveBeenCalledTimes(1);
    useSettingsStore.setState({ muted: false });
  });
});
