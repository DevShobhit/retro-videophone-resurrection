import { MAX_DB, MIN_DB, clampDb } from '@rvr/core/desktop';
import { useRef, type KeyboardEvent, type PointerEvent, type ReactElement } from 'react';

/** Tick values of the gain scale, top to bottom. */
export const DB_TICKS = [10, 0, -10, -20, -30] as const;
/** Track height in CSS pixels: 2 px per dB over the +10 to -30 range. */
export const DB_TRACK_PX = 80;
const THUMB_PX = 7;

export interface DbSliderProps {
  label: string;
  /** Gain in dB, +10 to -30. */
  value: number;
  onChange(db: number): void;
}

const dbToY = (db: number): number =>
  Math.round(((MAX_DB - clampDb(db)) / (MAX_DB - MIN_DB)) * (DB_TRACK_PX - THUMB_PX));

/** Vertical gain slider with a dB scale. Arrow keys step 1 dB, Page keys 10 dB. */
export function DbSlider({ label, value, onChange }: DbSliderProps): ReactElement {
  const track = useRef<HTMLDivElement>(null);
  const db = Math.round(clampDb(value));
  const fromPointer = (e: PointerEvent): void => {
    const rect = track.current?.getBoundingClientRect();
    if (!rect || rect.height <= THUMB_PX) return;
    const t = (e.clientY - rect.top - THUMB_PX / 2) / (rect.height - THUMB_PX);
    onChange(Math.round(MAX_DB - Math.min(1, Math.max(0, t)) * (MAX_DB - MIN_DB)));
  };
  const onKey = (e: KeyboardEvent): void => {
    const step =
      e.key === 'ArrowUp' || e.key === 'ArrowRight'
        ? 1
        : e.key === 'ArrowDown' || e.key === 'ArrowLeft'
          ? -1
          : e.key === 'PageUp'
            ? 10
            : e.key === 'PageDown'
              ? -10
              : 0;
    if (e.key === 'Home') onChange(MAX_DB);
    else if (e.key === 'End') onChange(MIN_DB);
    else if (step === 0) return;
    else onChange(clampDb(db + step));
    e.preventDefault();
  };
  return (
    <div className="rvr-db-slider">
      <div className="rvr-db-scale" aria-hidden="true">
        {DB_TICKS.map((t) => (
          <span key={t} className="rvr-db-tick" style={{ top: `${dbToY(t) + 1}px` }}>
            {t > 0 ? `+${t}` : t}
          </span>
        ))}
      </div>
      <div
        ref={track}
        className="rvr-db-track"
        onPointerDown={(e) => {
          e.currentTarget.setPointerCapture?.(e.pointerId);
          fromPointer(e);
        }}
        onPointerMove={(e) => {
          if (e.buttons === 1) fromPointer(e);
        }}
      >
        {DB_TICKS.map((t) => (
          <span key={t} className="rvr-db-mark" style={{ top: `${dbToY(t) + 3}px` }} aria-hidden="true" />
        ))}
        <div
          role="slider"
          tabIndex={0}
          aria-label={label}
          aria-orientation="vertical"
          aria-valuemin={MIN_DB}
          aria-valuemax={MAX_DB}
          aria-valuenow={db}
          aria-valuetext={`${db > 0 ? '+' : ''}${db} dB`}
          className="rvr-db-thumb"
          style={{ top: `${dbToY(db)}px` }}
          onKeyDown={onKey}
        />
      </div>
    </div>
  );
}
