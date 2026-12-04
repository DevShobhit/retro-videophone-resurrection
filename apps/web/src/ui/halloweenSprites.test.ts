import { THEMES } from '@rvr/core/theme';
import { describe, expect, it } from 'vitest';
import { HALLOWEEN_SPRITES } from './halloweenSprites';
import { CLASSIC_SPRITES, spriteFor, type SpriteSlot } from './sprites';

const SLOTS = Object.keys(CLASSIC_SPRITES) as SpriteSlot[];

describe('Halloween sprite set', () => {
  it('has exactly the Classic slots', () => {
    expect(Object.keys(HALLOWEEN_SPRITES).sort()).toEqual([...SLOTS].sort());
  });

  it('matches the Classic width and height of every slot', () => {
    for (const slot of SLOTS) {
      const h = HALLOWEEN_SPRITES[slot];
      const c = CLASSIC_SPRITES[slot];
      expect([slot, h.width, h.height]).toEqual([slot, c.width, c.height]);
    }
  });

  it('has rectangular rows that only use palette characters', () => {
    for (const slot of SLOTS) {
      const s = HALLOWEEN_SPRITES[slot];
      expect(s.rows).toHaveLength(s.height);
      for (const row of s.rows) {
        expect(row).toHaveLength(s.width);
        for (const ch of row) {
          expect(ch === '.' || ch in s.palette, `${slot}: '${ch}'`).toBe(true);
        }
      }
    }
  });

  it('uses only known theme tokens', () => {
    const known = new Set(Object.keys(THEMES.halloween));
    for (const slot of SLOTS) {
      for (const token of Object.values(HALLOWEEN_SPRITES[slot].palette)) {
        expect(known.has(token), `${slot}: ${token}`).toBe(true);
      }
    }
  });

  it('differs from the Classic artwork in every slot', () => {
    for (const slot of SLOTS) {
      expect(HALLOWEEN_SPRITES[slot].rows, slot).not.toEqual(CLASSIC_SPRITES[slot].rows);
    }
  });

  it('shows muted state by shape, not color alone', () => {
    for (const [on, off] of [['speaker', 'speakerMuted'], ['mic', 'micMuted']] as const) {
      expect(HALLOWEEN_SPRITES[off].rows).not.toEqual(HALLOWEEN_SPRITES[on].rows);
    }
  });

  it('is what spriteFor returns for the halloween theme', () => {
    for (const slot of SLOTS) expect(spriteFor(slot, 'halloween')).toBe(HALLOWEEN_SPRITES[slot]);
  });
});
