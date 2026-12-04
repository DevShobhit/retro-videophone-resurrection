import { FakeClock } from '@rvr/core/clock';
import type { Frame } from '@rvr/core/types';
import fc from 'fast-check';
import { describe, expect, it, vi } from 'vitest';
import { useSettingsStore } from '../stores/settingsStore';
import { createAppStore } from './app-store';
import {
  AUDIO_MESSAGE_BYTES,
  createCallMedia,
  KEYFRAME_REQUEST,
  KEYFRAME_REQUEST_TIMEOUT_MS,
} from './call-media';
import { useChatStore } from '../stores/chatStore';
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
  const requestKeyFrame = vi.fn();
  const expectKeyFrame = vi.fn();
  const chatSent: string[] = [];
  channels.chat.send = (d: unknown): void => {
    chatSent.push(d as string);
  };
  const listeners = new Set<(hidden: boolean) => void>();
  const audioPush = vi.fn();
  const platform = {
    createCapture: () => null,
    startAudio: async () => null,
    createFrameCodec: () => ({
      configure: () => undefined,
      encode: async () => new Uint8Array(),
      decode,
      requestKeyFrame,
      expectKeyFrame,
    }),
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
    subscribeHidden: (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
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
  const setHidden = (h: boolean): void => {
    hidden.value = h;
    for (const l of listeners) l(h);
  };
  return {
    media,
    channels,
    decode,
    authentic,
    audioPush,
    hidden,
    send,
    store,
    clock,
    requestKeyFrame,
    expectKeyFrame,
    chatSent,
    setHidden,
  };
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

describe('call-media keyframe request (Requirement 3.17)', () => {
  const keyFrameBytes = new Uint8Array([1, 1, 0, 0, 0, 1, 9]);
  const toggle = (t: ReturnType<typeof setup>): void => {
    t.setHidden(true);
    t.setHidden(false);
  };

  it('sends one request on Show and re-arms the decoder', async () => {
    const t = setup();
    toggle(t);
    expect(t.expectKeyFrame).toHaveBeenCalledTimes(1);
    expect(t.chatSent).toEqual([KEYFRAME_REQUEST]);
    t.media.stop();
  });

  it('does not flood on repeated toggles, but re-arms the decoder each time', async () => {
    const t = setup();
    toggle(t);
    toggle(t);
    toggle(t);
    expect(t.chatSent).toHaveLength(1);
    expect(t.expectKeyFrame).toHaveBeenCalledTimes(3);
    t.media.stop();
  });

  it('asks again after a decoded keyframe', async () => {
    const t = setup();
    toggle(t);
    t.channels.video.onmessage?.({ data: keyFrameBytes });
    await flush();
    toggle(t);
    expect(t.chatSent).toHaveLength(2);
    t.media.stop();
  });

  it('asks again after the timeout', async () => {
    const t = setup();
    toggle(t);
    t.clock.advance(KEYFRAME_REQUEST_TIMEOUT_MS);
    toggle(t);
    expect(t.chatSent).toHaveLength(2);
    t.media.stop();
  });

  it('sends nothing while the chat channel is closed', async () => {
    const t = setup();
    (t.channels.chat as { readyState: string }).readyState = 'closed';
    toggle(t);
    expect(t.chatSent).toHaveLength(0);
    expect(t.expectKeyFrame).toHaveBeenCalledTimes(1);
    t.media.stop();
  });

  it('answers a request with a keyframe and never shows it as chat', async () => {
    const t = setup();
    const before = useChatStore.getState().messages.length;
    t.channels.chat.onmessage?.({ data: KEYFRAME_REQUEST });
    expect(t.requestKeyFrame).toHaveBeenCalledTimes(1);
    expect(useChatStore.getState().messages).toHaveLength(before);
    t.channels.chat.onmessage?.({ data: JSON.stringify({ type: 'keyframe-request', x: 1 }) });
    expect(t.requestKeyFrame).toHaveBeenCalledTimes(1);
    t.media.stop();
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
      createFrameCodec: () => ({
        configure: () => undefined,
        encode: async () => new Uint8Array(),
        decode: async () => ({}),
        requestKeyFrame: () => undefined,
        expectKeyFrame: () => undefined,
      }),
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
