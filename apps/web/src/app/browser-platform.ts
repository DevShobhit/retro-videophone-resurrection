import type { ViteEnv } from '@rvr/core/ice';
import type { Clock } from '@rvr/core/clock';
import { RESOLUTION } from '@rvr/core/frame';
import { rmsOfSamples } from '../audio/level';
import { LpcNode } from '../audio/lpc-node';
import { createRestorationClient } from '../restoration/restoration-client';
import { createFrameCodec } from '../video/frame-codec';
import type { AudioHandle, CaptureSource, MediaPlatform } from './types';

/**
 * Real-browser bindings: camera capture, the AudioWorklet, WebCodecs, and the alert tone.
 * These need a browser, so unit tests inject a fake `MediaPlatform` instead.
 */
export function createBrowserPlatform(env: ViteEnv, clock: Clock): MediaPlatform {
  return {
    createCapture(stream) {
      if (stream.getVideoTracks().length === 0) return null;
      const { w, h } = RESOLUTION.High_Res;
      const video = document.createElement('video');
      video.muted = true;
      video.playsInline = true;
      video.srcObject = stream;
      void video.play().catch(() => undefined);
      const canvas = document.createElement('canvas');
      canvas.width = w;
      canvas.height = h;
      const ctx = canvas.getContext('2d', { willReadFrequently: true });
      if (ctx === null) return null;
      const source: CaptureSource = {
        grab(seq, now) {
          if (video.readyState < 2) return null;
          ctx.drawImage(video, 0, 0, w, h);
          const data = ctx.getImageData(0, 0, w, h);
          return { seq, width: w, height: h, pixels: data.data, receivedAt: now };
        },
        refresh(next) {
          video.srcObject = next;
          void video.play().catch(() => undefined);
        },
        close() {
          video.pause();
          video.srcObject = null;
        },
      };
      return source;
    },

    async startAudio(stream, handlers) {
      const ctx = new AudioContext();
      await ctx.resume().catch(() => undefined);
      let lastInput = 0;
      let lastOutput = 0;
      const node = await LpcNode.create(ctx, {
        onFrame: handlers.onFrame,
        // The worklet reports the output level; the input level comes from the analyser below.
        onLevel: (_input, output) => {
          lastOutput = output;
          handlers.onLevel(lastInput, lastOutput);
        },
      });
      let source = ctx.createMediaStreamSource(stream);
      const micGain = ctx.createGain();
      const analyser = ctx.createAnalyser();
      analyser.fftSize = 1024;
      source.connect(micGain);
      micGain.connect(node.node);
      micGain.connect(analyser); // post-gain level
      const samples = new Float32Array(analyser.fftSize);
      let raf = 0;
      let closed = false;
      const meter = (): void => {
        if (closed) return;
        analyser.getFloatTimeDomainData(samples);
        lastInput = rmsOfSamples(samples);
        handlers.onLevel(lastInput, lastOutput);
        raf = requestAnimationFrame(meter);
      };
      raf = requestAnimationFrame(meter);
      node.node.connect(ctx.destination);
      const handle: AudioHandle = {
        pushFrame: (f) => node.pushFrame(f),
        setMuted: (m) => node.setMuted(m),
        setVolume: (g) => node.setVolume(g),
        setMicGain(g) {
          micGain.gain.value = g;
        },
        refresh(next) {
          if (closed) return;
          source.disconnect();
          source = ctx.createMediaStreamSource(next);
          source.connect(micGain);
        },
        playRestored(clip) {
          const buffer = ctx.createBuffer(1, clip.samples.length, clip.sampleRate);
          buffer.copyToChannel(new Float32Array(clip.samples), 0);
          const src = ctx.createBufferSource();
          src.buffer = buffer;
          src.connect(ctx.destination);
          src.start();
        },
        close() {
          closed = true;
          cancelAnimationFrame(raf);
          source.disconnect();
          micGain.disconnect();
          analyser.disconnect();
          node.close();
          void ctx.close().catch(() => undefined);
        },
      };
      return handle;
    },

    createFrameCodec: () => createFrameCodec(),

    createRestorationClient(sessionId) {
      if (env.proxyUrl === undefined) return null;
      return createRestorationClient({ baseUrl: env.proxyUrl, sessionId, clock });
    },

    playHalloweenAlert() {
      try {
        const ctx = new AudioContext();
        const notes = [392, 311, 261, 196];
        notes.forEach((hz, i) => {
          const osc = ctx.createOscillator();
          const gain = ctx.createGain();
          osc.type = 'triangle';
          osc.frequency.value = hz;
          gain.gain.value = 0.08;
          osc.connect(gain).connect(ctx.destination);
          osc.start(ctx.currentTime + i * 0.25);
          osc.stop(ctx.currentTime + i * 0.25 + 0.22);
        });
        window.setTimeout(() => void ctx.close().catch(() => undefined), 1500);
      } catch {
        // No audio output: the dialog still shows.
      }
    },
  };
}
