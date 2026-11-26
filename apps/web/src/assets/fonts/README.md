# Self-hosted fonts

All files are unmodified copies, shipped as TTF (no WOFF2 converter is installed offline). No npm font package is used.
Both families come from one design, Pixel Operator.

| File | Family | Role | Source | Author | Licence | Modified |
| --- | --- | --- | --- | --- | --- | --- |
| `PixelOperator.ttf` | `RvrChicago` | Chicago role: menus, window titles, buttons. Crisp at 16 px only | https://www.dafont.com/pixel-operator.font (sources: https://notabug.org/HarvettFox96/ttf-pixeloperator), version 2018.10.04-1 | Jayvee Enaguas (HarvettFox96) | CC0 1.0 | No |
| `PixelOperator8.ttf` | `RvrGeneva` (400) | Geneva 9 role: transcript, status strips, list rows. Crisp at 8 px only | https://www.dafont.com/pixel-operator.font (sources: https://notabug.org/HarvettFox96/ttf-pixeloperator) | Jayvee Enaguas (HarvettFox96) | CC0 1.0 | No |
| `PixelOperator8-Bold.ttf` | `RvrGeneva` (700) | Speaker names | https://www.dafont.com/pixel-operator.font (sources: https://notabug.org/HarvettFox96/ttf-pixeloperator) | Jayvee Enaguas (HarvettFox96) | CC0 1.0 | No |
| `PixelOperator-LICENSE.txt` | none | Licence text shipped with Pixel Operator (CC0 1.0 Universal legal code) | https://notabug.org/HarvettFox96/ttf-pixeloperator (`LICENSE.txt`) | Jayvee Enaguas | CC0 1.0 | Renamed only |

`@font-face` rules are in `src/styles/fonts.css` (`font-display: swap`). The earlier `kenpixel.ttf` (Kenney Pixel) was removed because Chromium rejects it (cmap error).

## Measurements and decision (task 21.1)

Method: real Chromium 1248 headless shell through Playwright, local page, 1x, `--disable-lcd-text`, text black on white, line-height 1. "Greys" is the number of distinct grey levels in the screenshot (2 means pure black and white). Cap and x-height are in pixels. Reference: `docs/ui-reference/umich-chatwin.gif` (local only).

| Candidate | Size | Greys, "Chat Window" | Cap | x-height |
| --- | --- | --- | --- | --- |
| Reference Chicago (title "Chat Window") | native | 2 | 9 | 7 |
| Reference Geneva 9 (transcript) | native | 2 | 7 | 5 |
| ChicagoFLF (public domain, outline) | 11 | 90 | 9 | 7 |
| ChicagoFLF | 12 | 71 | 9 | 7 |
| ChicagoFLF | 13 | 94 | 10 | 8 |
| ChicagoFLF | 16 | 110 | 12 | 10 |
| PixelOperator | 16 | 2 | 9 | 7 |
| PixelOperator8 | 8 | 2 | 7 | 5 |
| PixelOperator8-Bold | 8 | 2 | 7 | 5 |

ChicagoFLF is an outline font. Chromium antialiases it at every size and text-rendering, hinting and kerning setting tried, so it never gives crisp pixels. It matches the cap height at 12 px only. Pixel Operator at 16 px has the same cap height (9) and x-height (7) as the reference Chicago and renders in pure black and white. Pixel Operator 8 at 8 px has the same cap height (7) and x-height (5) as the reference Geneva 9 and is also pure black and white.

Decision: Chicago role = `PixelOperator.ttf` at 16 px. Geneva role = `PixelOperator8.ttf` at 8 px, bold for speaker names. ChicagoFLF is not shipped.

Consequences for later tasks: the steering file's "Chicago 12 px" and "Geneva 9 px" are the original point sizes. The look-alikes must be set at 16 px and 8 px (`--rvr-chicago-size`, `--rvr-geneva-size` in `fonts.css`). Glyphs are narrower than the originals (about 73 px against 88 px for "Chat Window"). Use integer pixel sizes and no letter spacing.
