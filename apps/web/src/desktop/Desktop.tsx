import { useEffect, useRef, type ReactNode } from 'react';
import './desktop.css';
import { useDesktopStore } from './desktopStore';

export interface DesktopProps {
  /** Rendered in the top 20 px (the menu bar). */
  menuBar?: ReactNode;
  /** Rendered inside the Desktop_Area, the `bounds="parent"` of every window. */
  children?: ReactNode;
}

/**
 * Full-viewport desktop: a 1 px checkerboard in normal CSS pixels with its origin at the viewport
 * top left. No transform, no zoom and no integer scaling. Below the minimum viewport the page scrolls.
 */
export function Desktop({ menuBar, children }: DesktopProps) {
  const fill = useRef<HTMLDivElement>(null);
  const setViewport = useDesktopStore((s) => s.setViewport);
  useEffect(() => {
    const el = fill.current;
    const update = (): void => {
      const w = el?.clientWidth || window.innerWidth;
      const h = el?.clientHeight || window.innerHeight;
      setViewport({ width: w, height: h });
    };
    update();
    window.addEventListener('resize', update);
    let ro: ResizeObserver | undefined;
    if (el && typeof ResizeObserver !== 'undefined') {
      ro = new ResizeObserver(update);
      ro.observe(el);
    }
    return () => {
      window.removeEventListener('resize', update);
      ro?.disconnect();
    };
  }, [setViewport]);
  return (
    <div className="rvr-viewport" data-testid="desktop-viewport">
      <div className="rvr-desktop" data-testid="desktop" ref={fill}>
        <div className="rvr-menubar-slot">{menuBar}</div>
        <div className="rvr-desktop-area" data-testid="desktop-area">
          {children}
        </div>
      </div>
    </div>
  );
}
