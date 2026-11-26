import { isSaturationEnabled } from '@rvr/core/picture';
import { useEffect, useRef, useState, type ReactElement } from 'react';
import { useStore, type StoreApi } from 'zustand';
import { Toaster } from './components/ui/sonner';
import { Label } from './components/ui/label';
import { Switch } from './components/ui/switch';
import { Button } from './components/ui/button';
import type { AppRuntime } from './app/compose';
import type { AppState } from './app/app-store';
import { createDemoAppRuntime } from './demo/demoAppRuntime';
import { createRuntime } from './demo/runtime';
import { ReflectorDialog } from './dialogs/ReflectorDialog';
import { Desktop } from './desktop/Desktop';
import { dispatchMenuAction } from './menus/menuActions';
import { MenuBar } from './menus/MenuBar';
import { createAppStore } from './app/app-store';
import { createPhoneBookStore, type PhoneBookState } from './stores/phoneBookStore';
import { useChatStore } from './stores/chatStore';
import { useDemoStore } from './stores/demoStore';
import { AudioPanel } from './panels/AudioPanel';
import { CallerIdDialog } from './panels/CallerIdDialog';
import { LocalPanel } from './panels/LocalPanel';
import { PhoneBookPanel } from './panels/PhoneBookPanel';
import { PicturePanel } from './panels/PicturePanel';
import { TalkPanel } from './panels/TalkPanel';
import { TransmissionPanel } from './panels/TransmissionPanel';
import { VideoPanel } from './panels/VideoPanel';
import { useSettingsStore } from './stores/settingsStore';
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

/** Switch that turns AI restoration on or off (Requirement 13.8, 18.5). */
function RestorationToggle(): ReactElement {
  const on = useSettingsStore((s) => s.restorationEnabled);
  const set = useSettingsStore((s) => s.setRestorationEnabled);
  return (
    <div className="flex items-center gap-2 px-2 pt-2">
      <Switch id="rvr-restoration" checked={on} onCheckedChange={set} aria-label="AI restoration" />
      <Label htmlFor="rvr-restoration">AI restoration</Label>
    </div>
  );
}

function VideoWindow({ runtime }: ViewProps): ReactElement {
  const panes = useApp(runtime, (s) => s.panes);
  const fallback = useApp(runtime, (s) => s.fallback);
  const rateLimited = useApp(runtime, (s) => s.rateLimited);
  const unavailable = useApp(runtime, (s) => s.restorationUnavailable);
  const noSignal = useApp(runtime, (s) => s.noSignal);
  const callState = useApp(runtime, (s) => s.callState);
  const picture = useSettingsStore((s) => s.picture);
  const colorMode = useSettingsStore((s) => s.colorMode);
  // Picture adjust applies as a CSS filter, so a change shows on the next render (Requirement 8.1).
  const saturate = isSaturationEnabled(colorMode) ? ` saturate(${picture.saturation / 50})` : '';
  const filter = `brightness(${picture.brightness / 50}) contrast(${picture.contrast / 50})${saturate}`;
  return (
    <div>
      <RestorationToggle />
      <div style={{ filter }} data-testid="video-filter">
        <VideoPanel
          panes={panes}
          fallback={fallback}
          rateLimited={rateLimited}
          restorationUnavailable={unavailable}
          noSignal={noSignal && callState === 'Active'}
        />
      </div>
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
      <div className="p-2">
        <Button type="button" onClick={() => setRequested(true)}>
          Open whiteboard
        </Button>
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
        Your address: <strong>{selfId}</strong>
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
  return (
    <>
      <StatusBar runtime={runtime} />
      <WindowHost
        panels={{
          video: <VideoWindow runtime={runtime} />,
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
            />
          ),
          picture: <PicturePanel />,
          transmission: <TransmissionPanel measured={measured} availableKbps={availableKbps} />,
          phonebook: (
            <PhoneBookPanel
              onCall={(c) => void runtime.startCall(c)}
              {...(phoneBookStore ? { store: phoneBookStore } : {})}
            />
          ),
          whiteboard: <WhiteboardWindow runtime={runtime} />,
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
    void createRuntime(true).then((rt) => {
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
      setSession(null);
    };
  }, [demo]);
  const active = demo ? (session?.runtime ?? null) : real;
  const callState = useApp(active ?? { store: idleStore }, (s) => s.callState);
  const open = useLayoutStore((s) => s.open);
  const theme = useSettingsStore((s) => s.theme);
  const viewMode = useSettingsStore((s) => s.viewMode);
  const restorationEnabled = useSettingsStore((s) => s.restorationEnabled);
  const matchedFrame = useSettingsStore((s) => s.matchedFrame);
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
              matchedFrame,
              demo,
            }}
            onAction={(id) => dispatchMenuAction(id, { hangUp })}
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
      <ReflectorDialog />
      <CallerIdDialog />
      <Toaster />
    </>
  );
}
