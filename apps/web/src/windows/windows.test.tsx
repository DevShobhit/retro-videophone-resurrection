import {
  LEGACY_LAYOUT_KEYS,
  MAC_LAYOUT_STORAGE_KEY,
  MENU_BAR_HEIGHT,
  defaultMacLayout,
  desktopArea,
  saveMacLayout,
} from '@rvr/core/desktop';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import fc from 'fast-check';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { useDesktopStore } from '../desktop/desktopStore';
import { useSettingsStore } from '../stores/settingsStore';
import { KEY_STEP, MIN_WINDOW_SIZE, applyArrowKey, clampRect, useLayoutStore } from './layoutStore';
import { WindowHost } from './WindowHost';

beforeEach(() => {
  localStorage.clear();
  useDesktopStore.getState().setViewport({ width: 1024, height: 768 });
  useLayoutStore.getState().reset();
});
afterEach(cleanup);

const titlebar = (name: RegExp) => screen.getByRole('group', { name });
const rectOf = (id: Parameters<typeof clampRect>[0]) => useLayoutStore.getState().layout[id];

describe('applyArrowKey', () => {
  it('moves by 8 px and resizes with shift', () => {
    const r = { x: 100, y: 100, width: 200, height: 200, collapsed: false };
    expect(applyArrowKey(r, 'ArrowRight', false)).toEqual({ ...r, x: 100 + KEY_STEP });
    expect(applyArrowKey(r, 'ArrowUp', false)).toEqual({ ...r, y: 100 - KEY_STEP });
    expect(applyArrowKey(r, 'ArrowDown', true)).toEqual({ ...r, height: 200 + KEY_STEP });
    expect(applyArrowKey(r, 'a', false)).toBeNull();
  });
});

describe('clampRect', () => {
  it('keeps every window inside the Desktop_Area below the menu bar', () => {
    const area = desktopArea({ width: 800, height: 600 });
    fc.assert(
      fc.property(
        fc.record({
          x: fc.integer({ min: -900, max: 900 }),
          y: fc.integer({ min: -900, max: 900 }),
          width: fc.integer({ min: 0, max: 900 }),
          height: fc.integer({ min: 0, max: 900 }),
          collapsed: fc.constant(false),
        }),
        (r) => {
          const n = clampRect('talk', r, area);
          return (
            n.x >= 0 &&
            n.y >= MENU_BAR_HEIGHT &&
            n.x + n.width <= area.width &&
            n.y + n.height <= area.y + area.height &&
            n.width >= MIN_WINDOW_SIZE.width &&
            n.height >= MIN_WINDOW_SIZE.height
          );
        },
      ),
      { numRuns: 100 },
    );
  });
});

describe('WindowHost', () => {
  it('renders every window with a focusable title bar and shows only the default four, then the remote window on a call', () => {
    render(<WindowHost />);
    const bars = screen.getAllByRole('group', { hidden: true });
    expect(bars).toHaveLength(12);
    for (const b of bars) expect(b.tabIndex).toBe(0);
    const openIds = ['video', 'audio', 'talk', 'participants'];
    for (const id of openIds) expect(screen.getByTestId(`window-${id}`).getAttribute('data-open')).toBe('true');
    expect(screen.getByTestId('window-remote').getAttribute('data-open')).toBe('false');
    act(() => useLayoutStore.getState().openRemoteWindow());
    expect(screen.getByTestId('window-remote').getAttribute('data-open')).toBe('true');
    expect(screen.getByTestId('window-picture').getAttribute('data-open')).toBe('false');
  });

  it('renders caller panels from the single window map', () => {
    render(<WindowHost panels={{ audio: <p>audio-panel</p> }} />);
    expect(screen.getByText('audio-panel')).toBeTruthy();
  });

  it('sizes windows from the layout (162x186 video, collapsed to the title bar plus outline)', () => {
    render(<WindowHost />);
    const video = screen.getByTestId('window-video');
    expect(video.style.width).toBe('162px');
    expect(video.style.height).toBe('186px');
  });

  it('moves the window with arrow keys by 8 desktop px and resizes with shift', () => {
    render(<WindowHost />);
    const bar = titlebar(/^Chat Window window/);
    fireEvent.keyDown(bar, { key: 'ArrowRight' });
    fireEvent.keyDown(bar, { key: 'ArrowUp' });
    fireEvent.keyDown(bar, { key: 'ArrowRight', shiftKey: true });
    const d = defaultMacLayout().talk;
    expect(rectOf('talk')).toEqual({ ...d, x: d.x + 8, y: d.y - 8, width: d.width + 8 });
  });

  it('resizes every window with shift, video windows included', () => {
    render(<WindowHost />);
    const d = defaultMacLayout().video;
    fireEvent.keyDown(screen.getAllByRole('group', { name: /^CU-SeeMe User window/ })[0]!, { key: 'ArrowRight', shiftKey: true });
    expect(rectOf('video')).toEqual({ ...d, width: d.width + 8 });
  });
  it('fits the layout into the viewport on resize without changing the stored layout', () => {
    render(<WindowHost />);
    act(() => useDesktopStore.getState().setViewport({ width: 400, height: 300 }));
    const area = desktopArea({ width: 400, height: 300 });
    for (const id of ['video', 'remote', 'audio', 'talk', 'participants'] as const) {
      const r = rectOf(id);
      expect(r.x + r.width).toBeLessThanOrEqual(area.width);
      expect(r.y + r.height).toBeLessThanOrEqual(area.y + area.height);
    }
    expect(useLayoutStore.getState().stored).toEqual(defaultMacLayout());
    act(() => useDesktopStore.getState().setViewport({ width: 1024, height: 768 }));
    expect(rectOf('talk')).toEqual(defaultMacLayout().talk);
  });

  it('ignores arrow keys pressed on the close box', () => {
    render(<WindowHost />);
    const d = defaultMacLayout().talk;
    fireEvent.keyDown(screen.getByRole('button', { name: 'Close Chat Window' }), { key: 'ArrowRight' });
    expect(rectOf('talk')).toEqual(d);
  });

  it('closes on Enter and on click of the close box', () => {
    render(<WindowHost />);
    fireEvent.keyDown(screen.getByRole('button', { name: 'Close Audio' }), { key: 'Enter' });
    expect(useLayoutStore.getState().open).not.toContain('audio');
    expect(screen.getByTestId('window-audio').getAttribute('data-open')).toBe('false');
    fireEvent.click(screen.getByRole('button', { name: 'Close Chat Window' }));
    expect(useLayoutStore.getState().open).not.toContain('talk');
    useLayoutStore.getState().openWindow('audio');
    expect(useLayoutStore.getState().open).toContain('audio');
  });

  it('routes only the remote close box to onRemoteClose', () => {
    let calls = 0;
    useLayoutStore.getState().openRemoteWindow();
    render(<WindowHost titles={{ remote: 'Peer' }} onRemoteClose={() => void (calls += 1)} />);
    fireEvent.click(screen.getByRole('button', { name: 'Close Peer' }));
    expect(calls).toBe(1);
    expect(useLayoutStore.getState().open).toContain('remote');
    fireEvent.click(screen.getByRole('button', { name: 'Close Audio' }));
    expect(calls).toBe(1);
  });
  it('collapses a window to its title bar and restores it', () => {
    render(<WindowHost />);
    act(() => useLayoutStore.getState().setCollapsed('audio', true));
    expect(rectOf('audio').collapsed).toBe(true);
    expect(screen.getByTestId('window-audio').style.height).toBe('20px');
    act(() => useLayoutStore.getState().setCollapsed('audio', false));
    expect(rectOf('audio')).toEqual(defaultMacLayout().audio);
  });

  it('zoom toggles a resizable window between its default size and the previous size', () => {
    render(<WindowHost />);
    const d = defaultMacLayout().talk;
    useLayoutStore.getState().setRect('talk', { width: 300, height: 200 });
    fireEvent.click(screen.getByRole('button', { name: 'Zoom Chat Window' }));
    expect(rectOf('talk')).toMatchObject({ width: d.width, height: d.height });
    fireEvent.click(screen.getByRole('button', { name: 'Zoom Chat Window' }));
    expect(rectOf('talk')).toMatchObject({ width: 300, height: 200 });
  });

  it('draws the grow box on every expanded window', () => {
    render(<WindowHost />);
    const grow = (id: string) => screen.getByTestId(`window-${id}`).querySelector('.rvr-grow-box');
    expect(grow('talk')).not.toBeNull();
    expect(grow('audio')).not.toBeNull();
    expect(grow('video')).not.toBeNull();
    act(() => useLayoutStore.getState().setCollapsed('talk', true));
    expect(grow('talk')).toBeNull();
  });

  it('raises a window on focus and marks it active; others are inactive', () => {
    render(<WindowHost />);
    fireEvent.focus(titlebar(/^Audio window/));
    const order = useLayoutStore.getState().order;
    expect(order[order.length - 1]).toBe('audio');
    expect(screen.getByTestId('window-audio').getAttribute('data-active')).toBe('true');
    expect(screen.getByTestId('window-video').getAttribute('data-active')).toBe('false');
    expect(titlebar(/^Audio window/).getAttribute('data-active')).toBe('true');
  });
});

const readStyle = (f: string) => readFileSync(resolve(process.cwd(), 'src/styles', f), 'utf8');

describe('chrome geometry in mac-chrome.css', () => {
  const css = readStyle('mac-chrome.css');
  const block = (sel: string) => {
    const m = new RegExp(`${sel.replace(/[.[\]']/g, '\\$&')}\\s*\\{([^}]*)\\}`).exec(css);
    return m ? m[1]! : '';
  };
  it('matches the measured sizes', () => {
    expect(block('.rvr-titlebar')).toMatch(/height:\s*18px/);
    expect(block('.rvr-box')).toMatch(/width:\s*11px/);
    expect(block('.rvr-box')).toMatch(/height:\s*11px/);
    expect(block('.rvr-box')).toMatch(/margin:\s*3px 0 0/);
    expect(block('.rvr-close-box')).toMatch(/margin-left:\s*8px/);
    expect(block('.rvr-zoom-box')).toMatch(/margin-right:\s*8px/);
    expect(block('.rvr-grow-box')).toMatch(/width:\s*15px/);
    expect(block('.rvr-grow-box')).toMatch(/height:\s*15px/);
    expect(block('.rvr-mac-window')).toMatch(/border:\s*1px solid var\(--rvr-outline\)/);
  });
  it('has no radius, blur, or inline hex in either chrome stylesheet', () => {
    for (const f of ['mac-chrome.css', 'mac-controls.css']) {
      const text = readStyle(f);
      expect(text).not.toMatch(/border-radius:\s*[1-9]/);
      expect(text).not.toMatch(/#[0-9a-fA-F]{3,6}\b/);
      expect(text).not.toMatch(/blur\(/);
      expect(text).not.toMatch(/(?:repeating-)?(?:radial|linear)-gradient\([^)]*,[^)]*,/);
    }
  });
});

describe('layout persistence and migration', () => {
  it('writes version 3 JSON under rvr.layout.v3', () => {
    useLayoutStore.getState().setRect('video', { x: 40, y: 50 });
    const raw = localStorage.getItem(MAC_LAYOUT_STORAGE_KEY);
    const s = useLayoutStore.getState();
    expect(raw).toBe(saveMacLayout({ layout: s.stored, open: s.open }));
    expect(s.layout.video).toMatchObject({ x: 40, y: 50 });
  });

  it('persists close and collapse', () => {
    useLayoutStore.getState().close('audio');
    useLayoutStore.getState().setCollapsed('video', true);
    const saved = JSON.parse(localStorage.getItem(MAC_LAYOUT_STORAGE_KEY)!);
    expect(saved.open).not.toContain('audio');
    expect(saved.layout.video.collapsed).toBe(true);
  });

  it('restores a saved layout and open set on rehydrate', async () => {
    const layout = defaultMacLayout();
    layout.local = { x: 5, y: 30, width: 210, height: 190, collapsed: false };
    localStorage.setItem(MAC_LAYOUT_STORAGE_KEY, saveMacLayout({ layout, open: ['local', 'video'] }));
    await useLayoutStore.persist.rehydrate();
    const s = useLayoutStore.getState();
    expect(s.layout.local).toEqual(layout.local);
    expect(s.open).toEqual(['local', 'video']);
    expect(s.order.slice(-2)).toEqual(['local', 'video']);
  });

  it('never reopens remote or restored from a persisted open set, but keeps their rects', async () => {
    const layout = defaultMacLayout();
    layout.remote = { x: 20, y: 40, width: 200, height: 200, collapsed: false };
    localStorage.setItem(
      MAC_LAYOUT_STORAGE_KEY,
      saveMacLayout({ layout, open: ['video', 'remote', 'restored', 'audio'] }),
    );
    await useLayoutStore.persist.rehydrate();
    const s = useLayoutStore.getState();
    expect(s.open).toEqual(['video', 'audio']);
    expect(s.layout.remote).toEqual(layout.remote);
  });
  it('openRemoteWindow opens remote at its stored rect; closeRemoteWindow closes both and resets the mode', () => {
    const st = useLayoutStore.getState();
    st.close('remote');
    st.setRect('remote', { x: 60, y: 70 });
    st.openRemoteWindow();
    expect(useLayoutStore.getState().open).toContain('remote');
    expect(rectOf('remote')).toMatchObject({ x: 60, y: 70 });
    st.openWindow('restored');
    useSettingsStore.getState().setViewMode('Side_By_Side');
    st.closeRemoteWindow();
    const after = useLayoutStore.getState();
    expect(after.open).not.toContain('remote');
    expect(after.open).not.toContain('restored');
    expect(useSettingsStore.getState().viewMode).toBe('Authentic_Only');
  });
  it('drops the older layout keys and versions and uses defaults', async () => {
    expect(MAC_LAYOUT_STORAGE_KEY).toBe('rvr.layout.v3');
    localStorage.setItem('rvr.layout', JSON.stringify({ video: { x: 5, y: 5, width: 300, height: 300 } }));
    localStorage.setItem('rvr.layout.v2', JSON.stringify({ version: 2, layout: {}, open: ['audio'] }));
    await useLayoutStore.persist.rehydrate();
    for (const k of LEGACY_LAYOUT_KEYS) expect(localStorage.getItem(k)).toBeNull();
    expect(useLayoutStore.getState().layout).toEqual(defaultMacLayout());
  });

  it('falls back to defaults for corrupt storage', async () => {
    localStorage.setItem(MAC_LAYOUT_STORAGE_KEY, '{nope');
    await useLayoutStore.persist.rehydrate();
    expect(useLayoutStore.getState().layout).toEqual(defaultMacLayout());
  });
});
describe('chrome rows and grow box (task 21.31)', () => {
  it('draws the grow box as a 15x15 sprite inside resizable windows', () => {
    render(<WindowHost />);
    const box = document.querySelector('.rvr-grow-box')!;
    expect(box.querySelector('svg')!.getAttribute('shape-rendering')).toBe('crispEdges');
    expect(box.querySelector('svg')!.getAttribute('width')).toBe('15');
  });
  it('gives the title bar 17 content rows plus the black line', () => {
    const css = readStyle('mac-chrome.css');
    expect(css).toMatch(/\.rvr-titlebar\s*\{[^}]*height:\s*18px[^}]*border-bottom:\s*1px solid var\(--rvr-outline\)/s);
  });
});
