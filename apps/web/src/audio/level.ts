import { VU_SEGMENTS } from '@rvr/core/desktop';
import type { Sprite } from '../ui/sprites';

/** Root-mean-square of time-domain samples (-1..1). Empty input is silence. */
export function rmsOfSamples(samples: ArrayLike<number>): number {
  const n = samples.length;
  if (n === 0) return 0;
  let sum = 0;
  for (let i = 0; i < n; i += 1) {
    const v = samples[i] ?? 0;
    sum += v * v;
  }
  return Math.sqrt(sum / n);
}

export const VU_BLOCK_PX = 2;
export const VU_GAP_PX = 1;
export const VU_WIDTH_PX = 6;
/** Height of the meter: `VU_SEGMENTS` blocks of 2 px with 1 px gaps. */
export const VU_HEIGHT_PX = VU_SEGMENTS * (VU_BLOCK_PX + VU_GAP_PX) - VU_GAP_PX;

const VU_PALETTE = { g: 'green', o: 'orange', u: 'bevelDark' } as const satisfies Sprite['palette'];

/**
 * Sprite of `VU_SEGMENTS` discrete blocks, the lowest `lit` of them coloured (green, orange for the
 * top quarter) and the rest in the shadow grey. Blocks fill from the bottom.
 */
export function vuSprite(lit: number, segments: number = VU_SEGMENTS): Sprite {
  const on = Math.max(0, Math.min(segments, Math.floor(Number.isFinite(lit) ? lit : 0)));
  const rows: string[] = [];
  for (let seg = segments - 1; seg >= 0; seg -= 1) {
    const ch = seg >= on ? 'u' : seg >= Math.floor(segments * 0.75) ? 'o' : 'g';
    for (let r = 0; r < VU_BLOCK_PX; r += 1) rows.push(ch.repeat(VU_WIDTH_PX));
    if (seg > 0) rows.push('.'.repeat(VU_WIDTH_PX));
  }
  return { width: VU_WIDTH_PX, height: rows.length, rows, palette: VU_PALETTE };
}
