import type { ChatMessage } from '@rvr/core/chat';
import type { Clock } from '@rvr/core/clock';
import { dbToGain, transmitting } from '@rvr/core/desktop';
import { FRAME_BYTES, decode as decodeLpc, type LpcInput } from '@rvr/core/lpc10';
import type { Frame } from '@rvr/core/types';
import { isNoSignal, type PaneSpec } from '@rvr/core/view';
import { z } from 'zod';
import {
  createRestorationPipeline,
  type PipelineConfig,
  type RestorationPipeline,
} from '../restoration/pipeline';
import { createAudioRouter } from '../restoration/audio-router';
import { readHeader } from '../video/frame-codec';
import type { SettingsState } from '../stores/settingsStore';
import { useChatStore } from '../stores/chatStore';
import { useTalkStore } from '../stores/talkStore';
import type { StoreApi } from 'zustand/vanilla';
import { CALL_RESET, type AppStore } from './app-store';
import type { AudioHandle, CallChannels, MediaPlatform } from './types';

export const UI_TICK_MS = 250;
export const MEASURE_MS = 1000;
export const BANDWIDTH_POLL_MS = 2000;
/** Skip a video frame while this much data is still queued on the channel. */
export const MAX_BUFFERED_BYTES = 256 * 1024;
/** Decoded LPC-10 frames per block handed to the restoration pipeline (about 180 ms). */
export const AUDIO_BLOCK_FRAMES = 8;
/** Audio wire message: 2-byte big-endian sequence number, then one 7-byte LPC-10 frame. */
export const AUDIO_MESSAGE_BYTES = 2 + FRAME_BYTES;
const MAX_CONCEALED_FRAMES = 4;
const RING_MAX_BYTES = 32 * 1024 * 1024;
/** Chat-channel message a viewer sends when it shows a hidden participant again (Requirement 3.17). */
export const KEYFRAME_REQUEST = JSON.stringify({ type: 'keyframe-request' });
/** A new keyframe request is sent only after a keyframe decoded or this long after the last one. */
export const KEYFRAME_REQUEST_TIMEOUT_MS = 2000;
const KeyframeRequestSchema = z.object({ type: z.literal('keyframe-request') }).strict();
const LIVE_LABEL = 'Authentic (live)';

export interface CallMediaDeps {
  clock: Clock;
  store: AppStore;
  settings: Pick<StoreApi<SettingsState>, 'getState' | 'subscribe'>;
  platform: MediaPlatform;
  channels: CallChannels;
  stream: MediaStream | null;
  sessionId: string;
  selfId: string;
  /** Measured available outgoing bandwidth, or null when unknown (Requirement 9.5). */
  availableKbps?: () => Promise<number | null>;
  /**
   * True while the remote participant's video is hidden. Remote video frames are then neither
   * decoded nor drawn (Requirement 3.7); audio is unaffected (Requirement 3.8).
   */
  isHidden?: () => boolean;
  /** Reports hidden/shown changes of the remote participant. Returns the unsubscribe function. */
  subscribeHidden?: (listener: (hidden: boolean) => void) => () => void;
  createPipeline?: typeof createRestorationPipeline;
}

export interface CallMedia {
  /** Sends a chat message to the peer. False when the channel is not open. */
  transmitChat(msg: ChatMessage): boolean;
  /** Re-points capture after the local video track changed. */
  refreshCapture(): void;
  /** Re-points the microphone path at the stream after its audio track changed (Requirements 1.10, 1.16). */
  refreshAudioSource(stream: MediaStream): void;
  /** The pipeline, once the public restoration config has loaded. */
  pipeline(): RestorationPipeline | null;
  stop(): void;
}

const WireChatSchema = z.object({
  id: z.string().min(1).max(128),
  sender: z.string().max(256),
  text: z.string().refine((t) => Array.from(t).length <= 1000),
  timestamp: z.number().finite(),
  visibility: z.union([
    z.object({ kind: z.literal('Public') }),
    z.object({ kind: z.literal('Private'), target: z.string() }),
  ]),
});

/** Bytes of an ArrayBuffer or typed array message, else null. */
function toBytes(data: unknown): Uint8Array | null {
  if (ArrayBuffer.isView(data)) return new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
  if (Object.prototype.toString.call(data) === '[object ArrayBuffer]') {
    return new Uint8Array(data as ArrayBuffer);
  }
  return null;
}

/**
 * Per-call media wiring: capture, FrameCodec, LPC-10 audio, chat, the restoration pipeline, and the
 * indicators. Created when the peer connection exists and torn down by `stop()`.
 */
export function createCallMedia(deps: CallMediaDeps): CallMedia {
  const { clock, store, settings, platform, channels, stream } = deps;
  let stopped = false;
  const timers = new Set<number>();
  const every = (ms: number, fn: () => void): void => {
    const run = (): void => {
      if (stopped) return;
      fn();
      if (!stopped) timers.add(clock.schedule(ms, run));
    };
    timers.add(clock.schedule(ms, run));
  };
  const codec = platform.createFrameCodec();
  const configureCodec = (s: SettingsState): void => {
    try {
      codec.configure(s.colorMode, s.compressionProfile, s.fps, s.kbps);
    } catch {
      // Invalid values never reach the store; keep the previous configuration.
    }
  };
  configureCodec(settings.getState());

  // ---- State shared by the receive path and the UI tick ----
  let live: Frame | null = null;
  let lastFrameAt = clock.now();
  let pipeline: RestorationPipeline | null = null;
  let configUnavailable = false;
  let audio: AudioHandle | null = null;
  let capture = stream !== null ? platform.createCapture(stream) : null;
  const abort = new AbortController();

  const refreshPanes = (): void => {
    const panes: PaneSpec[] | null =
      pipeline?.panes() ?? (live !== null ? [{ label: LIVE_LABEL, frame: live }] : null);
    store.setState({ panes: panes ?? [] });
  };

  // ---- Video ----
  let seq = 0;
  let encoding = false;
  let sentFrames = 0;
  let sentBytes = 0;
  const captureLoop = (): void => {
    if (stopped) return;
    const s = settings.getState();
    const ch = channels.video;
    if (
      capture !== null &&
      store.getState().cameraOn &&
      !encoding &&
      ch.readyState === 'open' &&
      ch.bufferedAmount < MAX_BUFFERED_BYTES
    ) {
      const frame = capture.grab(seq, clock.now());
      if (frame !== null) {
        seq += 1;
        encoding = true;
        codec
          .encode(frame)
          .then((bytes) => {
            if (stopped || ch.readyState !== 'open') return;
            ch.send(bytes);
            sentFrames += 1;
            sentBytes += bytes.byteLength;
          })
          .catch(() => undefined)
          .finally(() => {
            encoding = false;
          });
      }
    }
    // The interval is re-read every time, so a new frame rate applies within one interval (Req 9.3).
    timers.add(clock.schedule(1000 / s.fps, captureLoop));
  };
  if (capture !== null) timers.add(clock.schedule(0, captureLoop));

  const onRemoteFrame = (frame: Frame): void => {
    if (stopped) return;
    lastFrameAt = clock.now();
    live = frame;
    pipeline?.onAuthenticFrame(frame);
    refreshPanes();
  };
  // ---- Keyframe request on Show (Requirement 3.17) ----
  let outstandingSince: number | null = null;
  const onShown = (): void => {
    codec.expectKeyFrame(); // deltas are dropped until a keyframe decodes
    const now = clock.now();
    const ch = channels.chat;
    if (ch.readyState !== 'open') return;
    if (outstandingSince !== null && now - outstandingSince < KEYFRAME_REQUEST_TIMEOUT_MS) return;
    try {
      ch.send(KEYFRAME_REQUEST);
      outstandingSince = now;
    } catch {
      // the channel closed meanwhile
    }
  };
  let wasHidden = deps.isHidden?.() === true;
  const unsubscribeHidden = deps.subscribeHidden?.((hidden) => {
    if (stopped) return;
    const was = wasHidden;
    wasHidden = hidden;
    if (was && !hidden) onShown();
  });
  channels.video.binaryType = 'arraybuffer';
  channels.video.onmessage = (ev) => {
    const bytes = toBytes(ev.data);
    if (bytes === null || deps.isHidden?.() === true) return;
    let isKey = false;
    try {
      isKey = readHeader(bytes).header.key;
    } catch {
      // decode() rejects a truncated frame below
    }
    codec
      .decode(bytes)
      .then((f) => {
        // A frame that was already decoding when the participant was hidden is not drawn.
        if (deps.isHidden?.() === true) return;
        if (isKey) outstandingSince = null;
        onRemoteFrame({ ...f, receivedAt: clock.now() });
      })
      .catch(() => undefined);
  };

  // ---- Audio ----
  let sendSeq = 0;
  let expectedSeq: number | null = null;
  let block: LpcInput[] = [];
  const onLpcFrame = (frame: Uint8Array): void => {
    const ch = channels.audio;
    if (stopped || ch.readyState !== 'open' || frame.byteLength !== FRAME_BYTES) return;
    const msg = new Uint8Array(AUDIO_MESSAGE_BYTES);
    msg[0] = (sendSeq >> 8) & 0xff;
    msg[1] = sendSeq & 0xff;
    msg.set(frame, 2);
    sendSeq = (sendSeq + 1) & 0xffff;
    ch.send(msg);
  };
  const feedAudio = (input: LpcInput): void => {
    block.push(input);
    if (block.length < AUDIO_BLOCK_FRAMES) return;
    const samples = decodeLpc(block);
    block = [];
    pipeline?.onDecodedAudio(samples);
  };
  channels.audio.binaryType = 'arraybuffer';
  channels.audio.onmessage = (ev) => {
    const bytes = toBytes(ev.data);
    if (stopped || bytes === null || bytes.byteLength !== AUDIO_MESSAGE_BYTES) return;
    const n = ((bytes[0] as number) << 8) | (bytes[1] as number);
    if (expectedSeq !== null) {
      const gap = (n - expectedSeq) & 0xffff;
      // A small forward gap is concealed; a large or backward jump is a reorder or restart.
      if (gap > 0 && gap <= MAX_CONCEALED_FRAMES) {
        for (let i = 0; i < gap; i++) {
          audio?.pushFrame('LOST');
          feedAudio('LOST');
        }
      } else if (gap >= 0x8000) {
        // Late or duplicated frame (the sequence number went backward): drop it.
        return;
      }
      // A longer forward gap is a burst loss: resynchronize without concealment.
    }
    expectedSeq = (n + 1) & 0xffff;
    const frame = bytes.slice(2);
    audio?.pushFrame(frame);
    feedAudio(frame);
  };
  // The speaker button silences playback without touching the stored volume.
  const applyOutput = (s: SettingsState): void => {
    audio?.setVolume(useTalkStore.getState().speakerMuted ? 0 : s.volume);
  };
  // The microphone track is live only while transmitting (not muted, and held when PTT is on).
  const applyTransmitting = (s: SettingsState, from: MediaStream | null = stream): void => {
    const on = transmitting({
      muted: s.muted,
      ptt: s.pttMode,
      held: useTalkStore.getState().held,
    });
    for (const t of from?.getAudioTracks() ?? []) t.enabled = on;
  };
  applyTransmitting(settings.getState());
  const unsubscribeTalk = useTalkStore.subscribe((t, prev) => {
    if (t.held !== prev.held) applyTransmitting(settings.getState());
    if (t.speakerMuted !== prev.speakerMuted) applyOutput(settings.getState());
  });
  if (stream !== null && stream.getAudioTracks().length > 0) {
    void platform
      .startAudio(stream, {
        onFrame: onLpcFrame,
        onLevel: (input, output) => store.setState({ inputLevel: input, outputLevel: output }),
      })
      .then((handle) => {
        if (handle === null) return;
        if (stopped) {
          handle.close();
          return;
        }
        audio = handle;
        const s = settings.getState();
        handle.setMuted(s.muted);
        applyOutput(s);
        handle.setMicGain(dbToGain(s.micGainDb));
      })
      .catch(() => undefined); // no AudioWorklet: the call continues without audio
  }

  // ---- Chat ----
  channels.chat.onmessage = (ev) => {
    if (stopped || typeof ev.data !== 'string') return;
    let json: unknown;
    try {
      json = JSON.parse(ev.data);
    } catch {
      return;
    }
    if (KeyframeRequestSchema.safeParse(json).success) {
      codec.requestKeyFrame();
      return;
    }
    const parsed = WireChatSchema.safeParse(json);
    if (!parsed.success) return;
    const m = parsed.data;
    if (m.visibility.kind === 'Private' && m.visibility.target !== deps.selfId) return;
    useChatStore.getState().receive({ ...m, id: `${deps.sessionId}:${m.id}`, status: 'Sent' });
  };

  // ---- Restoration ----
  const initRestoration = async (): Promise<void> => {
    const client = platform.createRestorationClient(() => deps.sessionId);
    if (client === null) {
      configUnavailable = true;
      return;
    }
    try {
      const cfg = await client.fetchConfig(abort.signal);
      if (stopped) return;
      if (!cfg.available) {
        configUnavailable = true;
        return;
      }
      const config: PipelineConfig = {
        latencyBudgetMs: cfg.latencyBudgetMs,
        samplingRateFps: cfg.samplingRateFps,
        audioClipSeconds: cfg.audioClipSeconds,
        audioSampleRate: 8000,
        ringMaxBytes: RING_MAX_BYTES,
      };
      const router = createAudioRouter({
        // The AudioWorklet already plays the authentic audio; only restored clips go through here.
        sink: { playAuthentic: () => undefined, playRestored: (clip) => audio?.playRestored(clip) },
        viewMode: () => settings.getState().viewMode,
      });
      pipeline = (deps.createPipeline ?? createRestorationPipeline)({
        clock,
        client,
        config,
        audioRouter: router,
        renderAuthentic: (f) => {
          live = f;
        },
        viewMode: () => settings.getState().viewMode,
        matchedFrame: () => settings.getState().matchedFrame,
        enabled: settings.getState().restorationEnabled,
        onUpdate: refreshPanes,
      });
    } catch {
      configUnavailable = true;
    }
  };
  void initRestoration();

  // ---- Settings subscription ----
  const unsubscribe = settings.subscribe((s, prev) => {
    if (
      s.colorMode !== prev.colorMode ||
      s.compressionProfile !== prev.compressionProfile ||
      s.fps !== prev.fps ||
      s.kbps !== prev.kbps
    ) {
      configureCodec(s);
    }
    if (s.muted !== prev.muted) audio?.setMuted(s.muted);
    if (s.volume !== prev.volume) applyOutput(s);
    if (s.micGainDb !== prev.micGainDb) audio?.setMicGain(dbToGain(s.micGainDb));
    if (s.muted !== prev.muted || s.pttMode !== prev.pttMode) applyTransmitting(s);
    if (s.restorationEnabled !== prev.restorationEnabled) {
      pipeline?.setEnabled(s.restorationEnabled);
    }
    // Recompose now instead of waiting for the 250 ms UI tick (Requirement 18.3: within 200 ms).
    if (
      s.viewMode !== prev.viewMode ||
      s.matchedFrame !== prev.matchedFrame ||
      s.restorationEnabled !== prev.restorationEnabled
    ) {
      refreshPanes();
    }
  });

  // ---- Indicators ----
  let measuredAt = clock.now();
  let measuredFrames = 0;
  let measuredBytes = 0;
  every(UI_TICK_MS, () => {
    const now = clock.now();
    const enabled = settings.getState().restorationEnabled;
    const st = pipeline?.status();
    const view = pipeline?.restoredView() ?? null;
    store.setState({
      rateLimited: enabled && st?.rateLimited === true,
      restorationUnavailable: enabled && (configUnavailable || st?.unavailable === true),
      fallback: enabled && view?.isFallback === true,
      noSignal: isNoSignal(lastFrameAt, now),
    });
    refreshPanes();
    if (now - measuredAt >= MEASURE_MS) {
      const seconds = (now - measuredAt) / 1000;
      const sending = capture !== null && store.getState().cameraOn;
      store.setState({
        measured: sending
          ? {
              fps: (sentFrames - measuredFrames) / seconds,
              kbps: ((sentBytes - measuredBytes) * 8) / 1000 / seconds,
            }
          : null,
      });
      measuredAt = now;
      measuredFrames = sentFrames;
      measuredBytes = sentBytes;
    }
  });
  const pollBandwidth = deps.availableKbps;
  if (pollBandwidth !== undefined) {
    every(BANDWIDTH_POLL_MS, () => {
      void pollBandwidth()
        .then((kbps) => {
          if (!stopped) store.setState({ availableKbps: kbps });
        })
        .catch(() => undefined);
    });
  }

  return {
    transmitChat(msg) {
      const ch = channels.chat;
      if (stopped || ch.readyState !== 'open') return false;
      try {
        ch.send(
          JSON.stringify({
            id: msg.id,
            sender: msg.sender,
            text: msg.text,
            timestamp: msg.timestamp,
            visibility: msg.visibility,
          }),
        );
        return true;
      } catch {
        return false;
      }
    },
    refreshCapture() {
      const s = deps.stream;
      if (s !== null) capture?.refresh(s);
    },
    refreshAudioSource(next) {
      if (stopped) return;
      // The handle keeps its mute, mic gain and output wiring; only the source node changes.
      audio?.refresh(next);
      applyTransmitting(settings.getState(), next);
    },
    pipeline: () => pipeline,
    stop() {
      if (stopped) return;
      stopped = true;
      for (const t of timers) clock.cancel(t);
      timers.clear();
      unsubscribe();
      unsubscribeTalk();
      unsubscribeHidden?.();
      abort.abort();
      pipeline?.stop();
      audio?.close();
      audio = null;
      capture?.close();
      capture = null;
      for (const ch of Object.values(channels)) {
        ch.onmessage = null;
        try {
          ch.close();
        } catch {
          // already closed
        }
      }
      store.setState({ ...CALL_RESET });
    },
  };
}
