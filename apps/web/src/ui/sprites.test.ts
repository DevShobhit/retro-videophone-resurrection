import { describe, expect, it } from 'vitest';
import {
  CLASSIC_SPRITES,
  DOCUMENT_SPRITE,
  GROW_BOX_SPRITE,
  MIC_SPRITE,
  SPEAKER_SPRITE,
  spriteFor,
  type SpriteSlot,
} from './sprites';

const SLOTS = Object.keys(CLASSIC_SPRITES) as SpriteSlot[];

describe('sprite slot table', () => {
  it('has the twelve slots', () => {
    expect(SLOTS.sort()).toEqual(
      [
        'appIcon', 'speaker', 'speakerMuted', 'mic', 'micMuted', 'picture',
        'transmission', 'settings', 'document', 'closeBox', 'zoomBox', 'growBox',
      ].sort(),
    );
  });

  it('keeps well-formed rectangular sprites', () => {
    for (const slot of SLOTS) {
      const s = CLASSIC_SPRITES[slot];
      expect(s.rows).toHaveLength(s.height);
      for (const r of s.rows) expect(r).toHaveLength(s.width);
    }
  });

  it('sizes the window boxes as the chrome does', () => {
    expect([CLASSIC_SPRITES.closeBox.width, CLASSIC_SPRITES.closeBox.height]).toEqual([11, 11]);
    expect([CLASSIC_SPRITES.zoomBox.width, CLASSIC_SPRITES.zoomBox.height]).toEqual([11, 11]);
    expect([CLASSIC_SPRITES.growBox.width, CLASSIC_SPRITES.growBox.height]).toEqual([15, 15]);
  });

  it('draws muted variants with a slash and the same size', () => {
    for (const [on, off] of [['speaker', 'speakerMuted'], ['mic', 'micMuted']] as const) {
      const a = CLASSIC_SPRITES[on];
      const b = CLASSIC_SPRITES[off];
      expect([b.width, b.height]).toEqual([a.width, a.height]);
      expect(b.rows).not.toEqual(a.rows);
    }
  });

  it('re-exports the existing flat constants as the slot values', () => {
    expect(CLASSIC_SPRITES.speaker).toBe(SPEAKER_SPRITE);
    expect(CLASSIC_SPRITES.mic).toBe(MIC_SPRITE);
    expect(CLASSIC_SPRITES.document).toBe(DOCUMENT_SPRITE);
    expect(CLASSIC_SPRITES.growBox).toBe(GROW_BOX_SPRITE);
  });
});

describe('spriteFor', () => {
  it('returns the Classic sprite for the classic theme', () => {
    for (const slot of SLOTS) expect(spriteFor(slot, 'classic')).toBe(CLASSIC_SPRITES[slot]);
  });

  it('returns a sprite of the same size for the halloween theme', () => {
    for (const slot of SLOTS) {
      const h = spriteFor(slot, 'halloween');
      expect([h.width, h.height]).toEqual([CLASSIC_SPRITES[slot].width, CLASSIC_SPRITES[slot].height]);
    }
  });
});
