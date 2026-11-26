import type { ReactNode } from 'react';
import { PixelSprite } from './PixelSprite';
import { RING_CORNERS } from './sprites';
import '../styles/mac-controls.css';

/**
 * Ring around the default button of a dialog: a 1 px outline one pixel away from the button,
 * with 3 px corners drawn as pixel steps (sprites) instead of `border-radius`.
 */
export function DefaultButtonRing({ children }: { children: ReactNode }) {
  return (
    <span className="rvr-default-ring">
      <span className="rvr-ring-edge" data-edge="top" aria-hidden="true" />
      <span className="rvr-ring-edge" data-edge="bottom" aria-hidden="true" />
      <span className="rvr-ring-edge" data-edge="left" aria-hidden="true" />
      <span className="rvr-ring-edge" data-edge="right" aria-hidden="true" />
      <PixelSprite sprite={RING_CORNERS.topLeft} className="rvr-ring-corner" style={{ left: 1, top: 1 }} />
      <PixelSprite sprite={RING_CORNERS.topRight} className="rvr-ring-corner" style={{ right: 1, top: 1 }} />
      <PixelSprite sprite={RING_CORNERS.bottomLeft} className="rvr-ring-corner" style={{ left: 1, bottom: 1 }} />
      <PixelSprite sprite={RING_CORNERS.bottomRight} className="rvr-ring-corner" style={{ right: 1, bottom: 1 }} />
      {children}
    </span>
  );
}
