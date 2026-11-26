import { DESKTOP, chooseScale, toClient } from '@rvr/core/desktop';
import { act, cleanup, render, renderHook, screen } from '@testing-library/react';
import fc from 'fast-check';
import { afterEach, describe, expect, it } from 'vitest';
import { VirtualDesktop } from './VirtualDesktop';
import { useDesktopScale } from './scale';

function setViewport(w: number, h: number): void {
  Object.defineProperty(window, 'innerWidth', { configurable: true, value: w });
  Object.defineProperty(window, 'innerHeight', { configurable: true, value: h });
  window.dispatchEvent(new Event('resize'));
}

afterEach(() => {
  cleanup();
  setViewport(1024, 768);
});

function Probe() {
  const { scale, origin } = useDesktopScale();
  return <span data-testid="probe">{`${scale}:${origin.x}:${origin.y}`}</span>;
}

describe('VirtualDesktop', () => {
  it.each([
    [640, 480, 1],
    [1279, 959, 1],
    [1280, 960, 2],
    [1920, 1080, 2],
    [1920, 1440, 3],
    [300, 200, 1],
  ])('viewport %ix%i gives integer scale %i', (w, h, expected) => {
    setViewport(w, h);
    render(
      <VirtualDesktop>
        <Probe />
      </VirtualDesktop>,
    );
    const desk = screen.getByTestId('virtual-desktop');
    expect(desk.style.transform).toBe(`scale(${expected})`);
    expect(desk.dataset.scale).toBe(String(expected));
    const origin = {
      x: Math.floor((w - DESKTOP.width * expected) / 2),
      y: Math.floor((h - DESKTOP.height * expected) / 2),
    };
    expect(screen.getByTestId('probe').textContent).toBe(`${expected}:${origin.x}:${origin.y}`);
    expect(desk.style.left).toBe(`${origin.x}px`);
    expect(desk.style.width).toBe('640px');
  });

  it('recomputes the scale when the window resizes', () => {
    setViewport(640, 480);
    render(<VirtualDesktop />);
    expect(screen.getByTestId('virtual-desktop').dataset.scale).toBe('1');
    act(() => setViewport(1920, 1440));
    expect(screen.getByTestId('virtual-desktop').dataset.scale).toBe('3');
  });

  it('defaults to scale 1 outside a desktop', () => {
    const { result } = renderHook(() => useDesktopScale());
    expect(result.current.scale).toBe(1);
    expect(result.current.toDesktop(10, 20)).toEqual({ x: 10, y: 20 });
  });

  it('maps pointer positions back through toDesktop (round trip)', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 320, max: 4000 }),
        fc.integer({ min: 240, max: 3000 }),
        fc.integer({ min: 0, max: DESKTOP.width }),
        fc.integer({ min: 0, max: DESKTOP.height }),
        (w, h, dx, dy) => {
          act(() => setViewport(w, h));
          const { result } = renderHook(() => useDesktopScale(), {
            wrapper: ({ children }) => <VirtualDesktop>{children}</VirtualDesktop>,
          });
          const { scale, origin, toDesktop } = result.current;
          expect(scale).toBe(chooseScale(w, h));
          const c = toClient(dx, dy, origin, scale);
          const p = toDesktop(c.x, c.y);
          expect(p.x).toBeCloseTo(dx, 9);
          expect(p.y).toBeCloseTo(dy, 9);
          cleanup();
        },
      ),
      { numRuns: 100 },
    );
  });
});
