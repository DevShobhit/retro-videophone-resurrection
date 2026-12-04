# UI Rules (apps/web)

Applies to every change under `apps/web/src`. Spec source: Requirements 21, 29 and 30, design section "Faithful CU-SeeMe interface", task group 21 in `.kiro/specs/retro-videophone-resurrection/`.

Goal: the web UI looks like the original 1990s Macintosh CU-SeeMe (System 7 era) on a checkerboard desktop that fills the browser viewport, using real data (demo data only in Demo Mode).

Change record: the user approved this UI system on 2026-11-17. It replaces the fixed 640x480 virtual desktop, integer scale and pointer mapping. Rule for sources: **images win, brief fills gaps**. The umich reference GIFs are the source of truth for colours and sizes; the user's brief fills values the images do not show.

Change record, spec `call-ui-refinements` (`.kiro/specs/call-ui-refinements/`). Each entry names the section it changes. Superseded lines stay in place and are marked "superseded 2026-12-01".
- 2026-12-01: remote video window exists only during a call; four windows at start (Windows and layout).
- 2026-12-01: hide/show video per participant, Hidden Users group, no Lurkers anywhere (Menus, Behaviour rules).
- 2026-12-01: Edit menu "Use Video File..." / "Use Camera and Microphone" (Menus, Behaviour rules).
- 2026-12-01: Phone Book fields reduced to Name and Participant ID (Behaviour rules).
- 2026-12-01: Halloween theme = tokens and sprite artwork, never geometry (decision 1, Visual language).
- 2026-12-01: "Participant ID" replaces "peer id" in all user-facing text (decision 5, Connect dialog).
- 2026-12-01: text buttons and tabs get 2 px horizontal / 1 px vertical padding; reference sizes become minimums (Visual language, Verification).

## Reference images

Local only, git-ignored, never committed: `docs/ui-reference/`. Use them to measure and to compare by eye. Never pixel-diff against them (their content differs).

| File | Size | Use |
| --- | --- | --- |
| `cortland-cu-bj.JPG` | 543x368 | Window set: two video windows, Audio panel, Chat Window, Participant List |
| `umich-screen.gif` | 885x867 | Native-size chrome: menu bar, checkerboard, video window strips, Participant List rows, Audio panel |
| `umich-chatwin.gif` | 404x226 | Exact Chat Window detail (title bar, transcript, scrollbar, entry, buttons) |
| `cortland-cu-toolbar.jpg` | 398x452 | Phone Book LAYOUT only. Re-skin it in Mac chrome. Never reproduce the Windows chrome |

## Decisions (approved by the user, 2026-11-17)

1. Theme: faithful 1990s gray Mac look is the DEFAULT. The Halloween palette is an optional theme toggle (a menu item) with the same layout and chrome; it changes tokens only, never geometry. Text contrast >= 4.5:1 and a visible 2 px focus hold in BOTH themes.
   - Superseded 2026-12-01 (`call-ui-refinements`): the Halloween theme differs from Classic in tokens and sprite artwork, never in geometry. See "Visual language". The contrast and focus rules above stay.
2. Platform: Macintosh System 7-era look (checkerboard desktop, menu bar, pinstriped title bars, close box left, zoom box right, grow box lower right). Not Windows.
3. Desktop: the 1 px checkerboard (`#a0a0a0`/`#606060`) fills the viewport in normal CSS pixels. No app zoom, no integer scaling, no virtual desktop. Browser zoom and devicePixelRatio apply as usual. Canvases, icons and sprites use `image-rendering: pixelated` / `crisp-edges`; canvases set `imageSmoothingEnabled = false`.
4. Windows: react-rnd with Mac chrome. Every window, video included, can be dragged and resized. Bounds are the desktop area below the menu bar (`bounds="parent"`). Keyboard move and resize, layout in localStorage with a version bump that drops older layouts.
5. Titles: video windows show the participant display name, else the peer id, else "CU-SeeMe User". IP addresses are never shown anywhere.
   - Superseded 2026-12-01 (`call-ui-refinements`): read "Participant ID" for "peer id". The user-facing term is "Participant ID" everywhere (Connect dialog, status header, Phone Book, titles). Code identifiers such as `peerId` keep their names.
6. Refusals: a third party refused (slot full, Requirement 2) or a signaling 1008 (duplicate id / origin) opens a Mac modal "Reflector Message" dialog with a document icon, the message "Sorry, maximum number of users exceeded." (or the specific 1008 reason) and a default "OK" button.
7. Content: real data only outside Demo Mode (see Demo mode). No canned names, chat lines, desktop icons or historic directory entries. The Finder "Hard Disk" window and desktop icons in the umich screenshot are OS, not CU-SeeMe: omit them. No Apple logo; use a small generic multicolour app icon.
8. Fonts: open-licensed Pixel Operator bitmap fonts, licences recorded in `apps/web/src/assets/fonts/README.md`. If no suitable open-licensed font file is available offline, STOP AND ASK THE USER. Do not invent or download a font without approval.
9. Features the originals do not show (restored view, whiteboard, Picture Adjust, Transmission, Local controls, Phone Book) are separate classic windows with the same chrome, opened from the menus.

## Visual language (tolerance +-1 px)

Classic (gray) theme values. Define them once in `packages/core/src/theme.ts`; CSS comes from `scripts/gen-theme-css.ts`. No inline hex in components. No blur, no alpha transparency, no `box-shadow` blur, no `filter: blur`, no gradients, no fractional pixels, no rem sizes. No `border-radius`, except the default-button ring below, drawn as pixel steps (not antialiased).

- Desktop: 1 px checkerboard `#a0a0a0` / `#606060`, equal pixel counts, origin at the viewport top left.
- Menu bar: 19 px high, `#ffffff`, then a 1 px `#000000` line (window area starts at y = 20). Generic multicolour app icon at the far left, then File, Edit, Conference, Participants. A "Demo" label shows while Demo Mode is on. Theme toggle at the right edge.
- Window frame: 1 px `#000000` outline plus a 1 px black drop edge at the right and bottom.
- Palette: `#cccccc` panel face, `#dddddd` light, `#ffffff` highlight, `#777777` shadow and stripe, `#555555` dark edge, `#666666`, `#333366`, `#666699` icon tones, `#aaaaaa`. Selection `#ccccff`, selection shade `#a3a3d7`.
- Title bar (measured): top edge `#ccccff`, then alternating `#eeeeee` / `#777777` pinstripe rows, bottom edge `#a3a3d7`, then a 1 px black line. Title centred on an `#eeeeee` plate. Inactive windows: flat `#eeeeee` with a `#555555` title (`#777777` text fails 4.5:1).
- Close box 11x11 at the left, zoom box 11x11 at the right, grow box 15x15 at the lower right (resizable windows) with the classic nested-squares / diagonal glyph.
- Scrollbar: 15 px wide, `#dddddd` track with a `#777777` dot every 4 px, 1 px black borders, white thumb with a 1 px black border, 15x15 arrow buttons with black pixel arrow glyphs. Inactive windows show an empty track.
- Buttons and tabs: every text button and tab (`.rvr-button`, `.rvr-tab`) has 2 px horizontal and 1 px vertical padding inside its 1 px border and grows to fit its label. The reference size is a minimum: 13 px high, "Filter" 35 px, "Reset" 36 px, "Config" 38 px wide. With the 11 px Chicago line height the buttons are 15 px high in practice. `#cccccc` face, 1 px black outline, `#ffffff` top-left and `#777777` bottom-right bevel. Pressed: bevel inverted AND label shifted 1 px down and right, staying inside the padding. Default button of a dialog: Mac rounded outer ring, 3 px corner radius drawn as pixel steps.
- Halloween theme: same geometry as Classic. It changes colour tokens and the sprite artwork only: pumpkin (app icon, document), bat (mic, muted mic, close box), ghost (speaker, muted speaker, zoom box), skull (picture, settings), cauldron (transmission, grow box). Every Halloween sprite has the same width and height as its Classic slot (close and zoom 11x11, grow 15x15). Sprites are `aria-hidden`, `image-rendering: pixelated`, and keep the accessible names of the controls. Sprites live in `apps/web/src/ui/` (`sprites.ts`, `halloweenSprites.ts`).
- Video window: initial outer size 162x186. Title strip 18 px, 160x120 image (scales nearest-neighbour when the window is resized), status strip 1 (22 px, "`.5 fps  *WAITING*  (45 cap)`" form), status strip 2 (24 px, "`Receiving:  0 Kbps(105 cap)`" form), with real fps/kbps/cap values.
- Chat transcript: plain lines "Name: message", speaker name bold, no bubbles, avatars or timestamps, one-line entry at the bottom.
- Fonts: `RvrChicago` (Pixel Operator, CC0) at 16 px CSS for titles, menus, buttons. `RvrGeneva` (Pixel Operator 8, CC0, bold file for weight 700) at 8 px CSS for data, lists, status strips, chat. Sizes exposed as `--rvr-chicago-size` and `--rvr-geneva-size` in `apps/web/src/styles/fonts.css`. Chicago cap 9 px / x-height 7 px, Geneva cap 7 px / x-height 5 px, black and white pixels only at 1x. Glyphs are narrower than the originals; the label is centred inside the padding. The 16 px Chicago size is kept. `font-smooth: never; -webkit-font-smoothing: none`. Integer pixel sizes, no letter spacing. Kenney Pixel and ChicagoFLF are rejected.

## Windows and layout

Four windows open at start (Audio, local video on top; Chat Window and Participant List below). The remote video window is call-scoped: it opens when a call connects and closes when the call ends (superseded 2026-12-01: "Five windows open by default"). While a call is active five windows are open, in the Cortland order (Audio, local video, remote video on top), with 16 px margins and gaps below the 20 px menu bar. Default windows do not overlap each other at viewports of 766x403 or more (incl. the 20 px menu bar); smaller viewports use fit-into-view. Rect is x,y,width,height in CSS pixels:

| Window | Rect |
| --- | --- |
| Audio | 16,36,96,222 |
| Video, local | 128,36,162,186 |
| Video, remote | 306,36,162,186 |
| Chat Window | 128,238,402,149 |
| Participant List | 546,238,204,82 |

- A window that does not fit the viewport is moved into view (and shrunk only if larger than the desktop area).
- The remote window opens at its table rect when a call connects. Demo Mode simulates an active call, so the table below applies as five windows there. Without a call, `window-remote` and `window-restored` do not exist.
- A participant whose video is hidden has no remote window (see Behaviour rules). Closing the remote window with its close box hides that participant's video (it does not end the call). Hang Up closes remote and restored.
- The Restored video window opens (closed by default) at the fixed rect 484,36,162,186, beside the remote window with a 16 px gap, so Side_By_Side does not overlap at viewports of 766x403 or more.
- Other secondary windows (Phone Book, Picture Adjust, Transmission, Local, Whiteboard) are closed by default, open from the menus, cascade from (40,40) in 16 px steps and stay inside the viewport. The Connect dialog is modal.
- The layout store bumps its version and drops older layouts.

## Menus

- File: Connect..., Phone Book..., Demo Mode (toggle), Hang Up.
- Edit: Picture Adjust..., Local Window..., then "Use Video File..." and "Use Camera and Microphone". "Use Video File..." is disabled in Demo Mode with an accessible description. The same two actions are buttons in the Local window.
- Conference: Transmission Control..., Whiteboard..., view modes Authentic_Only / Side_By_Side / Restored_Only, Matched Frame.
- Participants: window toggles (Local Video Window, Audio, Chat Window, Participant List, Restored Window), then "Hide Video" / "Show Video" for the selected participant. The label follows the participant's state. It is disabled without a call or a selected participant, with an accessible description.
- Theme toggle at the right edge. Arrow-key navigation, Escape closes.

## Behaviour rules

- Real data only outside Demo Mode. Empty states show empty content. The Participant List shows real participants (groups Visible Users and Hidden Users; there is no Lurkers group; superseded 2026-12-01: "Hidden Users and Lurkers = 0 in v1") and the footer shows the real count ("1 participant", "2 participants"). A status strip with no stats yet shows `0 fps`, `0 Kbps`.
- Chat Window buttons: Filter = menu All / Public / Private (also selects send visibility). Reset = clears the local transcript view and sets Filter to All. Config = present, disabled, `aria-description` "Not available in this version". Entry sends on Enter, 1000 character limit (Requirement 6.5).
- Audio panel: speaker slider = playback gain, mic slider = mic gain, scale +10 to -30 dB with ticks at +10, 0, -10, -20, -30. Speaker and mic buttons mute playback and microphone. A segmented VU meter of discrete 2 px blocks (no smooth bar) is driven by the real mic level. "Talk" / "Push to Talk" transmits only while held when PTT mode is on and stays visually depressed while held. "PTT" tab toggles PTT mode. There is no Lurkers tab and no ">" tab arrow (superseded 2026-12-01: "disabled in v1"). The panel stays 96x222.
- Connect dialog (File > Connect...): Mac modal with a single-line white text field (1 px black border) for the other person's Participant ID, a default "Connect" button and a "Cancel" button. Enter = Connect, Escape = Cancel, focus trapped. The Phone Book keeps its own call action.
- Hide/Show video: a participant's video is hidden or shown by the Video_Cell in their Participant List row, the Participants > Hide Video / Show Video item, or the remote window close box. Hiding moves the row to Hidden Users, closes the remote and restored windows and stops showing that video; the footer count is unchanged. Showing reverses it and sends a keyframe request to the sender so the picture appears without waiting for the next keyframe. Changing the view mode while hidden does not reopen the windows.
- Local source: "Use Video File..." (Edit menu and Local window) sends a chosen video file with its audio in place of the camera and microphone, and the Local window title shows the file name. "Use Camera and Microphone" restores the live devices. Both are disabled in Demo Mode.
- Phone Book: each entry has the fields Name and Participant ID only (no conference ID, password, or send/receive video options). An invalid Participant ID is shown with a message and the entry cannot be called until edited.
- View modes complete within 200 ms: Authentic_Only = restored window closed. Side_By_Side = remote authentic and restored windows both open. Restored_Only = restored window open and the remote authentic window collapsed to its title bar.
- Demo mode: off by default. On via URL `?demo=1` or File > Demo Mode; a "Demo" label shows in the menu bar. It supplies clearly fictional participants and status stats, chat messages, Phone Book entries (kept separate from the user's IndexedDB, never written to it), an animated test-pattern video in both video windows, and a fake restored view with fake lag and fallback. Demo mode makes no network requests (no signaling, no restoration proxy). Playwright screenshot tests use the same demo data.
- Demo clips (Requirement 30.10 to 30.21): `pnpm demo:prepare` converts the curated public-domain/CC0 clips offline into git-ignored `apps/web/public/demo/` (WebM, `clips.json`). File > Demo Clip (a group in the File menu while Demo Mode is on: heading, one radio item per clip by title with the remote clip checked, then "Demo Clip Info...") lists them (default remote nasa-apollo13-splashdown, local nasa-apollo11-prelaunch); "Demo Clip Info..." opens a secondary window with title, licence, attribution text and source URL of the playing clips. `?demo=1&clips=off` keeps the test pattern and hides the group (used by the screenshot specs). The local window plays the clip as sent, the remote authentic window shows it after the retro encode and frame cap, and the restored window shows a local sharpen filter through the restoration controller with fake lag and fallback. Demo audio starts muted. Without `clips.json` or on a load error, Demo Mode uses the test pattern and the clip items are disabled with the description "Run pnpm demo:prepare". Screenshot baselines stay on the test pattern. Only same-origin `/demo/` requests are allowed.
- Theme toggle is a menu item. Persist the choice in settings.
- Never add a UI element that the references do not show unless it is in the menus or a secondary window.

## Accessibility

- Every control is reachable by keyboard with a visible focus indicator (2 px outline, high contrast against its background in both themes) and has an accessible name. Disabled controls keep their name and an accessible description of why.
- Text contrast >= 4.5:1 in both themes. Every foreground/background token pair is listed in `TEXT_PAIRS` and checked by tests.
- Menus follow arrow-key navigation, Escape closes. Modal dialogs (Reflector Message, Connect) trap focus; the default button activates on Enter.
- Title bars are focusable: arrow keys move a window by 8 px, Shift+arrows resize by 8 px, Enter on the close box closes.

## Verification

- Playwright screenshot baselines of our own UI in Demo Mode (deterministic demo data and test pattern), fonts awaited via `document.fonts.ready`, animations disabled. Baselines live in `apps/web/e2e/__screenshots__/`.
- Geometry assertions with `getBoundingClientRect` against the default window table (+-1 px) and the measured chrome sizes (menu bar 19, title 18, video image 160x120, scrollbar 15).
- Call scope: without a call (non-demo startup, or after File > Hang Up in Demo Mode) `window-remote` and `window-restored` are not visible and the four other windows keep their table rects.
- Text buttons: for every visible text button and tab, in both themes at 1280x800 and 640x400, the box is at least 13 px high and at least its reference width (Filter 35, Reset 36, Config 38), the padding is 2 px horizontal and 1 px vertical, and the label fits inside the padding. Geometry is identical in both themes.
- No test compares pixels to files in `docs/ui-reference/`.
- Unit and property tests: default layout inside the desktop area and fit-into-view clamping, layout version drop, contrast in both themes, status strip text from real stats, demo mode makes no network requests and writes nothing to IndexedDB.

## File layout

```
apps/web/src/
  desktop/       Desktop.tsx (checkerboard, viewport fill)
  windows/       MacWindow.tsx (chrome), RndWindow.tsx, WindowHost.tsx, layoutStore.ts, defaultLayout.ts
  menus/         MenuBar.tsx, menuModel.ts
  panels/        VideoPanel, AudioPanel, ChatPanel (Talk), ParticipantListPanel, PhoneBookPanel, Picture/Transmission/Local panels
  dialogs/       ReflectorDialog.tsx, ConnectDialog.tsx
  demo/          demo data module (participants, stats, chat, phone book, test pattern, fake restored view)
  styles/        skin.css, theme.generated.css (generated, do not edit)
  assets/fonts/  font files and README.md with licences
packages/core/src/theme.ts      tokens for both themes, TEXT_PAIRS, layout pure functions
```
