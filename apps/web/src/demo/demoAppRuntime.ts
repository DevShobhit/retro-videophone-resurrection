import { createWhiteboardSync } from '../whiteboard/sync';
import { createAppStore } from '../app/app-store';
import type { AppRuntime } from '../app/compose';
import type { Runtime } from './runtime';
import type { RestoredViewState } from './demoRestoration';
import { DEMO_LOCAL_ID, DEMO_REMOTE_ID } from './demoData';
/** Fictional link capacity. Far above any send rate the demo shows, so no low-bandwidth warning appears. */
export const DEMO_AVAILABLE_KBPS = 10_000;

type DemoParts = NonNullable<Runtime['demoParts']>;
/** The remote window shows the clip after the retro encode, the test pattern when no clip plays. */
function remoteStreamFor(parts: DemoParts, clip: MediaStream | null): MediaStream {
  return clip === null ? parts.pattern.stream : (parts.degrade?.stream ?? clip);
}

/**
 * The AppRuntime shape for Demo Mode. Its store holds fictional values from the demo runtime
 * and every method is local: no signaling, no peer connection, no network (Requirement 30.7).
 */
export function createDemoAppRuntime(demo: Runtime): AppRuntime {
  const parts = demo.demoParts;
  if (parts === null) throw new Error('createDemoAppRuntime needs a demo runtime');
  const peer = parts.data.participants.find((p) => p.id === DEMO_REMOTE_ID);
  const first = parts.data.stats[0];
  const store = createAppStore(DEMO_LOCAL_ID, true);
  store.setState({
    signaling: 'open',
    callState: 'Active',
    peerName: peer?.displayName ?? null,
    participants: [DEMO_REMOTE_ID],
    localStream: parts.clips?.streams.local ?? parts.pattern.stream,
    remoteStream: remoteStreamFor(parts, parts.clips?.streams.remote ?? null),
    measured: first ? { fps: first.local.fps ?? 0, kbps: first.local.kbps ?? 0 } : null,
    receiveStats: first ? { fps: first.remote.fps ?? 0, kbps: first.remote.kbps ?? 0 } : null,
    availableKbps: DEMO_AVAILABLE_KBPS,
  });
  // The fake restored view (scripted lag, then fallback) feeds the restored window through the
  // same store fields the real pipeline uses. While it falls back the window shows the test pattern.
  const showRestored = (r: RestoredViewState): void => {
    store.setState({
      panes: r.frame
        ? [{ label: r.fallback ? 'fallback' : 'delayed', frame: r.frame, lagSec: r.lagSec ?? 0 }]
        : [],
      fallback: r.fallback,
    });
  };
  // A ready clip replaces the test pattern in its window; a failed clip falls back to the pattern.
  parts.clips?.subscribe((streams) => {
    store.setState({
      localStream: streams.local ?? parts.pattern.stream,
      remoteStream: remoteStreamFor(parts, streams.remote),
    });
  });
  // Measured fps of the authentic clip path replaces the seeded value; the other numbers stay seeded.
  parts.degrade?.subscribe((fps) => {
    if (parts.clips?.streams.remote == null) return;
    const kbps = store.getState().receiveStats?.kbps ?? 0;
    store.setState({ receiveStats: { fps, kbps } });
  });
  // The VU meter shows the real output level of the authentic voice.
  parts.audio?.onLevel((output) => store.setState({ outputLevel: output }));
  showRestored(parts.restored.state);
  parts.restored.subscribe(showRestored);
  return {
    store,
    signaling: demo.signaling,
    callerId: {
      onIncomingOffer: () => null,
      onCallerCancelled: () => undefined,
      pending: () => [],
    },
    whiteboardSync: createWhiteboardSync({ clock: parts.clock, send: () => undefined }),
    start: () => undefined,
    stop: () => undefined,
    // Connect and the Phone Book Call action start a simulated call that is already Active.
    async startCall(contact) {
      store.setState({ callState: 'Active', peerName: contact.name, participants: [contact.participantId] });
    },
    hangUp: () => store.setState({ callState: 'None', peerName: null, participants: [] }),
    transmitChat: () => true,
    setCameraOn: (on) => store.setState({ cameraOn: on }),
    selectCamera: async () => undefined,
    // Demo Mode keeps the Camera_Source; "Use Video File..." is disabled there (Requirement 1.17).
    useVideoFile: async () => undefined,
    useCamera: async () => undefined,
    localSourceLabel: () => null,
    now: () => parts.clock.now(),
    pipeline: () => null,
  };
}
