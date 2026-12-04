import type { ThemeColorToken } from '@rvr/core/theme';
import type { CLASSIC_SPRITES, Sprite } from './sprites';

/*
 * Halloween artwork (Requirement 6.1, 6.4, 6.5, 6.9). Every slot has the width and height of its
 * Classic slot. This module imports only types from `sprites.ts`, so `sprites.ts` can import it
 * without an import cycle. Colors are theme tokens only; `.` is transparent.
 */

function make(rows: readonly string[], palette: Sprite['palette']): Sprite {
  return { width: rows[0]!.length, height: rows.length, rows, palette };
}

const PALETTE = {
  k: 'outline',
  o: 'orange',
  g: 'green',
  p: 'purple',
  n: 'iconNavy',
  t: 'text',
  w: 'bevelLight',
  s: 'bevelDark',
  c: 'chrome',
} as const satisfies Record<string, ThemeColorToken>;

/** Orange pumpkin, 12x12: green stem, carved eyes, nose and jagged mouth. */
const APP_ICON = make(
  [
    '.....gg.....',
    '....gg......',
    '..oooooooo..',
    '.oooooooooo.',
    'oookooookooo',
    'oooookkooooo',
    'ookkkkkkkkoo',
    'oookookookoo',
    '.oooooooooo.',
    '..oooooooo..',
    '....oooo....',
    '............',
  ],
  PALETTE,
);

/** Ghost with sound waves, 16x12. */
const SPEAKER = make(
  [
    '..kkkkkkkk......',
    '.kttttttttk.....',
    '.kttkttkttk..o..',
    '.kttkttkttk...o.',
    '.kttttttttk.o..o',
    '.kttkkkkttk.o..o',
    '.kttkkkkttk.o..o',
    '.kttttttttk.o..o',
    '.kttttttttk...o.',
    '.kttttttttk..o..',
    '.kttttttttk.....',
    '..k.kk.kk.k.....',
  ],
  PALETTE,
);

/** Draws a 1 px orange diagonal slash (bottom left to top right) so a muted state differs by shape. */
function withSlash(sprite: Sprite): Sprite {
  const { width, height } = sprite;
  const rows = sprite.rows.map((row, y) => {
    const x = Math.round(((height - 1 - y) * (width - 1)) / (height - 1));
    return `${row.slice(0, x)}x${row.slice(x + 1)}`;
  });
  return make(rows, { ...sprite.palette, x: 'orange' });
}

/** Bat with spread wings, 12x15. */
const MIC = make(
  [
    '...k....k...',
    '...kk..kk...',
    '..kppkkppk..',
    'k.kpoppopk.k',
    'kkkppppppkkk',
    'kppkppppkppk',
    'kpppkppkpppk',
    'kppppkkppppk',
    'kpkppppppkpk',
    'kk.kppppk.kk',
    'k..kppppk..k',
    '...kppppk...',
    '....kppk....',
    '.....kk.....',
    '....k..k....',
  ],
  PALETTE,
);

/** Skull with dark eye sockets, 12x12. */
const PICTURE = make(
  [
    '............',
    '...kkkkkk...',
    '..kwwwwwwk..',
    '.kwwwwwwwwk.',
    '.kwkkwwkkwk.',
    '.kwkkwwkkwk.',
    '.kwwwkkwwwk.',
    '..kwwwwwwk..',
    '...kwkwwk...',
    '....kkkk....',
    '............',
    '............',
  ],
  PALETTE,
);

/** Cauldron with bubbling green brew, 12x10. */
const TRANSMISSION = make(
  [
    '....g..g....',
    '...g..g..g..',
    '.kkkkkkkkkk.',
    '.kggggggggk.',
    'kkkkkkkkkkkk',
    'kkskkkkkkkkk',
    '.kkkkkkkkkk.',
    '..kkkkkkkk..',
    '..kk....kk..',
    '.kkk....kkk.',
  ],
  PALETTE,
);

/** Skull with glowing green eyes, 12x11. */
const SETTINGS = make(
  [
    '...kkkkkk...',
    '..kssssssk..',
    '.kwwwwwwwwk.',
    '.kwggwwggwk.',
    '.kwggwwggwk.',
    '.kwwwkkwwwk.',
    '..kwwwwwwk..',
    '...kwkwwk...',
    '....kkkk....',
    '............',
    '............',
  ],
  PALETTE,
);

/** Large pumpkin, 24x32: stem, ridges, carved face. Drawn from an ellipse so it stays symmetric. */
const DOCUMENT = (() => {
  const w = 24;
  const h = 32;
  const cx = 11.5;
  const cy = 19.5;
  const rx = 11.5;
  const ry = 11.5;
  const grid: string[][] = Array.from({ length: h }, () => Array<string>(w).fill('.'));
  const inside = (x: number, y: number) => ((x - cx) / rx) ** 2 + ((y - cy) / ry) ** 2 <= 1;
  for (let y = 0; y < h; y += 1) {
    for (let x = 0; x < w; x += 1) {
      if (!inside(x, y)) continue;
      const edge = !inside(x - 1, y) || !inside(x + 1, y) || !inside(x, y - 1) || !inside(x, y + 1);
      grid[y]![x] = edge ? 'k' : 'o';
    }
  }
  // Ridges: two curved darker lines each side of the centre.
  for (let y = 10; y <= 29; y += 1) {
    const d = Math.round(5 * Math.sqrt(Math.max(0, 1 - ((y - cy) / ry) ** 2)));
    for (const x of [Math.round(cx - 0.5) - d, Math.round(cx + 0.5) + d]) {
      if (grid[y]![x] === 'o') grid[y]![x] = 's';
    }
  }
  const put = (x: number, y: number, ch: string) => {
    grid[y]![x] = ch;
  };
  // Stem and curl.
  for (let y = 3; y <= 8; y += 1) {
    put(11, y, 'g');
    put(12, y, 'g');
  }
  put(13, 3, 'g');
  put(14, 2, 'g');
  put(15, 2, 'g');
  // Eyes: triangles. Nose. Mouth: zigzag.
  for (let i = 0; i < 4; i += 1) {
    for (let x = 5 + i; x <= 9 - i; x += 1) put(x, 15 + i, 'k');
    for (let x = 14 + i; x <= 18 - i; x += 1) put(x, 15 + i, 'k');
  }
  put(11, 20, 'k');
  put(12, 20, 'k');
  for (let x = 10; x <= 13; x += 1) put(x, 21, 'k');
  for (let x = 5; x <= 18; x += 1) put(x, 24, 'k');
  for (let x = 5; x <= 18; x += 1) put(x, 25, x % 4 === 1 || x % 4 === 2 ? 'k' : 'o');
  for (let x = 7; x <= 16; x += 1) put(x, 26, x % 4 === 3 || x % 4 === 0 ? 'k' : 'o');
  return make(
    grid.map((r) => r.join('')),
    PALETTE,
  );
})();

/** Frames an inner 9x9 picture with a 1 px outline ring; `.` becomes the chrome face. */
function box11(inner: readonly string[]): Sprite {
  const rows: string[] = [];
  for (let y = 0; y < 11; y += 1) {
    let r = '';
    for (let x = 0; x < 11; x += 1) {
      if (x === 0 || y === 0 || x === 10 || y === 10) r += 'k';
      else {
        const ch = inner[y - 1]![x - 1]!;
        r += ch === '.' ? 'c' : ch;
      }
    }
    rows.push(r);
  }
  return make(rows, PALETTE);
}

/** Bat, 11x11 close box. */
const CLOSE_BOX = box11([
  '.........',
  '.........',
  '..k...k..',
  '.kkkkkkk.',
  '.kkokokk.',
  'kk.kkk.kk',
  'k...k...k',
  '.........',
  '.........',
]);

/** Ghost, 11x11 zoom box. */
const ZOOM_BOX = box11([
  '..kkkkk..',
  '.kwwwwwk.',
  '.kwkwkwk.',
  '.kwwwwwk.',
  '.kwwkwwk.',
  '.kwwwwwk.',
  '.kwkwkwk.',
  '..k.k.k..',
  '.........',
]);

/** Cauldron, 15x15 grow box: top and left outline like the Classic one, pot in the lower right. */
const GROW_BOX = make(
  [
    'kkkkkkkkkkkkkkk',
    'kcccccccccccccc',
    'kccccccgcccccgc',
    'kcccccgcgcccgcc',
    'kcccccccccgcccc',
    'kcckkkkkkkkkkkc',
    'kcckgggggggggkc',
    'kckkkskkkkkkkkc',
    'kckkkskkkkkkkkc',
    'kckkkkkkkkkkkkc',
    'kcckkkkkkkkkkkc',
    'kccckkkkkkkkkcc',
    'kcccckkkkkkkccc',
    'kccckcccccckccc',
    'kcckkcccccckkcc',
  ],
  PALETTE,
);

/** Halloween Sprite_Set: one Sprite per slot, same size as the Classic Sprite of that slot. */
export const HALLOWEEN_SPRITES: typeof CLASSIC_SPRITES = {
  appIcon: APP_ICON,
  speaker: SPEAKER,
  speakerMuted: withSlash(SPEAKER),
  mic: MIC,
  micMuted: withSlash(MIC),
  picture: PICTURE,
  transmission: TRANSMISSION,
  settings: SETTINGS,
  document: DOCUMENT,
  closeBox: CLOSE_BOX,
  zoomBox: ZOOM_BOX,
  growBox: GROW_BOX,
};
