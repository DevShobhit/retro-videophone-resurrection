import type { Clock } from '@rvr/core/clock';
import { buildIceServers, type IceEnv, type IceServerConfig } from '@rvr/core/ice';
import { SignalMessageSchema, type SignalMessage } from '@rvr/contracts/signaling';

export const V1_SLOT_CAPACITY = 1;
export const SETUP_TIMEOUT_MS = 30_000;
export const CONNECTION_LOST_TIMEOUT_MS = 10_000;

export type SessionState =
  | 'Idle'
  | 'Offering'
  | 'Ringing'
  | 'Connecting'
  | 'Active'
  | 'Ended'
  | 'Failed';

export interface ParticipantSlot {
  participantId: string;
  displayName: string;
}

export interface Session {
  id: string;
  state: SessionState;
  slots: Map<string, ParticipantSlot>;
  /** v1 = 1. Raising it is the only change needed for group calls. */
  slotCapacity: number;
}

export type AddSlotResult = { ok: true } | { ok: false; error: 'SLOT_FULL' };

export interface Contact {
  participantId: string;
  displayName?: string;
}

// ---- Injectable dependencies (minimal interfaces) ----

/**
 * Minimal signaling interface. Task 13.3 implements the real client (reconnection,
 * validation of incoming frames); this task only needs send and a subscription.
 */
export interface SessionSignaling {
  send(msg: SignalMessage): void;
  /** Returns an unsubscribe function. Messages are already schema-validated by the client. */
  onMessage(handler: (msg: SignalMessage) => void): () => void;
}

export interface SessionDescription {
  type: 'offer' | 'answer' | 'pranswer' | 'rollback';
  sdp?: string;
}

export interface IceCandidateInit {
  candidate?: string;
  sdpMid?: string | null;
  sdpMLineIndex?: number | null;
}

export type PeerConnectionState =
  | 'new'
  | 'connecting'
  | 'connected'
  | 'disconnected'
  | 'failed'
  | 'closed';

/** Subset of RTCPeerConnection used here. */
export interface PeerConnectionLike {
  createOffer(): Promise<SessionDescription>;
  setLocalDescription(desc: SessionDescription): Promise<void>;
  setRemoteDescription(desc: SessionDescription): Promise<void>;
  addIceCandidate(candidate: IceCandidateInit): Promise<void>;
  addTrack(track: MediaTrackLike, stream: MediaStreamLike): void;
  close(): void;
  onicecandidate: ((ev: { candidate: IceCandidateInit | null }) => void) | null;
  onconnectionstatechange: (() => void) | null;
  readonly connectionState: PeerConnectionState;
}

export interface PeerConnectionConfig {
  iceServers: IceServerConfig[];
}
export type PeerConnectionFactory = (config: PeerConnectionConfig) => PeerConnectionLike;

export interface MediaTrackLike {
  stop(): void;
}
export interface MediaStreamLike {
  getTracks(): MediaTrackLike[];
}
export interface MediaDevicesLike {
  getUserMedia(constraints: { audio: boolean; video: boolean }): Promise<MediaStreamLike>;
}

export interface RestorationPipelineLike {
  stop(): void;
}

export interface SessionUi {
  showMessage(text: string): void;
  notify(text: string): void;
}

export interface SessionManagerDeps {
  selfId: string;
  selfDisplayName?: string;
  signaling: SessionSignaling;
  createPeerConnection: PeerConnectionFactory;
  mediaDevices: MediaDevicesLike;
  clock: Clock;
  restorationPipeline: RestorationPipelineLike;
  ui: SessionUi;
  iceEnv: IceEnv;
  /** TURN entry from `GET /ice`, or null when the server has none. */
  runtimeTurn: IceServerConfig | null;
  newSessionId(): string;
}

export interface SessionManager {
  startCall(contact: Contact): Promise<Session>;
  addSlot(session: Session, participantId: string, displayName?: string): AddSlotResult;
  onSetupTimeout(session: Session): void;
  onConnectionLost(session: Session): void;
  endSession(session: Session): void;
}

interface Runtime {
  pc: PeerConnectionLike | null;
  stream: MediaStreamLike | null;
  setupTimer: number | null;
  lostTimer: number | null;
  unsubscribe: (() => void) | null;
}

const hasTurn = (servers: IceServerConfig[]): boolean =>
  servers.some((s) => s.urls.some((u) => /^turns?:/i.test(u)));

export function createSessionManager(deps: SessionManagerDeps): SessionManager {
  const { clock, ui, signaling } = deps;
  const runtimes = new Map<Session, Runtime>();

  const iceServers = (): IceServerConfig[] => buildIceServers(deps.iceEnv, deps.runtimeTurn);

  const clearTimer = (rt: Runtime, key: 'setupTimer' | 'lostTimer'): void => {
    const handle = rt[key];
    if (handle !== null) clock.cancel(handle);
    rt[key] = null;
  };

  const sendToSlots = (session: Session, type: SignalMessage['type'], payload: string): void => {
    for (const pid of session.slots.keys()) {
      signaling.send({
        type,
        sessionId: session.id,
        fromParticipant: deps.selfId,
        toParticipant: pid,
        payload,
        ...(deps.selfDisplayName !== undefined ? { displayName: deps.selfDisplayName } : {}),
      });
    }
  };

  /** Closes the peer connection, stops the pipeline and releases camera and microphone. */
  const release = (session: Session, finalState: 'Ended' | 'Failed'): void => {
    const rt = runtimes.get(session);
    session.state = finalState;
    if (rt === undefined) return;
    runtimes.delete(session);
    clearTimer(rt, 'setupTimer');
    clearTimer(rt, 'lostTimer');
    rt.unsubscribe?.();
    if (rt.pc !== null) {
      rt.pc.onicecandidate = null;
      rt.pc.onconnectionstatechange = null;
      rt.pc.close();
    }
    deps.restorationPipeline.stop();
    for (const track of rt.stream?.getTracks() ?? []) track.stop();
  };

  const finish = (session: Session, finalState: 'Ended' | 'Failed'): void => {
    if (session.state === 'Ended' || session.state === 'Failed') return;
    if (runtimes.has(session)) sendToSlots(session, 'HANGUP', '');
    release(session, finalState);
  };

  const acquireMedia = async (): Promise<MediaStreamLike | null> => {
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
  };

  const onPeerState = (session: Session, rt: Runtime): void => {
    const pc = rt.pc;
    if (pc === null) return;
    const state = pc.connectionState;
    if (state === 'connected') {
      if (session.state === 'Connecting' || session.state === 'Offering') {
        clearTimer(rt, 'setupTimer');
        session.state = 'Active';
      } else if (session.state === 'Active') {
        clearTimer(rt, 'lostTimer');
      }
    } else if (state === 'disconnected' || state === 'failed') {
      if (session.state === 'Active') manager.onConnectionLost(session);
    }
  };

  const handleSignal = (session: Session, rt: Runtime, msg: SignalMessage): void => {
    if (msg.sessionId !== session.id || !session.slots.has(msg.fromParticipant)) return;
    if (msg.toParticipant !== deps.selfId) return;
    const pc = rt.pc;
    try {
      switch (msg.type) {
        case 'ANSWER':
          if (session.state === 'Offering' && pc !== null) {
            session.state = 'Connecting';
            void pc.setRemoteDescription(JSON.parse(msg.payload) as SessionDescription);
          }
          break;
        case 'ICE':
          if (pc !== null && msg.payload !== '') {
            void pc.addIceCandidate(JSON.parse(msg.payload) as IceCandidateInit);
          }
          break;
        case 'DECLINE':
          if (session.state === 'Offering') {
            ui.showMessage('Call declined');
            release(session, 'Ended');
          }
          break;
        case 'HANGUP':
          release(session, 'Ended');
          break;
        default:
          break;
      }
    } catch {
      // Malformed peer payload: ignore the message.
    }
  };

  const manager: SessionManager = {
    async startCall(contact) {
      const session: Session = {
        id: deps.newSessionId(),
        state: 'Idle',
        slots: new Map(),
        slotCapacity: V1_SLOT_CAPACITY,
      };
      const added = manager.addSlot(session, contact.participantId, contact.displayName);
      if (!added.ok) throw new Error(added.error);
      const rt: Runtime = {
        pc: null,
        stream: null,
        setupTimer: null,
        lostTimer: null,
        unsubscribe: null,
      };
      runtimes.set(session, rt);
      session.state = 'Offering';
      // The 30 s setup window starts when the offer is made (Requirement 1.5).
      rt.setupTimer = clock.schedule(SETUP_TIMEOUT_MS, () => manager.onSetupTimeout(session));
      rt.unsubscribe = signaling.onMessage((m) => {
        if (runtimes.get(session) === rt && SignalMessageSchema.safeParse(m).success) {
          handleSignal(session, rt, m);
        }
      });
      try {
        rt.stream = await acquireMedia();
        if (rt.stream === null) {
          ui.showMessage('Microphone unavailable. Cannot start the call.');
          release(session, 'Failed');
          return session;
        }
        if (runtimes.get(session) !== rt) {
          // Ended or timed out while waiting for permissions.
          for (const track of rt.stream.getTracks()) track.stop();
          return session;
        }
        const pc = deps.createPeerConnection({ iceServers: iceServers() });
        rt.pc = pc;
        for (const track of rt.stream.getTracks()) pc.addTrack(track, rt.stream);
        pc.onicecandidate = (ev) => {
          if (ev.candidate !== null) sendToSlots(session, 'ICE', JSON.stringify(ev.candidate));
        };
        pc.onconnectionstatechange = () => onPeerState(session, rt);
        const offer = await pc.createOffer();
        await pc.setLocalDescription(offer);
        if (runtimes.get(session) !== rt) return session;
        sendToSlots(session, 'OFFER', JSON.stringify(offer));
      } catch {
        if (runtimes.get(session) === rt) {
          ui.showMessage('Connection failed');
          release(session, 'Failed');
        }
      }
      return session;
    },

    addSlot(session, participantId, displayName) {
      if (session.slots.size >= session.slotCapacity) return { ok: false, error: 'SLOT_FULL' };
      session.slots.set(participantId, {
        participantId,
        displayName: displayName ?? participantId,
      });
      return { ok: true };
    },

    onSetupTimeout(session) {
      if (session.state !== 'Offering' && session.state !== 'Connecting') return;
      ui.showMessage('Connection failed');
      if (!hasTurn(iceServers())) ui.showMessage('A TURN server may be required');
      finish(session, 'Failed');
    },

    onConnectionLost(session) {
      if (session.state !== 'Active') return;
      const rt = runtimes.get(session);
      if (rt === undefined || rt.lostTimer !== null) return;
      ui.notify('Connection lost');
      rt.lostTimer = clock.schedule(CONNECTION_LOST_TIMEOUT_MS, () => {
        rt.lostTimer = null;
        if (session.state === 'Active') manager.endSession(session);
      });
    },

    endSession(session) {
      finish(session, 'Ended');
    },
  };
  return manager;
}
