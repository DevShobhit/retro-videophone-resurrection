/**
 * Video_File_Source: object URL only, loop, Source_Messages, cleanup.
 * **Validates: Requirements 1.2, 1.3, 1.4, 1.5, 1.6, 1.7, 1.12, 1.13, 1.14, 1.15**
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createVideoFileSource, LocalSourceFailure, SOURCE_MESSAGES } from './local-source';

interface Opts {
  video?: boolean;
  audio?: boolean;
  playFails?: boolean;
}

const track = (): MediaStreamTrack => ({ stop: vi.fn() }) as unknown as MediaStreamTrack;

let created: HTMLVideoElement[] = [];
let drawImage: ReturnType<typeof vi.fn>;
let ctxStub: { imageSmoothingEnabled: boolean; drawImage: typeof drawImage };
let canvasTracks: MediaStreamTrack[];
let fetchSpy: ReturnType<typeof vi.fn>;
let opts: Opts;

function setup(o: Opts = {}): void {
  opts = { video: true, audio: true, ...o };
}

beforeEach(() => {
  setup();
  created = [];
  canvasTracks = [track()];
  drawImage = vi.fn();
  ctxStub = { imageSmoothingEnabled: true, drawImage };
  vi.useFakeTimers();
  fetchSpy = vi.fn();
  vi.stubGlobal('fetch', fetchSpy);
  vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:file-1');
  URL.revokeObjectURL = vi.fn();
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(
    ctxStub as unknown as CanvasRenderingContext2D,
  );
  (HTMLCanvasElement.prototype as unknown as { captureStream: () => MediaStream }).captureStream =
    () => {
      const s = {
        getTracks: () => canvasTracks,
        addTrack: (t: MediaStreamTrack) => canvasTracks.push(t),
      };
      return s as unknown as MediaStream;
    };
  vi.spyOn(HTMLMediaElement.prototype, 'play').mockImplementation(function (this: HTMLVideoElement) {
    created.push(this);
    return opts.playFails ? Promise.reject(new Error('x')) : Promise.resolve();
  });
  vi.spyOn(HTMLMediaElement.prototype, 'load').mockImplementation(() => undefined);
  vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => undefined);
  Object.defineProperty(HTMLMediaElement.prototype, 'readyState', { get: () => 4, configurable: true });
  (HTMLMediaElement.prototype as unknown as { captureStream: () => MediaStream }).captureStream =
    function () {
      const v = opts.video ? [track()] : [];
      const a = opts.audio ? [track()] : [];
      return {
        getVideoTracks: () => v,
        getAudioTracks: () => a,
        getTracks: () => [...v, ...a],
      } as unknown as MediaStream;
    };
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const file = new File(['x'], 'clip.mp4', { type: 'video/mp4' });
const deps = () => ({ acquireCamera: vi.fn(async () => null), onPlaybackFailed: vi.fn() });

/** Starts creation and fires loadeddata on the hidden element it made. */
async function start(d = deps()) {
  const createSpy = vi.spyOn(document, 'createElement');
  const p = createVideoFileSource(file, d);
  const video = createSpy.mock.results.find((r) => (r.value as Element).tagName === 'VIDEO')!
    .value as HTMLVideoElement;
  return { p, video, d, load: () => video.dispatchEvent(new Event('loadeddata')) };
}

describe('createVideoFileSource', () => {
  it('plays the file from an object URL, muted, looping, with no network', async () => {
    const { p, video, load } = await start();
    load();
    const src = await p;
    expect(URL.createObjectURL).toHaveBeenCalledWith(file);
    expect(video.src).toBe('blob:file-1');
    expect(video.muted).toBe(true);
    expect(video.loop).toBe(true);
    expect(video.hidden).toBe(true);
    expect(ctxStub.imageSmoothingEnabled).toBe(false);
    expect(src.kind).toBe('file');
    expect(src.label).toBe('clip.mp4');
    expect(src.error).toBeNull();
    expect(canvasTracks).toHaveLength(2);
    expect(fetchSpy).not.toHaveBeenCalled();
    src.close();
  });

  it('keeps drawing frames on a timer until closed, then revokes and stops tracks', async () => {
    const { p, load } = await start();
    load();
    const src = await p;
    const before = drawImage.mock.calls.length;
    vi.advanceTimersByTime(500);
    expect(drawImage.mock.calls.length).toBeGreaterThan(before);
    src.close();
    const after = drawImage.mock.calls.length;
    vi.advanceTimersByTime(500);
    expect(drawImage.mock.calls.length).toBe(after);
    expect(URL.revokeObjectURL).toHaveBeenCalledTimes(1);
    expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:file-1');
    expect(canvasTracks.every((t) => (t.stop as ReturnType<typeof vi.fn>).mock.calls.length > 0)).toBe(true);
    src.close();
    expect(URL.revokeObjectURL).toHaveBeenCalledTimes(1);
  });

  it('rejects unplayable files on the error event and revokes the URL', async () => {
    const { p, video } = await start();
    video.dispatchEvent(new Event('error'));
    await expect(p).rejects.toMatchObject({ kind: 'unplayable', message: SOURCE_MESSAGES.unplayable });
    await expect(p).rejects.toBeInstanceOf(LocalSourceFailure);
    expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:file-1');
  });

  it('rejects unplayable when play() fails', async () => {
    setup({ playFails: true });
    const { p, load } = await start();
    load();
    await expect(p).rejects.toMatchObject({ kind: 'unplayable' });
    expect(URL.revokeObjectURL).toHaveBeenCalledTimes(1);
  });

  it('rejects a file without a video track as no-video', async () => {
    setup({ video: false });
    const { p, load } = await start();
    load();
    await expect(p).rejects.toMatchObject({ kind: 'no-video', message: SOURCE_MESSAGES['no-video'] });
    expect(URL.revokeObjectURL).toHaveBeenCalledTimes(1);
  });

  it('resolves a file without audio with the no-audio message and video only', async () => {
    setup({ audio: false });
    const { p, load } = await start();
    load();
    const src = await p;
    expect(src.error).toEqual({ kind: 'no-audio', message: SOURCE_MESSAGES['no-audio'] });
    expect(canvasTracks).toHaveLength(1);
    src.close();
  });

  it('calls onPlaybackFailed once on a later error and revokes the URL on close', async () => {
    const { p, video, load, d } = await start();
    load();
    const src = await p;
    video.dispatchEvent(new Event('error'));
    video.dispatchEvent(new Event('stalled'));
    expect(d.onPlaybackFailed).toHaveBeenCalledTimes(1);
    expect(src.error?.kind).toBe('stopped');
    expect(URL.revokeObjectURL).not.toHaveBeenCalled();
    src.close();
    expect(URL.revokeObjectURL).toHaveBeenCalledTimes(1);
  });

  it('does not report a failure after close', async () => {
    const { p, video, load, d } = await start();
    load();
    const src = await p;
    src.close();
    video.dispatchEvent(new Event('error'));
    expect(d.onPlaybackFailed).not.toHaveBeenCalled();
  });
});
