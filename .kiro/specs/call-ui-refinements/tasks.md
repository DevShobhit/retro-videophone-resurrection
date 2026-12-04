# Implementation Plan: Call UI Refinements

## Overview

Implementation language is TypeScript (React 19, zustand, `idb`, Vitest, fast-check, Playwright), matching `design.md`. Work proceeds in groups that follow the design decisions: Lurkers removal, call-scoped Remote_Window, hidden participants, Phone_Book simplification, Video_File_Source, Halloween sprites, Participant ID wording, Text_Button padding, then `ui.md` and Playwright. Groups that edit the same files (`App.tsx`, `menuModel.ts`/`menuActions.ts`, `layoutStore.ts`, `ParticipantListPanel.tsx`, `AudioPanel.tsx`, `compose.ts`, `call-media.ts`, `ConnectDialog.tsx`) are sequenced by the dependency graph at the end.

Property tests use `fcOptions` from `@rvr/core/testing` with at least 100 runs. Baselines in `apps/web/e2e/__screenshots__/` are regenerated only by running Playwright, never edited by hand (Requirement 7.6). Paths are relative to the repo root.

## Tasks

- [x] 1. Remove Lurkers
  - [x] 1.1 Rework `participantRows` in `packages/core/src/desktop.ts`
    - Drop the `'lurkers'` group id, make `groups` a two-tuple (`visible`, `hidden`), add the `hiddenIds: ReadonlySet<string> = new Set()` parameter and the `hidden` field on `ParticipantRow`.
    - Derive both counts and the footer from the same `rows` array ("1 participant" / "N participants").
    - Update existing `packages/core` tests that expect three groups.
    - _Requirements: 3.4, 3.5, 3.6, 4.1_
  - [x] 1.2 Propagate the two-group model in `apps/web/src/panels/ParticipantListPanel.tsx`
    - Fix types so the panel renders only "Visible Users (N)" and "Hidden Users (M)"; remove any "Lurkers" text or description.
    - Update `ParticipantListPanel` unit tests.
    - _Requirements: 4.1, 4.5_
  - [x] 1.3 Remove the Lurkers tab and ">" button from `apps/web/src/panels/AudioPanel.tsx`
    - Delete both disabled buttons from `.rvr-audio-tabs`; keep the PTT tab and PTT behaviour unchanged.
    - Change the tab-row rule in `AudioPanel.css` so the PTT tab fills the row and the panel stays 96x222 with no empty area.
    - Update `AudioPanel` unit tests.
    - _Requirements: 4.2, 4.3, 4.4, 4.5_
  - [ ]* 1.4 Write property tests for the Participant_List model
    - **Property 86: Hiding and showing a participant is a round trip on the Participant_List model**
    - **Property 87: Visible-plus-hidden counts always equal the total, and the footer always reflects the total**
    - Test file: `packages/core/src/desktop.property.test.ts`
    - **Validates: Requirements 3.1, 3.2, 3.4, 3.5, 3.6, 3.9**
  - [ ]* 1.5 Write the Lurkers-absence tests
    - **Property 94: No accessible name or description in the rendered UI ever equals or contains "Lurkers"**
    - Test file: `apps/web/src/panels/panels.property.test.tsx`
    - Add `apps/web/test/verify-no-lurkers.test.ts` (same shape as `verify-no-secrets.test.ts`) asserting no file under `apps/web/src` contains "Lurkers" outside comments.
    - **Validates: Requirements 4.1, 4.2, 4.5**
  - [ ]* 1.6 Write the Audio_Panel layout property test
    - **Property 95: The Audio_Panel keeps its default size and leaves no empty area after removing Lurkers and the next-tab arrow**
    - Test file: `apps/web/src/panels/panels.property.test.tsx`
    - **Validates: Requirements 4.4**

- [x] 2. Call-scoped Remote_Window
  - [x] 2.1 Drop `'remote'` from `defaultOpenWindows()` in `packages/core/src/desktop.ts`
    - Four windows open at start (`video`, `audio`, `talk`, `participants`); keep the `306,36,162,186` rect in `defaultMacLayout()` and do not bump `LAYOUT_VERSION`.
    - Update core layout tests for the four-window default and non-overlap at 766x403.
    - _Requirements: 2.1, 2.4, 2.12_
  - [x] 2.2 Add `openRemoteWindow` and `closeRemoteWindow` to `apps/web/src/windows/layoutStore.ts`
    - `openRemoteWindow` calls `openWindow('remote')` (stored rect clamped by `fitMacRect`); `closeRemoteWindow` closes `remote` and `restored` and sets `viewMode` to `Authentic_Only`.
    - In the persist `merge`, filter `'remote'` and `'restored'` out of the restored `open` array while keeping the stored rects.
    - _Requirements: 2.1, 2.3, 2.4, 2.5, 2.8_
  - [x] 2.3 Create `apps/web/src/stores/remoteWindowBridge.ts` and edit `apps/web/src/stores/viewModeBridge.ts`
    - `installRemoteWindowBridge(store)` first applies the store's CURRENT `callState` (the Demo runtime is already `Active` before the bridge subscribes, so a subscription alone never opens its Remote_Window), then subscribes: on entering `Active` call `openRemoteWindow()` then `applyViewMode(settings.viewMode)`; on leaving `Active` call `closeRemoteWindow()`. The install-time sync with a non-`Active` store also closes a window left open by the previous runtime.
    - Remove the mount-time `if (initial !== 'Authentic_Only') apply(initial)` branch from `installViewModeBridge`.
    - Rewrite the tests in `apps/web/src/panels/restored-video.test.tsx` that encode the old behaviour (saved non-default mode applied at start; `remote` open after any mode change without a call).
    - _Requirements: 2.2, 2.3, 2.6, 2.7, 2.8_
  - [x] 2.4 Install the bridge in `AppView` in `apps/web/src/app/App.tsx`
    - Add `useEffect(() => installRemoteWindowBridge(runtime.store), [runtime])` so it attaches and detaches across the real/demo runtime remount; Demo Mode (already `Active` when the bridge installs) opens the window at `306,36,162,186` through the install-time sync.
    - _Requirements: 2.2, 2.3, 2.11_
  - [x] 2.5 Disable view modes outside a call in `apps/web/src/menus/menuModel.ts` and `apps/web/src/menus/menuActions.ts`
    - Side_By_Side and Restored_Only are enabled only when `restorationEnabled && hasSession` (Authentic_Only stays always enabled); the description is `NO_SESSION_DESCRIPTION` ("Available during a call") when the missing session is the reason.
    - Participants menu: `part.video` becomes "Local Video Window" and toggles only `video` (remove the `video-windows` action, which opens `remote` and bypasses the hidden state); `part.restored` is disabled with `NO_SESSION_DESCRIPTION` while `!hasSession`.
    - Guard the `setView` action so it does nothing without a session.
    - _Requirements: 2.6, 2.7_
  - [ ]* 2.6 Write property test for the call-scoped window
    - **Property 83: The Remote_Window is open if and only if the call is Active**
    - Test file: `apps/web/src/stores/remoteWindowBridge.property.test.ts`
    - **Validates: Requirements 2.1, 2.2, 2.3, 2.6**
  - [ ]* 2.7 Write property test for the persisted layout merge
    - **Property 84: A persisted "remote open" layout never reopens the Remote_Window before a call**
    - Test file: `apps/web/src/windows/layoutStore.property.test.ts`
    - **Validates: Requirements 2.1, 2.12**
  - [ ]* 2.8 Write property test for view-mode gating
    - **Property 96: A view mode other than Authentic_Only is never reachable, and the Restored_Window is never open, while no call is Active**
    - Test file: `apps/web/src/menus/menuActions.property.test.ts`
    - **Validates: Requirements 2.6, 2.7**

- [x] 3. Hide and show participant video
  - [x] 3.1 Create the hidden-state stores in `apps/web/src/stores/`
    - `hiddenStore.ts`: in-memory zustand store (no `persist`) with `hidden`, `isHidden`, `hide`, `show`, `toggle`, `clear`; plus the subscription that closes `remote` and `restored` when an id becomes hidden and calls `openRemoteWindow()` when it is shown.
    - `participantSelectionStore.ts`: `selected` and `select(id)`.
    - In `layoutStore.ts` `applyViewMode`, keep `remote` and `restored` closed while a participant is hidden.
    - In `remoteWindowBridge.ts`, call `hiddenStore.getState().clear()` on leaving `Active`.
    - _Requirements: 3.1, 3.2, 3.7, 3.9, 3.10, 3.11_
  - [x] 3.2 Gate remote video decoding in `apps/web/src/app/call-media.ts` and `apps/web/src/app/compose.ts`
    - Add optional `isHidden?: () => boolean` to `CallMediaDeps`; skip `codec.decode` in `channels.video.onmessage` while hidden; leave the audio handler untouched.
    - `compose.ts` passes `isHidden: () => hiddenStore.getState().isHidden(call.peerId)`.
    - _Requirements: 3.7, 3.8, 7.2_
  - [x] 3.3 Add the Video_Cell button and hidden rows to `apps/web/src/panels/ParticipantListPanel.tsx`
    - Replace the decorative video `<span>` with a `<button class="rvr-plist-video">` named "Hide video of <name>" / "Show video of <name>", `stopPropagation` on click, Enter and Space activate.
    - Pass `hiddenStore.hidden` to `participantRows`; replace local `selected` state with `participantSelectionStore`; keep the audio indicator for hidden rows.
    - Update the panel's CSS for the focus indicator; add unit tests for keyboard activation and accessible names.
    - _Requirements: 3.1, 3.4, 3.5, 3.6, 3.8, 3.12, 3.13_
  - [x] 3.4 Gate the remote window and redirect its close box in `apps/web/src/app/App.tsx`, `apps/web/src/windows/WindowHost.tsx`, `apps/web/src/windows/RndWindow.tsx`
    - `RemoteVideoWindow` renders `VideoPanel` with `stream={null}` and `frame={null}` while hidden.
    - `WindowHost` takes `onRemoteClose`; `AppView` wires it to `hiddenStore.hide(participants[0])`; `RndWindow` accepts an `onClose` override that replaces `close(id)`.
    - _Requirements: 2.10, 3.7, 3.11, 3.14_
  - [x] 3.5 Add the Hide_Show_Item in `apps/web/src/menus/menuModel.ts`, `apps/web/src/menus/menuActions.ts`, `apps/web/src/menus/MenuBar.tsx`
    - `MenuState.selectedParticipantHidden: boolean | null`; Participants menu item `part.hideShow` labelled "Hide Video" / "Show Video", disabled with "Select a participant first" when null.
    - `ACTION_HIDE_SHOW` toggles the selected id in `hiddenStore`; `MenuBar` supplies the state from the two stores.
    - Add menu unit tests.
    - _Requirements: 3.2, 3.3, 3.12_
  - [ ]* 3.6 Write property test for decode gating
    - **Property 88: A hidden participant's video is never decoded, and its audio is always still processed**
    - Test file: `apps/web/src/app/call-media.property.test.ts`
    - **Validates: Requirements 3.7, 3.8**
  - [ ]* 3.7 Write property test for call-end cleanup
    - **Property 89: Ending a call clears every hidden participant and resets View_Mode**
    - Test file: `apps/web/src/stores/remoteWindowBridge.property.test.ts`
    - **Validates: Requirements 2.8, 3.10**
  - [ ]* 3.8 Write property test for hide/show agreement
    - **Property 90: The Remote_Window's close box and the Video_Cell toggle agree**
    - Test file: `apps/web/src/stores/hiddenStore.property.test.ts`
    - **Validates: Requirements 2.10, 3.1, 3.2, 3.3, 3.11**
  - [x] 3.9 Request a keyframe when a hidden participant is shown
    - `apps/web/src/video/frame-codec.ts`: add `requestKeyFrame()` and `expectKeyFrame()` to `FrameCodec`; `WebCodecsPipeline` gets a `keyRequested` flag used as `keyFrame: changed || this.keyRequested` (cleared after the encode call), and `expectKeyFrame()` sets `decoderNeedsKey = true`; both are no-ops for the JPEG pipeline. Update fake codecs in tests that implement `FrameCodec`.
    - `apps/web/src/app/call-media.ts`: export `KEYFRAME_REQUEST` (`{"type":"keyframe-request"}`) and `KEYFRAME_REQUEST_TIMEOUT_MS = 2000`; add optional `subscribeHidden` to `CallMediaDeps`; on hidden-to-shown call `codec.expectKeyFrame()` and send one request on the `chat` channel when it is open and no request is outstanding (`outstandingSince` null, or 2000 ms old); clear `outstandingSince` after a decoded keyframe (`readHeader(bytes).header.key`); in `channels.chat.onmessage`, handle a strict `keyframe-request` message with `codec.requestKeyFrame()` before `WireChatSchema`, without reaching `useChatStore`.
    - `apps/web/src/app/compose.ts`: pass `subscribeHidden` built from `hiddenStore.subscribe` and `isHidden(call.peerId)`. Demo runtime is unchanged.
    - Unit tests in `apps/web/src/video/frame-codec.test.ts` (one forced keyframe, then deltas; deltas dropped after `expectKeyFrame()`) and `apps/web/src/app/call-media.test.ts` (request sent once on Show, no flood on repeated toggles, resend after a keyframe or 2 s, nothing sent with the channel closed, request message never shown as chat).
    - _Requirements: 3.9, 3.14, 3.17, 7.2_
  - [ ]* 3.10 Write property test for the keyframe request
    - **Property 99: Showing a hidden participant never draws a delta before a keyframe and never floods keyframe requests**
    - Test file: `apps/web/src/app/call-media-keyframe.property.test.ts`
    - **Validates: Requirements 3.9, 3.17**

- [ ] 4. Checkpoint - Remote window and hidden participants
  - Ensure all tests pass (`pnpm --filter @rvr/web test`, `pnpm typecheck`, `pnpm lint`), ask the user if questions arise.

- [x] 5. Simplify the Phone_Book
  - [x] 5.1 Change the `Contact` model and validation in `apps/web/src/phone-book/validation.ts`
    - `Contact = { name, participantId }`; `ContactSchema` uses `parsePeerId` from `@rvr/core/desktop`; add `INVALID_ID` to `ContactError` and `VALIDATION_MESSAGES` (duplicate and invalid messages name "Participant ID").
    - `addContact`/`editContact` key by `participantId`.
    - Rename the `{ name, address }` parameter of `startCall` in `apps/web/src/app/compose.ts` (AppRuntime and implementation), `ConnectDialog.onConnect`, and the callers in `apps/web/src/App.tsx` to `{ name, participantId }`.
    - Rename `PhoneBook.findByAddress` to `findByParticipantId` in `apps/web/src/session/caller-id.ts` and the wiring in `apps/web/src/app/compose.ts`.
    - _Requirements: 5.1, 5.3, 5.4, 5.5, 5.6, 5.10_
  - [x] 5.2 Add the IndexedDB v2 migration in `apps/web/src/phone-book/idb-store.ts` and `apps/web/src/stores/phoneBookStore.ts`
    - Export `DB_VERSION = 2` (currently an unexported `1`); the `upgrade` callback is async: read all v1 records from the old `contacts` store first, then delete it, recreate it with `keyPath: 'participantId'`, and write the migrated records. Nothing is stored for invalid ids.
    - Extract the record transform as a pure exported `migrateContacts` function for testing, and add a fake-indexeddb test that opens a version-1 database before the upgrade.
    - `phoneBookStore` exposes `invalidContactIds: ReadonlySet<string>` computed at `load()`.
    - _Requirements: 5.7, 5.8, 5.9_
  - [x] 5.3 Rework `apps/web/src/panels/PhoneBookPanel.tsx` and `phone-book.css`
    - Fields "Name" and "Participant ID" only; delete Conference ID, Password, Send Video and Receive Video; keep Directory Services and Help disabled with "Not available in this version".
    - Disable Call for a contact with an invalid id and show the `role="status"` hint; collapse the grid to two rows with no leftover space.
    - _Requirements: 5.1, 5.2, 5.4, 5.5, 5.9, 5.10, 5.11_
  - [x] 5.4 Update the demo phone book and the e2e label
    - `apps/web/src/demo/demoData.ts`: entries become `{ name, participantId }` with ids satisfying `parsePeerId`; `demoPhoneBook.ts` (including `findByParticipantId`) and `demoAppRuntime.ts` (`startCall` uses `contact.participantId`) follow; `demoPhoneBook.ts` stays in memory only.
    - `apps/web/e2e/timing.spec.ts`: `getByLabel('Address')` becomes `getByLabel('Participant ID')`.
    - _Requirements: 5.12, 5.13_
  - [ ]* 5.5 Write property test for contact validation
    - **Property 91: Contact validation accepts a contact if and only if both fields are non-blank and the Participant_ID is new and passes Peer_ID_Rules**
    - Test file: `apps/web/src/phone-book/phone-book.property.test.ts`
    - **Validates: Requirements 5.3, 5.4, 5.5, 5.6**
  - [ ]* 5.6 Write property test for the migration
    - **Property 92: The Phone_Book schema migration is a name/id-preserving bijection that drops every removed field**
    - Test file: `apps/web/src/phone-book/migration.property.test.ts` (also add a fake-indexeddb v1-to-v2 upgrade example)
    - **Validates: Requirements 5.7, 5.8, 5.9**
  - [ ]* 5.7 Write property test for the Call gate
    - **Property 93: Calling a migrated contact is blocked exactly when its Participant_ID is invalid**
    - Test file: `apps/web/src/panels/PhoneBookPanel.property.test.tsx`
    - **Validates: Requirements 5.9**

- [x] 6. Video file as Local_Source
  - [x] 6.1 Add `refresh(stream)` to the audio path in `apps/web/src/app/types.ts` and `apps/web/src/app/browser-platform.ts`
    - `AudioHandle.refresh` disconnects the old `MediaStreamSource` and connects a new one to the existing `micGain`/`analyser` graph, so mute, gain and PTT stay wired.
    - Update fake platforms in tests that implement `AudioHandle`.
    - _Requirements: 1.10, 1.16_
  - [x] 6.2 Create `apps/web/src/app/local-source.ts`
    - `LocalSource`, `LocalSourceError`, `LocalSourceDeps`, `chooseVideoFile()`, `createVideoFileSource(file, deps)` following `clipSource.ts`: object URL only, hidden muted looping `<video>`, canvas `captureStream()` with `imageSmoothingEnabled = false`, audio from the element's `captureStream()`, silence fallback when no audio track.
    - Map errors to `unplayable`, `no-video`, `no-audio`, and call `deps.onPlaybackFailed()` on later failure; `close()` revokes the URL and stops tracks.
    - _Requirements: 1.2, 1.3, 1.4, 1.5, 1.6, 1.7, 1.12, 1.13, 1.14, 1.15_
  - [x] 6.3 Add `refreshAudioSource(stream)` to `apps/web/src/app/call-media.ts`
    - Calls `audio?.refresh(stream)`; do not recreate `capture` or `audio`.
    - _Requirements: 1.10, 1.16_
  - [x] 6.4 Wire the Local_Source switching into `apps/web/src/app/compose.ts` and `apps/web/src/app/demoAppRuntime.ts`
    - Add `useVideoFile()`, `useCamera()`, `localSourceLabel()` and a `localSourceLabel` store field plus a Source_Message field in the app store.
    - Swap tracks in place on the shared `MediaStream`, call `refreshCapture()` and `refreshAudioSource()`, and close the old source only after the swap succeeds; no Peer_Connection renegotiation.
    - Fall back to the camera (then to the PS 7.4 error and silence) via `onPlaybackFailed`; release the file playback, camera and microphone at Session end while keeping the chosen file for the next Session.
    - Demo runtime implements both methods as no-ops.
    - _Requirements: 1.8, 1.9, 1.10, 1.12, 1.13, 1.14, 1.15, 1.17, 1.18, 7.1, 7.2, 7.4_
  - [x] 6.5 Add the Local_Window controls and title in `apps/web/src/panels/LocalPanel.tsx`, `apps/web/src/windows/WindowHost.tsx`, `apps/web/src/app/App.tsx`
    - "Use Video File..." button (hidden `<input type="file" accept="video/*">` with a test id) and "Use Camera and Microphone" button, each with an accessible name; "Use Video File..." disabled in Demo Mode with description "Not available in Demo Mode".
    - Show the Source_Message in the Local_Window; `windowTitle('local', …)` takes `sourceLabel` ahead of the existing fallback chain.
    - _Requirements: 1.1, 1.11, 1.12, 1.13, 1.14, 1.15, 1.17, 1.19_
  - [x] 6.6 Add the Edit menu items in `apps/web/src/menus/menuModel.ts` and `apps/web/src/menus/menuActions.ts`
    - `edit.useFile` "Use Video File..." (disabled in Demo Mode with "Not available in Demo Mode") and `edit.useCamera` "Use Camera and Microphone"; extend `MenuContext` with `useVideoFile` and `useCamera`.
    - _Requirements: 1.1, 1.17, 1.19_
  - [ ]* 6.7 Write property test for a missing audio track
    - **Property 81: A missing audio track never blocks sending video from a Local_Source**
    - Test file: `apps/web/src/app/local-source.property.test.ts`
    - **Validates: Requirements 1.5, 1.13**
  - [ ]* 6.8 Write property test for the track swap
    - **Property 82: Switching the Local_Source never drops the track count the new source provides**
    - Test file: `apps/web/src/app/local-source.property.test.ts`
    - **Validates: Requirements 1.10**
  - [ ]* 6.9 Write the integration test for source switching
    - Fake `MediaPlatform` and stubbed `HTMLMediaElement`: `useVideoFile()` swaps tracks while `createCapture` and `startAudio` are each called once; error, no-audio, no-video and playback-failure cases; mute, gain and PTT apply to file audio; Session end releases the sources.
    - Test file: `apps/web/src/app/local-source.integration.test.ts`
    - _Requirements: 1.4, 1.5, 1.6, 1.7, 1.8, 1.10, 1.12, 1.13, 1.14, 1.15, 1.16, 1.18, 7.5_

- [x] 7. Halloween sprites
  - [x] 7.1 Create the slot table and `spriteFor` in `apps/web/src/ui/sprites.ts`
    - `CLASSIC_SPRITES` with slots `appIcon` (factored out of `MenuBar.tsx`), `speaker`, `speakerMuted`, `mic`, `micMuted`, `picture`, `transmission`, `settings`, `document`, `closeBox`, `zoomBox`, `growBox`; muted variants carry a slash glyph in both sets.
    - `SpriteSlot` type and `spriteFor(slot, theme)`; keep existing flat constants as re-exports.
    - _Requirements: 6.2, 6.3, 6.9, 6.10_
  - [x] 7.2 Draw the Halloween artwork in `apps/web/src/ui/halloweenSprites.ts`
    - `HALLOWEEN_SPRITES: typeof CLASSIC_SPRITES` using only `ThemeColorToken` palettes, same width and height as the Classic slot (close and zoom 11x11, grow 15x15).
    - Motifs: pumpkin (`appIcon`, `document`), bat (`mic`, `micMuted`, `closeBox`), ghost (`speaker`, `speakerMuted`, `zoomBox`), skull (`picture`, `settings`), cauldron (`transmission`, `growBox`).
    - _Requirements: 6.1, 6.4, 6.5, 6.9_
  - [x] 7.3 Wire `spriteFor` into the components
    - `apps/web/src/menus/MenuBar.tsx` (`appIcon`), `apps/web/src/panels/AudioPanel.tsx` (speaker and mic, muted variants from the existing mute booleans), `apps/web/src/panels/VideoPanel.tsx` (`picture`, `transmission`, `settings`), `apps/web/src/dialogs/ReflectorDialog.tsx` (`document`), `apps/web/src/windows/MacWindow.tsx` (`growBox`, plus close and zoom `PixelSprite` overlays only when the theme is Halloween).
    - `apps/web/src/styles/mac-chrome.css`: hide the CSS zoom-box glyph under `[data-theme='halloween']`; Classic rendering stays unchanged.
    - Keep every accessible name and description identical; sprites stay `aria-hidden` with `image-rendering: pixelated`.
    - _Requirements: 6.2, 6.3, 6.6, 6.7, 6.8, 6.10_
  - [ ]* 7.4 Write property test for sprite dimensions
    - **Property 85: Every Halloween Sprite matches its Classic counterpart's dimensions**
    - Test file: `apps/web/src/ui/sprites.property.test.ts`
    - **Validates: Requirements 6.4**
  - [ ]* 7.5 Write property test for theme-independent geometry
    - **Property 97: Switching themes changes only Sprite identity and color tokens, never any window or control geometry**
    - Test file: `apps/web/src/ui/sprites.property.test.ts`
    - **Validates: Requirements 6.5, 6.6, 6.7**

- [~] 8. Checkpoint - Phone book, video file and sprites
  - Ensure all tests pass (`pnpm test`, `pnpm typecheck`, `pnpm lint`), ask the user if questions arise.

- [x] 9. Participant ID wording
  - [x] 9.1 Rename the user-facing term in `apps/web/src/dialogs/ConnectDialog.tsx`, `apps/web/src/App.tsx`, and every other visible string, and update the unit tests
    - `ConnectDialog.tsx`: label "Participant ID of the other person:"; `CONNECT_ERROR` becomes "Enter a valid Participant ID: 1 to 64 letters, digits, dots, colons, dashes or underscores."; comments use the new term.
    - `App.tsx` status header: "Your Participant ID:" followed by `selfId`.
    - Search `apps/web/src` (non-test files) for "peer id", "Peer id", "address", "Address" in JSX text, string literals, `aria-label`, `aria-description`, and `title`; replace each user-facing hit and leave internal identifiers (`parsePeerId`, `peerId`) and IP-address statements unchanged.
    - Update `apps/web/src/dialogs/connect.test.tsx`, `apps/web/src/demo/demo-network.test.tsx`, and `apps/web/src/app/app-demo-toggle.test.tsx` (matcher `/peer id/i` becomes `/participant id/i`); add a unit test for the label, the error message, and the "Your Participant ID:" status text.
    - _Requirements: 9.1, 9.2, 9.3, 9.4, 9.5_
  - [x] 9.2 Update the Playwright files and add the wording check
    - `apps/web/e2e/call.spec.ts` and `apps/web/e2e/session.ts`: comments and any matcher use "Participant ID"; `session.ts` keeps reading the own id from `header[aria-label="Status"] strong`.
    - Add `apps/web/test/verify-participant-id-wording.test.ts` (same shape as `verify-no-secrets.test.ts`) failing when a non-comment, non-test file under `apps/web/src` has a string literal or JSX text matching `/\bpeer id\b|\byour address\b/i`.
    - _Requirements: 9.3, 9.5_

- [x] 10. Text_Button padding
  - [x] 10.1 Add the shared padding rule and tokens
    - `packages/core/src/theme.ts`: add `buttonPadX: 2`, `buttonPadY: 1`, `buttonMinHeight: 13` (and `buttonLineHeight: 11`) to `THEME_METRICS`; regenerate `apps/web/src/styles/theme.generated.css` with `scripts/gen-theme-css.ts`. Create `packages/core/src/buttonMetrics.ts` with `textButtonBox(labelWidth, minWidth)`.
    - `apps/web/src/styles/mac-controls.css`: one shared rule for `.rvr-button` and `.rvr-tab` (padding `1px 2px`, `min-height: 13px`, `height: auto`, `line-height: 11px`); `.rvr-button-filter` / `-reset` / `-config` become `min-width` 35 / 36 / 38 px; add `.rvr-button-label`; the pressed shift is `translate(1px, 1px)` on the label and the unwrapped-text padding rule is deleted.
    - `apps/web/src/styles/mac-dialog.css` (`.rvr-button-ok`, `.rvr-connect-buttons .rvr-button-ok` to `min-width: 58px`), `apps/web/src/panels/secondary-panels.css` (`.rvr-tab` `min-height: 15px`, `padding-inline: 6px`), `apps/web/src/panels/AudioPanel.css` (drop the Lurkers `nth-child`, `.rvr-audio-next`, `padding: 0` and `margin: 0 -2px` rules, PTT `flex: 1 1 auto`, `.rvr-audio-talk` `min-height: 30px`), `apps/web/src/panels/phone-book.css` (`.rvr-pb-actions` column `min-width: 54px; width: max-content`, buttons `min-width: 100%`), and `apps/web/src/panels/talk-panel.css` (Chat bar padding and gaps for 15 px buttons). Keep the Audio_Panel at 96 px and the default rects unchanged.
    - _Requirements: 10.1, 10.2, 10.3, 10.5, 10.6_
  - [x] 10.2 Wrap every Text_Button label in `<span className="rvr-button-label">`
    - Search `apps/web/src` for `rvr-button` and `rvr-tab` and wrap the text of each Text_Button: `AudioPanel.tsx`, `TalkPanel.tsx`, `PhoneBookPanel.tsx`, `PicturePanel.tsx`, `MacFields.tsx`, `ConnectDialog.tsx`, `ReflectorDialog.tsx`, and the secondary panels; leave icon-only buttons, menu items, and the Video_Cell unchanged. Accessible names stay identical.
    - Update component unit tests that match button text by `textContent` of the button.
    - _Requirements: 10.1, 10.4, 10.5_
  - [x] 10.3 Add the geometry test `apps/web/e2e/button-padding.spec.ts`
    - For both themes at 1280x800 and 640x400 in Demo Mode, open every window and dialog with text buttons (Phone Book, Picture Adjust, Transmission, Local, Demo Clip Info, Connect, Reflector Message). For every visible `.rvr-button` and `.rvr-tab`: assert a `.rvr-button-label` exists when it has text; assert the label rect keeps at least 2 px from the left and right Inner_Edge and 1 px from the top and bottom Inner_Edge (border widths read with `getComputedStyle`); assert the button lies inside its window; assert the Filter, Reset, and Config minimum widths (35, 36, 38 px).
    - Add a pressed-state test: `page.mouse.down` on a button and assert the label stays inside the Inner_Edge and the button size is unchanged.
    - If the assertion fails because a label does not fit (for example "Push to Talk" in 96 px), fix the CSS in 10.1; widen the Audio window only as a last resort and then update `defaultMacLayout()`, `.kiro/steering/ui.md`, and the Audio rect checks in `apps/web/e2e/ui-layout.spec.ts`.
    - _Requirements: 10.4, 10.5, 10.6_
  - [ ]* 10.4 Write the Text_Button padding property tests
    - **Property 98: A Text_Button always keeps its label clear of its edges and never shrinks below its reference size**
    - Test files: `packages/core/src/buttonMetrics.property.test.ts` (metrics) and `apps/web/test/verify-button-css.test.ts` (no fixed `width`/`height` and no padding below 1 px / 2 px on a Text_Button rule)
    - **Validates: Requirements 10.2, 10.3, 10.4**

- [x] 11. Update the UI rules
  - [x] 11.1 Edit `.kiro/steering/ui.md`
    - State: four windows at start and the Remote_Window opening on connect and closing on call end at `306,36,162,186`; Edit items "Use Video File..." and "Use Camera and Microphone"; Participants "Hide Video" / "Show Video"; groups Visible Users and Hidden Users with no Lurkers group; Audio panel with PTT tab and no Lurkers tab or ">"; Phone Book fields Name and Participant ID; Halloween differs in "tokens and sprite artwork, never geometry" with the 4.5:1 and 2 px focus rules kept.
    - Remove the superseded statements ("Five windows open by default", "Hidden Users and Lurkers = 0 in v1", Lurkers disabled, Phone Book field list, "changes tokens only").
    - Wording: replace "peer id" with "Participant ID" in the Connect dialog rule (line 78) and in decision 5 (line 26); supersedes the "peer id" phrases.
    - Buttons: in the Visual language section replace the "Buttons" line (line 43: "13 px high text buttons ("Filter" 35 px, "Reset" 36 px, "Config" 38 px wide)") with the padded rule (2 px horizontal and 1 px vertical padding inside the 1 px border, grow to fit the label, 13 px height and the 35, 36, and 38 px widths are minimums, pressed shift stays inside the padding) and replace the sentence "widths come from the reference measurements; centre the text" in the Fonts line (line 46) with "the label is centred inside the padding". Keep "16 px RvrChicago". Add the geometry assertion for all visible text buttons (both themes, 1280x800 and 640x400) to the Verification section. The Audio panel row of the layout table (`16,36,96,222`) stays unchanged.
    - Add change-record entries with the approval date and spec id `call-ui-refinements` (the Participant ID and button padding entries are dated 2026-12-01).
    - _Requirements: 8.1, 8.2, 8.3, 8.4, 8.5, 8.6, 8.7, 8.8, 8.9, 8.10, 8.11_

- [x] 12. Playwright coverage and baselines
  - [x] 12.1 Update call-scoped geometry in `apps/web/e2e/ui-helpers.ts` and `apps/web/e2e/ui-layout.spec.ts`
    - Demo Mode simulates an Active call, so the existing five-window default table, non-overlap, chrome and restored-window tests stay unchanged (remote at `306,36,162,186`, restored at `484,36,162,186`). Add: after File > Hang Up in Demo Mode, `window-remote` and `window-restored` are not visible and the four other windows keep their table rects (helper `afterHangUp(page)`); in a non-demo page without a call, `window-remote` is not visible at startup; Audio panel 96x222 check.
    - Confirm `demo-clips.spec.ts` (expects `window-remote` and `window-restored` visible at startup) and the `call.spec.ts` `remoteFrameHasPixels` checks (remote canvas exists after connect) still pass.
    - _Requirements: 2.1, 2.2, 2.3, 2.4, 2.11, 4.4_
  - [x] 12.2 Create `apps/web/e2e/participants.spec.ts`
    - Hide via the Video_Cell: Remote_Window closes, "Hidden Users (1)" and "Visible Users (0)", footer stays "1 participant". Show via Participants > Show Video: reverse. Close box hides; no "Lurkers" text on the page.
    - Change the view mode to Side_By_Side while the participant is hidden: `window-remote` and `window-restored` stay closed and the row stays under "Hidden Users (1)".
    - _Requirements: 3.1, 3.2, 3.3, 3.4, 3.5, 3.6, 3.7, 3.11, 3.15, 4.1_
  - [x] 12.3 Create the test-time video helper
    - Add `apps/web/e2e/generate-test-video.ts`: a `page.evaluate` that draws a moving pattern on a canvas, takes `canvas.captureStream()` plus an `AudioContext` oscillator `MediaStreamDestination` audio track, records about 1.5 s with `MediaRecorder` (`video/webm`), and returns the bytes as a `Buffer` for `setInputFiles({ name, mimeType, buffer })`. The helper reports a skip when `MediaRecorder.isTypeSupported('video/webm')` is false.
    - Commit no binary file and use no `ffmpeg`.
    - _Requirements: 1.2, 1.3, 7.5_
  - [x] 12.4 Add the video-file scenario to `apps/web/e2e/call.spec.ts`
    - In the two-context loopback call, generate the video with the 12.3 helper and pass it to `setInputFiles` on the Local_Window file input, assert the Local_Window title shows the file name, the remote canvas changes source using the existing canvas-hash helper, and "Use Camera and Microphone" restores the camera; the Remote_Window exists only after the call connects and closes after hang-up.
    - _Requirements: 1.3, 1.8, 1.10, 1.11, 2.2, 2.3_
  - [x] 12.5 Extend `apps/web/e2e/ui-visual.spec.ts`
    - Add baselines for the post-hang-up four-window desktop in both themes at both existing viewports, a Halloween Sprite screenshot in Demo Mode, and the simplified Phone Book (Name and Participant ID); assert the Phone Book shows the "Participant ID" label and no Conference ID, Password, Send Video or Receive Video; assert geometry is identical in both themes; the existing baselines that contain buttons change because the buttons grow.
    - _Requirements: 4.4, 5.1, 5.2, 5.13, 6.7, 6.11, 10.6_
  - [x] 12.6 Regenerate baselines with Playwright
    - Run `pnpm --filter @rvr/web exec playwright test ui-visual --update-snapshots` to write `apps/web/e2e/__screenshots__/` for both themes; never edit an image by hand. Run it after 10.2 and 10.3 so that the baselines show the padded buttons.
    - _Requirements: 6.11, 7.6, 10.6_
  - [x] 12.7 Prove baseline stability
    - Run `pnpm --filter @rvr/web exec playwright test` five consecutive times without `--update-snapshots`; all five runs must pass. If any run differs, fix the nondeterminism (fonts, animation, demo data) and regenerate.
    - _Requirements: 7.5, 7.6_
  - [ ] 12.8 Dependency audit fixes
    - Fix the new dependency audit failures found at checkpoint 4 (user-approved 2026-12-01):
    - Add pnpm overrides in `pnpm-workspace.yaml` (same style and comment as the existing lodash-es / nanoid entries, "reached only through @excalidraw/excalidraw"): `'cross-spawn@>=7 <7.1.0': '^7.1.0'` (GHSA-ghv9-86vm-4v8m critical, GHSA-m6qr-m48x-3xhh high; path @excalidraw/excalidraw > cross-env > cross-spawn) and `'dompurify@<3.5.0': '^3.5.0'` (GHSA-hrxw-jjj6-2g2j high; path @excalidraw/excalidraw > @excalidraw/mermaid-to-excalidraw > mermaid > dompurify). Run one `pnpm install` with registry access (approved for this task only) to update `pnpm-lock.yaml`.
    - sonner (apps/web direct dependency, currently 2.0.8): the audit fails with "unknown release date" because the registry time map has no entry for 2.0.8. Pin sonner to the newest version that has a published release date and still satisfies the app's usage (check the registry metadata). If no 2.x version has a date, instead change `scripts/audit_deps.py` so an unknown release date is a non-blocking warning (like the transitive warnings), add a test for it, and update the dependency audit section of `.kiro/specs/retro-videophone-resurrection/design.md` (Requirement 27 policy).
    - Verify: `pnpm audit:deps` reports 0 failures; the web build, unit tests and the Whiteboard (Excalidraw) e2e still pass.
    - _Requirements: 7.5 (and product spec Requirement 27)_

- [~] 13. Final checkpoint - Full verification
  - Run `pnpm test`, `pnpm typecheck`, `pnpm lint`, `pnpm audit:deps` and the Playwright suite; ensure all pass, ask the user if questions arise.

## Notes

- Tasks marked with `*` are optional and can be skipped for a faster MVP.
- Each task references requirement criteria for traceability; properties 81 to 99 each have exactly one test sub-task.
- Same-file edits are sequenced across waves: `desktop.ts` (1.1, 2.1), `ParticipantListPanel.tsx` (1.2, 3.3), `AudioPanel.tsx` (1.3, 7.3), `remoteWindowBridge.ts` (2.3, 3.1), `App.tsx` (2.4, 3.4, 6.5), `menuModel.ts`/`menuActions.ts` (2.5, 3.5, 6.6), `compose.ts` (5.1, 3.2, 6.4, 3.9), `call-media.ts` (3.2, 6.3, 3.9), `frame-codec.ts` and its test (3.9), `MenuBar.tsx` (3.5, 7.3), `WindowHost.tsx` (3.4, 6.5), `ConnectDialog.tsx` (5.1, 9.1, 10.2), `App.tsx` (2.4, 3.4, 6.5, 9.1), `AudioPanel.tsx`/`AudioPanel.css` (1.3, 7.3, 10.1, 10.2), `ReflectorDialog.tsx` (7.3, 10.2), `PhoneBookPanel.tsx` (5.3, 10.2), `call.spec.ts` (12.4, 9.2), `ui-visual.spec.ts` (12.5, 12.6 baselines), and shared property test files.
- Participant ID wording (group 9) and Text_Button padding (group 10) follow the sprite wiring so that the same-file tasks above stay in different waves; the Audio_Panel stays 96 px wide (PTT tab alone on its row), so the default rect and the steering table need no change.
- Task 12.8 (dependency audit fixes, user-approved 2026-12-01) is required and runs in the last wave, so it blocks final checkpoint 13. It touches `pnpm-workspace.yaml`, `pnpm-lock.yaml`, `apps/web/package.json` and possibly `scripts/audit_deps.py` and the product design; it is the only task allowed a `pnpm install` with registry access.
- Demo Mode makes no network requests and writes nothing to IndexedDB for any feature here.

## Task Dependency Graph

```json
{
  "waves": [
    { "id": 0, "tasks": ["1.1", "1.3", "2.2", "5.1", "6.1", "6.2", "7.1"] },
    { "id": 1, "tasks": ["1.2", "1.4", "1.6", "2.1", "2.3", "2.7", "5.2", "6.7", "7.2"] },
    { "id": 2, "tasks": ["1.5", "2.4", "2.5", "2.6", "3.1", "5.3", "5.5", "5.6", "7.4"] },
    { "id": 3, "tasks": ["2.8", "3.2", "3.3", "3.7", "3.8", "5.4", "5.7", "7.5"] },
    { "id": 4, "tasks": ["3.4", "3.5", "3.6", "6.3"] },
    { "id": 5, "tasks": ["6.4", "7.3"] },
    { "id": 6, "tasks": ["3.9", "6.5", "6.6", "6.8", "6.9"] },
    { "id": 7, "tasks": ["3.10", "9.1", "10.1", "12.1", "12.3"] },
    { "id": 8, "tasks": ["10.2", "12.2", "12.4", "12.5"] },
    { "id": 9, "tasks": ["9.2", "10.3", "10.4", "11.1"] },
    { "id": 10, "tasks": ["12.6"] },
    { "id": 11, "tasks": ["12.7"] },
    { "id": 12, "tasks": ["12.8"] }
  ]
}
```
