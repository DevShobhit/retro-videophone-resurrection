import { windowTitle } from '@rvr/core/desktop';
import { isSaturationEnabled } from '@rvr/core/picture';
import { bandwidthWarning } from '@rvr/core/transmission';
import { useEffect, useRef, useState, type ReactElement } from 'react';
import { useStore, type StoreApi } from 'zustand';
import { Toaster } from './components/ui/sonner';
import { Button } from './components/ui/button';
import type { AppRuntime } from './app/compose';
import type { AppState } from './app/app-store';
import { createDemoAppRuntime } from './demo/demoAppRuntime';
import { clipsModeFromSearch, createRuntime, patternModeFromSearch } from './demo/runtime';
import { ConnectDialog } from './dialogs/ConnectDialog';
import { ReflectorDialog } from './dialogs/ReflectorDialog';
import { Desktop } from './desktop/Desktop';
import { dispatchMenuAction } from './menus/menuActions';
import { MenuBar } from './menus/MenuBar';
import { createAppStore } from './app/app-store';
import { createPhoneBookStore, type PhoneBookState } from './stores/phoneBookStore';
import { useChatStore } from './stores/chatStore';
import { useClipStore } from './stores/clipStore';
import { useDemoStore } from './stores/demoStore';
import { ClipInfoPanel } from './panels/ClipInfoPanel';
import { AudioPanel } from './panels/AudioPanel';
import { CallerIdDialog } from './panels/CallerIdDialog';
import { LocalPanel } from './panels/LocalPanel';
import { PhoneBookPanel } from './panels/PhoneBookPanel';
import { PicturePanel } from './panels/PicturePanel';
import { TalkPanel } from './panels/TalkPanel';
import { TransmissionPanel } from './panels/TransmissionPanel';
import { RestoredVideoPanel } from './panels/RestoredVideoPanel';
import { VideoPanel } from './panels/VideoPanel';
import { participantSelectionStore } from './stores/participantSelectionStore';
import { hiddenStore } from './stores/hiddenStore';
import { useSettingsStore } from './stores/settingsStore';
import { installRemoteWindowBridge } from './stores/remoteWindowBridge';
import { installViewModeBridge } from './stores/viewModeBridge';
import { useTalkStore } from './stores/talkStore';
import { WhiteboardPanel } from './whiteboard/WhiteboardPanel';
import { WindowHost } from './windows/WindowHost';
import { useLayoutStore } from './windows/layoutStore';

interface ViewProps {
  runtime: AppRuntime;
  /** Phone Book store. Defaults to the app-wide IndexedDB store; Demo Mode passes an in-memory one. */
  phoneBookStore?: StoreApi<PhoneBookState>;
}
export interface AppProps {
  /** A ready runtime (tests). Otherwise `createRuntime` builds it the first time it is needed. */
  runtime?: AppRuntime;
  /** Builds the real runtime. Not called while Demo Mode is on from the start. */
  createRuntime?: () => AppRuntime;
}

function useApp<T>(runtime: Pick<AppRuntime, 'store'>, selector: (s: AppState) => T): T {
  return useStore(runtime.store, selector);
}

/** Picture adjust applies as a CSS filter, so a change shows on the next render (Requirement 8.1). */
function usePictureFilter(): string {
  const picture = useSettingsStore((s) => s.picture);
  const colorMode = useSettingsStore((s) => s.colorMode);
  const saturate = isSaturationEnabled(colorMode) ? ` saturate(${picture.saturation / 50})` : '';
  return `brightness(${picture.brightness / 50}) contrast(${picture.contrast / 50})${saturate}`;
}

/** Local video window: the camera (or the demo test pattern) and the send statistics. */
function LocalVideoWindow({ runtime }: ViewProps): ReactElement {
  const stream = useApp(runtime, (s) => s.localStream);
  const cameraOn = useApp(runtime, (s) => s.cameraOn);
  const measured = useApp(runtime, (s) => s.measured);
  const availableKbps = useApp(runtime, (s) => s.availableKbps);
  const reconnecting = useApp(runtime, (s) => s.reconnecting);
  const fpsCap = useSettingsStore((s) => s.fps);
  const kbpsCap = useSettingsStore((s) => s.kbps);
  const filter = usePictureFilter();
  const { openWindow } = useLayoutStore.getState();
  return (
    <div style={{ filter, width: '100%', height: '100%' }} data-testid="video-filter">
      <VideoPanel
        direction="sending"
        stream={cameraOn ? stream : null}
        stats={measured}
        fpsCap={fpsCap}
        kbpsCap={kbpsCap}
        reconnecting={reconnecting}
        bandwidthWarning={availableKbps !== null && bandwidthWarning(availableKbps, kbpsCap)}
        onPictureAdjust={() => openWindow('picture')}
        onTransmission={() => openWindow('transmission')}
      />
    </div>
  );
}

/** Remote video window: the authentic pane (real frames, or the demo test pattern) and the receive statistics. */
function RemoteVideoWindow({ runtime }: ViewProps): ReactElement {
  const panes = useApp(runtime, (s) => s.panes);
  const noSignal = useApp(runtime, (s) => s.noSignal);
  const callState = useApp(runtime, (s) => s.callState);
  const stats = useApp(runtime, (s) => s.receiveStats);
  const localStream = useApp(runtime, (s) => s.localStream);
  const remoteStream = useApp(runtime, (s) => s.remoteStream);
  const reconnecting = useApp(runtime, (s) => s.reconnecting);
  const demo = useDemoStore((s) => s.enabled);
  const fpsCap = useSettingsStore((s) => s.fps);
  const kbpsCap = useSettingsStore((s) => s.kbps);
  const filter = usePictureFilter();
  const peerId = useApp(runtime, (s) => s.participants[0]);
  const hidden = useStore(hiddenStore, (s) => peerId !== undefined && s.hidden.has(peerId));
  // The authentic pane is the one without restoration lag. A hidden participant is never decoded or drawn.
  const frame = hidden ? null : (panes.find((p) => p.lagSec === undefined)?.frame ?? null);
  return (
    <div style={{ filter, width: '100%', height: '100%' }}>
      <VideoPanel
        direction="receiving"
        // Demo Mode shows the test pattern or the remote clip.
        stream={demo && !hidden ? (remoteStream ?? localStream) : null}
        frame={frame}
        stats={stats}
        fpsCap={fpsCap}
        kbpsCap={kbpsCap}
        noSignal={noSignal && callState === 'Active'}
        reconnecting={reconnecting}
        onPictureAdjust={() => useLayoutStore.getState().openWindow('picture')}
      />
    </div>
  );
}

/** Restored video window: the restored pane, its lag, and the fallback and rate-limit indicators. */
function RestoredVideoWindow({ runtime }: ViewProps): ReactElement {
  const panes = useApp(runtime, (s) => s.panes);
  const fallback = useApp(runtime, (s) => s.fallback);
  const rateLimited = useApp(runtime, (s) => s.rateLimited);
  const unavailable = useApp(runtime, (s) => s.restorationUnavailable);
  const localStream = useApp(runtime, (s) => s.localStream);
  const remoteStream = useApp(runtime, (s) => s.remoteStream);
  const demo = useDemoStore((s) => s.enabled);
  const fpsCap = useSettingsStore((s) => s.fps);
  const kbpsCap = useSettingsStore((s) => s.kbps);
  const filter = usePictureFilter();
  // The restored pane is the one with a lag; it holds the authentic frame while the view falls back.
  const pane = panes.find((p) => p.lagSec !== undefined) ?? null;
  return (
    <div style={{ filter, width: '100%', height: '100%' }}>
      <RestoredVideoPanel
        frame={pane?.frame ?? null}
        // Demo Mode falls back to the test pattern, which stands for the live signal.
        stream={demo && fallback ? (remoteStream ?? localStream) : null}
        lagSec={pane?.lagSec ?? null}
        fallback={fallback}
        rateLimited={rateLimited}
        unavailable={unavailable}
        fpsCap={fpsCap}
        kbpsCap={kbpsCap}
        now={() => runtime.now()}
      />
    </div>
  );
}

/** Mounts the lazy whiteboard as soon as a call exists, so the channel listeners are attached early (20.9). */
function WhiteboardWindow({ runtime }: ViewProps): ReactElement {
  const channel = useApp(runtime, (s) => s.whiteboardChannel);
  const focused = useLayoutStore((s) => s.order[s.order.length - 1] === 'whiteboard');
  const [requested, setRequested] = useState(false);
  if (channel === null && !focused && !requested) {
    return (
      <div style={{ padding: 8 }}>
        <button type="button" className="rvr-button" onClick={() => setRequested(true)}>
          <span className="rvr-button-label">Open whiteboard</span>
        </button>
      </div>
    );
  }
  return <WhiteboardPanel sync={runtime.whiteboardSync} channel={channel} />;
}

function StatusBar({ runtime }: ViewProps): ReactElement {
  const selfId = useApp(runtime, (s) => s.selfId);
  const signaling = useApp(runtime, (s) => s.signaling);
  const configured = useApp(runtime, (s) => s.signalingConfigured);
  const reconnecting = useApp(runtime, (s) => s.reconnecting);
  const callState = useApp(runtime, (s) => s.callState);
  const peerName = useApp(runtime, (s) => s.peerName);
  const turnHint = useApp(runtime, (s) => s.turnHint);
  return (
    <header className="sr-only" aria-label="Status">
      <span>
        Your Participant ID: <strong>{selfId}</strong>
      </span>
      <span role="status" aria-label="Signaling status">
        {!configured
          ? 'Signaling not configured'
          : reconnecting
            ? 'Reconnecting to the signaling server…'
            : signaling === 'open'
              ? 'Online'
              : signaling === 'failed'
                ? 'Signaling unavailable'
                : 'Connecting…'}
      </span>
      {callState !== 'None' && (
        <span role="status" aria-label="Call status">
          Call with {peerName ?? 'peer'}: {callState}
        </span>
      )}
      {turnHint && <span role="alert">A TURN server may be required to connect.</span>}
      {callState !== 'None' && (
        <Button type="button" variant="destructive" onClick={() => runtime.hangUp()}>
          Hang up
        </Button>
      )}
    </header>
  );
}

function AppView({ runtime, phoneBookStore }: ViewProps): ReactElement {
  const inputLevel = useApp(runtime, (s) => s.inputLevel);
  const outputLevel = useApp(runtime, (s) => s.outputLevel);
  const measured = useApp(runtime, (s) => s.measured);
  const availableKbps = useApp(runtime, (s) => s.availableKbps);
  const participants = useApp(runtime, (s) => s.participants);
  const selfId = useApp(runtime, (s) => s.selfId);
  const localStream = useApp(runtime, (s) => s.localStream);
  const cameraOn = useApp(runtime, (s) => s.cameraOn);
  const cameras = useApp(runtime, (s) => s.cameras);
  const selectedCameraId = useApp(runtime, (s) => s.selectedCameraId);
  const cameraError = useApp(runtime, (s) => s.cameraError);
  const peerName = useApp(runtime, (s) => s.peerName);
  const sourceLabel = useApp(runtime, (s) => s.localSourceLabel);
  const sourceMessage = useApp(runtime, (s) => s.sourceMessage);
  const demo = useDemoStore((s) => s.enabled);
  useEffect(() => installRemoteWindowBridge(runtime.store), [runtime]);
  return (
    <>
      <StatusBar runtime={runtime} />
      <WindowHost
        onRemoteClose={() => {
          const id = participants[0];
          if (id !== undefined) hiddenStore.getState().hide(id);
          else useLayoutStore.getState().close('remote');
        }}
        participants={participants.map((id) => ({ id, displayName: peerName, transmittingAudio: false }))}
        titles={{
          video: windowTitle('local', { sourceLabel, peerId: selfId }),
          remote: windowTitle('remote', { displayName: peerName, peerId: participants[0] ?? null }),
          restored: windowTitle('restored', { displayName: peerName, peerId: participants[0] ?? null }),
        }}
        panels={{
          video: <LocalVideoWindow runtime={runtime} />,
          remote: <RemoteVideoWindow runtime={runtime} />,
          restored: <RestoredVideoWindow runtime={runtime} />,
          audio: <AudioPanel inputLevel={inputLevel} outputLevel={outputLevel} />,
          talk: (
            <TalkPanel
              selfName={selfId}
              participants={participants}
              transmit={(msg) => runtime.transmitChat(msg)}
              now={() => runtime.now()}
            />
          ),
          local: (
            <LocalPanel
              stream={localStream}
              cameraOn={cameraOn}
              onCameraOnChange={(on) => runtime.setCameraOn(on)}
              cameras={cameras}
              selectedCameraId={selectedCameraId}
              onSelectCamera={(id) => void runtime.selectCamera(id)}
              error={cameraError}
              onUseVideoFile={() => void runtime.useVideoFile()}
              onUseCamera={() => void runtime.useCamera()}
              demo={demo}
              sourceMessage={sourceMessage}
              sourceLabel={sourceLabel}
            />
          ),
          picture: <PicturePanel />,
          transmission: <TransmissionPanel measured={measured} availableKbps={availableKbps} />,
          phonebook: (
            <PhoneBookPanel
              onCall={(c) => void runtime.startCall(c)}
              onClose={() => useLayoutStore.getState().close('phonebook')}
              {...(phoneBookStore ? { store: phoneBookStore } : {})}
            />
          ),
          whiteboard: <WhiteboardWindow runtime={runtime} />,
          clipinfo: <ClipInfoPanel />,
        }}
      />
    </>
  );
}
/** Stand-in store for the menu bar while no runtime exists yet. */
const idleStore = createAppStore('', false);
interface DemoSession {
  runtime: AppRuntime;
  book: StoreApi<PhoneBookState>;
}
/**
 * Owns the runtime. Demo Mode on: the real runtime is hung up and stopped (its signaling closes)
 * and a demo runtime replaces it. Demo Mode off: the demo runtime is disposed, the demo data is
 * cleared and the real runtime starts again.
 */
export function App(props: AppProps): ReactElement {
  const demo = useDemoStore((s) => s.enabled);
  const realRef = useRef<AppRuntime | null>(props.runtime ?? null);
  if (!demo && realRef.current === null && props.createRuntime) {
    realRef.current = props.createRuntime();
  }
  const real = realRef.current;
  const [session, setSession] = useState<DemoSession | null>(null);
  useEffect(() => {
    if (demo || real === null) return;
    real.start();
    return () => real.stop();
  }, [demo, real]);
  useEffect(() => {
    if (!demo) return;
    let cancelled = false;
    let disposeDemo: (() => void) | null = null;
    const realMessages = useChatStore.getState().messages;
    // Demo Mode starts with the speaker muted (Requirement 30.18); leaving it restores the user's choice.
    const realSpeakerMuted = useTalkStore.getState().speakerMuted;
    useTalkStore.getState().setSpeakerMuted(true);
    void createRuntime(true, undefined, {
      clips: clipsModeFromSearch(location.search),
      pattern: patternModeFromSearch(location.search),
    }).then((rt) => {
      if (cancelled) {
        rt.dispose();
        return;
      }
      disposeDemo = () => rt.dispose();
      const book = createPhoneBookStore(rt.phoneBook);
      void book.getState().load();
      useChatStore.setState({ messages: rt.demoParts?.data.chat ?? [] });
      setSession({ runtime: createDemoAppRuntime(rt), book });
    });
    return () => {
      cancelled = true;
      disposeDemo?.();
      useChatStore.setState({ messages: realMessages });
      useTalkStore.getState().setSpeakerMuted(realSpeakerMuted);
      setSession(null);
    };
  }, [demo]);
  useEffect(() => installViewModeBridge(), []);
  const active = demo ? (session?.runtime ?? null) : real;
  const callState = useApp(active ?? { store: idleStore }, (s) => s.callState);
  const open = useLayoutStore((s) => s.open);
  const theme = useSettingsStore((s) => s.theme);
  const viewMode = useSettingsStore((s) => s.viewMode);
  const restorationEnabled = useSettingsStore((s) => s.restorationEnabled);
  const matchedFrame = useSettingsStore((s) => s.matchedFrame);
  const clipStatus = useClipStore((s) => s.status);
  const clipEntries = useClipStore((s) => s.entries);
  const clipRemoteId = useClipStore((s) => s.remoteId);
  const participants = useApp(active ?? { store: idleStore }, (s) => s.participants);
  const peerName = useApp(active ?? { store: idleStore }, (s) => s.peerName);
  const selectedId = participantSelectionStore((s) => s.selected);
  const menuParticipantId = selectedId ?? participants[0] ?? null;
  const selectedHidden = hiddenStore((s) => (menuParticipantId === null ? null : s.hidden.has(menuParticipantId)));
  const hangUp = (): void => {
    active?.hangUp();
  };
  return (
    <>
      <Desktop
        menuBar={
          <MenuBar
            state={{
              openWindows: open,
              theme,
              viewMode,
              restorationEnabled,
              hasSession: callState !== 'None',
              selectedParticipantHidden: selectedHidden,
              selectedParticipantName: menuParticipantId === null
                ? null
                : menuParticipantId === participants[0]
                  ? (peerName ?? menuParticipantId)
                  : menuParticipantId,
              matchedFrame,
              demo,
              clips: { status: clipStatus, entries: clipEntries, remoteId: clipRemoteId },
            }}
            onAction={(id) => dispatchMenuAction(id, {
                hangUp,
                useVideoFile: () => void active?.useVideoFile(),
                useCamera: () => void active?.useCamera(),
                hasSession: () => callState !== 'None',
                onlyParticipantId: () => participants[0] ?? null,
              })}
          />
        }
      >
        {active && (
          <AppView
            key={demo ? 'demo' : 'real'}
            runtime={active}
            {...(demo && session ? { phoneBookStore: session.book } : {})}
          />
        )}
      </Desktop>
      <ConnectDialog onConnect={(c) => void active?.startCall(c)} />
      <ReflectorDialog />
      <CallerIdDialog />
      <Toaster />
    </>
  );
}
