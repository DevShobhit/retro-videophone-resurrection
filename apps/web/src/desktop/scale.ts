import {
  chooseScale,
  desktopOrigin,
  toDesktop as mapToDesktop,
  type Point,
} from '@rvr/core/desktop';
import { createContext, useContext, useEffect, useState } from 'react';

export interface DesktopScale {
  /** Whole-number scale, at least 1. */
  scale: number;
  /** Client position of the desktop's top-left corner. */
  origin: Point;
  /** Maps a client (pointer) position back to 640x480 desktop pixels. */
  toDesktop(clientX: number, clientY: number): Point;
}

export function makeDesktopScale(viewportW: number, viewportH: number): DesktopScale {
  const scale = chooseScale(viewportW, viewportH);
  const origin = desktopOrigin(viewportW, viewportH, scale);
  return {
    scale,
    origin,
    toDesktop: (clientX, clientY) => mapToDesktop(clientX, clientY, origin, scale),
  };
}

const IDENTITY: DesktopScale = makeDesktopScale(640, 480);

export const DesktopScaleContext = createContext<DesktopScale>(IDENTITY);

/** Current desktop scale, origin and pointer mapping. Outside a VirtualDesktop: scale 1 at (0,0). */
export function useDesktopScale(): DesktopScale {
  return useContext(DesktopScaleContext);
}

function readViewport(): [number, number] {
  return [window.innerWidth, window.innerHeight];
}

/**
 * Tracks the browser viewport (window resize plus a ResizeObserver on the root element,
 * which also fires on browser zoom) and recomputes the scale with `chooseScale`.
 */
export function useViewportDesktopScale(): DesktopScale {
  const [size, setSize] = useState<[number, number]>(readViewport);
  useEffect(() => {
    const update = (): void => {
      const [w, h] = readViewport();
      setSize((prev) => (prev[0] === w && prev[1] === h ? prev : [w, h]));
    };
    update();
    window.addEventListener('resize', update);
    let ro: ResizeObserver | undefined;
    if (typeof ResizeObserver !== 'undefined') {
      ro = new ResizeObserver(update);
      ro.observe(document.documentElement);
    }
    return () => {
      window.removeEventListener('resize', update);
      ro?.disconnect();
    };
  }, []);
  const [w, h] = size;
  const [value, setValue] = useState(() => makeDesktopScale(w, h));
  useEffect(() => {
    setValue((prev) => {
      const next = makeDesktopScale(w, h);
      return prev.scale === next.scale && prev.origin.x === next.origin.x && prev.origin.y === next.origin.y
        ? prev
        : next;
    });
  }, [w, h]);
  return value;
}
