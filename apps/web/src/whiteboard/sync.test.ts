import { FakeClock } from '@rvr/core/clock';
import { describe, expect, it } from 'vitest';
import {
  createWhiteboardSync,
  makeClearedElements,
  type WbElement,
  type WbMessage,
  type WhiteboardSync,
} from './sync';

const el = (id: string, version = 1, extra: Partial<WbElement> = {}): WbElement => ({
  id,
  version,
  versionNonce: version * 7,
  isDeleted: false,
  index: `a${id}`,
  updated: 0,
  type: 'rectangle',
  ...extra,
});

const localReconcile = (
  local: readonly WbElement[],
  remote: readonly WbElement[],
): WbElement[] => {
  const m = new Map(local.map((e) => [e.id, e]));
  for (const r of remote) {
    const l = m.get(r.id);
    if (!l || r.version > l.version || (r.version === l.version && r.versionNonce < l.versionNonce)) {
      m.set(r.id, r);
    }
  }
  return [...m.values()];
};

function setup(attach = true) {
  const clock = new FakeClock(1000);
  const sent: WbMessage[] = [];
  let scene: WbElement[] = [];
  const applied: WbElement[][] = [];
  const sync: WhiteboardSync = createWhiteboardSync({
    send: (m) => sent.push(m),
    clock,
    nonce: () => 42,
  });
  const deps = {
    reconcile: localReconcile,
    readScene: () => ({ elements: scene, appState: {} }),
    applyScene: (els: WbElement[]) => {
      scene = els;
      applied.push(els);
    },
  };
  if (attach) sync.attachScene(deps);
  return { clock, sent, sync, deps, setScene: (s: WbElement[]) => (scene = s), getScene: () => scene, applied };
}

describe('whiteboard sync', () => {
  it('coalesces local changes into one batch after 50 ms', () => {
    const t = setup();
    t.sync.onLocalChange([el('a', 1)]);
    t.clock.advance(20);
    t.sync.onLocalChange([el('a', 2), el('b', 1)]);
    expect(t.sent).toHaveLength(0);
    t.clock.advance(30);
    expect(t.sent).toHaveLength(1);
    expect(t.sent[0]!.elements.map((e) => [e.id, e.version])).toEqual([['a', 2], ['b', 1]]);
  });

  it('sends only elements whose version changed', () => {
    const t = setup();
    t.sync.onLocalChange([el('a', 1)]);
    t.clock.advance(50);
    t.sync.onLocalChange([el('a', 1), el('b', 1)]);
    t.clock.advance(50);
    expect(t.sent[1]!.elements.map((e) => e.id)).toEqual(['b']);
  });

  it('does not echo remote updates back', () => {
    const t = setup();
    t.sync.onRemoteMessage({ type: 'WB_ELEMENTS', elements: [el('r', 3)] });
    t.sync.onLocalChange(t.getScene());
    t.clock.advance(100);
    expect(t.sent).toHaveLength(0);
  });

  it('buffers remote batches until attachScene, in order', () => {
    const t = setup(false);
    t.sync.onRemoteMessage({ type: 'WB_ELEMENTS', elements: [el('a', 1)] });
    t.sync.onRemoteMessage({ type: 'WB_ELEMENTS', elements: [el('a', 2), el('b', 1)] });
    expect(t.applied).toHaveLength(0);
    t.sync.attachScene(t.deps);
    expect(t.applied).toHaveLength(2);
    expect(t.getScene().map((e) => [e.id, e.version])).toEqual([['a', 2], ['b', 1]]);
  });

  it('ignores messages failing schema validation', () => {
    const t = setup();
    t.sync.onRemoteMessage({ type: 'NOPE' });
    t.sync.onRemoteMessage({ type: 'WB_ELEMENTS', elements: [{ id: 'x' }] });
    t.sync.onRemoteMessage('junk');
    expect(t.applied).toHaveLength(0);
  });

  it('sends the full element set when the channel opens', () => {
    const t = setup();
    t.setScene([el('a', 4), el('b', 2, { isDeleted: true })]);
    t.sync.onChannelOpen();
    expect(t.sent).toHaveLength(1);
    expect(t.sent[0]!.elements.map((e) => e.id)).toEqual(['a', 'b']);
  });

  it('clear deletes live elements with bumped versions and sends them', () => {
    const t = setup();
    t.setScene([el('a', 4), el('b', 2, { isDeleted: true })]);
    t.sync.clear();
    const [a, b] = t.getScene();
    expect(a).toMatchObject({ isDeleted: true, version: 5, versionNonce: 42, updated: 1000 });
    expect(b).toMatchObject({ isDeleted: true, version: 2 });
    t.clock.advance(50);
    expect(t.sent[0]!.elements.map((e) => e.id)).toEqual(['a']);
  });

  it('makeClearedElements skips deleted elements', () => {
    expect(makeClearedElements([el('a', 1, { isDeleted: true })], 5, () => 1)).toEqual([]);
  });

  it('merges with the real Excalidraw reconcileElements', async () => {
    // jsdom has no canvas; Excalidraw probes `'filter' in ctx` while importing.
    HTMLCanvasElement.prototype.getContext = (() => ({})) as never;
    const { reconcileElements } = await import('@excalidraw/excalidraw');
    const real = (l: readonly WbElement[], r: readonly WbElement[], s: unknown) =>
      reconcileElements(l as never, r as never, s as never) as unknown as WbElement[];
    const local = [el('a', 1, { index: 'a0' })];
    const remote = [el('a', 2, { index: 'a0' }), el('b', 1, { index: 'a1' })];
    const merged = real(local, remote, {});
    expect(merged.map((e) => [e.id, e.version])).toEqual([['a', 2], ['b', 1]]);
    const cleared = makeClearedElements(merged, 9, () => 1);
    const after = real(merged, cleared, {});
    expect(after.every((e) => e.isDeleted)).toBe(true);
  });
});
