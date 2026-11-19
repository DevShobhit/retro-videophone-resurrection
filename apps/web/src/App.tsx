import { isSaturationEnabled } from '@rvr/core/picture';
import { useEffect, useState, type ReactElement } from 'react';
import { useStore } from 'zustand';
import { Toaster } from './components/ui/sonner';
import { Label } from './components/ui/label';
import { Switch } from './components/ui/switch';
import { Button } from './components/ui/button';
import type { AppRuntime } from './app/compose';
import type { AppState } from './app/app-store';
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

export interface AppProps {
  runtime: AppRuntime;
}

function useApp<T>(runtime: AppRuntime, selector: (s: AppState) => T): T {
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

function VideoWindow({ runtime }: AppProps): ReactElement {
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
function WhiteboardWindow({ runtime }: AppProps): ReactElement {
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

function StatusBar({ runtime }: AppProps): ReactElement {
  const selfId = useApp(runtime, (s) => s.selfId);
  const signaling = useApp(runtime, (s) => s.signaling);
  const configured = useApp(runtime, (s) => s.signalingConfigured);
  const reconnecting = useApp(runtime, (s) => s.reconnecting);
  const callState = useApp(runtime, (s) => s.callState);
  const peerName = useApp(runtime, (s) => s.peerName);
  const turnHint = useApp(runtime, (s) => s.turnHint);
  return (
    <header className="flex flex-wrap items-center gap-3 p-2" aria-label="Status">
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

export function App({ runtime }: AppProps): ReactElement {
  useEffect(() => {
    runtime.start();
    return () => runtime.stop();
  }, [runtime]);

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
    <div style={{ display: 'flex', flexDirection: 'column', height: '100vh' }}>
      <StatusBar runtime={runtime} />
      <main style={{ flex: 1, minHeight: 0 }}>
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
            phonebook: <PhoneBookPanel onCall={(c) => void runtime.startCall(c)} />,
            whiteboard: <WhiteboardWindow runtime={runtime} />,
          }}
        />
      </main>
      <CallerIdDialog />
      <Toaster />
    </div>
  );
}
