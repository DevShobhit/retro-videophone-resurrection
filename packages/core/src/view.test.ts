import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { fcOptions, numRuns } from './testing';
import type { Frame, ViewMode } from './types';
import { allowedViewModes, compose, isNoSignal, NO_SIGNAL_MS, type RestoredView } from './view';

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

describe('view mode composition (Property 27)', () => {
  // Feature: retro-videophone-resurrection, Property 27: View mode composition
  // **Validates: Requirements 18.1, 18.2, 18.4, 18.5**
  it('composes exact panes, order and labels for every mode, restoration, match option and seq relation', () => {
    fc.assert(
      fc.property(
        arbMode,
        fc.boolean(),
        fc.boolean(),
        fc.boolean(),
        arbSeq,
        arbSeq,
        arbRestored,
        (mode, restorationEnabled, matchOn, seqEqual, liveSeq, otherSeq, restored) => {
          // Only modes allowed by the restoration setting can be selected.
          const allowed = allowedViewModes(restorationEnabled);
          expect(allowed).toEqual(
            restorationEnabled ? ['Authentic_Only', 'Restored_Only', 'Side_By_Side'] : ['Authentic_Only'],
          );
          if (!allowed.includes(mode)) return;

          const live = frame(liveSeq);
          const matchedSeq = seqEqual ? restored.pane.seq : restored.pane.seq + 1 + otherSeq;
          const matched = frame(matchedSeq);
          const panes = compose(mode, live, restored, matched, matchOn);
          const restoredPane = { label: restored.label, frame: restored.pane, lagSec: restored.lagSec };

          if (mode === 'Authentic_Only') {
            expect(panes).toEqual([{ label: 'Authentic (live)', frame: live }]);
            expect(panes[0]?.frame).toBe(live);
          } else if (mode === 'Restored_Only') {
            expect(panes).toEqual([restoredPane]);
            expect(panes[0]?.frame).toBe(restored.pane);
          } else {
            expect(panes).toHaveLength(2);
            const useMatched = matchOn && seqEqual;
            expect(panes[0]?.label).toBe(
              useMatched ? 'Authentic (matched frame)' : 'Authentic (live)',
            );
            expect(panes[0]?.frame).toBe(useMatched ? matched : live);
            if (useMatched) expect(panes[0]?.frame.seq).toBe(restored.pane.seq);
            expect(panes[1]).toEqual(restoredPane);
            expect(panes[1]?.frame).toBe(restored.pane);
          }
        },
      ),
      fcOptions,
    );
  });

  // Feature: retro-videophone-resurrection, Property 27: View mode composition
  // **Validates: Requirements 18.1, 18.2, 18.4, 18.5**
  it('falls back to the live frame when the matched frame is absent', () => {
    fc.assert(
      fc.property(arbSeq, arbRestored, fc.boolean(), (s, restored, matchOn) => {
        const live = frame(s);
        const [left, right] = compose('Side_By_Side', live, restored, null, matchOn);
        expect(left).toEqual({ label: 'Authentic (live)', frame: live });
        expect(right?.frame).toBe(restored.pane);
      }),
      fcOptions,
    );
  });
});

describe('no-signal indicator (Property 7)', () => {
  const arbTime = fc.integer({ min: 0, max: 1e9 });

  // Feature: retro-videophone-resurrection, Property 7: No-signal indicator
  // **Validates: Requirements 4.2**
  it('has a 3000 ms threshold and flips exactly between 2999 and 3000 ms for any lastFrameTime', () => {
    expect(NO_SIGNAL_MS).toBe(3000);
    fc.assert(
      fc.property(arbTime, (t) => {
        expect(isNoSignal(t, t + NO_SIGNAL_MS - 1)).toBe(false);
        expect(isNoSignal(t, t + NO_SIGNAL_MS)).toBe(true);
      }),
      fcOptions,
    );
  });

  // Feature: retro-videophone-resurrection, Property 7: No-signal indicator
  // **Validates: Requirements 4.2**
  it('equals now - lastFrameTime >= 3000 and is monotonic in now', () => {
    fc.assert(
      fc.property(arbTime, fc.integer({ min: 0, max: 20000 }), fc.integer({ min: 0, max: 20000 }), (t, a, b) => {
        const [early, late] = a <= b ? [a, b] : [b, a];
        expect(isNoSignal(t, t + early)).toBe(early >= NO_SIGNAL_MS);
        if (isNoSignal(t, t + early)) expect(isNoSignal(t, t + late)).toBe(true);
      }),
      fcOptions,
    );
  });

  // Feature: retro-videophone-resurrection, Property 7: No-signal indicator
  // **Validates: Requirements 4.2**
  it('is cleared by a new frame at the query time', () => {
    fc.assert(
      fc.property(arbTime, fc.integer({ min: 0, max: 20000 }), (t, d) => {
        const now = t + d;
        expect(isNoSignal(now, now)).toBe(false);
      }),
      fcOptions,
    );
  });

  // Feature: retro-videophone-resurrection, Property 7: No-signal indicator
  // **Validates: Requirements 4.2**
  it('for any sequence of frame arrivals and query time, shows the indicator iff the gap since the last frame is >= 3 s', () => {
    fc.assert(
      fc.property(
        fc.array(fc.integer({ min: 0, max: 8000 }), { minLength: 1, maxLength: 30 }),
        fc.integer({ min: 0, max: 8000 }),
        (gaps, queryGap) => {
          let time = 0;
          let last = 0;
          for (const g of gaps) {
            // Query just before the next frame arrives: indicator iff the gap was long enough.
            expect(isNoSignal(last, time + g)).toBe(g >= NO_SIGNAL_MS);
            time += g;
            last = time; // the frame arrives and clears the indicator
            expect(isNoSignal(last, time)).toBe(false);
          }
          expect(isNoSignal(last, time + queryGap)).toBe(queryGap >= NO_SIGNAL_MS);
        },
      ),
      fcOptions,
    );
  });
});
