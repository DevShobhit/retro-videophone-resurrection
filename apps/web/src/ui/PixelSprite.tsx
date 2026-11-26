import type { CSSProperties } from 'react';
import { spriteRects, tokenVar, type Sprite } from './sprites';

export interface PixelSpriteProps {
  sprite: Sprite;
  className?: string;
  style?: CSSProperties;
}

/** Inline SVG of `<rect>` runs at 1 CSS pixel per sprite pixel. Decorative, so hidden from AT. */
export function PixelSprite({ sprite, className, style }: PixelSpriteProps) {
  return (
    <svg
      className={className}
      style={style}
      width={sprite.width}
      height={sprite.height}
      viewBox={`0 0 ${sprite.width} ${sprite.height}`}
      shapeRendering="crispEdges"
      aria-hidden="true"
      focusable="false"
    >
      {spriteRects(sprite).map((r) => (
        <rect
          key={`${r.x},${r.y}`}
          x={r.x}
          y={r.y}
          width={r.width}
          height={r.height}
          fill={tokenVar(r.token)}
        />
      ))}
    </svg>
  );
}
