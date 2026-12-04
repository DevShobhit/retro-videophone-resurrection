import type { Page } from '@playwright/test';

export interface TestVideo {
  name: string;
  mimeType: 'video/webm';
  buffer: Buffer;
}

/** True when the page's browser can record `video/webm` with MediaRecorder. */
export async function canRecordWebm(page: Page): Promise<boolean> {
  return page.evaluate(
    () => typeof MediaRecorder !== 'undefined' && MediaRecorder.isTypeSupported('video/webm'),
  );
}

/**
 * Records a short WebM inside the page: a moving pattern on a canvas (`captureStream`) plus an
 * oscillator audio track, encoded by `MediaRecorder`. No binary is committed and no ffmpeg is used.
 * Returns an object that fits Playwright's `setInputFiles` / `FileChooser.setFiles`.
 * Callers should check `canRecordWebm` first and skip when it is false.
 */
export async function generateTestVideo(
  page: Page,
  options: { durationMs?: number; name?: string } = {},
): Promise<TestVideo> {
  const durationMs = options.durationMs ?? 1500;
  const name = options.name ?? 'test-clip.webm';
  const bytes = await page.evaluate(async (ms: number) => {
    const canvas = document.createElement('canvas');
    canvas.width = 320;
    canvas.height = 240;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('2d canvas unavailable');
    let frame = 0;
    const draw = (): void => {
      const x = (frame * 7) % canvas.width;
      ctx.fillStyle = `hsl(${(frame * 5) % 360} 80% 40%)`;
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.fillStyle = '#fff';
      ctx.fillRect(x, 60, 80, 80);
      ctx.fillStyle = '#000';
      ctx.fillRect(canvas.width - x, 160, 60, 60);
      frame += 1;
    };
    draw();
    const timer = window.setInterval(draw, 40);
    const audio = new AudioContext();
    const osc = audio.createOscillator();
    const dest = audio.createMediaStreamDestination();
    osc.frequency.value = 440;
    osc.connect(dest);
    osc.start();
    const stream = new MediaStream([
      ...canvas.captureStream(25).getVideoTracks(),
      ...dest.stream.getAudioTracks(),
    ]);
    const recorder = new MediaRecorder(stream, { mimeType: 'video/webm' });
    const chunks: Blob[] = [];
    recorder.addEventListener('dataavailable', (e) => {
      if (e.data.size > 0) chunks.push(e.data);
    });
    const stopped = new Promise<void>((resolve, reject) => {
      recorder.addEventListener('stop', () => resolve(), { once: true });
      recorder.addEventListener('error', () => reject(new Error('MediaRecorder error')), { once: true });
    });
    recorder.start(250);
    await new Promise((r) => window.setTimeout(r, ms));
    recorder.stop();
    await stopped;
    window.clearInterval(timer);
    osc.stop();
    stream.getTracks().forEach((t) => t.stop());
    void audio.close();
    const buf = new Uint8Array(await new Blob(chunks, { type: 'video/webm' }).arrayBuffer());
    let bin = '';
    for (let i = 0; i < buf.length; i += 0x8000) bin += String.fromCharCode(...buf.subarray(i, i + 0x8000));
    return btoa(bin);
  }, durationMs);
  return { name, mimeType: 'video/webm', buffer: Buffer.from(bytes, 'base64') };
}
