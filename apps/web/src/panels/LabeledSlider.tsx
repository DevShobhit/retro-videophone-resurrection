import { useId, useLayoutEffect, useRef, type ReactElement } from 'react';
import { Label } from '../components/ui/label';
import { Slider } from '../components/ui/slider';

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

/**
 * shadcn Slider with a visible label and value. The shadcn wrapper renders the Radix thumb
 * (the focusable `role="slider"` element) without a name, so the name is applied to it here.
 */
export function LabeledSlider(props: LabeledSliderProps): ReactElement {
  const { label, value, min, max, step = 1, unit = '', disabled = false, onChange } = props;
  const id = useId();
  const root = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const thumb = root.current?.querySelector('[role="slider"]');
    thumb?.setAttribute('aria-label', label);
    thumb?.setAttribute('aria-valuetext', `${value}${unit ? ` ${unit}` : ''}`);
  }, [label, value, unit]);
  return (
    <div className="grid gap-1" ref={root}>
      <div className="flex justify-between text-sm">
        <Label id={id}>{label}</Label>
        <output aria-hidden="true">
          {value}
          {unit ? ` ${unit}` : ''}
        </output>
      </div>
      <Slider
        min={min}
        max={max}
        step={step}
        value={[value]}
        disabled={disabled}
        onValueChange={(v) => {
          const n = v[0];
          if (n !== undefined) onChange(n);
        }}
      />
    </div>
  );
}
