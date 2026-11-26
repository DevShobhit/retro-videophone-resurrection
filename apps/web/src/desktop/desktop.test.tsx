import { desktopArea } from '@rvr/core/desktop';
import { act, cleanup, render, screen } from '@testing-library/react';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { Desktop } from './Desktop';
import { useDesktopStore } from './desktopStore';

function setViewport(w: number, h: number): void {
  Object.defineProperty(window, 'innerWidth', { configurable: true, value: w });
  Object.defineProperty(window, 'innerHeight', { configurable: true, value: h });
  window.dispatchEvent(new Event('resize'));
}

afterEach(() => {
  cleanup();
  setViewport(1024, 768);
});

describe('Desktop', () => {
  it('fills the viewport with no transform or scale and holds the menu bar and area', () => {
    render(
      <Desktop menuBar={<span>bar</span>}>
        <span>win</span>
      </Desktop>,
    );
    const desk = screen.getByTestId('desktop');
    expect(desk.style.transform).toBe('');
    expect(desk.dataset.scale).toBeUndefined();
    expect(screen.getByTestId('desktop-area').textContent).toBe('win');
    expect(screen.getByText('bar')).toBeTruthy();
  });

  it('publishes the Desktop_Area below the 20 px bar and follows window resizes', () => {
    setViewport(1280, 720);
    render(<Desktop />);
    expect(useDesktopStore.getState().area).toEqual(desktopArea({ width: 1280, height: 720 }));
    act(() => setViewport(500, 400));
    expect(useDesktopStore.getState().area).toEqual({ x: 0, y: 20, width: 500, height: 380 });
  });

  it('raises a small viewport to the minimum size', () => {
    act(() => useDesktopStore.getState().setViewport({ width: 100, height: 100 }));
    expect(useDesktopStore.getState().area).toEqual({ x: 0, y: 20, width: 320, height: 220 });
  });

  it('draws the checkerboard in the stylesheet at 1 px with pixelated rendering', () => {
    const css = readFileSync(resolve(process.cwd(), 'src/desktop/desktop.css'), 'utf8');
    expect(css).toMatch(/background-size:\s*2px 2px/);
    expect(css).toMatch(/image-rendering:\s*pixelated/);
    expect(css).not.toMatch(/transform/);
    expect(css).toMatch(/\.rvr-desktop-area[^}]*top:\s*20px/);
  });
});
