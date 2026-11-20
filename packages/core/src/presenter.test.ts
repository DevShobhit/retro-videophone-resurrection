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
import { fcOptions } from './testing';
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

describe('restored presentation order, full statement', () => {
  type Op =
    | { kind: 'present'; seq: number; delay: number }
    | { kind: 'tick'; dt: number }
    | { kind: 'fallback'; on: boolean };
  const opArb: fc.Arbitrary<Op> = fc.oneof(
    { weight: 4, arbitrary: fc.record({ kind: fc.constant('present' as const), seq: fc.integer({ min: 0, max: 30 }), delay: fc.integer({ min: 0, max: 500 }) }) },
    { weight: 3, arbitrary: fc.record({ kind: fc.constant('tick' as const), dt: fc.integer({ min: 0, max: 300 }) }) },
    { weight: 1, arbitrary: fc.record({ kind: fc.constant('fallback' as const), on: fc.boolean() }) },
  );

  // Feature: retro-videophone-resurrection, Property 23: Restored presentation order
  it('**Validates: Requirements 13.7**', () => {
    fc.assert(
      fc.property(fc.array(opArb, { maxLength: 60 }), (ops) => {
        const { clock, p, state } = setup();
        let now = 0;
        let lastAccepted = -Infinity;
        let lastReturnedAt = 0;
        let lastShownSeq = -Infinity;
        for (const op of ops) {
          if (op.kind === 'tick') {
            now += op.dt;
            clock.advance(op.dt);
          } else if (op.kind === 'fallback') {
            state.fallback = op.on;
          } else {
            const returnedAt = now + op.delay;
            const accepted = p.present(op.seq, frame(op.seq, 0), returnedAt);
            // accepted if and only if strictly greater than the last accepted seq
            expect(accepted).toBe(op.seq > lastAccepted);
            if (accepted) {
              lastAccepted = op.seq;
              lastReturnedAt = returnedAt;
            }
          }
          const v = p.current(now);
          expect(v).not.toBeNull();
          if (v!.isFallback) {
            expect(v!.pane.seq).toBe(100);
          } else {
            // restored frame: the last accepted one, never before its return time,
            // never while fallback is active, and never older than one shown earlier
            expect(state.fallback).toBe(false);
            expect(v!.pane.seq).toBe(lastAccepted);
            expect(now).toBeGreaterThanOrEqual(lastReturnedAt);
            expect(v!.pane.seq).toBeGreaterThanOrEqual(lastShownSeq);
            lastShownSeq = v!.pane.seq;
          }
        }
      }),
      fcOptions,
    );
  });

  // Feature: retro-videophone-resurrection, Property 23: Restored presentation order
  it('**Validates: Requirements 13.7** drops every duplicate and permuted-late arrival', () => {
    fc.assert(
      fc.property(fc.uniqueArray(fc.integer({ min: 0, max: 50 }), { minLength: 1, maxLength: 20 }), fc.nat(5), (seqs, dup) => {
        const { p } = setup();
        const arrivals = fc.sample(fc.shuffledSubarray(seqs, { minLength: seqs.length }), 1)[0]!;
        const withDups = arrivals.flatMap((s, i) => (i % 6 === dup ? [s, s] : [s]));
        let max = -Infinity;
        for (const s of withDups) {
          const ok = p.present(s, frame(s, 0), 0);
          expect(ok).toBe(s > max);
          max = Math.max(max, s);
        }
        expect(p.current(0)?.pane.seq).toBe(max);
      }),
      fcOptions,
    );
  });
});

describe('restoration lag reporting, full statement', () => {
  const t = fc.integer({ min: 0, max: 1e7 });
  const setNow = (clock: FakeClock, at: number) => clock.advance(at - clock.now());

  // Feature: retro-videophone-resurrection, Property 26: Restoration lag reporting
  it('**Validates: Requirements 17.1, 17.2, 17.4** lag is the ring receivedAt delta, rounded to one decimal, labeled delayed', () => {
    fc.assert(
      fc.property(t, fc.integer({ min: 0, max: 1e5 }), fc.integer({ min: 0, max: 1e5 }), (src, extra, retDelta) => {
        const { clock, ring, p } = setup();
        ring.put(frame(1, src));
        // restored frame carries a different receivedAt; the ring value must win
        const restored = frame(1, src + 12345);
        setNow(clock, src);
        p.present(1, restored, src + retDelta);
        const now = src + retDelta + extra;
        setNow(clock, now);
        const v = p.current(now)!;
        expect(v.isFallback).toBe(false);
        expect(v.label).toBe('delayed');
        expect(v.lagSec).toBe(Math.round((now - src) / 100) / 10);
        expect(formatLag(v.lagSec)).toBe(`${v.lagSec.toFixed(1)}s`);
      }),
      fcOptions,
    );
  });

  // Feature: retro-videophone-resurrection, Property 26: Restoration lag reporting
  it('**Validates: Requirements 17.1, 17.2** lag is non-decreasing in now for the same frame and refreshes every second', () => {
    fc.assert(
      fc.property(t, fc.array(fc.integer({ min: 0, max: 3000 }), { minLength: 1, maxLength: 30 }), (src, dts) => {
        const { clock, ring, p } = setup();
        ring.put(frame(1, src));
        setNow(clock, src);
        p.present(1, frame(1, src), src);
        let now = src;
        let prev = p.current(now)!.lagSec;
        for (const dt of dts) {
          now += dt;
          setNow(clock, now);
          const v = p.current(now)!;
          expect(v.pane.seq).toBe(1);
          expect(v.lagSec).toBeGreaterThanOrEqual(prev);
          // one second of elapsed time changes the reported lag by 1.0 s (+/- rounding)
          expect(Math.abs(v.lagSec - prev - dt / 1000)).toBeLessThanOrEqual(0.1 + 1e-9);
          prev = v.lagSec;
        }
        const later = p.current(now + 1000)!.lagSec;
        expect(later).toBeCloseTo(prev + 1, 5);
      }),
      fcOptions,
    );
  });

  // Feature: retro-videophone-resurrection, Property 26: Restoration lag reporting
  it('**Validates: Requirements 17.1, 17.2** formatLag always has exactly one decimal', () => {
    fc.assert(
      fc.property(t, t, (now, src) => {
        const s = formatLag(computeLagSec(now, src));
        expect(s).toMatch(/^\d+\.\ds$/);
        expect(computeLagSec(now, src)).toBeGreaterThanOrEqual(0);
      }),
      fcOptions,
    );
  });

  // Feature: retro-videophone-resurrection, Property 26: Restoration lag reporting
  it('**Validates: Requirements 17.3, 17.4** fallback shows the latest authentic frame with 0.0s and the fallback label', () => {
    fc.assert(
      fc.property(
        fc.boolean(),
        t,
        fc.integer({ min: 0, max: 1e5 }),
        fc.integer({ min: 0, max: 100 }),
        (hasShown, src, dt, authSeq) => {
          const { clock, ring, p, state, setLatest } = setup(true);
          const auth = frame(authSeq, src);
          setLatest(auth);
          if (hasShown) {
            ring.put(frame(1, src));
            p.present(1, frame(1, src), src);
          }
          const now = src + dt;
          setNow(clock, now);
          state.fallback = true;
          const v = p.current(now)!;
          expect(v.isFallback).toBe(true);
          expect(v.pane).toBe(auth);
          expect(v.lagSec).toBe(0);
          expect(formatLag(v.lagSec)).toBe('0.0s');
          expect(v.label).toBe('fallback');
        },
      ),
      fcOptions,
    );
  });

  // Feature: retro-videophone-resurrection, Property 26: Restoration lag reporting
  it('**Validates: Requirements 17.1** lag falls back to the restored frame receivedAt after ring eviction, never uses returnedAt', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 0, max: 1e6 }),
        fc.integer({ min: 0, max: 1e5 }),
        fc.integer({ min: 0, max: 5000 }),
        (src, extra, retDelta) => {
          const { clock, ring, p } = setup();
          ring.put(frame(1, src));
          ring.put(frame(2, src + 100000)); // beyond retention (7000 ms): seq 1 evicted
          expect(ring.receivedAt(1)).toBeUndefined();
          const now0 = src + 100000;
          setNow(clock, now0);
          p.present(1, frame(1, src), now0 + retDelta);
          const now = now0 + retDelta + extra;
          setNow(clock, now);
          expect(p.current(now)!.lagSec).toBe(computeLagSec(now, src));
        },
      ),
      fcOptions,
    );
  });
});
