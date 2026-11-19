import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { FakeClock } from './clock';
import {
  AuthenticRing,
  computeLagSec,
  createRestoredPresenter,
  formatLag,
  retentionMs,
} from './presenter';
import type { Frame } from './types';

const frame = (seq: number, receivedAt: number, bytes = 4): Frame => ({
  seq,
  width: 1,
  height: bytes / 4,
  pixels: new Uint8ClampedArray(bytes),
  receivedAt,
});

function setup(fallback = false) {
  const clock = new FakeClock(0);
  const ring = new AuthenticRing({ latencyBudgetMs: 3000, samplingRateFps: 1, maxBytes: 1e6 });
  let latest: Frame | null = frame(100, 0);
  const state = { fallback };
  const p = createRestoredPresenter({
    clock,
    ring,
    fallbackActive: () => state.fallback,
    latestAuthentic: () => latest,
  });
  return { clock, ring, p, state, setLatest: (f: Frame | null) => (latest = f) };
}

describe('lag', () => {
  it('rounds to one decimal and formats', () => {
    expect(computeLagSec(2449, 0)).toBe(2.4);
    expect(computeLagSec(2450, 0)).toBe(2.5);
    expect(formatLag(0)).toBe('0.0s');
    expect(formatLag(2.4)).toBe('2.4s');
  });
  it('is never negative and matches formatted one-decimal value', () => {
    fc.assert(
      fc.property(fc.integer({ min: 0, max: 1e7 }), fc.integer({ min: 0, max: 1e7 }), (a, b) => {
        const lag = computeLagSec(a, b);
        expect(lag).toBeGreaterThanOrEqual(0);
        expect(Math.abs(lag - Math.max(0, a - b) / 1000)).toBeLessThanOrEqual(0.05 + 1e-9);
        expect(formatLag(lag)).toMatch(/^\d+\.\ds$/);
      }),
      { numRuns: 100 },
    );
  });
});

describe('presenter', () => {
  it('shows delayed with lag from the source receivedAt', () => {
    const { clock, ring, p } = setup();
    ring.put(frame(1, 1000));
    clock.advance(3400);
    expect(p.present(1, frame(1, 0), 3400)).toBe(true);
    const v = p.current(3400);
    expect(v).toMatchObject({ label: 'delayed', isFallback: false, lagSec: 2.4 });
    expect(p.current(4400)?.lagSec).toBe(3.4);
  });
  it('drops seq not greater than last shown', () => {
    const { p } = setup();
    const a = frame(5, 0);
    expect(p.present(5, a, 0)).toBe(true);
    expect(p.present(5, frame(5, 0), 0)).toBe(false);
    expect(p.present(4, frame(4, 0), 0)).toBe(false);
    expect(p.current(0)?.pane).toBe(a);
  });
  it('falls back to the latest authentic frame with lag 0.0', () => {
    const { p, state } = setup();
    p.present(1, frame(1, 0), 0);
    state.fallback = true;
    expect(p.current(5000)).toMatchObject({ label: 'fallback', isFallback: true, lagSec: 0 });
    expect(p.current(5000)?.pane.seq).toBe(100);
  });
  it('does not show a frame before its return time', () => {
    const { p } = setup();
    p.present(1, frame(1, 0), 500);
    expect(p.current(499)?.isFallback).toBe(true);
    expect(p.current(500)?.isFallback).toBe(false);
  });
  it('returns null with nothing to show', () => {
    const { p, setLatest } = setup();
    setLatest(null);
    expect(p.current(0)).toBeNull();
  });
  it('presents strictly increasing seq under any arrival order', () => {
    fc.assert(
      fc.property(fc.array(fc.integer({ min: 0, max: 50 }), { maxLength: 40 }), (seqs) => {
        const { p } = setup();
        const shownSeqs: number[] = [];
        for (const s of seqs) if (p.present(s, frame(s, 0), 0)) shownSeqs.push(s);
        for (let i = 1; i < shownSeqs.length; i++) expect(shownSeqs[i]).toBeGreaterThan(shownSeqs[i - 1]!);
        expect(shownSeqs.length).toBe(new Set(shownSeqs).size);
      }),
      { numRuns: 100 },
    );
  });
});

describe('AuthenticRing', () => {
  it('computes retention', () => {
    expect(retentionMs(3000, 2)).toBe(6500);
  });
  it('retains frames within the window and evicts older ones', () => {
    const ring = new AuthenticRing({ latencyBudgetMs: 1000, samplingRateFps: 1, maxBytes: 1e6 });
    ring.put(frame(1, 0));
    ring.put(frame(2, 3000));
    expect(ring.get(1)).toBeDefined();
    ring.put(frame(3, 3001));
    expect(ring.get(1)).toBeUndefined();
    expect(ring.receivedAt(2)).toBe(3000);
  });
  it('evicts oldest first on the byte bound and keeps the newest', () => {
    const ring = new AuthenticRing({ latencyBudgetMs: 1000, samplingRateFps: 1, maxBytes: 8 });
    ring.put(frame(1, 0));
    ring.put(frame(2, 1));
    ring.put(frame(3, 2));
    expect(ring.get(1)).toBeUndefined();
    expect(ring.get(2)).toBeDefined();
    expect(ring.get(3)).toBeDefined();
    expect(ring.bytes).toBe(8);
    ring.put(frame(4, 3, 40));
    expect(ring.size).toBe(1);
    expect(ring.get(4)).toBeDefined();
  });
  it('keeps the matched frame while within retention and the byte bound', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 500, max: 5000 }),
        fc.double({ min: 0.5, max: 2, noNaN: true }),
        fc.array(fc.integer({ min: 1, max: 400 }), { minLength: 1, maxLength: 30 }),
        (budget, fps, gaps) => {
          const ring = new AuthenticRing({ latencyBudgetMs: budget, samplingRateFps: fps, maxBytes: 1e9 });
          const kept: Frame[] = [];
          let t = 0;
          gaps.forEach((g, i) => {
            t += g;
            const f = frame(i, t);
            ring.put(f);
            kept.push(f);
            for (const k of kept) {
              if (t - k.receivedAt <= 2 * budget + 1000 / fps) expect(ring.get(k.seq)).toBe(k);
            }
          });
        },
      ),
      { numRuns: 100 },
    );
  });
});
