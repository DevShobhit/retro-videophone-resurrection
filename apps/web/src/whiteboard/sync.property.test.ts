import { FakeClock } from '@rvr/core/clock';
import { fcOptions } from '@rvr/core/testing';
import fc from 'fast-check';
import { beforeAll, describe, expect, it } from 'vitest';
import { createWhiteboardSync, makeClearedElements, type WbElement, type WhiteboardSync } from './sync';

type Reconcile = (l: readonly WbElement[], r: readonly WbElement[], s: unknown) => WbElement[];
let reconcile: Reconcile;

beforeAll(async () => {
  // jsdom has no canvas; Excalidraw probes `'filter' in ctx` while importing.
  HTMLCanvasElement.prototype.getContext = (() => ({})) as never;
  const mod = await import('@excalidraw/excalidraw');
  reconcile = (l, r, s) =>
    mod.reconcileElements(l as never, r as never, s as never) as unknown as WbElement[];
});

const IDS = 4;

/** isDeleted is a function of versionNonce parity, so equal (id, version, nonce) means equal content. */
const build = (n: number, version: number, versionNonce: number): WbElement => ({
  id: `e${n}`,
  version,
  versionNonce,
  isDeleted: versionNonce % 2 === 0,
  index: `a${n}`, // fixed valid fractional index per id
  updated: version,
  type: 'rectangle',
});

const elementArb: fc.Arbitrary<WbElement> = fc
  .tuple(
    fc.integer({ min: 0, max: IDS - 1 }),
    fc.integer({ min: 1, max: 4 }),
    fc.integer({ min: 0, max: 5 }),
  )
  .map(([n, v, nonce]) => build(n, v, nonce));

/** Updates mixing plain elements with clears of earlier ones (even nonces keep isDeleted true). */
const updatesArb: fc.Arbitrary<WbElement[]> = fc
  .tuple(
    fc.array(elementArb, { minLength: 1, maxLength: 10 }),
    fc.array(fc.integer({ min: 0, max: 5 }), { maxLength: 4 }),
  )
  .map(([base, clearNonces]) => {
    let i = 0;
    const cleared = makeClearedElements(base, 99, () => (clearNonces[i++ % clearNonces.length] ?? 0) * 2);
    return [...base, ...cleared];
  });

/** A delivery: a permutation, with some duplicates, cut into batches. */
const deliveryArb = (updates: WbElement[]): fc.Arbitrary<WbElement[][]> =>
  fc
    .tuple(
      fc.shuffledSubarray(updates, { minLength: updates.length }),
      fc.array(fc.nat(updates.length - 1), { maxLength: 5 }),
      fc.array(fc.integer({ min: 1, max: 4 }), { minLength: 1, maxLength: 6 }),
    )
    .map(([order, dupIdx, sizes]) => {
      const seq = [...order, ...dupIdx.map((i) => updates[i]!)];
      const batches: WbElement[][] = [];
      let pos = 0;
      // Real senders batch from a Map keyed by id, and reconcileElements ignores
      // repeated ids inside one batch, so a batch never holds the same id twice.
      for (let k = 0; pos < seq.length; k++) {
        const size = sizes[k % sizes.length]!;
        const batch: WbElement[] = [];
        while (pos < seq.length && batch.length < size && !batch.some((e) => e.id === seq[pos]!.id)) {
          batch.push(seq[pos++]!);
        }
        batches.push(batch);
      }
      return batches;
    });

function replica(): { sync: WhiteboardSync; scene: () => WbElement[] } {
  let scene: WbElement[] = [];
  const sync = createWhiteboardSync({ send: () => {}, clock: new FakeClock(0) });
  sync.attachScene({
    reconcile,
    readScene: () => ({ elements: scene, appState: {} }),
    applyScene: (els) => {
      scene = els;
    },
  });
  return { sync, scene: () => scene };
}

const summarize = (els: readonly WbElement[]): string[] =>
  els
    .map((e) => `${e.id}|${e.version}|${e.versionNonce}|${e.isDeleted}`)
    .sort();

describe('whiteboard sync properties', () => {
  // Feature: retro-videophone-resurrection, Property 34: Whiteboard convergence
  // **Validates: Requirements 20.1, 20.3, 20.4, 20.9**
  it('replicas converge for any delivery order, duplicates and batch splits', () => {
    fc.assert(
      fc.property(
        updatesArb.chain((u) => fc.tuple(deliveryArb(u), deliveryArb(u))),
        ([d1, d2]) => {
          const a = replica();
          const b = replica();
          for (const batch of d1) a.sync.onRemoteMessage({ type: 'WB_ELEMENTS', elements: batch });
          for (const batch of d2) b.sync.onRemoteMessage({ type: 'WB_ELEMENTS', elements: batch });
          expect(summarize(a.scene())).toEqual(summarize(b.scene()));
        },
      ),
      fcOptions,
    );
  });

  // Feature: retro-videophone-resurrection, Property 34: Whiteboard convergence (clear)
  // **Validates: Requirements 20.1, 20.3, 20.4, 20.9**
  it('clearing yields strictly higher deleted copies that delete every id on a replica holding the originals', () => {
    fc.assert(
      fc.property(fc.array(elementArb, { minLength: 1, maxLength: 10 }), fc.nat(1000), (base, seed) => {
        const live = base.map((e) => ({ ...e, isDeleted: false }));
        // Keep one element per id, as a scene would.
        const scene = [...new Map(live.map((e) => [e.id, e])).values()];
        const cleared = makeClearedElements(scene, 99, () => seed);
        expect(cleared).toHaveLength(scene.length);
        for (const c of cleared) {
          const orig = scene.find((e) => e.id === c.id)!;
          expect(c.isDeleted).toBe(true);
          expect(c.version).toBeGreaterThan(orig.version);
        }
        const r = replica();
        r.sync.onRemoteMessage({ type: 'WB_ELEMENTS', elements: scene });
        r.sync.onRemoteMessage({ type: 'WB_ELEMENTS', elements: cleared });
        const ids = new Set(scene.map((e) => e.id));
        const result = r.scene().filter((e) => ids.has(e.id));
        expect(result).toHaveLength(ids.size);
        expect(result.every((e) => e.isDeleted)).toBe(true);
      }),
      fcOptions,
    );
  });
});
