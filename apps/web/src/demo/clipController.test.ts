/**
 * Clip controller and menu model: selection restarts the sources, failures fall back to the test
 * pattern and disable the menu items (Requirements 30.14, 30.16, 30.19).
 * **Validates: Requirements 30.16, 30.19**
 */
import { FakeClock } from '@rvr/core/clock';
import { createStore } from 'zustand/vanilla';
import { describe, expect, it, vi } from 'vitest';
import { createClipController } from './clipController';
import type { ClipSource } from './clipSource';
import { buildClipMenuItems, clipAction, clipIdOfAction } from './clipMenu';
import { parseClipsIndex, type DemoClipEntry } from './clips';
import { clipStore, type ClipState } from '../stores/clipStore';
const entries: DemoClipEntry[] = parseClipsIndex({
  clips: ['nasa-apollo11-prelaunch', 'nasa-apollo13-splashdown', 'other'].map((id) => ({
    id,
    title: `T ${id}`,
    file: `${id}.webm`,
    license: 'public-domain',
    attribution_text: `A ${id}`,
    source_url: `https://example.org/${id}`,
    duration: 20,
  })),
}).clips;
function fakeCreate(failIds: string[] = []) {
  const made: Array<{ id: string; stop: ReturnType<typeof vi.fn>; stream: MediaStream }> = [];
  const create = (entry: DemoClipEntry): ClipSource => {
    const stop = vi.fn();
    const stream = { id: `s-${made.length}` } as unknown as MediaStream;
    made.push({ id: entry.id, stop, stream });
    const ready = failIds.includes(entry.id) ? Promise.reject(new Error('x')) : Promise.resolve();
    ready.catch(() => undefined);
    return { entry, canvas: {} as HTMLCanvasElement, video: { id: entry.id } as unknown as HTMLVideoElement, stream, ready, pullFrame: () => null, stop };
  };
  return { create, made };
}
const flush = async (): Promise<void> => {
  for (let i = 0; i < 5; i++) await Promise.resolve();
};
function freshStore() {
  return createStore<ClipState>()((set) => ({
    status: 'ready',
    entries,
    remoteId: null,
    playing: { local: null, remote: null },
    select: (id) => set({ remoteId: id }),
    set: (p) => set(p),
    reset: () => set({ remoteId: null }),
  }));
}
describe('createClipController', () => {
  it('starts the default clips and publishes their streams', async () => {
    const store = freshStore();
    const { create, made } = fakeCreate();
    const c = createClipController({ entries, store, clock: new FakeClock(), create });
    await flush();
    expect(made.map((m) => m.id).sort()).toEqual(['nasa-apollo11-prelaunch', 'nasa-apollo13-splashdown']);
    expect(c.streams.local).not.toBeNull();
    expect(c.streams.remote).not.toBeNull();
    expect(store.getState().playing.remote?.id).toBe('nasa-apollo13-splashdown');
    expect(store.getState().playing.local?.id).toBe('nasa-apollo11-prelaunch');
    c.dispose();
  });
  it('switches the remote clip and stops the previous sources', async () => {
    const store = freshStore();
    const { create, made } = fakeCreate();
    const c = createClipController({ entries, store, clock: new FakeClock(), create });
    await flush();
    store.getState().select('other');
    await flush();
    expect(store.getState().playing.remote?.id).toBe('other');
    expect(made.filter((m) => m.stop.mock.calls.length > 0).length).toBe(2);
    c.dispose();
    expect(made.every((m) => m.stop.mock.calls.length > 0)).toBe(true);
  });
  it('falls back to the pattern and marks clips unavailable when a clip fails', async () => {
    const store = freshStore();
    const { create } = fakeCreate(['nasa-apollo13-splashdown']);
    const seen: Array<boolean> = [];
    const c = createClipController({ entries, store, clock: new FakeClock(), create });
    c.subscribe((s) => seen.push(s.remote === null));
    await flush();
    expect(c.streams.remote).toBeNull();
    expect(c.streams.local).not.toBeNull();
    expect(store.getState().status).toBe('unavailable');
    expect(store.getState().playing.remote).toBeNull();
    c.dispose();
  });
});
describe('clip menu model', () => {
  it('lists clips by title with the selected one checked and the attribution as description', () => {
    const items = buildClipMenuItems({ status: 'ready', entries, remoteId: 'other' });
    const radios = items.filter((i) => i.kind === 'radio');
    expect(radios.map((r) => r.label)).toEqual(entries.map((e) => e.title));
    expect(radios.filter((r) => r.checked).map((r) => r.label)).toEqual(['T other']);
    expect(radios[0]?.description).toBe('A nasa-apollo11-prelaunch');
    expect(items[items.length - 1]).toMatchObject({ label: 'Demo Clip Info...', enabled: true });
  });
  it('selects the default remote clip when none was chosen', () => {
    const items = buildClipMenuItems({ status: 'ready', entries, remoteId: null });
    expect(items.find((i) => i.checked)?.label).toBe('T nasa-apollo13-splashdown');
  });
  it('disables the items with the prepare hint when no clip is available', () => {
    for (const status of ['unavailable', 'ready'] as const) {
      const items = buildClipMenuItems({ status, entries: [], remoteId: null });
      const live = items.filter((i) => i.kind !== 'heading');
      expect(live.length).toBeGreaterThan(0);
      for (const i of live) {
        expect(i.enabled).toBe(false);
        expect(i.description).toBe('Run pnpm demo:prepare');
      }
    }
  });
  it('round-trips the clip id through the action', () => {
    expect(clipIdOfAction(clipAction('abc'))).toBe('abc');
    expect(clipIdOfAction('file.connect')).toBeNull();
  });
  it('the global store ignores a select while no clip is available', () => {
    clipStore.getState().reset();
    clipStore.getState().select('other');
    expect(clipStore.getState().remoteId).toBeNull();
  });
});

describe('remoteVideo', () => {
  it('gives the element of the ready remote clip, null before and after dispose', async () => {
    const { create } = fakeCreate();
    const ctl = createClipController({ entries, store: freshStore(), clock: new FakeClock(), create });
    expect(ctl.remoteVideo()).toBeNull();
    await flush();
    expect(ctl.remoteVideo()).not.toBeNull();
    ctl.dispose();
    expect(ctl.remoteVideo()).toBeNull();
  });
});
