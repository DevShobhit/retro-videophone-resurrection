import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { numRuns } from './testing';
import type { Frame, ViewMode } from './types';
import { allowedViewModes, compose, isNoSignal, type RestoredView } from './view';

const frame = (seq: number): Frame => ({
  seq,
  width: 1,
  height: 1,
  pixels: new Uint8ClampedArray(4),
  receivedAt: 0,
});
const arbSeq = fc.integer({ min: 0, max: 1000 });
const arbMode = fc.constantFrom<ViewMode>('Authentic_Only', 'Restored_Only', 'Side_By_Side');
const arbRestored: fc.Arbitrary<RestoredView> = fc.record({
  label: fc.constantFrom('Restored', 'Restored (fallback)'),
  pane: arbSeq.map(frame),
  lagSec: fc.double({ min: 0, max: 10, noNaN: true }),
});

describe('allowedViewModes', () => {
  it('allows all three when enabled and only Authentic_Only when disabled', () => {
    expect(allowedViewModes(true)).toEqual(['Authentic_Only', 'Restored_Only', 'Side_By_Side']);
    expect(allowedViewModes(false)).toEqual(['Authentic_Only']);
  });
});

describe('compose', () => {
  it('shows the right labeled panes per mode', () => {
    fc.assert(
      fc.property(arbMode, arbSeq, arbRestored, fc.boolean(), (mode, s, restored, on) => {
        const panes = compose(mode, frame(s), restored, frame(restored.pane.seq), on);
        expect(panes.length).toBe(mode === 'Side_By_Side' ? 2 : 1);
        for (const p of panes) expect(p.label.length).toBeGreaterThan(0);
        if (mode === 'Restored_Only') expect(panes[0]?.frame).toBe(restored.pane);
        if (mode === 'Side_By_Side') expect(panes[1]?.frame).toBe(restored.pane);
      }),
      { numRuns },
    );
  });

  it('uses the matched frame (same seq as restored) when the option is on', () => {
    fc.assert(
      fc.property(arbSeq, arbRestored, (s, restored) => {
        const matched = frame(restored.pane.seq);
        const [left] = compose('Side_By_Side', frame(s), restored, matched, true);
        expect(left?.frame).toBe(matched);
        expect(left?.frame.seq).toBe(restored.pane.seq);
      }),
      { numRuns },
    );
  });

  it('uses the live frame when the option is off or no matching frame exists', () => {
    const live = frame(9);
    const restored: RestoredView = { label: 'Restored', pane: frame(5), lagSec: 1 };
    expect(compose('Side_By_Side', live, restored, frame(5), false)[0]?.frame).toBe(live);
    expect(compose('Side_By_Side', live, restored, null, true)[0]?.frame).toBe(live);
    expect(compose('Side_By_Side', live, restored, frame(4), true)[0]?.frame).toBe(live);
  });
});

describe('isNoSignal', () => {
  it('is true iff at least 3000 ms have elapsed', () => {
    expect(isNoSignal(0, 2999)).toBe(false);
    expect(isNoSignal(0, 3000)).toBe(true);
    fc.assert(
      fc.property(fc.integer({ min: 0, max: 1e6 }), fc.integer({ min: 0, max: 1e4 }), (t, d) => {
        expect(isNoSignal(t, t + d)).toBe(d >= 3000);
      }),
      { numRuns },
    );
  });
});
