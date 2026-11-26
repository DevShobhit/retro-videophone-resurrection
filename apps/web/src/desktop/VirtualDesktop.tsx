import { DESKTOP } from '@rvr/core/desktop';
import type { CSSProperties, ReactNode } from 'react';
import './desktop.css';
import { DesktopScaleContext, useViewportDesktopScale } from './scale';

/**
 * Fixed 640x480 desktop drawn at 1x and scaled by a whole number with nearest-neighbour
 * scaling. The checkerboard also fills the viewport around it, aligned to desktop (0,0).
 */
export function VirtualDesktop({ children }: { children?: ReactNode }) {
  const value = useViewportDesktopScale();
  const { scale, origin } = value;
  const rootStyle: CSSProperties = {
    backgroundPosition: `${origin.x}px ${origin.y}px`,
  };
  const deskStyle: CSSProperties = {
    left: origin.x,
    top: origin.y,
    width: DESKTOP.width,
    height: DESKTOP.height,
    transform: `scale(${scale})`,
  };
  return (
    <DesktopScaleContext.Provider value={value}>
      <div className="rvr-viewport" data-testid="desktop-viewport" style={rootStyle}>
        <div
          className="rvr-desktop"
          data-testid="virtual-desktop"
          data-scale={scale}
          style={deskStyle}
        >
          {children}
        </div>
      </div>
    </DesktopScaleContext.Provider>
  );
}
