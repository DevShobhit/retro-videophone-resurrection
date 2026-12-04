import { SignalMessageSchema, type SignalMessage } from '@rvr/contracts/signaling';
import type { ChatMessage } from '@rvr/core/chat';
import type { Clock } from '@rvr/core/clock';
import { reflectorMessage } from '@rvr/core/desktop';
import { buildIceServers, type IceServerConfig, type ViteEnv } from '@rvr/core/ice';
import { createCallerId, resolveDisplayName, type CallerId, type PendingAlert } from '../session/caller-id';
import { fetchRuntimeTurn, type FetchLike, type IceTokenSource } from '../session/ice-client';
import {
  CONNECTION_LOST_TIMEOUT_MS,
  SETUP_TIMEOUT_MS,
  V1_SLOT_CAPACITY,
  createSessionManager,
  type IceCandidateInit,
  type MediaStreamLike,
  type Session,
  type SessionDescription,
  type SessionManager,
  type SessionUi,
} from '../session/session-manager';
import {
  createSignalingClient,
  type SignalingClient,
  type WebSocketLike,
} from '../session/signaling-client';
import { useCallerIdStore } from '../stores/callerIdStore';
import { useChatStore } from '../stores/chatStore';
import { hiddenStore } from '../stores/hiddenStore';
import { reflectorStore } from '../stores/reflectorStore';
import { phoneBookStore } from '../stores/phoneBookStore';
import { useSettingsStore } from '../stores/settingsStore';
import { createWhiteboardSync, type WhiteboardSync } from '../whiteboard/sync';
import { createAppStore, type AppStore } from './app-store';
import { createCallMedia, type CallMedia } from './call-media';
import {
  SOURCE_MESSAGES,
  chooseVideoFile,
  createVideoFileSource,
  type LocalSource,
} from './local-source';
import {
  CHANNEL_LABELS,
  type AppMediaDevices,
  type AppPeerConnection,
  type CallChannels,
  type DataChannelLike,
  type MediaPlatform,
} from './types';
import type { RestorationPipeline, createRestorationPipeline } from '../restoration/pipeline';

export const ALERT_BUFFER_LIMIT = 64;
export const STATE_POLL_MS = 250;
export const FIRST_TOKEN_WAIT_MS = 3_000;
export const CAMERA_UNAVAILABLE = 'Camera unavailable.';
const TURN_HINT = 'A TURN server may be required';

/** Negotiated data channels. Both peers create them with the same ids, so no `datachannel` event is needed. */
const CHANNEL_INIT: Record<(typeof CHANNEL_LABELS)[number], { id: number; ordered?: boolean; maxRetransmits?: number }> = {
  video: { id: 1, ordered: false, maxRetransmits: 0 },
  audio: { id: 2, ordered: false, maxRetransmits: 0 },
  chat: { id: 3 },
  whiteboard: { id: 4 },
};

export interface AppRuntimeDeps {
  env: ViteEnv;
  selfId: string;
  clock: Clock;
  createSocket(url: string): WebSocketLike;
  createPeerConnection(config: { iceServers: IceServerConfig[] }): AppPeerConnection;
  mediaDevices: AppMediaDevices;
  fetchFn: FetchLike;
  platform: MediaPlatform;
  /** Defaults to the singleton settings store. */
  settings?: typeof useSettingsStore;
  /** `SessionUi`: `showMessage` raises a toast, `notify` raises a warning. Defaults to sonner toasts. */
  ui?: SessionUi;
  newSessionId(): string;
  createPipeline?: typeof createRestorationPipeline;
  /** How long the first `/ice` fetch waits for the first SESSION_TOKEN. Defaults to 3 s. */
  firstTokenWaitMs?: number;
  /** Opens the file chooser (Requirement 1.2). Defaults to `chooseVideoFile`. */
  chooseFile?: () => Promise<File | null>;
  /** Builds the Video_File_Source. Defaults to `createVideoFileSource`. */
  createFileSource?: typeof createVideoFileSource;
  /** Groups tracks into one stream. Defaults to `new MediaStream(tracks)`. */
  createStream?: (tracks: MediaStreamTrack[]) => MediaStream;
}

export interface AppRuntime {
  readonly store: AppStore;
  readonly signaling: SignalingClient;
  readonly callerId: CallerId;
  readonly whiteboardSync: WhiteboardSync;
  /** Connects signaling and loads the phone book. */
  start(): void;
  /** Ends any call, closes signaling. */
  stop(): void;
  startCall(contact: { name: string; participantId: string }): Promise<void>;
  hangUp(): void;
  /** Sends chat over the data channel. False when there is no open channel (the message is Undelivered). */
  transmitChat(msg: ChatMessage): boolean;
  setCameraOn(on: boolean): void;
  selectCamera(deviceId: string): Promise<void>;
  /** Opens the file chooser and makes the chosen file the Local_Source (Requirement 1.2, 1.3). */
  useVideoFile(): Promise<void>;
  /** Makes the camera and microphone the Local_Source again (Requirement 1.8). */
  useCamera(): Promise<void>;
  /** The file name while the Video_File_Source is chosen, else null. Mirrors store `localSourceLabel`. */
  localSourceLabel(): string | null;
  now(): number;
  /** The pipeline of the current call, once its config has loaded. */
  pipeline(): RestorationPipeline | null;
}

interface ActiveCall {
  sessionId: string;
  peerId: string;
  peerName: string;
  session: Session | null;
  pc: AppPeerConnection | null;
  media: CallMedia | null;
  cancelled: boolean;
  end(): void;
}

/**
 * The composition root. It wires signaling, Caller ID, the SessionManager (caller side), an
 * answerer (callee side), the per-call media pipeline, and the stores. It has no DOM dependency;
 * everything that needs a browser comes in through `deps`.
 */
export function createAppRuntime(deps: AppRuntimeDeps): AppRuntime {
  const { clock, selfId, env, platform } = deps;
  const settings = deps.settings ?? useSettingsStore;
  const store = createAppStore(selfId, env.signalingUrl !== undefined);
  const toast = deps.ui ?? { showMessage: () => undefined, notify: () => undefined };
  const ui: SessionUi = {
    showMessage(text) {
      if (text.startsWith('Camera unavailable')) store.setState({ cameraError: CAMERA_UNAVAILABLE });
      if (text.includes('TURN')) store.setState({ turnHint: true });
      toast.showMessage(text);
    },
    notify: (text) => toast.notify(text),
  };

  const signaling = createSignalingClient({
    url: env.signalingUrl ?? 'ws://invalid.invalid',
    participantId: selfId,
    clock,
    createSocket: deps.createSocket,
  });
  const sendSignal = (
    type: SignalMessage['type'],
    sessionId: string,
    to: string,
    payload: string,
  ): void => {
    signaling.send({ type, sessionId, fromParticipant: selfId, toParticipant: to, payload });
  };

  // ---- Call state ----
  let current: ActiveCall | null = null;
  let reservedSessionId: string | null = null;
  let lastStream: MediaStream | null = null;
  // Local_Source state. `chosenFile` survives a Session end (Requirement 1.18); the source objects do not.
  let currentSource: LocalSource | null = null;
  let chosenFile: File | null = null;
  let switchSeq = 0;
  let latestTurn: IceServerConfig | null = null;
  let polling = false;

  const iceTokens: IceTokenSource = {
    current: () => signaling.currentToken()?.token ?? null,
    next: (stale, timeoutMs) =>
      new Promise((resolve) => {
        let off: () => void = () => undefined;
        const done = (value: string | null): void => {
          clearTimeout(timer);
          off();
          resolve(value);
        };
        const timer = setTimeout(() => done(null), timeoutMs);
        const check = (token: string | undefined): void => {
          if (token !== undefined && token !== stale) done(token);
        };
        off = signaling.onToken((t) => check(t.token));
        check(signaling.currentToken()?.token);
        void signaling.firstToken.then((t) => check(t.token));
      }),
  };
  // Requirement 12.1: no /ice request goes out before the first SESSION_TOKEN. Without one after
  // the bounded wait, /ice is skipped and the STUN-only fallback applies; a later call uses the
  // token once it has arrived.
  const refreshTurn = async (): Promise<void> => {
    if (env.proxyUrl === undefined) {
      latestTurn = null;
      return;
    }
    if (signaling.currentToken() === null) {
      const first = await iceTokens.next(null, deps.firstTokenWaitMs ?? FIRST_TOKEN_WAIT_MS);
      if (first === null) {
        latestTurn = null;
        return;
      }
    }
    latestTurn = await fetchRuntimeTurn(env.proxyUrl, selfId, deps.fetchFn, { tokenSource: iceTokens });
  };

  /** The camera as a `LocalSource`. Its tracks are remembered because the shared stream is mutated later. */
  const cameraSource = (stream: MediaStream): LocalSource => {
    const tracks = stream.getTracks();
    return {
      kind: 'camera',
      label: null,
      stream,
      error: null,
      close() {
        for (const t of tracks) t.stop();
      },
    };
  };

  /** Builds the Video_File_Source; a playback failure while it is current falls back to the camera. */
  async function buildFileSource(file: File): Promise<LocalSource> {
    let self: LocalSource | null = null;
    const create = deps.createFileSource ?? createVideoFileSource;
    const source = await create(file, {
      acquireCamera: acquireCameraStream,
      onPlaybackFailed: () => {
        if (self !== null && currentSource === self) void fallbackToCamera();
      },
    });
    self = source;
    return source;
  }

  const mediaDevices = {
    async getUserMedia(constraints: { audio: boolean; video: boolean }): Promise<MediaStreamLike> {
      let stream: MediaStream | null = null;
      if (chosenFile !== null && constraints.audio && constraints.video) {
        try {
          const source = await buildFileSource(chosenFile);
          const tracks = source.stream.getTracks();
          stream = (deps.createStream ?? ((t) => new MediaStream(t)))(tracks);
          currentSource = source;
          store.setState({
            localSourceKind: 'file',
            localSourceLabel: source.label,
            sourceMessage: source.error?.message ?? null,
          });
        } catch (e) {
          // Requirement 1.12, 1.14: the file no longer plays; use the camera for this Session.
          chosenFile = null;
          store.setState({
            localSourceKind: 'camera',
            localSourceLabel: null,
            sourceMessage: e instanceof Error ? e.message : SOURCE_MESSAGES.unplayable,
          });
        }
      }
      if (stream === null) {
        stream = await deps.mediaDevices.getUserMedia(constraints);
        currentSource = cameraSource(stream);
      }
      lastStream = stream;
      store.setState({ localStream: stream, cameraOn: stream.getVideoTracks().length > 0 });
      void listCameras(stream);
      return stream;
    },
  };

  async function listCameras(stream: MediaStream): Promise<void> {
    try {
      const devices = await deps.mediaDevices.enumerateDevices();
      const cameras = devices
        .filter((d) => d.kind === 'videoinput')
        .map((d) => ({ deviceId: d.deviceId, label: d.label }));
      const selected = stream.getVideoTracks()[0]?.getSettings().deviceId ?? null;
      store.setState({ cameras, selectedCameraId: selected });
    } catch {
      // Device list is optional.
    }
  }

  async function acquireMedia(): Promise<MediaStreamLike | null> {
    try {
      return await mediaDevices.getUserMedia({ audio: true, video: true });
    } catch {
      ui.showMessage('Camera unavailable. Continuing with audio only.');
    }
    try {
      return await mediaDevices.getUserMedia({ audio: true, video: false });
    } catch {
      return null;
    }
  }

  /** Acquires the camera and microphone without touching the shared stream (switching sources). */
  async function acquireCameraStream(): Promise<MediaStream | null> {
    try {
      return await deps.mediaDevices.getUserMedia({ audio: true, video: true });
    } catch {
      ui.showMessage('Camera unavailable. Continuing with audio only.');
    }
    try {
      return await deps.mediaDevices.getUserMedia({ audio: true, video: false });
    } catch {
      return null;
    }
  }

  /**
   * Replaces the tracks of the shared stream with those of `next` (null leaves it empty), re-points
   * the capture and the LPC-10 input, and closes the old source afterwards. Media travels over data
   * channels, so no Peer_Connection renegotiation is involved (Requirement 1.10).
   */
  function swapSource(next: LocalSource | null): void {
    const shared = lastStream;
    const call = current;
    if (shared === null || call === null) {
      next?.close();
      return;
    }
    const old = currentSource;
    const cameraOn = store.getState().cameraOn;
    for (const t of shared.getTracks()) shared.removeTrack(t);
    for (const t of next?.stream.getTracks() ?? []) shared.addTrack(t);
    for (const t of shared.getVideoTracks()) t.enabled = cameraOn;
    currentSource = next;
    call.media?.refreshCapture();
    // `createMediaStreamSource` rejects a stream without audio: silence then means no input.
    if (shared.getAudioTracks().length > 0) call.media?.refreshAudioSource(shared);
    old?.close();
    const hasVideo = shared.getVideoTracks().length > 0;
    store.setState({
      cameraOn: hasVideo && cameraOn,
      localSourceKind: next?.kind ?? 'camera',
      localSourceLabel: next?.label ?? null,
      ...(hasVideo ? { cameraError: null } : {}),
    });
    if (next?.kind === 'camera') void listCameras(shared);
  }

  /** Requirement 1.15: file playback failed, so the camera takes over, else silence and the PS 7.4 error. */
  async function fallbackToCamera(): Promise<void> {
    const call = current;
    if (call === null) return;
    const seq = ++switchSeq;
    const camera = await acquireCameraStream();
    if (!isCurrent(call) || seq !== switchSeq) {
      for (const t of camera?.getTracks() ?? []) t.stop();
      return;
    }
    swapSource(camera === null ? null : cameraSource(camera));
    store.setState({ sourceMessage: SOURCE_MESSAGES.stopped });
  }

  async function availableKbps(pc: AppPeerConnection): Promise<number | null> {
    if (pc.getStats === undefined) return null;
    let found: number | null = null;
    (await pc.getStats()).forEach((stat) => {
      const rate = stat['availableOutgoingBitrate'];
      if (stat['type'] === 'candidate-pair' && stat['state'] === 'succeeded' && typeof rate === 'number') {
        found = rate / 1000;
      }
    });
    return found;
  }

  function openChannels(pc: AppPeerConnection): CallChannels {
    const make = (label: (typeof CHANNEL_LABELS)[number]): DataChannelLike =>
      pc.createDataChannel(label, { negotiated: true, ...CHANNEL_INIT[label] });
    return { video: make('video'), audio: make('audio'), chat: make('chat'), whiteboard: make('whiteboard') };
  }

  /**
   * Both roles create their peer connection here. Media does not travel as WebRTC tracks: video goes
   * through the FrameCodec and audio through LPC-10, both over data channels, so `addTrack` is a no-op.
   */
  function createPeerConnection(config: { iceServers: IceServerConfig[] }): AppPeerConnection {
    const pc = deps.createPeerConnection(config);
    pc.addTrack = () => undefined;
    const call = current;
    if (call === null) return pc;
    const channels = openChannels(pc);
    call.pc = pc;
    call.media = createCallMedia({
      clock,
      store,
      settings,
      platform,
      channels,
      stream: lastStream,
      sessionId: call.sessionId,
      selfId,
      availableKbps: () => availableKbps(pc),
      isHidden: () => hiddenStore.getState().isHidden(call.peerId),
      subscribeHidden: (listener) => {
        let last = hiddenStore.getState().isHidden(call.peerId);
        return hiddenStore.subscribe((state) => {
          const now = state.isHidden(call.peerId);
          if (now === last) return;
          last = now;
          listener(now);
        });
      },
      ...(deps.createPipeline !== undefined ? { createPipeline: deps.createPipeline } : {}),
    });
    store.setState({ whiteboardChannel: channels.whiteboard });
    return pc;
  }

  /** Releases everything tied to the current call. Safe to call more than once. */
  function cleanupCall(): void {
    const call = current;
    if (call === null) return;
    current = null;
    reservedSessionId = null;
    call.media?.stop();
    // Requirement 1.18: stop the file, the camera and the microphone; `chosenFile` stays for the next Session.
    switchSeq++;
    currentSource?.close();
    currentSource = null;
    for (const t of lastStream?.getTracks() ?? []) t.stop();
    lastStream = null;
    store.setState({
      callState: 'None',
      peerName: null,
      participants: [],
      localStream: null,
      cameras: [],
      selectedCameraId: null,
    });
  }

  const isCurrent = (call: ActiveCall): boolean => current === call;

  function pollState(): void {
    if (polling) return;
    polling = true;
    const tick = (): void => {
      const call = current;
      if (call === null) {
        polling = false;
        return;
      }
      store.setState({ callState: call.session?.state ?? 'Offering' });
      clock.schedule(STATE_POLL_MS, tick);
    };
    clock.schedule(STATE_POLL_MS, tick);
  }

  function beginCall(call: ActiveCall): void {
    current = call;
    useChatStore.getState().clear();
    store.setState({
      callState: 'Offering',
      peerName: call.peerName,
      participants: [call.peerId],
      turnHint: false,
      cameraError: null,
      sourceMessage: null,
      cameraOn: true,
    });
    pollState();
  }

  // ---- Caller side ----
  const manager: SessionManager = createSessionManager({
    selfId,
    signaling,
    createPeerConnection,
    mediaDevices,
    clock,
    // `release` calls stop() once per session, after the state is final: tear the call down here.
    restorationPipeline: { stop: cleanupCall },
    ui,
    iceEnv: env,
    get runtimeTurn() {
      return latestTurn;
    },
    newSessionId: () => {
      const id = reservedSessionId ?? deps.newSessionId();
      reservedSessionId = null;
      return id;
    },
  });

  async function startCall(contact: { name: string; participantId: string }): Promise<void> {
    if (current !== null) {
      ui.notify('Already in a call');
      return;
    }
    if (contact.participantId === selfId) {
      ui.notify('You cannot call yourself');
      return;
    }
    if (signaling.status !== 'open') {
      ui.notify('Not connected to the signaling server');
      return;
    }
    const sessionId = deps.newSessionId();
    const call: ActiveCall = {
      sessionId,
      peerId: contact.participantId,
      peerName: contact.name,
      session: null,
      pc: null,
      media: null,
      cancelled: false,
      end() {
        if (call.session !== null) manager.endSession(call.session);
        else call.cancelled = true;
      },
    };
    beginCall(call);
    reservedSessionId = sessionId;
    await refreshTurn();
    if (!isCurrent(call)) return;
    if (call.cancelled) {
      cleanupCall();
      return;
    }
    const session = await manager.startCall({
      participantId: contact.participantId,
      displayName: contact.name,
    });
    if (!isCurrent(call)) return; // already torn down by a failure inside startCall
    call.session = session;
    if (call.cancelled) manager.endSession(session);
  }

  // ---- Callee side ----
  const earlyIce = new Map<string, SignalMessage[]>();

  async function answerOffer(offer: SignalMessage): Promise<void> {
    const buffered = earlyIce.get(offer.sessionId) ?? [];
    earlyIce.delete(offer.sessionId);
    if (current !== null) {
      sendSignal('DECLINE', offer.sessionId, offer.fromParticipant, '');
      const text = reflectorMessage({ kind: 'slot_full' });
      if (text !== null) reflectorStore.getState().show(text);
      return;
    }
    const peerName = resolveDisplayName(
      offer.fromParticipant,
      offer.displayName,
      phoneBookStore.getState().phoneBook,
    );
    const session: Session = {
      id: offer.sessionId,
      state: 'Connecting',
      slots: new Map([[offer.fromParticipant, { participantId: offer.fromParticipant, displayName: peerName }]]),
      slotCapacity: V1_SLOT_CAPACITY,
    };
    let setupTimer: number | null = null;
    let lostTimer: number | null = null;
    let pc: AppPeerConnection | null = null;
    let stream: MediaStreamLike | null = null;
    let unsubscribe: (() => void) | null = null;
    let remoteSet = false;
    const queuedIce: IceCandidateInit[] = [];
    const clear = (t: number | null): null => {
      if (t !== null) clock.cancel(t);
      return null;
    };
    const finish = (final: 'Ended' | 'Failed', sendHangup: boolean): void => {
      if (session.state === 'Ended' || session.state === 'Failed') return;
      session.state = final;
      if (sendHangup) sendSignal('HANGUP', session.id, offer.fromParticipant, '');
      setupTimer = clear(setupTimer);
      lostTimer = clear(lostTimer);
      unsubscribe?.();
      if (pc !== null) {
        pc.onicecandidate = null;
        pc.onconnectionstatechange = null;
        pc.close();
      }
      cleanupCall();
      for (const track of stream?.getTracks() ?? []) track.stop();
    };
    const fail = (): void => {
      ui.showMessage('Connection failed');
      finish('Failed', true);
    };
    const call: ActiveCall = {
      sessionId: session.id,
      peerId: offer.fromParticipant,
      peerName,
      session,
      pc: null,
      media: null,
      cancelled: false,
      end: () => finish('Ended', true),
    };
    beginCall(call);
    reservedSessionId = null;
    store.setState({ callState: 'Connecting' });
    const addIce = (c: IceCandidateInit): void => {
      if (!remoteSet || pc === null) queuedIce.push(c);
      else void pc.addIceCandidate(c).catch(() => undefined);
    };
    const onSignal = (msg: SignalMessage): void => {
      if (msg.sessionId !== session.id || msg.fromParticipant !== offer.fromParticipant) return;
      if (msg.toParticipant !== selfId) return;
      if (msg.type === 'HANGUP') finish('Ended', false);
      else if (msg.type === 'ICE' && msg.payload !== '') {
        try {
          addIce(JSON.parse(msg.payload) as IceCandidateInit);
        } catch {
          // Malformed candidate: ignore.
        }
      }
    };
    unsubscribe = signaling.onMessage(onSignal);
    for (const m of buffered) onSignal(m);
    setupTimer = clock.schedule(SETUP_TIMEOUT_MS, () => {
      setupTimer = null;
      if (session.state !== 'Connecting') return;
      ui.showMessage('Connection failed');
      if (!buildIceServers(env, latestTurn).some((s) => s.urls.some((u) => /^turns?:/i.test(u)))) {
        ui.showMessage(TURN_HINT);
      }
      finish('Failed', true);
    });
    try {
      await refreshTurn();
      stream = await acquireMedia();
      if (!isCurrent(call)) {
        for (const track of stream?.getTracks() ?? []) track.stop();
        return;
      }
      if (stream === null) {
        ui.showMessage('Microphone unavailable. Cannot answer the call.');
        finish('Failed', true);
        return;
      }
      pc = createPeerConnection({ iceServers: buildIceServers(env, latestTurn) });
      const peer = pc;
      peer.onicecandidate = (ev) => {
        if (ev.candidate !== null) sendSignal('ICE', session.id, offer.fromParticipant, JSON.stringify(ev.candidate));
      };
      peer.onconnectionstatechange = () => {
        const state = peer.connectionState;
        if (state === 'connected') {
          setupTimer = clear(setupTimer);
          lostTimer = clear(lostTimer);
          if (session.state === 'Connecting') session.state = 'Active';
        } else if ((state === 'disconnected' || state === 'failed') && session.state === 'Active') {
          if (lostTimer === null) {
            ui.notify('Connection lost');
            lostTimer = clock.schedule(CONNECTION_LOST_TIMEOUT_MS, () => {
              lostTimer = null;
              if (session.state === 'Active') finish('Ended', true);
            });
          }
        }
      };
      await peer.setRemoteDescription(JSON.parse(offer.payload) as SessionDescription);
      remoteSet = true;
      for (const c of queuedIce.splice(0)) void peer.addIceCandidate(c).catch(() => undefined);
      const answer = await peer.createAnswer();
      await peer.setLocalDescription(answer);
      if (session.state === 'Connecting') {
        sendSignal('ANSWER', session.id, offer.fromParticipant, JSON.stringify(answer));
      }
    } catch {
      if (session.state === 'Connecting' || session.state === 'Active') fail();
    }
  }

  // ---- Caller ID ----
  const callerId = createCallerId({
    selfId,
    signaling,
    clock,
    phoneBook: {
      findByParticipantId: (a) => phoneBookStore.getState().phoneBook.findByParticipantId(a),
      recordMissedCall: (a, t) => phoneBookStore.getState().phoneBook.recordMissedCall(a, t),
    },
    ui: {
      showCallerIdAlert: (name, alert: PendingAlert) =>
        useCallerIdStore.getState().showCallerIdAlert(name, alert),
      dismissCallerIdAlert: (alert) => {
        useCallerIdStore.getState().dismissCallerIdAlert?.(alert);
        if (alert.state !== 'Accepted') earlyIce.delete(alert.sessionId);
      },
    },
    audio: { playHalloweenAlert: () => platform.playHalloweenAlert() },
    answerer: { answerOffer },
  });

  // ---- Signaling routing ----
  const routeMessage = (raw: SignalMessage): void => {
    const parsed = SignalMessageSchema.safeParse(raw);
    if (!parsed.success) return; // invalid messages are ignored (Requirement 28.3)
    const msg = parsed.data;
    if (msg.toParticipant !== selfId) return;
    if (msg.type === 'OFFER') {
      if (current !== null) {
        // Slot full (Requirement 2.5, 2.6): decline the offer and tell the user.
        sendSignal('DECLINE', msg.sessionId, msg.fromParticipant, '');
        const text = reflectorMessage({ kind: 'slot_full' });
        if (text !== null) reflectorStore.getState().show(text);
      } else callerId.onIncomingOffer(msg);
    } else if (msg.type === 'HANGUP') {
      callerId.onCallerCancelled(msg.sessionId);
    } else if (msg.type === 'ICE' && callerId.pending().some((a) => a.sessionId === msg.sessionId)) {
      // The caller's candidates arrive while the alert is still ringing; keep them for the answer.
      const list = earlyIce.get(msg.sessionId) ?? [];
      if (list.length < ALERT_BUFFER_LIMIT) earlyIce.set(msg.sessionId, [...list, msg]);
    }
  };
  let unsubscribeRouter: (() => void) | null = null;
  const unsubscribeStatus: (() => void)[] = [];

  return {
    store,
    signaling,
    callerId,
    whiteboardSync: createWhiteboardSync({
      clock,
      send(msg) {
        const ch = store.getState().whiteboardChannel;
        if (ch !== null && ch.readyState === 'open') ch.send(JSON.stringify(msg));
      },
    }),
    start() {
      void phoneBookStore.getState().load();
      unsubscribeRouter = signaling.onMessage(routeMessage);
      const sync = (): void => {
        store.setState({ signaling: signaling.status, reconnecting: signaling.reconnecting });
        if (signaling.status === 'failed' && signaling.failureReason !== null) {
          ui.showMessage(signaling.failureReason);
        }
      };
      unsubscribeStatus.push(signaling.onStatus(sync));
      unsubscribeStatus.push(
        signaling.onError((e) => ui.notify(e.message)),
      );
      if (env.signalingUrl === undefined) {
        ui.showMessage('Signaling server is not configured (VITE_SIGNALING_URL)');
        return;
      }
      signaling.connect();
      sync();
    },
    stop() {
      current?.end();
      cleanupCall();
      unsubscribeRouter?.();
      for (const u of unsubscribeStatus.splice(0)) u();
      signaling.close();
    },
    startCall,
    hangUp: () => current?.end(),
    transmitChat: (msg) => current?.media?.transmitChat(msg) ?? false,
    setCameraOn(on) {
      store.setState({ cameraOn: on });
      for (const t of lastStream?.getVideoTracks() ?? []) t.enabled = on;
    },
    async selectCamera(deviceId) {
      const call = current;
      const stream = lastStream;
      if (call === null || stream === null || currentSource?.kind === 'file') return;
      try {
        const next = await deps.mediaDevices.getUserMedia({ audio: false, video: { deviceId: { exact: deviceId } } });
        const track = next.getVideoTracks()[0];
        if (track === undefined || !isCurrent(call)) {
          for (const t of next.getTracks()) t.stop();
          return;
        }
        for (const old of stream.getVideoTracks()) {
          stream.removeTrack(old);
          old.stop();
        }
        stream.addTrack(track);
        call.media?.refreshCapture();
        store.setState({ selectedCameraId: deviceId, cameraError: null });
      } catch {
        ui.notify('Could not switch camera');
      }
    },
    async useVideoFile() {
      const file = await (deps.chooseFile ?? chooseVideoFile)();
      if (file === null) return;
      const call = current;
      const seq = ++switchSeq;
      let source: LocalSource;
      try {
        source = await buildFileSource(file);
      } catch (e) {
        // Requirement 1.12, 1.14: keep the previous Local_Source.
        if (seq === switchSeq) {
          store.setState({ sourceMessage: e instanceof Error ? e.message : SOURCE_MESSAGES.unplayable });
        }
        return;
      }
      const stale = seq !== switchSeq || current !== call;
      if (stale || call === null) {
        // No Session (Requirement 1.9): the file was only checked; the next Session builds it again.
        source.close();
        if (!stale) {
          chosenFile = file;
          store.setState({
            localSourceKind: 'file',
            localSourceLabel: file.name,
            sourceMessage: source.error?.message ?? null,
          });
        }
        return;
      }
      if (lastStream === null) {
        source.close();
        return;
      }
      chosenFile = file;
      swapSource(source);
      store.setState({ sourceMessage: source.error?.message ?? null });
    },
    async useCamera() {
      const call = current;
      const seq = ++switchSeq;
      const previousFile = chosenFile;
      chosenFile = null;
      if (call === null) {
        store.setState({ localSourceKind: 'camera', localSourceLabel: null, sourceMessage: null });
        return;
      }
      if (currentSource?.kind === 'camera') return;
      const camera = await acquireCameraStream();
      if (!isCurrent(call) || seq !== switchSeq) {
        for (const t of camera?.getTracks() ?? []) t.stop();
        return;
      }
      if (camera === null) {
        // Keep the file playing rather than going silent.
        chosenFile = previousFile;
        ui.notify('Could not switch to the camera');
        return;
      }
      swapSource(cameraSource(camera));
      store.setState({ sourceMessage: null });
    },
    localSourceLabel: () => store.getState().localSourceLabel,
    now: () => clock.now(),
    pipeline: () => current?.media?.pipeline() ?? null,
  };
}
