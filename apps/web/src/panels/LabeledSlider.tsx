import { useId, useRef, type KeyboardEvent, type PointerEvent, type ReactElement } from 'react';
import './secondary-panels.css';

export interface LabeledSliderProps {
  label: string;
  value: number;
  min: number;
  max: number;
  step?: number;
  /** Text appended to the value in the visible readout, e.g. `fps`. */
  unit?: string;
  disabled?: boolean;
  onChange(value: number): void;
}

const THUMB_PX = 11;
const clamp = (n: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, n));

/**
 * Classic horizontal slider: a Geneva label and readout above a grooved track with a bevelled thumb.
 * The thumb is the focusable `role="slider"`. Arrow keys step, Page keys move by ten steps.
 */
export function LabeledSlider(props: LabeledSliderProps): ReactElement {
  const { label, value, min, max, step = 1, unit = '', disabled = false, onChange } = props;
  const id = useId();
  const track = useRef<HTMLDivElement>(null);
  const fraction = max > min ? (clamp(value, min, max) - min) / (max - min) : 0;
  const text = `${value}${unit ? ` ${unit}` : ''}`;

  const commit = (n: number): void => {
    const snapped = Math.round((n - min) / step) * step + min;
    const next = clamp(snapped, min, max);
    if (next !== value) onChange(next);
  };
  const fromPointer = (e: PointerEvent): void => {
    const rect = track.current?.getBoundingClientRect();
    if (disabled || !rect || rect.width <= THUMB_PX) return;
    const t = clamp((e.clientX - rect.left - THUMB_PX / 2) / (rect.width - THUMB_PX), 0, 1);
    commit(min + t * (max - min));
  };
  const onKey = (e: KeyboardEvent): void => {
    if (disabled) return;
    const delta =
      e.key === 'ArrowRight' || e.key === 'ArrowUp'
        ? step
        : e.key === 'ArrowLeft' || e.key === 'ArrowDown'
          ? -step
          : e.key === 'PageUp'
            ? step * 10
            : e.key === 'PageDown'
              ? -step * 10
              : 0;
    if (e.key === 'Home') commit(min);
    else if (e.key === 'End') commit(max);
    else if (delta === 0) return;
    else commit(value + delta);
    e.preventDefault();
  };

  return (
    <div className="rvr-field" data-disabled={disabled ? '' : undefined}>
      <div className="rvr-field-head">
        <span id={id}>{label}</span>
        <output aria-hidden="true">{text}</output>
      </div>
      <div
        ref={track}
        className="rvr-hslider"
        onPointerDown={(e) => {
          e.currentTarget.setPointerCapture?.(e.pointerId);
          fromPointer(e);
        }}
        onPointerMove={(e) => {
          if (e.buttons === 1) fromPointer(e);
        }}
      >
        <div
          role="slider"
          tabIndex={disabled ? -1 : 0}
          aria-labelledby={id}
          aria-valuemin={min}
          aria-valuemax={max}
          aria-valuenow={value}
          aria-valuetext={text}
          aria-disabled={disabled || undefined}
          data-disabled={disabled ? '' : undefined}
          className="rvr-hslider-thumb"
          style={{ left: `calc((100% - ${THUMB_PX}px) * ${fraction})` }}
          onKeyDown={onKey}
        />
      </div>
    </div>
  );
}
