import type { ThemeColorToken, ThemeId } from '@rvr/core/theme';

/**
 * Pixel art as rows of characters. Each character maps to a theme token through `palette`;
 * `.` is transparent. Fills are CSS variables of the tokens, so both themes work and no hex
 * appears in components.
 */
export interface Sprite {
  width: number;
  height: number;
  rows: readonly string[];
  palette: Readonly<Record<string, ThemeColorToken>>;
}

export interface SpriteRect {
  x: number;
  y: number;
  width: number;
  height: number;
  token: ThemeColorToken;
}

/** `titleActiveText` becomes `--rvr-title-active-text`, matching scripts/gen-theme-css.ts. */
export function tokenVar(token: ThemeColorToken): string {
  return `var(--rvr-${token.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`)})`;
}

/** Horizontal runs of equal pixels, one `<rect>` each. */
export function spriteRects(sprite: Sprite): SpriteRect[] {
  const out: SpriteRect[] = [];
  sprite.rows.forEach((row, y) => {
    let x = 0;
    while (x < row.length) {
      const ch = row[x]!;
      let end = x + 1;
      while (end < row.length && row[end] === ch) end += 1;
      const token = sprite.palette[ch];
      if (ch !== '.' && token) out.push({ x, y, width: end - x, height: 1, token });
      x = end;
    }
  });
  return out;
}

function make(rows: string[], palette: Sprite['palette']): Sprite {
  return { width: rows[0]!.length, height: rows.length, rows, palette };
}

const ARROW_PALETTE = {
  k: 'outline',
  w: 'bevelLight',
  s: 'bevelDark',
  f: 'chrome',
} as const satisfies Sprite['palette'];

/** Glyph rows (7 wide) of the four scroll arrows: 4 pixel rows of 1, 3, 5, 7 pixels. */
const GLYPH_UP = ['...a...', '..aaa..', '.aaaaa.', 'aaaaaaa'];

function glyphRotate(dir: 'up' | 'down' | 'left' | 'right'): string[] {
  if (dir === 'up') return GLYPH_UP;
  if (dir === 'down') return [...GLYPH_UP].reverse();
  // Transposing the 7x4 glyph puts the wide base on the right, so it points left.
  const left: string[] = [];
  for (let x = 0; x < 7; x += 1) left.push(GLYPH_UP.map((r) => r[x]!).join(''));
  return dir === 'left' ? left : left.map((r) => [...r].reverse().join(''));
}

function arrowButton(dir: 'up' | 'down' | 'left' | 'right', pressed: boolean): Sprite {
  const size = 15;
  const glyph = glyphRotate(dir);
  const gh = glyph.length;
  const gw = glyph[0]!.length;
  const ox = Math.floor((size - gw) / 2);
  const oy = Math.floor((size - gh) / 2);
  const face = pressed ? 'k' : 'f';
  const ink = pressed ? 'w' : 'k';
  const rows: string[] = [];
  for (let y = 0; y < size; y += 1) {
    let r = '';
    for (let x = 0; x < size; x += 1) {
      const edge = x === 0 || y === 0 || x === size - 1 || y === size - 1;
      let ch = face;
      if (edge) ch = 'k';
      else if (!pressed && (x === 1 || y === 1)) ch = 'w';
      else if (!pressed && (x === size - 2 || y === size - 2)) ch = 's';
      const gx = x - ox;
      const gy = y - oy;
      if (gx >= 0 && gy >= 0 && gx < gw && gy < gh && glyph[gy]![gx] === 'a') ch = ink;
      r += ch;
    }
    rows.push(r);
  }
  return make(rows, ARROW_PALETTE);
}

export type ArrowDir = 'up' | 'down' | 'left' | 'right';

/** 15x15 scroll arrow buttons with black pixel glyphs. Pressed buttons are inverted. */
export const ARROW_SPRITES: Record<ArrowDir, { normal: Sprite; pressed: Sprite }> = {
  up: { normal: arrowButton('up', false), pressed: arrowButton('up', true) },
  down: { normal: arrowButton('down', false), pressed: arrowButton('down', true) },
  left: { normal: arrowButton('left', false), pressed: arrowButton('left', true) },
  right: { normal: arrowButton('right', false), pressed: arrowButton('right', true) },
};

/** 15x15 grow box: top and left outline, a 6x6 square nested behind an 8x8 white one. */
export const GROW_BOX_SPRITE: Sprite = (() => {
  const size = 15;
  const rows: string[] = [];
  const inBox = (x: number, y: number, x0: number, y0: number, n: number) =>
    x >= x0 && y >= y0 && x < x0 + n && y < y0 + n;
  const onBox = (x: number, y: number, x0: number, y0: number, n: number) =>
    inBox(x, y, x0, y0, n) && !inBox(x, y, x0 + 1, y0 + 1, n - 2);
  for (let y = 0; y < size; y += 1) {
    let r = '';
    for (let x = 0; x < size; x += 1) {
      let ch = 'f';
      if (x === 0 || y === 0) ch = 'k';
      else if (inBox(x, y, 6, 6, 8)) ch = onBox(x, y, 6, 6, 8) ? 'k' : 'w';
      else if (onBox(x, y, 3, 3, 6)) ch = 'k';
      r += ch;
    }
    rows.push(r);
  }
  return make(rows, ARROW_PALETTE);
})();

const RING = { k: 'outline' } as const satisfies Sprite['palette'];
/** 3x3 corner pieces of the default button ring: a 3 px radius drawn as pixel steps. */
export const RING_CORNERS = {
  topLeft: make(['..k', '.k.', 'k..'], RING),
  topRight: make(['k..', '.k.', '..k'], RING),
  bottomLeft: make(['k..', '.k.', '..k'], RING),
  bottomRight: make(['..k', '.k.', 'k..'], RING),
} as const;
const DOC_PALETTE = {
  k: 'outline',
  w: 'surface',
  s: 'bevelDark',
  f: 'selectionShade',
} as const satisfies Sprite['palette'];
/** 24x32 document icon of the Reflector Message dialog: a page with a folded corner and text lines. */
export const DOCUMENT_SPRITE: Sprite = (() => {
  const w = 24;
  const h = 32;
  const fold = 8;
  const rows: string[] = [];
  for (let y = 0; y < h; y += 1) {
    let r = '';
    for (let x = 0; x < w; x += 1) {
      const dx = x - (w - fold); // column inside the fold square
      let ch = 'w';
      if (y < fold && dx > y) ch = '.'; // cut corner
      else if (y < fold && dx === y && dx >= 0) ch = 'k'; // diagonal edge
      else if (y < fold && dx > 0 && dx < y) ch = 'f'; // folded flap
      else if (y === 0 || y === h - 1 || x === 0 || x === w - 1) ch = 'k';
      else if (y === fold && dx >= 0) ch = 'k';
      else if (dx === 0 && y < fold) ch = 'k';
      else if (y >= 14 && y <= 26 && (y - 14) % 4 === 0 && x >= 4 && x <= w - 5) ch = 's';
      r += ch;
    }
    rows.push(r);
  }
  return make(rows, DOC_PALETTE);
})();

const ICON_PALETTE = {
  k: 'outline',
  w: 'bevelLight',
  s: 'bevelDark',
  f: 'chrome',
  p: 'purple',
  o: 'orange',
} as const satisfies Sprite['palette'];

/** Speaker with sound waves, 16x12. Mute toggle of the Audio panel. */
export const SPEAKER_SPRITE: Sprite = make(
  [
    '.......k........',
    '......kk....k...',
    '.....kpk.....k..',
    '.kkkkkpk..k..k..',
    '.kppppkpk..k..k.',
    '.kppppkpk..k..k.',
    '.kppppkpk..k..k.',
    '.kppppkpk..k..k.',
    '.kkkkkpk..k..k..',
    '.....kpk.....k..',
    '......kk....k...',
    '.......k........',
  ],
  ICON_PALETTE,
);

/** Microphone on a stand, 12x15. Mute toggle of the Audio panel. */
export const MIC_SPRITE: Sprite = make(
  [
    '...kkkkkk...',
    '..kppppppk..',
    '..kppppppk..',
    '..kppppppk..',
    '..kppppppk..',
    '..kppppppk..',
    '..kppppppk..',
    'k.kppppppk.k',
    'k..kppppk..k',
    'k..kkkkkk..k',
    '.k........k.',
    '..kkkkkkkk..',
    '.....kk.....',
    '.....kk.....',
    '...kkkkkk...',
  ],
  ICON_PALETTE,
);

/** Picture icon (monitor with a picture), 12x11. Opens Picture Adjust. */
export const PICTURE_ICON_SPRITE: Sprite = make(
  [
    'kkkkkkkkkkkk',
    'kwwwwwwwwwwk',
    'kwwwwwwwkwwk',
    'kwwwwwwwwwwk',
    'kwwwkwwwwwwk',
    'kwwkkkwwwwwk',
    'kwkkkkkwwkwk',
    'kkkkkkkkkkkk',
    '..kkkkkkkk..',
    '...kkkkkk...',
    '.kkkkkkkkkk.',
    '............',
  ],
  ICON_PALETTE,
);

/** Round stop sign with a bar, 12x10. Transmission Control. */
export const TRANSMISSION_ICON_SPRITE: Sprite = make(
  [
    '...kkkkkk...',
    '..kooooook..',
    '.kooooooook.',
    'kooooooooook',
    'koowwwwwwook',
    'koowwwwwwook',
    'kooooooooook',
    '.kooooooook.',
    '..kooooook..',
    '...kkkkkk...',
  ],
  ICON_PALETTE,
);

/** Two sliders, 12x11. Settings, opens Transmission Control. */
export const SETTINGS_ICON_SPRITE: Sprite = make(
  [
    '....kk......',
    'kkkkkkkkkkkk',
    '....kk......',
    '............',
    '.......kk...',
    'kkkkkkkkkkkk',
    '.......kk...',
    '............',
    '.kk.........',
    'kkkkkkkkkkkk',
    '.kk.........',
  ],
  ICON_PALETTE,
);

/** Draws a 1 px diagonal slash (bottom left to top right) so a muted state differs by shape, not color alone. */
function withSlash(sprite: Sprite): Sprite {
  const { width, height } = sprite;
  const rows = sprite.rows.map((row, y) => {
    const x = Math.round(((height - 1 - y) * (width - 1)) / (height - 1));
    return `${row.slice(0, x)}k${row.slice(x + 1)}`;
  });
  return make(rows, sprite.palette);
}

/** Muted speaker: the speaker with a slash across it. */
export const SPEAKER_MUTED_SPRITE: Sprite = withSlash(SPEAKER_SPRITE);
/** Muted microphone: the microphone with a slash across it. */
export const MIC_MUTED_SPRITE: Sprite = withSlash(MIC_SPRITE);

const APP_ICON_PALETTE = {
  o: 'orange',
  g: 'green',
  p: 'purple',
  n: 'iconNavy',
} as const satisfies Sprite['palette'];

/** 12x12 generic multicolour application icon of the menu bar (four quadrants, no Apple logo). */
export const APP_ICON_SPRITE: Sprite = make(
  [
    ...Array<string>(6).fill('oooooogggggg'),
    ...Array<string>(6).fill('ppppppnnnnnn'),
  ],
  APP_ICON_PALETTE,
);

const BOX_PALETTE = { k: 'outline', w: 'bevelLight' } as const satisfies Sprite['palette'];

function box11(inner: (x: number, y: number) => boolean): Sprite {
  const rows: string[] = [];
  for (let y = 0; y < 11; y += 1) {
    let r = '';
    for (let x = 0; x < 11; x += 1) {
      const edge = x === 0 || y === 0 || x === 10 || y === 10;
      r += edge || inner(x, y) ? 'k' : 'w';
    }
    rows.push(r);
  }
  return make(rows, BOX_PALETTE);
}

/** 11x11 close box: outline on a light face, as `.rvr-close-box` draws it in CSS. */
export const CLOSE_BOX_SPRITE: Sprite = box11(() => false);

/** 11x11 zoom box: outline plus a 5x5 outlined square at (2,2), as `.rvr-zoom-box::after` draws it. */
export const ZOOM_BOX_SPRITE: Sprite = box11((x, y) => {
  const inSq = x >= 2 && y >= 2 && x <= 6 && y <= 6;
  return inSq && (x === 2 || y === 2 || x === 6 || y === 6);
});

/** One entry per place a themed Sprite is drawn (Requirement 6.2). */
export const CLASSIC_SPRITES = {
  appIcon: APP_ICON_SPRITE,
  speaker: SPEAKER_SPRITE,
  speakerMuted: SPEAKER_MUTED_SPRITE,
  mic: MIC_SPRITE,
  micMuted: MIC_MUTED_SPRITE,
  picture: PICTURE_ICON_SPRITE,
  transmission: TRANSMISSION_ICON_SPRITE,
  settings: SETTINGS_ICON_SPRITE,
  document: DOCUMENT_SPRITE,
  closeBox: CLOSE_BOX_SPRITE,
  zoomBox: ZOOM_BOX_SPRITE,
  growBox: GROW_BOX_SPRITE,
} as const satisfies Record<string, Sprite>;

export type SpriteSlot = keyof typeof CLASSIC_SPRITES;

/**
 * Halloween artwork lands in task 7.2 (`halloweenSprites.ts`). Until then the Halloween theme
 * uses the Classic Sprites, which keeps every slot defined.
 */
const HALLOWEEN_SPRITES_PLACEHOLDER: Readonly<Record<SpriteSlot, Sprite>> = CLASSIC_SPRITES;

/** Theme-dependent Sprite for one Sprite_Slot (Requirement 6.2, 6.3). */
export function spriteFor(slot: SpriteSlot, theme: ThemeId): Sprite {
  return (theme === 'halloween' ? HALLOWEEN_SPRITES_PLACEHOLDER : CLASSIC_SPRITES)[slot];
}
