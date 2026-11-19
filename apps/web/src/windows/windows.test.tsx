import { DEFAULT_LAYOUT, LAYOUT_STORAGE_KEY, loadLayout, saveLayout } from '@rvr/core/theme';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import fc from 'fast-check';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { KEY_STEP, MIN_WINDOW_SIZE, applyArrowKey, useLayoutStore } from './layoutStore';
import { WindowHost } from './WindowHost';

beforeEach(() => {
  localStorage.clear();
  useLayoutStore.getState().reset();
});
afterEach(cleanup);

const titlebar = (name: RegExp) => screen.getByRole('group', { name });

describe('applyArrowKey', () => {
  it('moves by 8 px and resizes with shift', () => {
    const r = { x: 100, y: 100, width: 200, height: 200 };
    expect(applyArrowKey(r, 'ArrowRight', false)).toEqual({ ...r, x: 100 + KEY_STEP });
    expect(applyArrowKey(r, 'ArrowUp', false)).toEqual({ ...r, y: 100 - KEY_STEP });
    expect(applyArrowKey(r, 'ArrowDown', true)).toEqual({ ...r, height: 200 + KEY_STEP });
    expect(applyArrowKey(r, 'a', false)).toBeNull();
  });

  it('keeps position non-negative and size at or above the minimum', () => {
    fc.assert(
      fc.property(
        fc.record({
          x: fc.integer({ min: 0, max: 500 }),
          y: fc.integer({ min: 0, max: 500 }),
          width: fc.integer({ min: 120, max: 600 }),
          height: fc.integer({ min: 80, max: 600 }),
        }),
        fc.constantFrom('ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'),
        fc.boolean(),
        (r, key, shift) => {
          const n = applyArrowKey(r, key, shift)!;
          return (
            n.x >= 0 &&
            n.y >= 0 &&
            n.width >= MIN_WINDOW_SIZE.width &&
            n.height >= MIN_WINDOW_SIZE.height
          );
        },
      ),
    );
  });
});

describe('WindowHost', () => {
  it('renders eight windows with focusable title bars', () => {
    render(<WindowHost />);
    const bars = screen.getAllByRole('group');
    expect(bars).toHaveLength(8);
    for (const b of bars) expect(b.tabIndex).toBe(0);
  });

  it('moves the window with arrow keys and resizes with shift', () => {
    render(<WindowHost />);
    const bar = titlebar(/^Talk window/);
    fireEvent.keyDown(bar, { key: 'ArrowRight' });
    fireEvent.keyDown(bar, { key: 'ArrowDown' });
    fireEvent.keyDown(bar, { key: 'ArrowRight', shiftKey: true });
    const { x, y, width, height } = DEFAULT_LAYOUT.talk;
    expect(useLayoutStore.getState().layout.talk).toEqual({
      x: x + 8,
      y: y + 8,
      width: width + 8,
      height,
    });
  });

  it('raises a window on focus and marks it active', () => {
    render(<WindowHost />);
    fireEvent.focus(titlebar(/^Audio window/));
    const order = useLayoutStore.getState().order;
    expect(order[order.length - 1]).toBe('audio');
    expect(screen.getByTestId('window-audio').getAttribute('data-active')).toBe('true');
    expect(screen.getByTestId('window-video').getAttribute('data-active')).toBe('false');
  });
});

describe('layout persistence', () => {
  it('writes saveLayout JSON under rvr.layout', () => {
    useLayoutStore.getState().setRect('video', { x: 40, y: 50 });
    const raw = localStorage.getItem(LAYOUT_STORAGE_KEY);
    expect(raw).not.toBeNull();
    expect(raw).toBe(saveLayout(useLayoutStore.getState().layout));
    expect(loadLayout(raw).video).toMatchObject({ x: 40, y: 50 });
  });

  it('restores a saved layout on rehydrate', async () => {
    const saved = loadLayout(null);
    saved.local = { x: 5, y: 6, width: 210, height: 190 };
    localStorage.setItem(LAYOUT_STORAGE_KEY, saveLayout(saved));
    await useLayoutStore.persist.rehydrate();
    expect(useLayoutStore.getState().layout.local).toEqual(saved.local);
  });

  it('falls back to defaults for corrupt storage', async () => {
    localStorage.setItem(LAYOUT_STORAGE_KEY, '{nope');
    await useLayoutStore.persist.rehydrate();
    expect(useLayoutStore.getState().layout).toEqual(DEFAULT_LAYOUT);
  });
});
