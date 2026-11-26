# UI Rules (apps/web)

Applies to every change under `apps/web/src`. Spec source: Requirements 21 and 29, design section "Faithful CU-SeeMe interface", task group 21 in `.kiro/specs/retro-videophone-resurrection/`.

Goal: the web UI looks like the original 1990s Macintosh CU-SeeMe (System 7 era) at a fixed 640x480 virtual desktop, using only real data.

## Reference images

Local only, git-ignored, never committed: `docs/ui-reference/`. Use them to measure and to compare by eye. Never pixel-diff against them (their content differs).

| File | Size | Use |
| --- | --- | --- |
| `cortland-cu-bj.JPG` | 543x368 | Default layout: two video windows, Audio panel, Chat Window, Participant List |
| `umich-screen.gif` | 885x867 | Native-size chrome: menu bar, checkerboard, video window strips, Participant List rows, Audio panel |
| `umich-chatwin.gif` | 404x226 | Exact Chat Window detail (title bar, transcript, scrollbar, entry, buttons) |
| `cortland-cu-toolbar.jpg` | 398x452 | Phone Book LAYOUT only. Re-skin it in Mac chrome. Never reproduce the Windows chrome |

## Decisions (verbatim from the user)

1. Theme: faithful 1990s gray Mac look is the DEFAULT. The Halloween palette is an optional theme toggle (a menu item) using the same layout and chrome. Contrast (text pairs >= 4.5:1) and visible focus must hold in BOTH themes.
2. Platform: Macintosh System 7-era look (checkerboard desktop, top menu bar, pinstriped title bars, close box at left, zoom box at right, grow box at lower right). Not Windows.
3. Layout: two video windows like `cortland-cu-bj.JPG` (v1 is two-party). The local and remote windows are titled with the participant display name, falling back to "CU-SeeMe User". When a third party is refused (slot full, Requirement 2) or the signaling server refuses the connection (1008 duplicate id / origin), show a Mac modal dialog titled "Reflector Message" with a document icon, the message "Sorry, maximum number of users exceeded." (or the specific refusal reason for 1008), and a default "OK" button with a double border.
4. Content: REAL DATA ONLY. No canned names, chat lines, desktop icons or historic directory entries anywhere. Status strips show real fps/kbps/cap values. The Participant List shows real participants (Visible Users = connected participants, Hidden Users and Lurkers counts are 0 in v1) and the real total in the footer. The Chat Window shows real messages. The Finder "Hard Disk" window and desktop icons in the umich screenshot are part of the OS, not CU-SeeMe: omit them. No Apple logo in the menu bar; use a small generic multicolour application icon.
5. Sizing: a fixed virtual desktop rendered at 1x pixel sizes (640x480), scaled up by a whole-number factor with nearest-neighbour scaling (`image-rendering: pixelated` / `crisp-edges`, no fractional scale, no antialiased text) to fit the browser, centred with the checkerboard around it if needed. Default window positions and sizes match the cortland layout mapped onto that desktop. Windows stay draggable (react-rnd), keyboard-movable, and the layout persists (Requirement 21). Pointer coordinates are mapped back through the scale factor.
6. Reference images are used locally only. Fonts are open-licensed bitmap look-alikes of Chicago (titles, menus, buttons) and Geneva 9 (body), at the CSS sizes given under Visual language (16 px and 8 px). Kenney Pixel is rejected (Chromium cmap error) and must be replaced. Every font file has its licence recorded in `apps/web/src/assets/fonts/README.md`. If no suitable open-licensed font file is available offline, STOP AND ASK THE USER. Do not invent a font and do not download one without approval.
7. Features the originals do not show (restored view, whiteboard, Picture Adjust, Transmission, Local controls, Phone Book) are separate classic windows with the same chrome, opened from the menus (File, Edit, Conference, Participants, plus the theme toggle). Only the reference windows open by default: two video windows, Audio, Chat Window, Participant List.

## Visual language (measured, tolerance +-1 px)

Colours below are the Classic (gray) theme. Define them once in `packages/core/src/theme.ts`; CSS comes from `scripts/gen-theme-css.ts`. No inline hex in components.

- Desktop: 1 px checkerboard of `#a0a0a0` and `#606060`, equal pixel counts, origin at desktop (0,0).
- Menu bar: 19 px high, `#ffffff`, then a 1 px `#000000` line (window area starts at y = 20). Items "File", "Edit", "Conference", "Participants", then the theme toggle at the right edge. Generic multicolour app icon at the far left, no Apple logo.
- Window frame: 1 px `#000000` outline, 1 px black drop edge on the right and bottom. No rounded corners, no shadows beyond that edge, no gradients, no `border-radius`, no `box-shadow` blur, no `filter: blur`.
- Chrome greys: `#cccccc` panel face, `#dddddd` light bevel, `#eeeeee` title stripe light, `#ffffff` highlight, `#777777` stripe and shadow, `#555555` dark edge, `#666666` icon shadow, `#333366` icon navy. Selection `#ccccff`, selection shade `#a3a3d7`.
- Title bar: 17 px content rows plus a 1 px black bottom line (18 px, plus the top outline). Pinstripes: 1 px `#777777` line on every second row over `#eeeeee`, either side of a centred Chicago title with a 4 px `#eeeeee` plate behind the text. Active window shows the stripes. Inactive windows show a flat `#eeeeee` bar with the title in `#555555` (4.5:1 or better, so `#777777` text is not allowed).
- Close box: 11x11, 1 px black outline, white fill, 8 px from the left edge, 3 px from the title top. Zoom box: same size, mirrored at the right. Grow box: 15x15 at the lower right (resizable windows only).
- Scrollbar: 15 px wide, `#dddddd` track with a `#777777` dot row every 4 px, 1 px black borders, arrow buttons 15x15.
- Buttons: 13 px high text buttons ("Filter" 35 px, "Reset" 36 px, "Config" 38 px wide), 1 px black outline, `#cccccc` face, `#ffffff` top-left and `#777777` bottom-right bevel. Pressed state inverts the bevel. The default button of a dialog gets a second 1 px black outline with a 1 px gap (square, no rounding).
- Video window: 160 px wide content. Title strip 18 px (white, centred gray `#555555` Chicago text), 120 px image, status strip 1 (22 px: icons then "`.5 fps  *WAITING*  (45 cap)`"), status strip 2 (24 px: "`Receiving:  0 Kbps(105 cap)`"). Outer size 162x186.
- Fonts: `RvrChicago` (Pixel Operator, CC0) at 16 px CSS size for menu, window titles, buttons. `RvrGeneva` (Pixel Operator 8, CC0, bold file for weight 700) at 8 px CSS size for transcript (speaker names bold), status strips, Participant List rows, slider labels. The sizes are chosen so the measured heights match the references exactly: Chicago cap 9 px and x-height 7 px, Geneva 9 cap 7 px and x-height 5 px, only black and white pixels at 1x. Sizes are exposed as `--rvr-chicago-size` and `--rvr-geneva-size` in `apps/web/src/styles/fonts.css`. The glyphs are narrower than the originals, so window, title and button widths come from the reference measurements, not from the text; centre the text inside them. ChicagoFLF was rejected (outline font, never crisp in Chromium). Integer pixel sizes only. `font-smooth: never; -webkit-font-smoothing: none`. No letter spacing, no font scaling by rem.
- Scaling: `scale = max(1, floor(min(innerWidth / 640, innerHeight / 480)))`. Use a CSS `transform: scale(n)` on a 640x480 root with `transform-origin: 0 0` and integer `n`, or an integer `zoom`, plus `image-rendering: pixelated`. All canvases use `imageSmoothingEnabled = false`.

## Default windows on the 640x480 desktop

Cortland origin (0,0) maps to desktop (48,44) so the 543x368 layout is centred below the 20 px menu bar. Coordinates are x,y,width,height in desktop pixels. All sit fully inside the desktop.

| Window | Rect | Cortland source |
| --- | --- | --- |
| Video, local (left) | 156,48,162,186 | 108,4 |
| Video, remote (right) | 397,58,162,186 | 349,14 |
| Audio | 52,187,96,222 | 4,143 (96x222) |
| Chat Window | 181,252,402,149 | 133,208 (402x149) |
| Participant List | 331,292,204,82 | 283,248 (204x82) |

Closed by default, opened from menus, cascade from (40,40) in 16 px steps, clamped inside the desktop: Restored video (162x186, default x=478,y=48), Phone Book, Picture Adjust, Transmission, Local controls, Whiteboard. The layout store version bumps and migrates (drops) the old `rvr.layout` pixel layout.

## Behaviour rules

- Real data only (decision 4). Empty states show empty content. The footer shows the real count ("1 participant", "2 participants"). A status strip with no stats yet shows `0 fps`, `0 Kbps`.
- Chat Window buttons: Filter = menu All / Public / Private (also selects send visibility). Reset = clears the local transcript view and sets Filter to All. Config = present, disabled, with `aria-description` "Not available in this version". Entry sends on Enter, 1000 character limit (Requirement 6.5).
- Audio panel: speaker slider = playback gain, mic slider = mic gain, scale +10 to -30 dB with ticks at +10, 0, -10, -20, -30. Speaker and mic buttons mute playback and microphone. "Push to Talk" transmits only while held when PTT mode is on. "PTT" tab toggles PTT mode. "Lurkers" tab and ">" are disabled in v1 with an accessible description.
- Secondary windows open from menus and use the same Mac window chrome. The view-mode switch (Authentic_Only, Side_By_Side, Restored_Only) completes within 200 ms: Authentic_Only = restored window closed. Side_By_Side = remote authentic and restored windows both open. Restored_Only = restored window open and the remote authentic window collapsed to its title bar.
- Theme toggle is a menu item. Switching changes tokens only, never geometry. Persist the choice in settings.
- Never add a UI element that the references do not show unless it is in the menus or a secondary window.

## Accessibility

- Every control is reachable by keyboard with a visible focus indicator (2 px outline, high contrast against its background in both themes) and has an accessible name. Disabled controls keep their name and an accessible description of why.
- Text contrast >= 4.5:1 in both themes. Every foreground/background token pair is listed in `TEXT_PAIRS` and checked by tests.
- Menus follow arrow-key navigation, Escape closes. Modal dialogs trap focus, OK is the default on Enter.
- Title bars are focusable: arrow keys move a window by 8 px (desktop pixels), Shift+arrows resize, Enter on the close box closes.

## Verification

- Playwright screenshot baselines of our own UI at 1x (no scale) and at one integer scale, with deterministic fake media (Chromium fake device flags plus a fixed test pattern), fonts awaited via `document.fonts.ready`, animations disabled. Baselines live in `apps/web/e2e/__screenshots__/`.
- Geometry assertions with `getBoundingClientRect` against the table above (+-1 px) and the measured chrome sizes (menu bar 19, title 18, video 160x120).
- No test compares pixels to files in `docs/ui-reference/`.
- Unit and property tests: scale selection, pointer mapping round trip, default layout inside the desktop, contrast in both themes, status strip text from real stats.

## File layout

```
apps/web/src/
  desktop/       VirtualDesktop.tsx, scale.ts (scale selection, pointer mapping)
  windows/       MacWindow.tsx (chrome), RndWindow.tsx, WindowHost.tsx, layoutStore.ts, defaultLayout.ts
  menus/         MenuBar.tsx, menuModel.ts
  panels/        VideoPanel, AudioPanel, ChatPanel (Talk), ParticipantListPanel, ReflectorDialog, PhoneBookPanel, Picture/Transmission/Local panels
  styles/        skin.css, theme.generated.css (generated, do not edit)
  assets/fonts/  font files and README.md with licences
packages/core/src/theme.ts      tokens for both themes, TEXT_PAIRS, scale and layout pure functions
```
