import type { Clock } from '@rvr/core/clock';
import type { Frame } from '@rvr/core/types';
import type { PhoneBook } from '../phone-book/idb-store';
import type { RestorationClient } from '../restoration/restoration-client';
import type { SignalingClient, WebSocketLike } from '../session/signaling-client';
import { systemClock } from '../app/system-clock';
import { clipStore } from '../stores/clipStore';
import { restoreFilter } from '@rvr/core/demo-restore-filter';
import { useSettingsStore } from '../stores/settingsStore';
import { useTalkStore } from '../stores/talkStore';
import { createDemoAudio, type DemoAudio } from './demoAudio';
import { createClipController, type ClipController } from './clipController';
import { createDegradePipeline, type DegradePipeline } from './clipDegrade';
import { CLIPS_INDEX_URL, parseClipsIndex, type DemoClipEntry } from './clips';
import { buildDemoData, type DemoData } from './demoData';
import { createDemoPhoneBook } from './demoPhoneBook';
import { createDemoRestorationClient, createDemoRestoredView, DemoClock, type DemoRestoredView } from './demoRestoration';
import { fakeRestoreFilter, createTestPattern, STATIC_PATTERN_INDEX, type TestPattern } from './testPattern';

export interface RuntimeMedia {
  /** Local stream: the test pattern in Demo Mode, the camera otherwise. */
  getLocalStream(): Promise<MediaStream>;
}

export interface DemoParts {
  data: DemoData;
  clock: DemoClock;
  pattern: TestPattern;
  restored: DemoRestoredView;
  /** Clip streams, or null when the clips are off. A window without a clip stream shows the pattern. */
  clips: ClipController | null;
  /** Authentic path of the remote clip (retro encode and frame cap), or null without clips. */
  degrade: DegradePipeline | null;
  /** Audio of the remote clip (LPC-10 authentic voice, original on the restored side), or null without clips. */
  audio: DemoAudio | null;
}
/** `?clips=off` keeps Demo Mode on the test pattern even when prepared clips exist (screenshot tests). */
export type ClipsMode = 'auto' | 'off';
export function clipsModeFromSearch(search: string): ClipsMode {
  return new URLSearchParams(search).get('clips') === 'off' ? 'off' : 'auto';
}
/** `?pattern=static` freezes the test pattern at one fixed frame (screenshot tests only). */
export type PatternMode = 'animated' | 'static';
export function patternModeFromSearch(search: string): PatternMode {
  return new URLSearchParams(search).get('pattern') === 'static' ? 'static' : 'animated';
}
export interface DemoRuntimeOptions {
  clips?: ClipsMode;
  pattern?: PatternMode;
}
/** One same-origin GET of the clips index. Any failure or an empty index gives no clips. */
async function loadClipEntries(): Promise<DemoClipEntry[]> {
  try {
    const res = await fetch(CLIPS_INDEX_URL, { method: 'GET', credentials: 'same-origin' });
    if (!res.ok) return [];
    return parseClipsIndex(await res.json()).clips;
  } catch {
    return [];
  }
}

export interface Runtime {
  readonly demo: boolean;
  readonly signaling: SignalingClient;
  readonly restorationClient: RestorationClient | null;
  readonly phoneBook: PhoneBook;
  readonly media: RuntimeMedia;
  /** Present only in Demo Mode. */
  readonly demoParts: DemoParts | null;
  dispose(): void;
}

/** Inputs of the real (non-demo) runtime. */
export interface RealRuntimeOptions {
  signalingUrl: string;
  participantId: string;
  proxyUrl?: string;
  clock: Clock;
  sessionId: () => string;
  createSocket(url: string): WebSocketLike;
}

/** A signaling client that never opens a socket. */
function createDemoSignaling(): SignalingClient {
  const noop = (): (() => void) => () => undefined;
  return {
    reconnecting: false,
    status: 'open',
    lastCloseCode: null,
    failureReason: null,
    send: () => undefined,
    onMessage: noop,
    connect: () => undefined,
    close: () => undefined,
    onStatus: noop,
    onError: noop,
    onToken: noop,
    // Demo Mode never receives a token, so this promise stays pending.
    firstToken: new Promise(() => undefined),
    currentToken: () => null,
  };
}

/**
 * The only place that builds network-facing objects. In Demo Mode it never calls the real
 * `SignalingClient` or `RestorationClient` constructors, and the real modules are imported only
 * in the non-demo branch, so a `?demo=1` page never loads that code.
 */
export async function createRuntime(
  demo: boolean,
  real?: RealRuntimeOptions,
  options: DemoRuntimeOptions = {},
): Promise<Runtime> {
  if (demo) {
    clipStore.getState().reset();
    const entries = options.clips === 'off' ? [] : await loadClipEntries();
    const data = buildDemoData();
    const clock = new DemoClock();
    const fixedIndex = options.pattern === 'static' ? STATIC_PATTERN_INDEX : undefined;
    const pattern = createTestPattern({ clock, ...(fixedIndex === undefined ? {} : { fixedIndex }) });
    let clips: ClipController | null = null;
    let degrade: DegradePipeline | null = null;
    if (entries.length === 0) {
      clipStore.getState().set({ status: options.clips === 'off' ? 'off' : 'unavailable' });
    } else {
      clipStore.getState().set({ status: 'ready', entries });
      const controller = createClipController({ entries, store: clipStore, clock: systemClock });
      clips = controller;
      degrade = createDegradePipeline({
        pull: () => (controller.streams.remote === null ? null : controller.pullRemoteFrame()),
        settings: () => {
          const s = useSettingsStore.getState();
          return { colorMode: s.colorMode, profile: s.compressionProfile, fps: s.fps };
        },
        clock: systemClock,
      });
    }
    const active = degrade;
    const clipFrame = (): Frame | null => (clips?.streams.remote ? (active?.latest() ?? null) : null);
    // Clip frames get the local restoration filter, the test pattern keeps its fake tint.
    const client = createDemoRestorationClient(clock, undefined, undefined, (f) =>
      active?.owns(f) ? restoreFilter(f) : { ...f, pixels: fakeRestoreFilter(f.pixels) },
    );
    const restored = createDemoRestoredView({
      clock,
      client,
      sampleFrame: clipFrame,
      sourceActive: () => clips?.streams.remote != null,
      ...(fixedIndex === undefined ? {} : { fixedPatternIndex: fixedIndex }),
    });
    let audio: DemoAudio | null = null;
    if (clips !== null) {
      const controller = clips;
      const demoAudio = createDemoAudio({ talk: useTalkStore, settings: useSettingsStore, restored });
      audio = demoAudio;
      let attached: HTMLVideoElement | null = null;
      controller.subscribe(() => {
        const next = controller.remoteVideo();
        if (next === attached) return;
        attached = next;
        void demoAudio.attach(next).catch(() => undefined);
      });
    }
    pattern.start();
    restored.start();
    clock.run();
    return {
      demo: true,
      signaling: createDemoSignaling(),
      restorationClient: null,
      phoneBook: createDemoPhoneBook(data.phoneBook),
      media: { getLocalStream: async () => pattern.stream },
      demoParts: { data, clock, pattern, restored, clips, degrade, audio },
      dispose() {
        degrade?.stop();
        audio?.dispose();
        clips?.dispose();
        clipStore.getState().reset();
        clock.dispose();
        pattern.stop();
        restored.stop();
        pattern.stream.getTracks().forEach((t) => t.stop());
      },
    };
  }
  if (real === undefined) throw new Error('createRuntime(false) needs RealRuntimeOptions');
  const [{ createSignalingClient }, { createRestorationClient }, idb] = await Promise.all([
    import('../session/signaling-client'),
    import('../restoration/restoration-client'),
    import('../phone-book/idb-store'),
  ]);
  const signaling = createSignalingClient({
    url: real.signalingUrl,
    participantId: real.participantId,
    clock: real.clock,
    createSocket: real.createSocket,
  });
  return {
    demo: false,
    signaling,
    restorationClient:
      real.proxyUrl === undefined
        ? null
        : createRestorationClient({
            baseUrl: real.proxyUrl,
            sessionId: real.sessionId,
            clock: real.clock,
          }),
    phoneBook: idb.createPhoneBook(idb.createIdbPhoneBook()),
    media: { getLocalStream: () => navigator.mediaDevices.getUserMedia({ audio: true, video: true }) },
    demoParts: null,
    dispose() {
      signaling.close();
    },
  };
}
