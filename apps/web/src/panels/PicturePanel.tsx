import { isSaturationEnabled, type PictureSettings } from '@rvr/core/picture';
import type { ReactElement } from 'react';
import { useSettingsStore } from '../stores/settingsStore';
import { LabeledSlider } from './LabeledSlider';
import './secondary-panels.css';

const FIELDS: ReadonlyArray<readonly [keyof PictureSettings, string]> = [
  ['brightness', 'Brightness'],
  ['contrast', 'Contrast'],
  ['saturation', 'Color saturation'],
];

/** Brightness, contrast and saturation, 0 to 100 (Requirement 8). Saturation is off in Grayscale_4bit. */
export function PicturePanel(): ReactElement {
  const picture = useSettingsStore((s) => s.picture);
  const colorMode = useSettingsStore((s) => s.colorMode);
  const setField = useSettingsStore((s) => s.setPictureField);
  const reset = useSettingsStore((s) => s.resetPicture);
  return (
    <div className="rvr-panel" role="group" aria-label="Picture adjustment">
      {FIELDS.map(([field, label]) => (
        <LabeledSlider
          key={field}
          label={label}
          value={picture[field]}
          min={0}
          max={100}
          disabled={field === 'saturation' && !isSaturationEnabled(colorMode)}
          onChange={(v) => setField(field, v)}
        />
      ))}
      {!isSaturationEnabled(colorMode) && (
        <p className="rvr-panel-note">Color saturation needs 24-bit color mode.</p>
      )}
      <div className="rvr-panel-actions">
        <button type="button" className="rvr-button" onClick={reset} style={{ paddingInline: '8px' }}>
          <span className="rvr-button-label">Reset picture</span>
        </button>
      </div>
    </div>
  );
}
