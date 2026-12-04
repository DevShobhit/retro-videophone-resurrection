import type { Frame, AudioClip } from '@rvr/core/types';
import type { LpcFrame } from '@rvr/core/lpc10';
import type { FrameCodec } from '../video/frame-codec';
import type { RestorationClient } from '../restoration/restoration-client';
import type {
  MediaDevicesLike,
  PeerConnectionLike,
  SessionDescription,
} from '../session/session-manager';
import type { WhiteboardChannel } from '../whiteboard/WhiteboardPanel';

/** Subset of RTCDataChannel used by the call wiring. */
export interface DataChannelLike extends WhiteboardChannel {
  readonly label: string;
  readonly bufferedAmount: number;
  binaryType: string;
  onmessage: ((ev: { data: unknown }) => void) | null;
  send(data: string | ArrayBuffer | ArrayBufferView): void;
  close(): void;
}

export const CHANNEL_LABELS = ['video', 'audio', 'chat', 'whiteboard'] as const;
export type ChannelLabel = (typeof CHANNEL_LABELS)[number];
export type CallChannels = Record<ChannelLabel, DataChannelLike>;

/** RTCPeerConnection subset: the SessionManager's view plus the answerer and channel calls. */
export interface AppPeerConnection extends PeerConnectionLike {
  createAnswer(): Promise<SessionDescription>;
  createDataChannel(
    label: string,
    init: { negotiated: boolean; id: number; ordered?: boolean; maxRetransmits?: number },
  ): DataChannelLike;
  /** Used for the available-bandwidth estimate (Requirement 9.5). Optional. */
  getStats?(): Promise<{ forEach(cb: (stat: Record<string, unknown>) => void): void }>;
}

export interface AppMediaDevices extends MediaDevicesLike {
  getUserMedia(constraints: {
    audio: boolean;
    video: boolean | { deviceId: { exact: string } };
  }): Promise<MediaStream>;
  enumerateDevices(): Promise<{ kind: string; deviceId: string; label: string }[]>;
}

/** Grabs frames from the local camera. */
export interface CaptureSource {
  /** Null while the camera has no frame yet. */
  grab(seq: number, now: number): Frame | null;
  /** Points the source at the stream again after a track swap. */
  refresh(stream: MediaStream): void;
  close(): void;
}

export interface AudioHandle {
  pushFrame(frame: LpcFrame | 'LOST'): void;
  setMuted(muted: boolean): void;
  setVolume(gain: number): void;
  /** Linear gain applied to the microphone before the LPC-10 encoder. */
  setMicGain(gain: number): void;
  /** Swaps the capture stream feeding the mic gain, analyser and encoder; mute, gain and PTT stay wired. */
  refresh(stream: MediaStream): void;
  /** Plays an in-budget restored clip. */
  playRestored(clip: AudioClip): void;
  close(): void;
}

export interface AudioHandlers {
  onFrame(frame: LpcFrame): void;
  onLevel(input: number, output: number): void;
}

/** Everything that needs a real browser (camera, AudioWorklet, WebCodecs, canvas). */
export interface MediaPlatform {
  createCapture(stream: MediaStream): CaptureSource | null;
  startAudio(stream: MediaStream, handlers: AudioHandlers): Promise<AudioHandle | null>;
  createFrameCodec(): FrameCodec;
  /** Null when no proxy URL is configured. */
  createRestorationClient(sessionId: () => string): RestorationClient | null;
  playHalloweenAlert(): void;
}
