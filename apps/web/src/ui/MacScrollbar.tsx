import { useId, useState, type KeyboardEvent } from 'react';
import { PixelSprite } from './PixelSprite';
import { ARROW_SPRITES, type ArrowDir } from './sprites';
import '../styles/mac-controls.css';

export interface MacScrollbarProps {
  orientation: 'vertical' | 'horizontal';
  /** Inactive windows show an empty track: no arrows, dots or thumb. */
  active: boolean;
  /** Track length in px, between the two 15 px arrow buttons. Integer. */
  trackLength: number;
  /** Thumb length in px, at least 15 and at most `trackLength`. */
  thumbLength: number;
  /** Thumb offset in px from the start of the track. */
  thumbOffset: number;
  label: string;
  /** Arrow button or arrow key: one step toward the start (-1) or end (1). */
  onStep?: (dir: -1 | 1) => void;
  /** Click on the track outside the thumb, or Page keys. */
  onPage?: (dir: -1 | 1) => void;
}

const MIN_THUMB = 15;

/**
 * System 7 scrollbar: 15 px wide (or high), light track with a dark dot every 4 px, 1 px black
 * borders, white thumb with a black border, and 15x15 arrow buttons drawn as pixel sprites.
 */
export function MacScrollbar({
  orientation,
  active,
  trackLength,
  thumbLength,
  thumbOffset,
  label,
  onStep,
  onPage,
}: MacScrollbarProps) {
  const patternId = useId();
  const [pressed, setPressed] = useState<ArrowDir | null>(null);
  const vertical = orientation === 'vertical';
  const [startDir, endDir]: [ArrowDir, ArrowDir] = vertical ? ['up', 'down'] : ['left', 'right'];
  const length = Math.round(trackLength);
  const thumb = Math.min(length, Math.max(MIN_THUMB, Math.round(thumbLength)));
  const offset = Math.min(length - thumb, Math.max(0, Math.round(thumbOffset)));
  const range = length - thumb;

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const back = vertical ? 'ArrowUp' : 'ArrowLeft';
    const fwd = vertical ? 'ArrowDown' : 'ArrowRight';
    if (e.key === back || e.key === fwd) onStep?.(e.key === back ? -1 : 1);
    else if (e.key === 'PageUp' || e.key === 'PageDown') onPage?.(e.key === 'PageUp' ? -1 : 1);
    else return;
    e.preventDefault();
  };

  const arrow = (dir: ArrowDir, step: -1 | 1) => (
    <button
      type="button"
      tabIndex={-1}
      className="rvr-scroll-arrow"
      data-dir={dir}
      aria-label={`${label}: scroll ${dir}`}
      onPointerDown={() => setPressed(dir)}
      onPointerUp={() => setPressed(null)}
      onPointerLeave={() => setPressed(null)}
      onClick={() => onStep?.(step)}
    >
      <PixelSprite
        sprite={ARROW_SPRITES[dir][pressed === dir ? 'pressed' : 'normal']}
      />
    </button>
  );

  const trackStyle = vertical ? { height: length } : { width: length };
  const thumbStyle = vertical
    ? { top: offset, height: thumb }
    : { left: offset, width: thumb };

  return (
    <div
      className="rvr-scrollbar"
      data-orientation={orientation}
      data-active={active}
      role="scrollbar"
      aria-orientation={orientation}
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={range}
      aria-valuenow={offset}
      aria-disabled={!active}
      tabIndex={active ? 0 : -1}
      onKeyDown={active ? onKeyDown : undefined}
    >
      {active && arrow(startDir, -1)}
      <div
        className="rvr-scroll-track"
        style={trackStyle}
        onClick={(e) => {
          if (!active || e.target !== e.currentTarget) return;
          const r = e.currentTarget.getBoundingClientRect();
          const pos = vertical ? e.clientY - r.top : e.clientX - r.left;
          onPage?.(pos < offset ? -1 : 1);
        }}
      >
        {active && (
          <svg
            className="rvr-scroll-dots"
            width="100%"
            height="100%"
            shapeRendering="crispEdges"
            aria-hidden="true"
            focusable="false"
          >
            <defs>
              <pattern id={patternId} width="4" height="4" patternUnits="userSpaceOnUse">
                <rect width="1" height="1" fill="var(--rvr-bevel-dark)" />
              </pattern>
            </defs>
            <rect width="100%" height="100%" fill={`url(#${patternId})`} />
          </svg>
        )}
        {active && <div className="rvr-scroll-thumb" style={thumbStyle} />}
      </div>
      {active && arrow(endDir, 1)}
    </div>
  );
}
