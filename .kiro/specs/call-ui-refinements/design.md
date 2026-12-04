# Design Document

## Overview

This feature changes six areas of the Videophone_App, plus two cross-cutting refinements (Decision 7: Participant ID wording; Decision 8: Text_Button padding): a Video_File_Source joins the Camera_Source as a Local_Source, the Remote_Window exists only for the duration of a call, a caller can hide and show a remote participant's video from the Participant_List, the Lurkers controls are removed, the Phone_Book is simplified to Name and Participant_ID, and the Halloween_Theme gets its own Sprite artwork. It extends `.kiro/specs/retro-videophone-resurrection` (Properties 1–67) and `.kiro/specs/server-security-hardening` (Properties 68–80); this design's properties are numbered from 81 (81–99).

The feature touches:

- `apps/web/src/app/{types.ts, browser-platform.ts, call-media.ts, compose.ts}` — the `LocalMediaSource` abstraction and live track replacement.
- `apps/web/src/panels/{LocalPanel.tsx, VideoPanel.tsx, AudioPanel.tsx, ParticipantListPanel.tsx, PhoneBookPanel.tsx}` — UI for the new controls and the removed ones.
- `apps/web/src/windows/{layoutStore.ts, WindowHost.tsx, RndWindow.tsx}` and `apps/web/src/stores/viewModeBridge.ts` — call-scoped Remote_Window.
- `apps/web/src/stores/` — a new `hiddenStore.ts`, changes to `phoneBookStore.ts`.
- `apps/web/src/menus/{menuModel.ts, menuActions.ts}` — two Edit items, one Participants item.
- `apps/web/src/phone-book/{validation.ts, idb-store.ts}` — the `Contact` shape and the schema migration.
- `apps/web/src/ui/{sprites.ts, PixelSprite.tsx}` and a new `apps/web/src/ui/halloweenSprites.ts` — theme-dependent Sprite selection.
- `packages/core/src/desktop.ts` — `parsePeerId` reuse (unchanged), `participantRows` without Lurkers, call-scoped window helpers.
- `apps/web/e2e/` — updated specs, new fixture, regenerated baselines.
- `apps/web/src/{App.tsx, dialogs/ConnectDialog.tsx}` and the tests and e2e specs that match their strings — Participant ID wording.
- `apps/web/src/styles/mac-controls.css`, the panel and dialog CSS files, `packages/core/src/theme.ts`, and the button call sites — Text_Button padding.
- `.kiro/steering/ui.md` — updated per Requirement 8.

### Why these boundaries

The existing architecture already separates pure logic (`packages/core`) from browser bindings (`MediaPlatform`, `browser-platform.ts`) and from React views (panels). Every new behavior fits an existing seam:

- The Local_Source choice is new *state*, not a new media pipeline: `call-media.ts` already owns `capture`, `codec`, and the LPC-10 `audio` handle keyed off a single `MediaStream`. Switching sources means swapping the tracks of that stream and calling `refreshCapture()`, which `compose.ts` already does for `selectCamera`.
- The call-scoped Remote_Window is a layout concern: `layoutStore.ts` already opens/closes windows (`applyViewMode`) from call state signals; the Remote_Window gets the same treatment, driven by `callState` transitions instead of `viewMode`.
- Hide/show is view state over existing participants, not a session concept: a new tiny store (no persistence) maps participant id to hidden, and the rendering path (`RemoteVideoWindow` in `App.tsx`, `onRemoteFrame` in `call-media.ts`) is gated by it.
- Removing Lurkers and simplifying the Phone_Book are subtractive UI and schema changes with no new abstraction.
- Theme-dependent Sprites add one lookup layer (`spriteFor`) in front of the existing flat `Sprite` constants; no component changes which Sprite type it draws, only which value it is given.

## Decision 1: `LocalMediaSource` and the Video_File_Source

### Abstraction

```typescript
// apps/web/src/app/local-source.ts
export type LocalSourceKind = 'camera' | 'file';

export interface LocalSourceError {
  /** Which Source_Message to show (Requirement 1.12–1.15). */
  kind: 'unplayable' | 'no-audio' | 'no-video' | 'stopped';
  message: string;
}

export interface LocalSource {
  readonly kind: LocalSourceKind;
  /** Display name for the Local_Window title strip (file name, or null for the camera). */
  readonly label: string | null;
  readonly stream: MediaStream;
  /** Non-null once this source has reported its terminal error (Requirement 1.12, 1.14). */
  readonly error: LocalSourceError | null;
  /** Releases the file, the object URL, and the hidden video element. No-op for the camera. */
  close(): void;
}

export interface LocalSourceDeps {
  /** Acquires `{ audio: true, video: true }`, with the audio-only fallback (existing `acquireMedia`). */
  acquireCamera(): Promise<MediaStream | null>;
  /** Called when file playback fails after it became the Local_Source (Requirement 1.15). */
  onPlaybackFailed(): void;
}

/** Opens the browser's file chooser restricted to video files; null if the caller cancelled it. */
export function chooseVideoFile(): Promise<File | null>;

/**
 * Builds the Video_File_Source from a chosen file: an object URL, a hidden muted looping
 * `<video>`, and `canvas.captureStream()` for video. Audio comes from the file's own
 * `HTMLMediaElement.captureStream()` audio track (the same approach as `demoAudio.ts`'s
 * `captureAudio`, which already established that a muted element still yields a usable
 * `captureStream()` audio track while a `MediaElementAudioSourceNode` on a muted element is
 * silent). Resolves once the first frame is decoded, or rejects per Requirement 1.12–1.14.
 */
export function createVideoFileSource(file: File, deps: LocalSourceDeps): Promise<LocalSource>;
```

`createVideoFileSource` reuses the `clipSource.ts` pattern directly:

1. `URL.createObjectURL(file)` — never a network request (Requirement 1.4); revoked in `close()` and also when a new file replaces the previous one, matching `clipSource.ts`'s teardown of `video.src`/`stream.getTracks()`.
2. A hidden (`hidden = true`), muted, `loop = true`, `playsInline = true` `<video>` element, same as `clipSource.ts`'s `video`. Muted keeps it inside the browser's autoplay policy without a user gesture beyond the file-chooser interaction that just happened.
3. A `<canvas>` sized to the frame codec's capture resolution (`RESOLUTION.High_Res`, matching `createCapture` in `browser-platform.ts`) drawn every frame with `imageSmoothingEnabled = false`; `canvas.captureStream()` is the video track handed to the rest of the pipeline. This mirrors `clipSource.ts` exactly, so the same "draw once before resolving" trick guarantees the capture path never sees a blank frame.
4. Audio: `video.captureStream().getAudioTracks()`. If empty, the source still resolves (Requirement 1.13: video is still sent) but synthesizes silence by adding a `MediaStreamTrack` from a `ctx.createMediaStreamDestination()` fed by a zero-gain oscillator — reusing nothing new; this is the same "no audio track" fallback `call-media.ts` already tolerates today (`stream.getAudioTracks().length > 0` is already checked before `startAudio` is called), so criterion 1.13 needs no special casing in `call-media.ts` beyond that existing guard. The reported `LocalSourceError('no-audio', …)` is purely informational for the Source_Message.
5. Error paths map directly to the glossary's four Source_Messages:
   - The browser's `error` event on the `<video>` before `loadeddata` → `unplayable` (1.12); the caller object URL is revoked and the promise rejects, so `compose.ts` keeps the previous `LocalSource`.
   - `loadeddata` fires but `getVideoTracks()` is empty → `no-video` (1.14); same rejection path.
   - `getAudioTracks()` is empty at `loadeddata` → `no-audio` (1.13); the promise still resolves.
   - Any later `error`/`stalled` event, or the element pausing unexpectedly, once this source is already the active one → `deps.onPlaybackFailed()` is called (1.15), which `compose.ts` wires to fall back to the Camera_Source (or, if the camera also fails, to PS 7.4's existing silence-and-error path — `acquireMedia` already returns `null` in that case).

### Composition root wiring

```typescript
// apps/web/src/app/compose.ts (additions)
export interface AppRuntime {
  // ...existing members
  /** Opens the file chooser and switches to the Video_File_Source (Requirement 1.2–1.3). */
  useVideoFile(): Promise<void>;
  /** Switches back to the Camera_Source (Requirement 1.8). */
  useCamera(): Promise<void>;
  /** 'camera' | 'file', and the file name when applicable (Requirement 1.11). */
  localSourceLabel(): string | null;
}
```

`createAppRuntime` keeps one `LocalSource | null` (`currentSource`) alongside the existing `lastStream`. Switching sources:

1. Build the new `LocalSource` (acquire the camera, or `createVideoFileSource`).
2. If no call is active (Requirement 1.9): close the old source, set `lastStream` to the new one's stream, update `store` (`localStream`, `cameraOn`, a new `localSourceLabel` field), done.
3. If a call is active (Requirement 1.10): for each of the two tracks (audio, video) on the current `RTCPeerConnection`'s `getSenders()`, call `sender.replaceTrack(newTrack)`. `call-media.ts`'s media pipeline (`capture`, LPC-10 `audio`) is **not** torn down and rebuilt — only `refreshCapture()` is called so `CaptureSource.refresh(stream)` re-points its hidden `<video>` at the new stream (this already exists for camera switching) and a new `CallMedia.refreshCapture()`-sibling call, `refreshAudioSource(stream)` (new, symmetrical), re-points the Web Audio `MediaStreamSource` feeding the LPC-10 encoder. `RTCPeerConnection.addTrack`/tracks are presently no-ops in this app (`pc.addTrack = () => undefined`; media travels over data channels, not WebRTC media tracks — see `createPeerConnection` in `compose.ts`), so "replace track" here means replacing the `MediaStreamTrack` objects on the shared `MediaStream` that `capture` and `audio` read from, exactly as `selectCamera` already does for the video track; this design extends that same mechanism to the audio track and folds it into a named operation so Requirement 1.10's "without renegotiating the Peer_Connection" is trivially true — there is no renegotiation path to begin with, because the SDP never references these tracks.
4. Close the previous `LocalSource.close()` only after the swap succeeds, so a failed file load keeps transmitting the old source without dropping a frame (Requirement 7.2).

`refreshAudioSource` is added to `CallMedia`:

```typescript
// apps/web/src/app/call-media.ts (addition to the CallMedia interface)
export interface CallMedia {
  // ...existing members
  /** Re-points the LPC-10 input after the local audio track changed (Requirement 1.10). */
  refreshAudioSource(stream: MediaStream): void;
}
```

Internally this calls a new `AudioHandle.refresh(stream)` member that `browser-platform.ts`'s `startAudio` implements by disconnecting the old `MediaStreamSource` and creating a new one from the replacement stream, reconnecting it to the existing `micGain`/`analyser` graph — the mute, gain, and PTT wiring (`GainNode`, `AnalyserNode`) stay untouched, which is exactly Requirement 1.16 ("mute, gain, and PTT apply to the file audio the same way").

### Local_Window changes

`LocalPanel.tsx` gains two controls next to "Camera on": a "Use Video File..." button (opens the native `<input type="file" accept="video/*">`, wired through `chooseVideoFile()`) and a "Use Camera and Microphone" button, mutually exclusive with the current state, both delegating to `runtime.useVideoFile()` / `runtime.useCamera()`. The title strip of the Local_Window (drawn by `windowTitle('local', …)` in `WindowHost.tsx`) is extended: `windowTitle` already falls back through displayName → peerId → `"CU-SeeMe User"`; a new optional `sourceLabel` parameter inserted ahead of that chain shows the file name while the Video_File_Source is active (Requirement 1.11), with no change to the remote/restored title paths.

The Edit menu (`menuModel.ts`) gains two `act(...)` items:

```typescript
act('edit.useFile', 'Use Video File...', ACTION_USE_VIDEO_FILE, !state.demo, 'Not available in Demo Mode'),
act('edit.useCamera', 'Use Camera and Microphone', ACTION_USE_CAMERA),
```

`menuActions.ts` wires `ACTION_USE_VIDEO_FILE` to `ctx.useVideoFile()` and `ACTION_USE_CAMERA` to `ctx.useCamera()`, both added to `MenuContext` next to `hangUp`.

### Demo Mode (Requirement 1.17)

Demo Mode already supplies the local video window from `parts.pattern.stream` / `parts.clips?.streams.local` (see `demoAppRuntime.ts`); the Video_File_Source is a real-runtime-only concept. `menuModel.ts`'s Edit menu item is disabled whenever `state.demo` is true (shown above), and `createDemoAppRuntime` never exposes `useVideoFile`; `App.tsx`'s demo runtime mapping (`createDemoAppRuntime`) implements the two methods as no-ops so the interface stays uniform:

```typescript
useVideoFile: async () => undefined, // disabled in the UI; defensive no-op
useCamera: async () => undefined,
```

Leaving Demo Mode never changes the real runtime's `LocalSource` (it was never touched), satisfying "leave the Local_Source at the Camera_Source when Demo Mode is switched off" trivially — the real runtime's source was camera all along unless the caller had explicitly chosen a file before entering Demo Mode, in which case it is preserved, matching "Demo Mode makes no network request... and writes nothing to IndexedDB" (Requirement 7.3) since nothing about the real runtime's local source state is Demo-Mode-reachable.

### Frame codec and LPC-10 paths unchanged (Requirement 1.5, 1.6, 7.1, 7.4)

Because the Video_File_Source only replaces the `MediaStreamTrack`s feeding the existing `CaptureSource`/`AudioHandle`, every downstream behavior — frame codec color mode and compression profile (`configureCodec`), LPC-10 encoding (`LpcNode`), the Restoration_Proxy's sampled-frame/Audio_Clip budget (`createRestorationPipeline`) — is unaffected: `call-media.ts` never special-cases where `stream` came from. No change is needed to `restoration-client.ts` or the Restoration_Proxy wire format, which keeps Requirement 7.4 true by construction (the Authentic path's sampler already only ever sees `Frame`/decoded-audio objects, never the file itself).

## Decision 2: Call-scoped Remote_Window

### `layoutStore` changes

```typescript
// apps/web/src/windows/layoutStore.ts (additions)
export interface LayoutState {
  // ...existing members
  /** Opens the Remote_Window at its default or stored rect (Requirement 2.2, 2.4, 2.5). */
  openRemoteWindow: () => void;
  /** Closes the Remote_Window and the Restored_Window, resets View_Mode (Requirement 2.3, 2.8). */
  closeRemoteWindow: () => void;
}
```

`openRemoteWindow` calls the existing `openWindow('remote')`; nothing new is needed for placement, because `layout.remote` is already seeded from `defaultMacLayout()` (`rect(306, 36, 162, 186)`, PS's existing constant, unchanged by this spec) and `stored.remote` already holds whatever the caller last dragged it to, fitted by `fitMacRect` — the "stored position... moved into the Desktop_Area" requirement (2.5) is exactly what `clampRect`/`fitMacRect` already does for every window. The only change is *when* `openWindow('remote')` is called: previously it ran once at store creation (`defaultOpenWindows()` includes `'remote'`); now it must run on the `callState` transition into `Active`/`Connecting`-becomes-`Active`, not at store creation.

`closeRemoteWindow` calls `close('remote')` and `close('restored')`, and sets `useSettingsStore.getState().setViewMode('Authentic_Only')` (Requirement 2.8) so `stores/viewModeBridge.ts`'s subscription doesn't re-open anything.

```typescript
// apps/web/src/windows/defaultLayout.ts / desktop.ts (core change)
// defaultOpenWindows() no longer includes 'remote':
export const DEFAULT_OPEN: readonly MacWindowId[] = ['video', 'audio', 'talk', 'participants'];
```

This is the core change behind Requirement 2.1 and 2.12's supersession of PS 21.11/21.15/21.20/29.12: four windows open at first start, not five. `MAC_LAYOUT_STORAGE_KEY` stays `rvr.layout.v3` — the rect table (`defaultMacLayout()`) is unchanged, only which ids are *open* by default changes, and `LAYOUT_VERSION` is **not** bumped for this alone (no `MacRect` shape changes). However, Requirement 2's "a persisted 'remote open' state does not reopen it at startup" (the scenario where a caller closed the app mid-call with the Remote_Window open, so `stored.open` on disk still contains `'remote'`) needs an explicit guard, because `loadMacLayout`'s `merge` currently restores `open` verbatim from storage. The fix: `layoutStore.ts`'s zustand `persist.merge` strips `'remote'` and `'restored'` from the restored `open` array unconditionally, since both are now call-scoped and must never be open before a call exists:

```typescript
merge: (persisted, current) => {
  const p = persisted as Pick<LayoutState, 'layout' | 'open'> | undefined;
  if (!p) return current;
  const open = p.open.filter((id) => id !== 'remote' && id !== 'restored');
  return {
    ...current,
    stored: p.layout,
    layout: fitLayout(p.layout, current.area),
    open,
    order: orderFor(open),
  };
},
```

This keeps `stored.remote`'s *rectangle* (so a caller's drag position survives restart, per 2.5) while guaranteeing it is never in the *open* set until a call makes it so (2.1). No `LAYOUT_VERSION` bump is needed since this is a behavior change in `merge`, not a shape change that would make an old `MacRect` fail `validMacRect`.

### Driving window state from `callState`

`App.tsx` currently has no effect that reacts to `callState`. A new hook, colocated with `installViewModeBridge` (same pattern: a subscription installed once, returning an unsubscribe):

```typescript
// apps/web/src/stores/remoteWindowBridge.ts
import type { StoreApi } from 'zustand/vanilla';
import type { AppState } from '../app/app-store';
import { useLayoutStore } from '../windows/layoutStore';
import { useSettingsStore } from './settingsStore';
import { hiddenStore } from './hiddenStore';

function sync(active: boolean, wasActive: boolean): void {
  const layout = useLayoutStore.getState();
  if (active && !wasActive) {
    layout.openRemoteWindow();
    layout.applyViewMode(useSettingsStore.getState().viewMode);
  } else if (!active && wasActive) {
    hiddenStore.getState().clear();
    layout.closeRemoteWindow();
  }
}

/**
 * Opens the Remote_Window when a call becomes Call_Active and closes it (with the Restored_Window)
 * when the call ends (Requirement 2.2, 2.3, 2.8). The store's CURRENT state is applied once at
 * install time: the Demo runtime sets `callState: 'Active'` before the bridge subscribes, and
 * `subscribe` only reports later changes. Idempotent: `openWindow` is itself idempotent.
 */
export function installRemoteWindowBridge(
  store: Pick<StoreApi<AppState>, 'subscribe' | 'getState'>,
): () => void {
  // Install-time sync. Active opens the window. Anything else closes a window that a previous
  // runtime left open (real <-> demo remount) and clears stale hidden state.
  const startActive = store.getState().callState === 'Active';
  sync(startActive, !startActive);
  return store.subscribe((s, prev) => sync(s.callState === 'Active', prev.callState === 'Active'));
}
```

`AppView` (not `App`) installs this per-runtime, since `App.tsx`'s `active` runtime changes identity between the real and demo runtimes (`key={demo ? 'demo' : 'real'}` already forces a remount of `AppView`), so a `useEffect(() => installRemoteWindowBridge(runtime.store), [runtime])` inside `AppView` attaches and detaches correctly across that switch (the install-time sync also closes a Remote_Window that a real call left open when the caller switches to Demo Mode), mirroring how `WhiteboardWindow` already reads `runtime.store` state directly.

"Call_Active" in this bridge is exactly the existing `AppState.callState === 'Active'` — `compose.ts`'s `pollState()` already sets this from `session.state`; no new state machine is introduced. The caller-side path transitions `'Offering'` → … → `'Active'` through the existing `SessionManager`; the callee-side path transitions through `peer.onconnectionstatechange` setting `session.state = 'Active'` in `answerOffer`. Both already funnel into `store.setState({ callState: ... })` through `pollState`'s existing 250 ms poll, so the new bridge needs no additional instrumentation — it only subscribes to a value that already updates correctly within one poll tick, comfortably inside Requirement 2's implicit timing (not a timed requirement itself, but bounded by the poll).

### View_Mode restricted to Call_Active (Requirement 2.6–2.8)

`menuModel.ts`'s Conference menu already disables Side_By_Side/Restored_Only when `!state.restorationEnabled`. This design adds a second gate, `hasSession` (the field `MenuState` already carries for Hang Up):

```typescript
const enabled = mode === 'Authentic_Only' || (state.restorationEnabled && state.hasSession);
```

and swaps the description to `NO_SESSION_DESCRIPTION` ("Available during a call") when the reason for disabling is the missing session rather than missing restoration — using the existing `NO_SESSION_DESCRIPTION` constant already defined in `menuModel.ts` for Hang Up, so no new string is introduced:

```typescript
const reason = !state.restorationEnabled ? NO_RESTORATION_DESCRIPTION : NO_SESSION_DESCRIPTION;
```

`closeRemoteWindow` (above) calls `setViewMode('Authentic_Only')` on call end, and `settingsStore`'s `setViewMode` keeps clamping to `allowedViewModes(restorationEnabled)`, which this spec does not change. The menu gate prevents a user from selecting a restoring mode outside a call.

`apps/web/src/stores/viewModeBridge.ts` (not under `windows/`) has one problem: its mount-time branch `if (initial !== 'Authentic_Only') apply(initial)` applies a persisted `Side_By_Side`/`Restored_Only` before any call exists, and `windowsForViewMode` always adds `'remote'` to the open set, which would open the Remote_Window pre-call and violate 2.1/2.6. The fix deletes that branch and its comment; the subscription for later `viewMode` changes stays. The persisted mode takes effect at call start through `sync()` in `installRemoteWindowBridge` (`applyViewMode(settings.viewMode)` right after `openRemoteWindow()`, shown above). Existing tests in `apps/web/src/panels/restored-video.test.tsx` ("applies a saved non-default mode at start", and the property that expects `remote` open after any mode change without a call) encode the old behaviour and are rewritten in the same task.

`windowsForViewMode` also adds `'remote'` unconditionally. While the participant is hidden, a View_Mode change during the call would reopen the Remote_Window and desync it from `hiddenStore`. `applyViewMode` therefore receives the hidden state: when the remote participant is hidden it keeps `'remote'` and `'restored'` closed (Hidden_Participant requirement 3.7). The `layoutStore` action reads `hiddenStore.getState().hidden.size > 0` for this in v1 (two-party).

**Participants menu toggles.** `menuModel.ts` has `part.video` ("Video Windows", toggles `video` and `remote` together, `menuActions.ts`) and `part.restored` ("Restored Window"). Both can open `remote`/`restored` outside a call and bypass `hiddenStore`. Changes:

- `part.video` is relabelled "Local Video Window" and toggles only `video`; the `video-windows` pseudo-id and its handler are removed.
- `part.restored` is disabled with `NO_SESSION_DESCRIPTION` while `!hasSession`, and while a participant is hidden.
- The Remote_Window is shown again only through "Show Video" (Hide_Show_Item) or the Video_Cell, which is the "Participants menu item that shows the Remote_Window again" of Requirement 2.10.

### Titles and Demo Mode (Requirement 2.9, 2.11)

`windowTitle('remote', …)` is unchanged (PS's existing fallback chain already matches 2.9 verbatim). Demo Mode's `createDemoAppRuntime` already sets `callState: 'Active'` from construction (see `demoAppRuntime.ts`), so `installRemoteWindowBridge`, attached to the demo runtime's store exactly as to the real one, applies that `Active` state through its install-time sync (the demo store is already `Active` before the bridge subscribes, so a subscription alone would never fire; the first version of this design assumed it would) — the Remote_Window opens at its default rect `306, 36, 162, 186` immediately, matching Requirement 2.11 and keeping the existing visual baselines' geometry unchanged (only the *real* first-launch screenshot would differ, and the product spec has no such baseline since Demo Mode is what the Playwright visual suite captures).

### Close box behavior and Requirement 3's overlap

The Remote_Window's close box, per Requirement 2.10, must hide the window without ending the session (identical in effect to hiding a participant, Requirement 3.11). Both requirements are implemented by the single hidden-state store in Decision 3; see "Close box integration" there.

## Decision 3: Hide/show a participant's video

### Store

```typescript
// apps/web/src/stores/hiddenStore.ts
import { create } from 'zustand';

export interface HiddenState {
  /** Participant ids whose Remote_Window is hidden. Never persisted (Requirement 3.10). */
  hidden: ReadonlySet<string>;
  isHidden(id: string): boolean;
  hide(id: string): void;
  show(id: string): void;
  toggle(id: string): void;
  /** Called when Call_Active ends (Requirement 3.10). */
  clear(): void;
}

export const hiddenStore = create<HiddenState>()((set, get) => ({
  hidden: new Set(),
  isHidden: (id) => get().hidden.has(id),
  hide: (id) => set((s) => (s.hidden.has(id) ? s : { hidden: new Set(s.hidden).add(id) })),
  show: (id) =>
    set((s) => {
      if (!s.hidden.has(id)) return s;
      const next = new Set(s.hidden);
      next.delete(id);
      return { hidden: next };
    }),
  toggle: (id) => (get().hidden.has(id) ? get().show(id) : get().hide(id)),
  clear: () => set({ hidden: new Set() }),
}));
```

No `persist` middleware: the store is plain `create()`, so nothing touches `localStorage` — this alone satisfies Requirement 3.10's non-persistence and Requirement 7.3's "no write to IndexedDB or elsewhere" for this feature, since the store has no storage backend at all. `clear()` is called from `installRemoteWindowBridge`'s `!isActive && wasActive` branch (call end), right beside `closeRemoteWindow()` — one store transition encodes both window-closing requirements (2.3) and hidden-state-clearing (3.10).

### Gating remote rendering

v1 is two-party only (per `product.md`/PS), so "a participant" in practice is the single remote peer; the design still keys everything by participant id (not a boolean) both because `ParticipantInfo`/`ParticipantRow` already are, and because it generalizes cleanly if group calling is added later (an explicit non-goal, but the cost of keying by id instead of a boolean is zero here).

`RemoteVideoWindow` in `App.tsx` gates on hidden state:

```typescript
function RemoteVideoWindow({ runtime }: ViewProps): ReactElement {
  const participants = useApp(runtime, (s) => s.participants);
  const hidden = useHiddenStore((s) => (participants[0] ? s.isHidden(participants[0]) : false));
  // ...existing selectors
  if (hidden) return <VideoPanel direction="receiving" stream={null} frame={null} />; // strip only; no canvas draw loop runs without a stream or frame
  // ...unchanged body
}
```

`VideoPanel`'s `VideoCanvas` already only starts its `requestAnimationFrame` draw loop when `stream !== null`, and only calls `ctx.putImageData` when `frame !== null`; passing both as `null` while hidden means **no decode-to-canvas work happens for that frame**, satisfying "stop decoding and rendering" at the *rendering* layer. The *decoding* layer (`call-media.ts`'s `channels.video.onmessage` → `codec.decode(bytes)` → `onRemoteFrame`) is also skipped while hidden, so CPU is not spent on frames nobody will see:

```typescript
// apps/web/src/app/call-media.ts (channels.video.onmessage)
channels.video.onmessage = (ev) => {
  const bytes = toBytes(ev.data);
  if (bytes === null || deps.isHidden?.() === true) return;
  codec.decode(bytes).then((f) => onRemoteFrame({ ...f, receivedAt: clock.now() })).catch(() => undefined);
};
```

`deps.isHidden` is a new optional `() => boolean` field of `CallMediaDeps`, supplied by `compose.ts` as `() => hiddenStore.getState().isHidden(call.peerId)`. This is the mechanism behind Requirement 3.7 ("stop decoding and rendering") without touching the peer's own sending rate (the peer keeps sending; only the receiver discards undecoded bytes, which is strictly cheaper than decoding and discarding the frame). Skipping deltas leaves the VP8 decoder without its reference frame, so showing the participant again needs a keyframe; see "Keyframe request on Show" below.

Audio is untouched by `isHidden` (Requirement 3.8): `channels.audio.onmessage` has no such gate, so `audio?.pushFrame(frame)` and `feedAudio(frame)` keep running, and the Participant_List's existing per-row audio indicator (`transmittingAudio`, already wired from existing speaking-detection — unchanged by this spec) keeps working while hidden.

### View_Mode change while hidden (Requirement 3.15)

`applyViewMode` reads `hiddenStore` (Decision 2) and keeps `remote` and `restored` closed while the participant is hidden, so Side_By_Side or Restored_Only never reopens a hidden Remote_Window and never un-hides the participant. The saved View_Mode is stored as usual and takes effect when the participant is shown again: the `hiddenStore` subscription calls `openRemoteWindow()` and then `applyViewMode(settings.viewMode)`. Hiding the only participant (v1, two-party) stays as specified: the Participant_List shows "Visible Users (0)" and "Hidden Users (1)".

### Keyframe request on Show (Requirement 3.17)

`frame-codec.ts` emits a VP8 keyframe only at stream start and when the settings change (`encoder.encode(frame, { keyFrame: changed })`). While a participant is hidden, `call-media.ts` drops every video message undecoded, so the decoder's reference frame goes stale. Without a keyframe on Show, the first deltas would decode against a reference the decoder never saw and the picture would stay corrupt until the far end changes a setting. On Show the app therefore (a) makes its own decoder wait for a keyframe, as it already does at stream start, and (b) asks the far end for one.

**Codec additions** (`apps/web/src/video/frame-codec.ts`, `FrameCodec` interface):

```typescript
export interface FrameCodec {
  // ...existing members
  /** Encoder side: the next encode() emits a keyframe. No-op for the JPEG pipeline (every JPEG is a key). */
  requestKeyFrame(): void;
  /** Decoder side: drop deltas until a keyframe arrives (sets decoderNeedsKey). No-op for JPEG. */
  expectKeyFrame(): void;
}
```

`WebCodecsPipeline` gets a `keyRequested` flag. `encode` calls `encoder.encode(frame, { keyFrame: changed || this.keyRequested })` and clears the flag after the call, so one request yields exactly one keyframe and later frames are deltas again. `expectKeyFrame()` sets the existing `decoderNeedsKey = true`; the existing check in `decode` (`if (this.decoderNeedsKey && !h.key) throw ...`) then drops deltas, and `call-media.ts` already swallows that rejection. No renegotiation happens, and no bandwidth is spent beyond the one keyframe.

**Message shape.** The request travels on the existing reliable, ordered `chat` data channel (id 3), because the video channel is unordered with `maxRetransmits: 0`, where the request could be lost, and the chat channel already carries JSON text messages. It is a JSON text message with a fixed shape and no user data:

```typescript
// apps/web/src/app/call-media.ts
export const KEYFRAME_REQUEST = JSON.stringify({ type: 'keyframe-request' });
const KeyframeRequestSchema = z.object({ type: z.literal('keyframe-request') }).strict();
```

**Receiver (the far end).** `channels.chat.onmessage` already parses JSON text. Before `WireChatSchema` it tests `KeyframeRequestSchema.safeParse(json)`. On a match it calls `codec.requestKeyFrame()` and returns, so the message never reaches `useChatStore`. Calling it twice before the next encode still yields one keyframe (the flag is idempotent), which bounds the cost of a misbehaving peer to one keyframe per encoded frame. An older client fails `WireChatSchema` (no `id`, `sender`, `text`) and drops the message silently.

**Sender (the viewer).** `CallMediaDeps` gains an optional `subscribeHidden?: (listener: (hidden: boolean) => void) => () => void`. `compose.ts` supplies it from `hiddenStore.subscribe`, reporting `isHidden(call.peerId)` each time that value changes. On a hidden-to-shown transition `call-media.ts` runs:

```typescript
const onShown = (): void => {
  codec.expectKeyFrame(); // always: deltas are dropped until a keyframe decodes
  const now = clock.now();
  const ch = channels.chat;
  if (ch.readyState !== 'open') return;
  if (outstandingSince !== null && now - outstandingSince < KEYFRAME_REQUEST_TIMEOUT_MS) return;
  ch.send(KEYFRAME_REQUEST);
  outstandingSince = now;
};
```

`KEYFRAME_REQUEST_TIMEOUT_MS = 2000`. `outstandingSince` is `null` when no request is outstanding. In the `channels.video.onmessage` decode path, `outstandingSince` is reset to `null` after a frame whose header has the key flag (`readHeader(bytes).header.key`) has been decoded and drawn. A new request is therefore sent only when none is outstanding, a keyframe has arrived since the last one, or 2 s have passed. Repeated Show/Hide toggles inside the 2 s window send nothing more: the decoder is re-armed each time (no cost), and the one outstanding request already makes the far end emit a keyframe on its next frame. If the chat channel is not open, nothing is sent and `outstandingSince` stays unchanged.

**Timing and interaction with `decoderNeedsKey`.** The far end encodes the keyframe on its next frame, so the picture returns within one frame interval of the far end's `fps`, at most 1 s at the 1 fps minimum, plus the channel round trip. Between Show and that keyframe, deltas are discarded by `decoderNeedsKey`, so a corrupt picture is never drawn. The Remote_Window opens immediately (Decision 2) and shows its last or empty content until the first keyframe is drawn. Capture, encoding and sending of the local authentic path are unchanged (Requirement 7.2).

**Accepted limitation.** A far end that ignores the message (an older client) never sends the keyframe, and the decoder keeps waiting until that peer's next settings-change keyframe. No retry loop is added.

**Demo Mode.** The demo runtime has no `call-media.ts`, no channels and no codec, so nothing is sent (Requirement 3.17).

### Participant_List changes

`core/desktop.ts`'s `participantRows` changes signature to take the hidden set and drop the Lurkers group (also Decision 4):

```typescript
// packages/core/src/desktop.ts
export interface ParticipantGroup {
  id: 'visible' | 'hidden';
  label: string;
  count: number;
  rows: ParticipantRow[];
}
export interface ParticipantListModel {
  groups: [ParticipantGroup, ParticipantGroup];
  footer: string;
}

export function participantRows(
  participants: ReadonlyArray<ParticipantInfo>,
  hiddenIds: ReadonlySet<string> = new Set(),
): ParticipantListModel {
  const rows = participants.map((p) => ({
    id: p.id,
    name: usableName(p.displayName) ?? usableName(p.id) ?? FALLBACK_NAME,
    transmittingAudio: p.transmittingAudio,
    hidden: hiddenIds.has(p.id),
  }));
  const visible = rows.filter((r) => !r.hidden);
  const hiddenRows = rows.filter((r) => r.hidden);
  return {
    groups: [
      { id: 'visible', label: `Visible Users (${visible.length})`, count: visible.length, rows: visible },
      { id: 'hidden', label: `Hidden Users (${hiddenRows.length})`, count: hiddenRows.length, rows: hiddenRows },
    ],
    footer: rows.length === 1 ? '1 participant' : `${rows.length} participants`,
  };
}
```

`ParticipantRow` gains a `hidden: boolean` field, used by `ParticipantListPanel` to render the Video_Cell state and label; both counts and the footer are derived from the same `rows` array in one pass, so they are always consistent within a single React render (Requirement 3.5's "within 200 ms" — in practice synchronous, since `hiddenStore` and `participants` are both zustand state read in the same component render, with no debounce anywhere in the path).

```typescript
// apps/web/src/panels/ParticipantListPanel.tsx (row rendering, replacing the current <span aria-hidden> Video cell)
<button
  type="button"
  className="rvr-plist-video"
  data-on={!r.hidden}
  aria-label={`${r.hidden ? 'Show' : 'Hide'} video of ${r.name}`}
  onClick={(e) => {
    e.stopPropagation();
    hiddenStore.getState().toggle(r.id);
  }}
>
  <span className="rvr-plist-video-glyph" aria-hidden="true" />
</button>
```

The Video_Cell is a `<button>` (its glyph stays the existing CSS-drawn one; the video cell is not a Sprite_Slot of Requirement 6), not a decorative `<span>` as today — this is required by Requirement 3.12 (keyboard-operable, Enter/Space activate a `<button>` natively) and 3.13 (accessible name). It sits inside the existing `<li role="option">` row; `stopPropagation` keeps a click on the cell from also re-selecting the row via the row's own `onClick`, matching existing row-selection semantics.

### Hide_Show_Item (Participants menu)

```typescript
// apps/web/src/menus/menuModel.ts (Participants menu)
{
  id: 'part.hideShow',
  label: state.selectedParticipantHidden === null
    ? 'Hide Video'
    : state.selectedParticipantHidden ? 'Show Video' : 'Hide Video',
  kind: 'action',
  action: ACTION_HIDE_SHOW,
  enabled: state.selectedParticipantHidden !== null,
  ...(state.selectedParticipantHidden === null ? { description: 'Select a participant first' } : {}),
}
```

`MenuState` gains `selectedParticipantHidden: boolean | null` (null when no row is selected, matching Requirement 3.3's precondition "the selected participant's" — the Participant_List already tracks a `selected` row id in local component state; that id is lifted into a small store, `selectionStore.ts`, shared between `ParticipantListPanel` and the menu builder, since `MenuBar` has no access to `ParticipantListPanel`'s local `useState`):

```typescript
// apps/web/src/stores/participantSelectionStore.ts
export const participantSelectionStore = create<{ selected: string | null; select(id: string | null): void }>()(
  (set) => ({ selected: null, select: (id) => set({ selected: id }) }),
);
```

`ParticipantListPanel`'s existing `useState<string | null>(null)` for `selected` is replaced with this store (a one-line change: `useStore(participantSelectionStore, (s) => s.selected)` plus `.select(id)` in place of `setSelected(id)`), so row selection, keyboard arrow navigation, and the menu's enablement all read the same value. `menuActions.ts`'s `ACTION_HIDE_SHOW` handler: `() => { const id = participantSelectionStore.getState().selected; if (id) hiddenStore.getState().toggle(id); }`.

### Close box integration (Requirement 2.10, 3.11)

`WindowHost`/`MacWindow`'s close box already calls `useLayoutStore.getState().close(id)` generically. For `id === 'remote'`, the close action must *not* just hide the window (that would desync it from the Participant_List and from the hidden-audio-continues contract) — it must call `hiddenStore.getState().hide(peerId)`, which has the window-closing effect as a side effect through the same mechanism Decision 3 already wires: `RemoteVideoWindow`'s render gate does not itself close the `MacWindow`, so an explicit effect is added:

```typescript
// apps/web/src/stores/hiddenStore.ts (or a small bridge colocated with remoteWindowBridge.ts)
hiddenStore.subscribe((s, prev) => {
  if (s.hidden.size === prev.hidden.size) return;
  const layout = useLayoutStore.getState();
  for (const id of s.hidden) if (!prev.hidden.has(id)) { layout.close('remote'); layout.close('restored'); }
  for (const id of prev.hidden) if (!s.hidden.has(id)) layout.openRemoteWindow();
});
```

and `RndWindow`'s `onClose` for the `'remote'` id is special-cased in `WindowHost.tsx` to call `hiddenStore.getState().hide(peerId)` instead of `close('remote')` directly — concretely, `WindowHost` is given an optional `onRemoteClose?: () => void` prop that `AppView` wires to `() => hiddenStore.getState().hide(participants[0])`, and `RndWindow` already accepts `onClose` as a prop from its parent (`close(id)` is currently read from the store inside `RndWindow` itself; this becomes an override: `RndWindow`'s `onClose` prop, when given, replaces the default `() => close(id)`).

This single subscription is the one place that keeps "the Participant_List and the Remote_Window agree" (Requirement 2.10/3.11): hiding always goes through `hiddenStore`, regardless of entry point (Video_Cell, Hide_Show_Item, or the window's own close box), and the subscription is the only code that opens/closes the actual `MacWindow`.

### Demo Mode (Requirement 3.14)

The fictional Demo_Data participant (`DEMO_REMOTE_ID`) is a normal entry in `hiddenStore`; no Demo-Mode-specific code path is needed because `hiddenStore` has no network or storage dependency to begin with. `RemoteVideoWindow`/`ParticipantListPanel` in `demoAppRuntime.ts`'s `AppView` read the same global `hiddenStore`.

## Decision 4: Removal of Lurkers

- `packages/core/src/desktop.ts`: `ParticipantGroup['id']` drops `'lurkers'`; `participantRows` (shown above) returns a 2-tuple, not 3. `ParticipantListModel.groups` type changes from `[A, B, C]` to `[A, B]`.
- `apps/web/src/panels/ParticipantListPanel.tsx`: iterates `model.groups` unchanged (it already maps generically over the array), so removing the third element needs no further edit there beyond the type change propagating.
- `apps/web/src/panels/AudioPanel.tsx`: the Lurkers `<button disabled>` and the `>` next-tab `<button disabled>` are deleted from `.rvr-audio-tabs`, leaving only the PTT button. `.rvr-audio-tabs`'s CSS (`AudioPanel.css`) changes from a 3-up flex row to a layout that keeps the panel's fixed 96×222 size (Requirement 4.4) with no empty gap — the PTT button's width grows to fill the row (`flex: 1 1 auto` instead of a fixed third), verified by the geometry test in the Testing Strategy (no empty area where the removed controls were, checked by asserting the PTT button's own `clientWidth` now spans what was previously three buttons' combined width, within tolerance).
- No `aria-label`/`aria-description` string "Lurkers" remains anywhere (Requirement 4.5) — grep-checked by a repo-level test (new `apps/web/test/verify-no-lurkers.test.ts`, same shape as the existing `verify-no-secrets.test.ts`).

## Decision 5: Simplified Phone_Book

### Model change

```typescript
// apps/web/src/phone-book/validation.ts
export interface Contact {
  name: string;
  participantId: string;
}

export type ContactError = 'EMPTY' | 'DUPLICATE' | 'NOT_FOUND' | 'INVALID_ID';

export const ContactSchema = z.object({
  name: z.string().refine((s) => s.trim() !== '', { message: 'Name is required' }),
  participantId: z
    .string()
    .refine((s) => s.trim() !== '', { message: 'Participant ID is required' })
    .refine((s) => parsePeerId(s) !== null, { message: 'Participant ID is not valid' }),
});

export function addContact(book: readonly Contact[], c: Contact): ContactResult {
  if (!isValid(c)) {
    return { ok: false, error: parsePeerId(c.participantId) === null && c.participantId.trim() !== '' ? 'INVALID_ID' : 'EMPTY' };
  }
  if (book.some((x) => x.participantId === c.participantId)) return { ok: false, error: 'DUPLICATE' };
  return { ok: true, book: [...book, c] };
}
// editContact mirrors this, keyed by participantId instead of address.
```

`parsePeerId` (from `@rvr/core/desktop`, unchanged by this spec — `/^[A-Za-z0-9._:-]{1,64}$/` after trim) is imported directly into `validation.ts`, which already sits in `apps/web` and already has `@rvr/core` as a dependency (see `ConnectDialog.tsx`'s existing `import { parsePeerId } from '@rvr/core/desktop'`), so no new cross-package dependency is introduced.

`VALIDATION_MESSAGES` gains `INVALID_ID: 'Participant ID is not valid'` and the existing `DUPLICATE` message's wording changes from "address" to "Participant ID" (Requirement 5.6's duplicate message, 5.5's named-field message).

### IndexedDB migration

```typescript
// apps/web/src/phone-book/idb-store.ts
export const DB_VERSION = 2; // currently `const DB_VERSION = 1` (not exported); contacts keyPath is 'address'

interface StoredContactV1 { name: string; address: string }
interface StoredContactV2 { name: string; participantId: string }

/** Pure record transform, exported for tests (Property 92). Keeps every record, drops nothing. */
export function migrateContacts(rows: readonly StoredContactV1[]): StoredContactV2[] {
  return rows.map((r) => ({ name: r.name, participantId: r.address }));
}

// inside createIdbPhoneBook:
openDB<PhoneBookDB>(name, DB_VERSION, {
  async upgrade(d, oldVersion, _newVersion, tx) {
    if (oldVersion < 1) {
      d.createObjectStore('contacts', { keyPath: 'participantId' });
      d.createObjectStore('missedCalls', { keyPath: 'id', autoIncrement: true });
      return;
    }
    if (oldVersion < 2) {
      // IndexedDB cannot change a keyPath in place. Read every v1 record FIRST (inside the same
      // versionchange transaction, awaiting only requests of that transaction), then delete the
      // store, recreate it keyed by `participantId`, and write the migrated records.
      const legacy = tx.objectStore('contacts') as unknown as IDBPObjectStore<unknown, ['contacts'], 'contacts', 'versionchange'>;
      const rows = (await legacy.getAll()) as StoredContactV1[];
      d.deleteObjectStore('contacts');
      const next = d.createObjectStore('contacts', { keyPath: 'participantId' });
      for (const m of migrateContacts(rows)) await next.put(m);
    }
  },
})
```

(`missedCalls` is keyed by an auto-increment id and holds `address` values per record; it is left as is in this spec and its `address` field is read by `findByParticipantId` callers only as a string.)

The v1 store was keyed by `address`, so v1 had no duplicate keys and `migrateContacts` is one-to-one. The existing `phone-book.test.ts` v1 fixtures need a fake-indexeddb upgrade test that opens a version-1 database first.

Every contact keeps its name and its address value (now called `participantId`) verbatim (Requirement 5.7, 5.8); no `address`, Conference ID, Password, Send Video, or Receive Video field exists in the new shape, so 5.8's "contain no ... value" holds by construction — those fields were never written to IndexedDB even before this change (`PhoneBookStore`'s `Contact` type never had them; they were UI-only disabled controls in `PhoneBookPanel.tsx`).

A contact whose migrated `participantId` fails `parsePeerId` (Requirement 5.9) is kept unchanged, shown in the list (nothing filters the list by validity), and is flagged at load time so `PhoneBookPanel` can require a fix before allowing Call — concretely, the Call button's `disabled` condition gains `|| (selected !== null && parsePeerId(selected.participantId) === null)`, and a `role="status"` hint ("This contact's Participant ID is not valid. Edit it before calling.") appears beneath the selected row when that is true. The flag is not stored and is not part of `Contact`; it is derived and surfaced through a `PhoneBookState` field, `invalidContactIds: ReadonlySet<string>`, populated once at `load()` time by checking every loaded contact against `parsePeerId`, so the UI need not re-derive it on every render.

### UI changes

`PhoneBookPanel.tsx`:
- The "Address" label/input becomes "Participant ID" (`ids.address` renamed `ids.participantId`; `shown.address` → `shown.participantId`).
- The Send Video / Receive Video checkboxes, Conference ID field, and Password field are deleted entirely (not just disabled) — Requirement 5.2.
- Directory Services and Help stay, disabled, with "Not available in this version" (Requirement 5.11, unchanged).
- The fieldset's grid (`phone-book.css`) collapses from its current rows (name, address, checks, conference, password) to two rows (name, participant ID), shrinking the Nickname group's height; the panel's outer size is otherwise unconstrained by PS 29.40 beyond "keep the layout... with the removed fields omitted" (Requirement 5.11), so the group simply becomes shorter and the Call/Close/Help row moves up to follow it, with no leftover blank space (verified by the same no-empty-area style geometry assertion used for the Audio_Panel in Decision 4).

### Demo Phone_Book (Requirement 5.12)

`demoData.ts`'s `phoneBook: Contact[]` field changes shape to `{ name, participantId }[]`, with existing fictional ids (`demo-3`, `demo-4`, `DEMO_REMOTE_ID`) already matching `parsePeerId`'s character class, so no value changes, only the field name. `demoPhoneBook.ts`'s `createDemoPhoneBook` is otherwise unchanged (it is already a pure in-memory implementation of the `PhoneBook` interface, never touching `idb-store.ts`), continuing to satisfy "kept separate from the Phone_Book_Store... never written to it."

### e2e label

`apps/web/e2e/timing.spec.ts`'s `callee.page.getByLabel('Address').fill(callee.id)` becomes `getByLabel('Participant ID').fill(callee.id)` (Requirement 5.13); no other spec references the "Address" label on the Phone_Book.

## Decision 6: Theme-dependent Sprites

### `spriteFor` lookup

```typescript
// apps/web/src/ui/sprites.ts (classic set, renamed exports kept as re-exports for compatibility)
export const CLASSIC_SPRITES = {
  appIcon: APP_ICON_SPRITE,        // new: factored out of MenuBar.tsx's inline <AppIcon> SVG
  speaker: SPEAKER_SPRITE,
  speakerMuted: SPEAKER_MUTED_SPRITE,  // new: distinct glyph for the muted state (Requirement 6.9)
  mic: MIC_SPRITE,
  micMuted: MIC_MUTED_SPRITE,          // new, same reason
  picture: PICTURE_ICON_SPRITE,
  transmission: TRANSMISSION_ICON_SPRITE,
  settings: SETTINGS_ICON_SPRITE,
  document: DOCUMENT_SPRITE,
  closeBox: CLOSE_BOX_SPRITE,          // new: factored out of mac-chrome.css's CSS-only glyph
  zoomBox: ZOOM_BOX_SPRITE,            // new, same reason
  growBox: GROW_BOX_SPRITE,
} as const;

// apps/web/src/ui/halloweenSprites.ts
export const HALLOWEEN_SPRITES: typeof CLASSIC_SPRITES = {
  appIcon: PUMPKIN_SPRITE,        // 12x12, same as CLASSIC_SPRITES.appIcon
  speaker: GHOST_SPEAKER_SPRITE,  // 16x12
  speakerMuted: GHOST_SPEAKER_MUTED_SPRITE,
  mic: BAT_MIC_SPRITE,            // 12x15
  micMuted: BAT_MIC_MUTED_SPRITE,
  picture: SKULL_PICTURE_SPRITE,  // 12x11
  transmission: CAULDRON_TRANSMISSION_SPRITE, // 12x10
  settings: SKULL_SETTINGS_SPRITE,            // 12x11, reuses the skull motif
  document: PUMPKIN_DOCUMENT_SPRITE,          // 24x32
  closeBox: BAT_CLOSE_BOX_SPRITE,             // 11x11
  zoomBox: GHOST_ZOOM_BOX_SPRITE,             // 11x11
  growBox: CAULDRON_GROW_BOX_SPRITE,          // 15x15
};

export type SpriteSlot = keyof typeof CLASSIC_SPRITES;

/** Theme-dependent Sprite for one Sprite_Slot (Requirement 6.1–6.4). */
export function spriteFor(slot: SpriteSlot, theme: ThemeId): Sprite {
  return (theme === 'halloween' ? HALLOWEEN_SPRITES : CLASSIC_SPRITES)[slot];
}
```

Every component that currently imports a fixed `*_SPRITE` constant and draws it with `<PixelSprite sprite={X} />` switches to `<PixelSprite sprite={spriteFor('slotName', theme)} />`, with `theme` read via `useSettingsStore((s) => s.theme)` (already the pattern `usePictureFilter`/`AudioPanel` use for other theme-driven values). This is a one-line change per call site:

| File | Call site | Slot |
| --- | --- | --- |
| `menus/MenuBar.tsx` | inline `<AppIcon>` SVG → `<PixelSprite sprite={spriteFor('appIcon', theme)} />` | `appIcon` |
| `panels/AudioPanel.tsx` | `SPEAKER_SPRITE`/`MIC_SPRITE` | `speaker`/`speakerMuted`, `mic`/`micMuted`, selected by the existing `muted`/`speakerMuted` booleans already in scope |
| `panels/VideoPanel.tsx` | `PICTURE_ICON_SPRITE`, `TRANSMISSION_ICON_SPRITE`, `SETTINGS_ICON_SPRITE` | `picture`, `transmission`, `settings` |
| `dialogs/ReflectorDialog.tsx` | `DOCUMENT_SPRITE` | `document` |
| `windows/MacWindow.tsx` | `GROW_BOX_SPRITE`, plus new `<PixelSprite>` replacing the CSS-drawn close/zoom box glyphs | `growBox`, `closeBox`, `zoomBox` |

`MacWindow.tsx`'s close and zoom boxes are currently drawn by `mac-chrome.css` (`.rvr-close-box`, `.rvr-zoom-box::after`) with plain CSS borders, not a `Sprite`. Requirement 6.2/6.4 require them to come from a Sprite in the Halloween theme while Requirement 6.3/6.12 keep the Classic look exactly as today (PS 29.45's nested-squares glyph, explicitly scoped to Classic by this spec). The design keeps the CSS-drawn box for Classic (zero visual risk to existing baselines) and adds a theme-conditional `Sprite` overlay only for Halloween:

```tsx
// apps/web/src/windows/MacWindow.tsx
const theme = useSettingsStore((s) => s.theme);
// ...
<button type="button" className="rvr-box rvr-close-box" aria-label={`Close ${title}`} onClick={onClose} onKeyDown={onCloseKeyDown}>
  {theme === 'halloween' && <PixelSprite sprite={spriteFor('closeBox', 'halloween')} />}
</button>
```

and `mac-chrome.css` hides the CSS-drawn glyph under `[data-theme='halloween']` (`.rvr-close-box::after { content: none }` is unnecessary since the box has no `::after` for classic beyond what's already conditionally there — concretely, the existing `.rvr-zoom-box::after` border-box glyph gains a `:where([data-theme='halloween']) .rvr-zoom-box::after { display: none }` rule, and the close box, which currently has no glyph beyond its outline, needs no such override). This keeps both Sprite dimensions identical to the Classic box's CSS size (11×11, defined in `mac-chrome.css`'s existing `.rvr-box` rule), satisfying Requirement 6.4 by construction since the `<Sprite>` is drawn *inside* the unchanged 11×11 `<button>`.

### Why five motifs across these slots

Requirement 6.1 requires every one of pumpkin/bat/ghost/skull/cauldron to be used at least once. The table above assigns: pumpkin → `appIcon` + `document`; bat → `mic`/`micMuted` + `closeBox`; ghost → `speaker`/`speakerMuted` + `zoomBox`; skull → `picture` + `settings`; cauldron → `transmission` + `growBox`. This is an arbitrary but exhaustive assignment satisfying the "at least one" clause for all five motifs across the eight listed Sprite_Slots (menu bar icon, speaker, mic, video strip icons [picture/transmission/settings], document icon, close box, zoom box, grow box) — exactly the eight named in Requirement 6.2.

### State conveyed without color alone (Requirement 6.9)

`speakerMuted`/`micMuted` are distinct 1-bit-different Sprites from `speaker`/`mic` in *both* themes already (the Classic set needs this too, though PS's original Sprites did not previously distinguish muted state by a different glyph — grep confirms `AudioPanel.tsx` currently draws the same `SPEAKER_SPRITE`/`MIC_SPRITE` regardless of `muted`, relying only on `aria-pressed` and no visual cross-out). This design adds the muted variants to *both* `CLASSIC_SPRITES` and `HALLOWEEN_SPRITES` so the "visible difference... that does not depend on color alone" requirement (scoped by Requirement 6.9 to the Halloween theme, but implemented uniformly to avoid two different state-indication mechanisms) draws a diagonal slash (a `k` pixel row across the existing waveform/diaphragm glyph) when muted, reusing the existing `outline` token so no new token is introduced.

### Dimension equality test (Requirement 6.4)

```typescript
// packages/core/src/sprite-dimensions.test.ts (or apps/web/src/ui/sprites.test.ts)
import { describe, it, expect } from 'vitest';
import { CLASSIC_SPRITES } from '../../apps/web/src/ui/sprites';
import { HALLOWEEN_SPRITES } from '../../apps/web/src/ui/halloweenSprites';

describe('Sprite dimensions match across themes', () => {
  for (const slot of Object.keys(CLASSIC_SPRITES) as (keyof typeof CLASSIC_SPRITES)[]) {
    it(`${slot} is the same size in both themes`, () => {
      expect(HALLOWEEN_SPRITES[slot].width).toBe(CLASSIC_SPRITES[slot].width);
      expect(HALLOWEEN_SPRITES[slot].height).toBe(CLASSIC_SPRITES[slot].height);
    });
  }
  it('close box and zoom box are 11x11, grow box is 15x15, in both themes', () => {
    for (const theme of [CLASSIC_SPRITES, HALLOWEEN_SPRITES]) {
      expect([theme.closeBox.width, theme.closeBox.height]).toEqual([11, 11]);
      expect([theme.zoomBox.width, theme.zoomBox.height]).toEqual([11, 11]);
      expect([theme.growBox.width, theme.growBox.height]).toEqual([15, 15]);
    }
  });
});
```

This is an exact-equality example test (not a property, since the two Sprite sets are fixed, finite, hand-authored data, not something to fuzz — Property 85 below restates this as a universally-quantified property over the two finite `Sprite` sets for traceability, which is equivalent in effect to this exhaustive test but phrased for the spec's property numbering).

### Tokens only, no hex, no geometry change (Requirement 6.5, 6.7)

Every Sprite's `palette` maps to `ThemeColorToken` exactly as the existing `make(rows, palette)` helper already enforces by its type signature (`Sprite['palette']` is `Record<string, ThemeColorToken>`) — a Halloween Sprite authored with a token not in `ThemeColorToken` fails to typecheck, so "no hex color value in a component" (6.5) is a static guarantee, not merely a convention. No window rect, control size, or control position changes with theme (6.7): the Sprite swap happens entirely inside already-sized containers (`<button>`, `<svg width={sprite.width}>`), and `theme.ts`'s per-theme `THEMES` record already proves (by the existing `theme.test.ts`) that both themes share every token key — this spec adds no new non-shared token.

### Contrast and focus (Requirement 6.8)

No new text pairs are introduced by this decision (Sprites are decorative, `aria-hidden="true"`, same as today); `TEXT_PAIRS`/`FOCUS_PAIR_TOKENS` in `theme.ts` are unchanged. The existing `theme.test.ts` property test over `TEXT_PAIRS`/`focusPairs` continues to cover every control, including the now-Sprite-bearing close/zoom/grow boxes and menu bar icon, since their focus indicator is drawn by the *container* (`.rvr-box:focus-visible`, `.rvr-titlebar:focus-visible`), not by the Sprite — unchanged CSS, unchanged test.

## Decision 7: Participant ID wording

"Participant ID" is the one user-facing term for the identifier of a person. Internal identifiers (`parsePeerId`, `peerId`, `PeerId`) are not renamed.

| Location | Before | After |
| --- | --- | --- |
| `dialogs/ConnectDialog.tsx` label | "Peer id of the other person:" | "Participant ID of the other person:" |
| `dialogs/ConnectDialog.tsx` `CONNECT_ERROR` | "Enter a valid peer id: ..." | "Enter a valid Participant ID: 1 to 64 letters, digits, dots, colons, dashes or underscores." |
| `App.tsx` status header (`sr-only`) | "Your address:" | "Your Participant ID:" |
| `phone-book/validation.ts`, `PhoneBookPanel.tsx` | "address" | "Participant ID" (already changed by Decision 5) |

The label is the accessible name of the text field (`htmlFor`/`id`), so the accessible name changes with it. A sweep over `apps/web/src` (non-test files) for the strings "peer id", "address", and "Address" in JSX text, string literals, `aria-label`, `aria-description`, and `title` finds the places above; each hit is either replaced or, for an IP-address statement or a code identifier, left unchanged and listed in the task. Server-supplied reflector reasons are shown verbatim and contain neither term.

Tests: `dialogs/connect.test.tsx`, `demo/demo-network.test.tsx`, and `app/app-demo-toggle.test.tsx` change the matcher from `/peer id/i` to `/participant id/i`; a new unit test asserts the label, the error message, and the "Your Participant ID:" status text. `e2e/session.ts` keeps reading the own id from `header[aria-label="Status"] strong`, which the text change does not affect. `e2e/timing.spec.ts` already uses `getByLabel('Participant ID')` (Decision 5); `e2e/call.spec.ts` and `e2e/session.ts` comments use the new term. A repo-level test `apps/web/test/verify-participant-id-wording.test.ts` (same shape as `verify-no-secrets.test.ts`) fails when a non-comment, non-test source file under `apps/web/src` contains a string literal or JSX text matching `/\bpeer id\b|\byour address\b/i`.

## Decision 8: Text_Button padding

### Rule

Pixel fonts are crisp only at their native size, so the font stays RvrChicago 16 px (no font-size reduction). The label gets room through padding:

- One shared rule in `apps/web/src/styles/mac-controls.css` covers `.rvr-button` and `.rvr-tab`: `padding: var(--rvr-button-pad-y) var(--rvr-button-pad-x)` (1 px, 2 px), `box-sizing: border-box`, `min-height: 13px`, `height: auto`, `line-height: 11px`. The tokens `--rvr-button-pad-x`, `--rvr-button-pad-y`, and `--rvr-button-min-height` are added to `THEME_METRICS` in `packages/core/src/theme.ts` and generated into `theme.generated.css` by `scripts/gen-theme-css.ts`, so no component declares the numbers.
- Height follows the label: 11 px line + 2 px padding + 2 px border = 15 px by default. The reference 13 px is the minimum, and the buttons are 2 px taller than before. Width follows the label: label width + 4 px padding + 2 px border.
- The reference widths become `min-width`: `.rvr-button-filter` 35 px, `.rvr-button-reset` 36 px, `.rvr-button-config` 38 px, `.rvr-button-ok` 58 px. Today these are `width:`, and `.rvr-audio-talk` has `height: 30px` and `.rvr-tab` has `height: 15px`; both become `min-height`.
- Tabs keep their 6 px horizontal folder-tab padding (`padding-inline: 6px`, above the 2 px minimum) and gain the 1 px vertical padding. The tab is therefore 15 px high (11 + 2 + 2) with the existing `margin-bottom: -1px`.
- The Audio_Panel tab rules are simplified: the `nth-child` Lurkers rules, the `.rvr-audio-next` rule, the `padding: 0` overrides, and the `margin: 0 -2px` of `.rvr-audio-tabs` (Decision 4 left only the PTT tab) are removed, and PTT fills the row (`flex: 1 1 auto`).
- `.rvr-pb-actions .rvr-button { width: 100% }` becomes `min-width: 100%` and the column `width: 54px` becomes `min-width: 54px; width: max-content` so a longer label widens the column instead of overflowing.
- Every Text_Button wraps its text in `<span class="rvr-button-label">` (`display: block; line-height: 11px; white-space: nowrap`). This gives the geometry test a stable box to measure (Requirement 10's Label_Text_Box) and removes the bare-text pressed-state padding hack.

### Pressed state

The pressed label shift is `transform: translate(1px, 1px)` on `.rvr-button-label`, for every Text_Button. The padding and the size of the button do not change while pressed (the existing `padding: 2px 3px 0 5px` rule for unwrapped text is deleted). The shifted label has 1 px of right clearance and 0 px of bottom clearance, so it stays inside the Inner_Edge and never touches the border.

### Layout fit

- Chat_Window: the button bar grows from 17 px to 19 px high (15 px buttons plus 2 px bar padding); the transcript row is `flex: 1 1 auto`, so the 402 by 149 rect is unchanged. Filter, Reset, and Config at their minimum widths (35, 36, 38 px) plus 2 × 4 px gaps use about 117 px of the 402 px width; the 18 px right padding that reserves the grow box stays.
- Audio_Panel: **it stays at 96 px wide and the PTT tab stays on the tab row.** Requirement 4 already removed the Lurkers tab and ">" that needed 90 px of width, so the PTT tab is alone on the row. "Talk" and "Push to Talk" in a button that is `min-height: 30px` and full width (90 px inner width minus 6 px of border and padding) fit on one line or wrap to two lines of 11 px (26 px with padding), both inside 30 px. The default rect `16,36,96,222` and the steering table are unchanged. If the geometry test finds that the label does not fit, the fallback is a minimal widening of the Audio window (and an update of the default rect and `ui.md`), not a font-size change.
- Phone_Book, dialogs, secondary panels: all use `.rvr-button`; the grids use `auto` tracks so they grow with the buttons. Dialog buttons are `justify-content: flex-end` rows that already size to content.
- Default button ring: `.rvr-default-ring` wraps the grown button (3 px of room on each side), so the ring follows the button size.

### Pure metrics for the property test

`packages/core/src/buttonMetrics.ts` exports `textButtonBox(labelWidth, minWidth)` returning `{ width, height, labelLeft, labelTop }` from the tokens (padding 2/1, border 1, line height 11, minimum height 13). It mirrors the CSS so Property 98 can run in Node. The CSS itself is checked by the Playwright geometry test and by a source check (below).

### Verification

- Playwright `apps/web/e2e/button-padding.spec.ts` runs in Demo Mode for both themes at 1280x800 and 640x400. It opens every window and dialog that has text buttons (Phone Book, Picture Adjust, Transmission, Local, Demo Clip Info, Connect, Reflector Message), then for every visible `.rvr-button` and `.rvr-tab`: asserts it contains a `.rvr-button-label` when it has text, reads the button rect and its border widths from `getComputedStyle`, reads the `.rvr-button-label` rect, and asserts `label.left - inner.left >= 2`, `inner.right - label.right >= 2`, `label.top - inner.top >= 1`, `inner.bottom - label.bottom >= 1` (±0 px, the browser reports integer positions at 1x), that the button rect lies inside its window rect, and the minimum widths of Filter, Reset, and Config. A second test presses a button (`page.mouse.down`) and asserts the label stays inside the Inner_Edge.
- Baselines are regenerated by Playwright only (Requirement 7.6), after the CSS change.

## Architecture

```mermaid
flowchart TB
  subgraph Browser-only
    LS[LocalSource camera/file]
    CP[CaptureSource]
    AH[AudioHandle]
  end
  LS -->|MediaStream tracks| CP
  LS -->|MediaStream tracks| AH
  CM[CallMedia] --> CP
  CM --> AH
  CM -->|decode gated by isHidden| RF[onRemoteFrame]
  RF --> Store[AppStore.panes]
  Store --> RW[RemoteVideoWindow]

  CS[AppState.callState] --> RWB[remoteWindowBridge]
  RWB --> LY[layoutStore]
  LY --> WH[WindowHost / RndWindow]
  RWB --> HS[hiddenStore.clear]

  HS[hiddenStore] --> RW
  HS --> PL[ParticipantListPanel]
  HS --> CM
  PL -->|toggle| HS
  MB[MenuBar Hide/Show item] -->|toggle| HS
  WH -->|remote close box| HS

  Theme[settingsStore.theme] --> SF[spriteFor]
  SF --> PS[PixelSprite call sites]
```

## Components and Interfaces

### `apps/web/src/app/local-source.ts` (new)

See Decision 1. Exports `LocalSourceKind`, `LocalSourceError`, `LocalSource`, `LocalSourceDeps`, `chooseVideoFile`, `createVideoFileSource`.

### `apps/web/src/app/types.ts` (changes)

```typescript
export interface AudioHandle {
  // ...existing members
  /** Re-points the encoder input after the audio track changed (Requirement 1.10, 1.16). */
  refresh(stream: MediaStream): void;
}
```

### `apps/web/src/app/call-media.ts` (changes)

```typescript
export interface CallMediaDeps {
  // ...existing members
  /** True while the remote participant's video is hidden (Requirement 3.7). Defaults to never hidden. */
  isHidden?: () => boolean;
}
export interface CallMedia {
  // ...existing members
  refreshAudioSource(stream: MediaStream): void;
}
```

### `apps/web/src/app/compose.ts` (changes)

```typescript
export interface AppRuntime {
  // ...existing members
  useVideoFile(): Promise<void>;
  useCamera(): Promise<void>;
  localSourceLabel(): string | null;
}
```

Internal: `current.media` construction passes `isHidden: () => hiddenStore.getState().isHidden(call.peerId)` into `createCallMedia`.

### `apps/web/src/windows/layoutStore.ts` (changes)

`openRemoteWindow`, `closeRemoteWindow` (Decision 2); `merge` filters `'remote'`/`'restored'` out of a persisted `open` array (Decision 2); `defaultOpenWindows()` (in `packages/core/src/desktop.ts`) drops `'remote'`.

### `apps/web/src/stores/hiddenStore.ts`, `participantSelectionStore.ts`, `remoteWindowBridge.ts` (new)

See Decisions 2 and 3.

### `apps/web/src/phone-book/validation.ts`, `idb-store.ts` (changes)

See Decision 5. `PhoneBookStore`'s `list`/`put`/`delete`/`replace` are keyed by `participantId` instead of `address`; `PhoneBook.findByAddress` is renamed `findByParticipantId` with `session/caller-id.ts`'s `CallerIdDeps.phoneBook` and `compose.ts`'s wiring updated to match (a straightforward rename, since both already receive the id string positionally).

### `apps/web/src/ui/sprites.ts`, `halloweenSprites.ts` (changes/new)

See Decision 6.

## Data Models

| Model | Side | Fields | Notes |
| --- | --- | --- | --- |
| `LocalSource` | TS (`apps/web`) | `kind`, `label`, `stream`, `error`, `close()` | Not persisted |
| `Contact` | TS (`apps/web`), IndexedDB | `name`, `participantId` | v2 schema; supersedes `{ name, address }` |
| `StoredContactV2` | IndexedDB only | `name`, `participantId` | Same shape as `Contact`; invalid ids are derived at load as `PhoneBookState.invalidContactIds` |
| `HiddenState` | TS (`apps/web`), in-memory zustand | `hidden: Set<string>` | Never persisted (localStorage or IndexedDB) |
| `ParticipantGroup` | TS (`packages/core`) | `id: 'visible' \| 'hidden'`, `label`, `count`, `rows` | `'lurkers'` removed |
| `ParticipantRow` | TS (`packages/core`) | `id`, `name`, `transmittingAudio`, `hidden` | `hidden` is new |
| `Sprite` sets | TS (`apps/web/src/ui`) | `CLASSIC_SPRITES`, `HALLOWEEN_SPRITES`: `Record<SpriteSlot, Sprite>` | Same key set, enforced by `typeof CLASSIC_SPRITES` on `HALLOWEEN_SPRITES` |

## Error Handling

| Condition | Behavior |
| --- | --- |
| Chosen file cannot be decoded as video | `LocalSource` promise rejects with `unplayable`; previous `LocalSource` keeps running; Source_Message "This file cannot be played." (Requirement 1.12) |
| Chosen file has no audio track | `LocalSource` resolves; Source_Message "This file has no audio; sending silence." (1.13); video still sent |
| Chosen file has no video track | `LocalSource` promise rejects with `no-video`; previous source kept; Source_Message "This file has no video." (1.14) |
| Video_File_Source stops unexpectedly during a call | `onPlaybackFailed()` switches to Camera_Source; Source_Message "The file stopped; switched to the camera." (1.15); if the camera also fails, falls through to the existing PS 7.4 camera-unavailable error and silence |
| `replaceTrack`-equivalent swap fails (new source produced no track) | Swap aborted before closing the old source; Session stays connected on the previous source (7.2) |
| Remote_Window close box clicked mid-call | `hiddenStore.hide(peerId)`; window closes; Session continues (2.10, 3.11) |
| Call ends while a participant is hidden | `hiddenStore.clear()`; `closeRemoteWindow()`; next call starts with every participant visible (3.10) |
| Phone_Book: empty name or participant ID | `ContactSchema` rejects; "Name and Participant ID are required" shown, nothing stored (5.4) |
| Phone_Book: participant ID fails `parsePeerId` | `ContactError = 'INVALID_ID'`; message names the Participant ID field (5.5) |
| Phone_Book: duplicate participant ID | `ContactError = 'DUPLICATE'`; duplicate message shown (5.6) |
| Phone_Book migration: a v1 `address` fails `parsePeerId` | Contact kept, shown, flagged `invalidId`; Call disabled until edited to a valid value (5.9) |
| Phone_Book IndexedDB open fails (quota, blocked) | Existing `persistError` surface in `phoneBookStore.ts` unchanged; no new failure mode introduced by this spec |
| Demo Mode on, Edit > "Use Video File..." activated | Item is disabled (`enabled: !state.demo`); no handler runs (1.17) |
| Show while the chat channel is not open | Decoder re-armed with `expectKeyFrame()`; no request sent; the next settings-change keyframe recovers the picture (3.17) |
| Far end ignores the keyframe request (older client) | Decoder keeps dropping deltas until that peer's next settings-change keyframe; accepted (3.17) |

## Testing Strategy

- **Unit tests** (Vitest, Testing Library): `LocalPanel` button wiring and disabled states; `PhoneBookPanel` field rendering (Participant ID label, no Conference ID/Password/Send/Receive Video); `AudioPanel` without Lurkers/`>`; `ParticipantListPanel` Video_Cell keyboard activation and accessible name; `MenuBar` Hide/Show label and Use Video File/Use Camera items; `MacWindow` close/zoom/grow box Sprite swap by theme; `remoteWindowBridge`/`hiddenStore` subscription wiring with a fake store.
- **Property tests** (fast-check, ≥100 runs; `fcOptions` from `@rvr/core/testing`, matching the repo's existing convention): see Correctness Properties below for the specific properties and their file names.
- **Integration tests** (Vitest + Testing Library, following `app.integration.test.tsx`'s existing pattern of a fake `MediaPlatform`/`AppPeerConnection`): a full call with a fake `MediaPlatform.createCapture`/`startAudio`, asserting (a) the Remote_Window is absent before the call and present after `callState` reaches `Active`, absent again after hang-up; (b) hiding the participant stops `codec.decode` calls (spy on the fake codec) while `audio.pushFrame` keeps being called; (c) `useVideoFile()` with a fake `File`/`HTMLVideoElement` (jsdom's `HTMLMediaElement` stubbed, matching the existing `clipSource.test.ts`/`demoAudio.test.ts` pattern of injecting fakes for `captureStream`, `play`) swaps the local stream's tracks without tearing down `call-media.ts`'s `capture`/`audio` handles (spy that `createCapture`/`startAudio` are each called exactly once for the whole call).
- **Playwright** (`apps/web/e2e/`):
  - `ui-layout.spec.ts` and `ui-helpers.ts`: Demo Mode simulates an Active call, so the existing demo-based default table, non-overlap, chrome and restored-window tests keep all five windows including `remote` at `306, 36, 162, 186` (Requirement 2.11); `DEFAULT_RECTS`/`WINDOW_KEYS` are unchanged. New tests cover the call-scoped behaviour: after File > Hang Up in Demo Mode, `window-remote` and `window-restored` are not visible and the four remaining windows keep their table rects (this is the deterministic "four windows at start" geometry, since Demo Mode's `hangUp` sets `callState: 'None'`); in a non-demo page without a call (as `call.spec.ts` already loads), `window-remote` is not visible at startup. `demo-clips.spec.ts` (which expects `window-remote` and `window-restored` visible at startup) keeps passing only because the install-time sync of `installRemoteWindowBridge` opens the window in Demo Mode.
  - `call.spec.ts` (two real browser contexts, existing loopback call): a new scenario loads a small fixture video through `page.setInputFiles` on the Local_Window's file `<input>` (added `accept="video/*"` input, currently none exists) and asserts the remote peer's canvas pixels change source (reusing the existing `remoteFrameHasPixels`/canvas-hash helpers already in that file and `demo-clips.spec.ts`). The test video is generated at test time inside the page, so no binary is committed and no `ffmpeg` is needed: a helper `apps/web/e2e/generate-test-video.ts` runs `page.evaluate` that draws a moving pattern on a canvas, takes `canvas.captureStream()` plus an `AudioContext` oscillator `MediaStreamDestination` audio track, records about 1.5 s with `MediaRecorder` (`video/webm`), and returns the bytes. The spec passes them to `setInputFiles({ name: 'test-clip.webm', mimeType: 'video/webm', buffer })`. The test skips with a message when `MediaRecorder.isTypeSupported('video/webm')` is false.
  - `button-padding.spec.ts` (new): the geometry assertion over all visible text buttons described in Decision 8, in both themes at 1280x800 and 640x400. All `ui-visual.spec.ts` baselines whose pixels change (taller buttons) are regenerated by Playwright.
  - A new `participants.spec.ts`: hides the remote participant via the Video_Cell, asserts the Remote_Window closes and the Participant_List moves the row to "Hidden Users (1)"/"Visible Users (0)" while the footer stays "1 participant"; shows it again via the Hide_Show_Item and asserts the reverse. It also changes the View_Mode (Side_By_Side) while the participant is hidden and asserts that `window-remote` and `window-restored` stay closed and the row stays under "Hidden Users (1)" (Requirement 3.15).
  - `ui-visual.spec.ts`: baselines regenerated (Playwright-only, never hand-edited — Requirement 7.6) for: a new Halloween-theme screenshot showing the Sprite artwork, a post-hang-up four-window screenshot in both themes at both existing viewports (existing demo desktop baselines stay five-window and are only regenerated if Halloween sprites change them), and an updated Phone_Book screenshot with the simplified fields. The existing `phonebook-1280x800-classic.png` and any `desktop-*` baseline whose pixels change (Halloween sprites, Lurkers removal, participant rows) are regenerated by Playwright, not hand-patched.
  - `demo-clips.spec.ts`, `timing.spec.ts`: `timing.spec.ts`'s `getByLabel('Address')` → `getByLabel('Participant ID')` (Decision 5); no other change needed since Demo_Mode's Remote_Window is already open throughout (Requirement 2.11).
- **Repo-level tests** (`apps/web/test/`): new `verify-no-lurkers.test.ts` (grep-style check, same shape as `verify-no-secrets.test.ts`) asserting no source file under `apps/web/src` contains the string "Lurkers" outside of a code comment documenting the removal (the comment in this design doc and in `ui.md`'s change record are outside `apps/web/src`, so they are unaffected).

## Correctness Properties

*A property is a characteristic or behavior that should hold true across all valid executions of a system — essentially, a formal statement about what the system should do. Properties serve as the bridge between human-readable specifications and machine-verifiable correctness guarantees.*

This spec's properties are numbered 81–99, continuing immediately after the product spec's Properties 1–67 and the security-hardening spec's Properties 68–80, so the three specs share one global numbering. TypeScript property tests use `*.property.test.ts` in `apps/web`/`packages/core`, per `structure.md`'s naming convention.

### Property 81: A missing audio track never blocks sending video from a Local_Source

For any `MediaStream` with at least one video track and zero audio tracks, building a `LocalSource` from it resolves successfully, its `stream` always has at least one video track, and `call-media.ts`'s existing audio-track guard (`stream.getAudioTracks().length > 0`) is false for it, so no `AudioHandle` is created and the Session proceeds with video only.

**Validates: Requirements 1.5, 1.13**
Test file: `apps/web/src/app/local-source.property.test.ts`

### Property 82: Switching the Local_Source never drops the track count the new source provides

For any two `MediaStream`s A (initial) and B (replacement), each with between 0 and 2 tracks of any kind, replacing A's tracks with B's tracks via the swap routine in `compose.ts` leaves the shared `MediaStream` object's track kinds equal to exactly B's track kinds (no track of A survives unless B also supplies that kind), and the `MediaStream` object identity is preserved (the same stream object is mutated in place, not replaced), matching the existing `selectCamera` behavior this generalizes.

**Validates: Requirements 1.10**
Test file: `apps/web/src/app/local-source.property.test.ts`

### Property 83: The Remote_Window is open if and only if the call is Active

For any finite sequence of `callState` transitions drawn from `{'None', 'Offering', 'Connecting', 'Active', 'Ended', 'Failed'}`, after applying `installRemoteWindowBridge`'s subscription to each transition in order, `layoutStore.open.includes('remote')` is true exactly when the most recent state in the sequence is `'Active'`.

**Validates: Requirements 2.1, 2.2, 2.3, 2.6**
Test file: `apps/web/src/stores/remoteWindowBridge.property.test.ts`

### Property 84: A persisted "remote open" layout never reopens the Remote_Window before a call

For any persisted `{ layout, open }` pair (`open` an arbitrary subset of `MAC_WINDOW_IDS`, `layout` arbitrary valid `MacRect`s), loading it through `layoutStore`'s `merge` and then rendering the initial state (before any `callState` transition) never includes `'remote'` or `'restored'` in `open`, regardless of whether the persisted `open` contained them.

**Validates: Requirements 2.1, 2.12**
Test file: `apps/web/src/windows/layoutStore.property.test.ts`

### Property 85: Every Halloween Sprite matches its Classic counterpart's dimensions

For any `SpriteSlot` key shared by `CLASSIC_SPRITES` and `HALLOWEEN_SPRITES`, the two Sprites at that key have equal `width` and equal `height`, and for the three chrome slots (`closeBox`, `zoomBox`, `growBox`) those dimensions are exactly `(11, 11)`, `(11, 11)`, and `(15, 15)` respectively in both themes.

**Validates: Requirements 6.4**
Test file: `apps/web/src/ui/sprites.property.test.ts`

### Property 86: Hiding and showing a participant is a round trip on the Participant_List model

For any non-empty list of distinct participant ids and any one id drawn from that list, computing `participantRows(participants, hiddenSetWith(id))` and then `participantRows(participants, hiddenSetWithout(id))` (hide, then show) yields a `ParticipantListModel` equal to `participantRows(participants, emptyHiddenSet)`, and the footer string is identical across all three calls.

**Validates: Requirements 3.1, 3.2, 3.4, 3.6, 3.9**
Test file: `packages/core/src/desktop.property.test.ts`

### Property 87: Visible-plus-hidden counts always equal the total, and the footer always reflects the total

For any list of participants and any subset of their ids as the hidden set, `participantRows(...)`'s `visible` group count plus its `hidden` group count equals `participants.length`, and the footer string equals `"1 participant"` when that length is 1 and `` `${participants.length} participants` `` otherwise, regardless of which ids are hidden.

**Validates: Requirements 3.5, 3.6**
Test file: `packages/core/src/desktop.property.test.ts`

### Property 88: A hidden participant's video is never decoded, and its audio is always still processed

For any sequence of incoming video and audio wire messages interleaved in any order, and for `isHidden` returning any fixed boolean for the duration of the sequence, running them through `call-media.ts`'s `channels.video.onmessage`/`channels.audio.onmessage` handlers results in zero calls to `codec.decode` when `isHidden()` is true for the whole sequence, and exactly as many `audio.pushFrame` calls as valid audio messages regardless of `isHidden()`'s value.

**Validates: Requirements 3.7, 3.8**
Test file: `apps/web/src/app/call-media.property.test.ts`

### Property 89: Ending a call clears every hidden participant and resets View_Mode

For any non-empty set of hidden participant ids and any `ViewMode` other than `Authentic_Only`, after a `callState` transition from `'Active'` to any non-`'Active'` state, `hiddenStore`'s hidden set is empty and `settingsStore.viewMode` is `'Authentic_Only'`.

**Validates: Requirements 2.8, 3.10**
Test file: `apps/web/src/stores/remoteWindowBridge.property.test.ts`

### Property 90: The Remote_Window's close box and the Video_Cell toggle agree

For any sequence of toggles mixing "activate the Video_Cell for participant P", "activate the Hide_Show_Item for the selected participant (P selected)", and "activate the Remote_Window's close box while showing P", applied in any order, after each step `hiddenStore.isHidden(P)` equals whether the Remote_Window for P is open in `layoutStore` negated (open iff not hidden), i.e. the two views of hidden state never disagree.

**Validates: Requirements 2.10, 3.1, 3.2, 3.3, 3.11**
Test file: `apps/web/src/stores/hiddenStore.property.test.ts`

### Property 91: Contact validation accepts a contact if and only if both fields are non-blank and the Participant_ID is new and passes Peer_ID_Rules

For any candidate book of contacts built by folding only-accepted `addContact` calls, and any new candidate `Contact`, `addContact(book, candidate).ok` is true if and only if `candidate.name.trim() !== ''`, `candidate.participantId.trim() !== ''`, `parsePeerId(candidate.participantId) !== null`, and no existing book entry has the same `participantId`.

**Validates: Requirements 5.3, 5.4, 5.5, 5.6**
Test file: `apps/web/src/phone-book/phone-book.property.test.ts`

### Property 92: The Phone_Book schema migration is a name/id-preserving bijection that drops every removed field

For any list of v1-shaped stored contacts (`{ name, address }`, `address` an arbitrary string, duplicates allowed since v1 never enforced uniqueness beyond its own key), migrating them produces exactly as many v2 contacts, each with the same `name` and `participantId` equal to the original `address`, none carrying an `address`, `conferenceId`, `password`, `sendVideo`, or `receiveVideo` field, and and the load-time `invalidContactIds` set contains a `participantId` if and only if `parsePeerId` of it is null.

**Validates: Requirements 5.7, 5.8, 5.9**
Test file: `apps/web/src/phone-book/migration.property.test.ts`

### Property 93: Calling a migrated contact is blocked exactly when its Participant_ID is invalid

For any migrated contact, the Phone_Book's Call action is enabled for that contact if and only if `parsePeerId(contact.participantId) !== null`.

**Validates: Requirements 5.9**
Test file: `apps/web/src/panels/PhoneBookPanel.property.test.tsx`

### Property 94: No accessible name or description in the rendered UI ever equals or contains "Lurkers"

For any `MenuState`/`AudioPanel` props/`ParticipantListPanel` props drawn from reasonable generators (open window sets, theme, call state, participant lists of varying size), the rendered accessible tree (via Testing Library's accessible-name computation) contains no node whose accessible name or accessible description includes the substring "Lurkers".

**Validates: Requirements 4.1, 4.2, 4.5**
Test file: `apps/web/src/panels/panels.property.test.tsx`

### Property 95: The Audio_Panel keeps its default size and leaves no empty area after removing Lurkers and the next-tab arrow

For any viewport width between the Audio_Panel's minimum and a generous upper bound, rendering `AudioPanel` yields an outer box of exactly 96×222 CSS pixels (at 1x layout, unaffected by viewport), and the combined bounding box of its visible tab-row controls (PTT only) has no horizontal gap wider than one existing control's own internal padding between it and the row's edges.

**Validates: Requirements 4.4**
Test file: `apps/web/src/panels/panels.property.test.tsx`

### Property 96: A view mode other than Authentic_Only is never reachable, and the Restored_Window is never open, while no call is Active

For any sequence of menu actions (including attempts to select Side_By_Side or Restored_Only) applied while `hasSession` is false, `settingsStore.viewMode` stays `'Authentic_Only'` and `layoutStore.open` never includes `'restored'`.

**Validates: Requirements 2.6, 2.7**
Test file: `apps/web/src/menus/menuActions.property.test.ts`

### Property 97: Switching themes changes only Sprite identity and color tokens, never any window or control geometry

For any `LayoutState` (arbitrary valid `MacLayout`) and either theme value, switching `settingsStore.theme` between `'classic'` and `'halloween'` leaves every window's `MacRect` in `layoutStore.layout` and every non-Sprite CSS dimension token (`THEME_METRICS`, and every `*Width`/`*Height`-named export of `theme.ts`) unchanged; only the `Sprite` object returned by `spriteFor` for a fixed slot and the active theme's `ThemeColors` values differ.

**Validates: Requirements 6.5, 6.6, 6.7**
Test file: `apps/web/src/ui/sprites.property.test.ts`

### Property 98: A Text_Button always keeps its label clear of its edges and never shrinks below its reference size

For any label width from 0 to 400 px and any minimum width from `{0, 35, 36, 38, 58}`, `textButtonBox(labelWidth, minWidth)` returns a width of at least `max(minWidth, labelWidth + 2 × 2 + 2 × 1)`, a height of at least 13, a horizontal label clearance of at least 2 px on each side (the label is centered, and any extra width from the minimum width is shared equally), and a vertical label clearance of at least 1 px on each side. In addition, for every CSS rule in `apps/web/src/styles/*.css` and `apps/web/src/panels/*.css` whose selector targets a Text_Button, the rule declares no `width`, `height`, `max-width`, or `max-height`, and declares no `padding` below 1 px vertical and 2 px horizontal.

**Validates: Requirements 10.2, 10.3, 10.4**
Test files: `packages/core/src/buttonMetrics.property.test.ts` (metrics) and `apps/web/test/verify-button-css.test.ts` (CSS rule check)

### Property 99: Showing a hidden participant never draws a delta before a keyframe and never floods keyframe requests
For any sequence of events drawn from hide, show, incoming video message (key or delta), chat-channel open/close, and clock advances of 0 to 5000 ms, run through `call-media.ts` with a fake codec that models `decoderNeedsKey`: (a) after every show, no frame is passed to `onRemoteFrame` until a keyframe has been decoded, and every delta that arrives before it is discarded; (b) the number of `{"type":"keyframe-request"}` messages sent on the chat channel never exceeds one per outstanding period, that is, between two sent requests either a keyframe was decoded or at least 2000 ms passed; (c) no request is sent while the chat channel is not open; (d) for any number of received keyframe-request messages before the next `encode`, the fake encoder's next frame is a keyframe and the frame after it is a delta, and no request message reaches the chat store.
**Validates: Requirements 3.9, 3.17**
Test file: `apps/web/src/app/call-media-keyframe.property.test.ts`
