import { RESOLUTION } from '@rvr/core/frame';

export type LocalSourceKind = 'camera' | 'file';

export interface LocalSourceError {
  /** Which Source_Message to show (Requirement 1.12 to 1.15). */
  kind: 'unplayable' | 'no-audio' | 'no-video' | 'stopped';
  message: string;
}

export interface LocalSource {
  readonly kind: LocalSourceKind;
  /** Display name for the Local_Window title strip (file name, or null for the camera). */
  readonly label: string | null;
  readonly stream: MediaStream;
  /** Non-null once this source has reported an error (Requirement 1.13, 1.15). */
  readonly error: LocalSourceError | null;
  /** Releases the file, the object URL, and the hidden video element. */
  close(): void;
}

export interface LocalSourceDeps {
  /** Acquires `{ audio: true, video: true }`, with the audio-only fallback (existing `acquireMedia`). */
  acquireCamera(): Promise<MediaStream | null>;
  /** Called when file playback fails after it became the Local_Source (Requirement 1.15). */
  onPlaybackFailed(): void;
}

export const SOURCE_MESSAGES: Record<LocalSourceError['kind'], string> = {
  unplayable: 'This file cannot be played.',
  'no-audio': 'This file has no audio. Sending silence.',
  'no-video': 'This file has no video.',
  stopped: 'The video file stopped. Using the camera.',
};

/** Rejection value of `createVideoFileSource` (Requirement 1.12, 1.14). */
export class LocalSourceFailure extends Error implements LocalSourceError {
  constructor(readonly kind: 'unplayable' | 'no-video') {
    super(SOURCE_MESSAGES[kind]);
    this.name = 'LocalSourceFailure';
  }
}

const FRAME_INTERVAL_MS = 50;

/** Opens the browser's file chooser restricted to video files; null if the caller cancelled it. */
export function chooseVideoFile(): Promise<File | null> {
  return new Promise((resolve) => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = 'video/*';
    input.addEventListener('change', () => resolve(input.files?.[0] ?? null), { once: true });
    input.addEventListener('cancel', () => resolve(null), { once: true });
    input.click();
  });
}

interface Silence {
  track: MediaStreamTrack;
  stop(): void;
}

/** A silent audio track (Requirement 1.13), or null where Web Audio is unavailable. */
function createSilence(): Silence | null {
  if (typeof AudioContext === 'undefined') return null;
  try {
    const ctx = new AudioContext();
    const dest = ctx.createMediaStreamDestination();
    const track = dest.stream.getAudioTracks()[0];
    if (!track) {
      void ctx.close();
      return null;
    }
    return {
      track,
      stop() {
        track.stop();
        void ctx.close();
      },
    };
  } catch {
    return null;
  }
}

function captureOf(video: HTMLVideoElement): MediaStream | null {
  const el = video as HTMLVideoElement & {
    captureStream?: () => MediaStream;
    mozCaptureStream?: () => MediaStream;
  };
  const fn = el.captureStream ?? el.mozCaptureStream;
  return fn ? fn.call(el) : null;
}

/**
 * Builds the Video_File_Source from a chosen file: an object URL (no network), a hidden muted
 * looping `<video>`, and `canvas.captureStream()` for video. Audio is the element's own
 * `captureStream()` audio track, or silence when the file has none. Resolves once the first frame
 * is drawn; rejects with a `LocalSourceFailure` for an unplayable file or one without video.
 */
export function createVideoFileSource(file: File, deps: LocalSourceDeps): Promise<LocalSource> {
  const { w, h } = RESOLUTION.High_Res;
  const url = URL.createObjectURL(file);
  let urlRevoked = false;
  const revoke = (): void => {
    if (urlRevoked) return;
    urlRevoked = true;
    URL.revokeObjectURL(url);
  };

  const video = document.createElement('video');
  video.muted = true;
  video.loop = true;
  video.playsInline = true;
  video.preload = 'auto';
  video.hidden = true;

  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  if (ctx) ctx.imageSmoothingEnabled = false;
  const stream = canvas.captureStream(1000 / FRAME_INTERVAL_MS);

  let timer: ReturnType<typeof setInterval> | null = null;
  let closed = false;
  let active = false;
  let error: LocalSourceError | null = null;
  let silence: Silence | null = null;
  let captured: MediaStream | null = null;

  const draw = (): boolean => {
    if (!ctx || video.readyState < 2) return false;
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(video, 0, 0, w, h);
    return true;
  };

  const close = (): void => {
    if (closed) return;
    closed = true;
    if (timer !== null) clearInterval(timer);
    timer = null;
    video.removeEventListener('error', onLateFailure);
    video.removeEventListener('stalled', onLateFailure);
    video.removeEventListener('pause', onLateFailure);
    video.pause();
    video.removeAttribute('src');
    video.load();
    revoke();
    silence?.stop();
    silence = null;
    stream.getTracks().forEach((t) => t.stop());
    captured?.getTracks().forEach((t) => t.stop());
  };

  function onLateFailure(): void {
    if (closed || !active || error?.kind === 'stopped') return;
    error = { kind: 'stopped', message: SOURCE_MESSAGES.stopped };
    deps.onPlaybackFailed();
  }

  return new Promise<LocalSource>((resolve, reject) => {
    const failWith = (kind: 'unplayable' | 'no-video'): void => {
      close();
      reject(new LocalSourceFailure(kind));
    };

    const onLoadError = (): void => failWith('unplayable');
    video.addEventListener('error', onLoadError, { once: true });
    video.addEventListener(
      'loadeddata',
      () => {
        video.removeEventListener('error', onLoadError);
        if (closed) return;
        captured = captureOf(video);
        const hasVideo = captured ? captured.getVideoTracks().length > 0 : video.videoWidth > 0;
        if (!hasVideo) return failWith('no-video');
        video.play().then(
          () => {
            if (closed) return;
            // Draw once so the stream carries a picture before it is handed out.
            if (!draw()) return failWith('unplayable');
            const audio = captured?.getAudioTracks()[0] ?? null;
            if (audio) {
              stream.addTrack(audio);
            } else {
              error = { kind: 'no-audio', message: SOURCE_MESSAGES['no-audio'] };
              silence = createSilence();
              if (silence) stream.addTrack(silence.track);
            }
            timer = setInterval(draw, FRAME_INTERVAL_MS);
            video.addEventListener('error', onLateFailure);
            video.addEventListener('stalled', onLateFailure);
            video.addEventListener('pause', onLateFailure);
            active = true;
            resolve({
              kind: 'file',
              label: file.name,
              stream,
              get error() {
                return error;
              },
              close,
            });
          },
          () => failWith('unplayable'),
        );
      },
      { once: true },
    );
    video.src = url;
    video.load();
  });
}
