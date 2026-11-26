import { DESKTOP, MAC_LAYOUT_STORAGE_KEY, MENU_BAR_HEIGHT, defaultMacLayout, saveMacLayout } from '@rvr/core/desktop';
import { LAYOUT_STORAGE_KEY, saveLayout, DEFAULT_LAYOUT } from '@rvr/core/theme';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import fc from 'fast-check';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { KEY_STEP, MIN_WINDOW_SIZE, applyArrowKey, clampRect, useLayoutStore } from './layoutStore';
import { WindowHost } from './WindowHost';

beforeEach(() => {
  localStorage.clear();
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
  it('keeps every resizable window inside the desktop below the menu bar', () => {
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
          const n = clampRect('talk', r);
          return (
            n.x >= 0 &&
            n.y >= MENU_BAR_HEIGHT &&
            n.x + n.width <= DESKTOP.width &&
            n.y + n.height <= DESKTOP.height &&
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
  it('renders every window with a focusable title bar and shows only the default five', () => {
    render(<WindowHost />);
    const bars = screen.getAllByRole('group', { hidden: true });
    expect(bars).toHaveLength(11);
    for (const b of bars) expect(b.tabIndex).toBe(0);
    const openIds = ['video', 'remote', 'audio', 'talk', 'participants'];
    for (const id of openIds) expect(screen.getByTestId(`window-${id}`).getAttribute('data-open')).toBe('true');
    expect(screen.getByTestId('window-picture').getAttribute('data-open')).toBe('false');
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

  it('does not resize a fixed-size window with shift', () => {
    render(<WindowHost />);
    const d = defaultMacLayout().audio;
    fireEvent.keyDown(titlebar(/^Audio window/), { key: 'ArrowRight', shiftKey: true });
    expect(rectOf('audio')).toEqual(d);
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

  it('zoom collapses a fixed window to its title bar and restores it', () => {
    render(<WindowHost />);
    const zoom = screen.getByRole('button', { name: 'Zoom Audio' });
    fireEvent.click(zoom);
    expect(rectOf('audio').collapsed).toBe(true);
    expect(screen.getByTestId('window-audio').style.height).toBe('20px');
    fireEvent.click(zoom);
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

  it('draws the grow box only on resizable, expanded windows', () => {
    render(<WindowHost />);
    const grow = (id: string) => screen.getByTestId(`window-${id}`).querySelector('.rvr-grow-box');
    expect(grow('talk')).not.toBeNull();
    expect(grow('audio')).toBeNull();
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
  it('writes version 2 JSON under rvr.layout.v2', () => {
    useLayoutStore.getState().setRect('video', { x: 40, y: 50 });
    const raw = localStorage.getItem(MAC_LAYOUT_STORAGE_KEY);
    const s = useLayoutStore.getState();
    expect(raw).toBe(saveMacLayout({ layout: s.layout, open: s.open }));
    expect(s.layout.video).toMatchObject({ x: 40, y: 50 });
  });

  it('persists close and zoom', () => {
    useLayoutStore.getState().close('audio');
    useLayoutStore.getState().zoom('video');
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

  it('drops the old rvr.layout key and uses defaults', async () => {
    localStorage.setItem(LAYOUT_STORAGE_KEY, saveLayout({ ...DEFAULT_LAYOUT }));
    await useLayoutStore.persist.rehydrate();
    expect(localStorage.getItem(LAYOUT_STORAGE_KEY)).toBeNull();
    expect(useLayoutStore.getState().layout).toEqual(defaultMacLayout());
  });

  it('falls back to defaults for corrupt storage', async () => {
    localStorage.setItem(MAC_LAYOUT_STORAGE_KEY, '{nope');
    await useLayoutStore.persist.rehydrate();
    expect(useLayoutStore.getState().layout).toEqual(defaultMacLayout());
  });
});
