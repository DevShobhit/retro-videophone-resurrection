import { FakeClock } from '@rvr/core/clock';
import { act, cleanup, render, screen } from '@testing-library/react';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createWhiteboardSync, type WbElement, type WbMessage } from './sync';
import { WhiteboardPanel, type WhiteboardChannel } from './WhiteboardPanel';

// The real board needs a browser canvas (design: Excalidraw is not rendered in jsdom).
// This stand-in attaches a scene the way ExcalidrawBoard does, after a deferred load.
const gate = vi.hoisted(() => {
  let release: () => void = () => {};
  const load = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { load, release: () => release() };
});
const releaseLoad = gate.release;
vi.mock('./ExcalidrawBoard', async () => {
  await gate.load;
  return {
    default: ({ sync, onAttached }: { sync: import('./sync').WhiteboardSync; onAttached?: () => void }) => {
      sync.attachScene({
        reconcile: (local, remote) => [...local, ...remote],
        readScene: () => ({ elements: scene, appState: {} }),
        applyScene: (els) => {
          scene = els;
        },
      });
      onAttached?.();
      return <div data-testid="board" />;
    },
  };
});

let scene: WbElement[] = [];
const wbEl = (id: string): WbElement => ({
  id,
  version: 1,
  versionNonce: 1,
  isDeleted: false,
  index: 'a0',
  updated: 0,
});

function fakeChannel(state = 'connecting') {
  const listeners = { message: new Set<(e: { data: unknown }) => void>(), open: new Set<() => void>() };
  const ch: WhiteboardChannel & { readyState: string } = {
    readyState: state,
    addEventListener: ((t: 'message' | 'open', l: never) => listeners[t].add(l)) as never,
    removeEventListener: ((t: 'message' | 'open', l: never) => listeners[t].delete(l)) as never,
  };
  return {
    ch,
    listeners,
    emit: (data: unknown) => listeners.message.forEach((l) => l({ data })),
    open: () => {
      ch.readyState = 'open';
      listeners.open.forEach((l) => l());
    },
  };
}

afterEach(() => {
  cleanup();
  scene = [];
});

describe('WhiteboardPanel', () => {
  it('shows a loading state, holds early remote updates, and applies them after the chunk loads (20.8, 20.9)', async () => {
    const sync = createWhiteboardSync({ send: () => {}, clock: new FakeClock(0) });
    const c = fakeChannel();
    render(<WhiteboardPanel sync={sync} channel={c.ch} />);
    expect(screen.getByRole('status').textContent).toContain('Loading whiteboard');

    c.emit(JSON.stringify({ type: 'WB_ELEMENTS', elements: [wbEl('x')] }));
    expect(scene).toEqual([]);

    await act(async () => {
      releaseLoad();
    });
    expect(await screen.findByTestId('board')).toBeTruthy();
    expect(scene.map((e) => e.id)).toEqual(['x']);
  });

  it('ignores malformed messages and sends the full scene when the channel opens (20.5)', async () => {
    const sent: WbMessage[] = [];
    const sync = createWhiteboardSync({ send: (m) => sent.push(m), clock: new FakeClock(0) });
    const c = fakeChannel();
    render(<WhiteboardPanel sync={sync} channel={c.ch} />);
    await act(async () => {
      releaseLoad();
    });
    await screen.findByTestId('board');
    scene = [wbEl('a')];
    c.emit('not json');
    c.emit(JSON.stringify({ type: 'WB_ELEMENTS', elements: 'bad' }));
    expect(scene.map((e) => e.id)).toEqual(['a']);
    act(() => c.open());
    expect(sent).toEqual([{ type: 'WB_ELEMENTS', elements: [wbEl('a')] }]);
  });

  it('removes channel listeners on unmount', () => {
    const sync = createWhiteboardSync({ send: () => {}, clock: new FakeClock(0) });
    const c = fakeChannel();
    const { unmount } = render(<WhiteboardPanel sync={sync} channel={c.ch} />);
    expect(c.listeners.message.size).toBe(1);
    unmount();
    expect(c.listeners.message.size + c.listeners.open.size).toBe(0);
  });
});

describe('ExcalidrawBoard configuration', () => {
  it('hides image insertion and reset canvas, and uses the Halloween palette (20.6)', async () => {
    HTMLCanvasElement.prototype.getContext = (() => ({})) as never;
    vi.doUnmock('./ExcalidrawBoard');
    const mod = await vi.importActual<typeof import('./ExcalidrawBoard')>('./ExcalidrawBoard');
    expect(mod.UI_OPTIONS.tools.image).toBe(false);
    expect(mod.UI_OPTIONS.canvasActions.clearCanvas).toBe(false);
    expect(mod.initialDataFor('halloween').appState).toMatchObject({
      theme: 'dark',
      viewBackgroundColor: '#0a0a0f',
      currentItemStrokeColor: '#ff7a1a',
    });
  });

  it('uses the light Excalidraw theme under Classic (21.5)', async () => {
    HTMLCanvasElement.prototype.getContext = (() => ({})) as never;
    vi.doUnmock('./ExcalidrawBoard');
    const mod = await vi.importActual<typeof import('./ExcalidrawBoard')>('./ExcalidrawBoard');
    expect(mod.initialDataFor('classic').appState).toMatchObject({ theme: 'light', viewBackgroundColor: '#ffffff' });
  });
  it('keeps @excalidraw/excalidraw imports only inside ExcalidrawBoard (20.7)', () => {
    const offenders = readdirSync(__dirname)
      .filter((f) => /\.tsx?$/.test(f) && !/\.test\.tsx?$/.test(f) && f !== 'ExcalidrawBoard.tsx')
      .filter((f) => /from\s+'@excalidraw\/excalidraw|import\s*\(\s*'@excalidraw|import\s+'@excalidraw/.test(
          readFileSync(join(__dirname, f), 'utf8'),
        ));
    expect(offenders).toEqual([]);
  });
});
