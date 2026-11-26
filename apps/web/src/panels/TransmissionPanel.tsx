import { bandwidthWarning, validateTransmission } from '@rvr/core/transmission';
import type { ColorMode, CompressionProfile } from '@rvr/core/types';
import { useState, type ReactElement } from 'react';
import { useSettingsStore } from '../stores/settingsStore';
import { LabeledSlider } from './LabeledSlider';
import { MacSelect, MacTabs } from './MacFields';
import './secondary-panels.css';

export interface TransmissionPanelProps {
  /** Measured outgoing rate, refreshed by the app at least once per second (Requirement 9.4). */
  measured?: { fps: number; kbps: number } | null;
  /** Measured available bandwidth in kbps. Below the configured bitrate shows the warning (9.5). */
  availableKbps?: number | null;
}

const COLOR_MODES: ReadonlyArray<readonly [ColorMode, string]> = [
  ['Grayscale_4bit', 'Grayscale 4-bit'],
  ['Color_24bit', 'Color 24-bit'],
];
const PROFILES: ReadonlyArray<readonly [CompressionProfile, string]> = [
  ['Standard', 'Standard (160x120)'],
  ['High_Res', 'High resolution'],
];

/** Frame rate 1 to 30, bitrate 16 to 2000 kbps, color mode and compression profile. */
export function TransmissionPanel({ measured = null, availableKbps = null }: TransmissionPanelProps): ReactElement {
  const fps = useSettingsStore((s) => s.fps);
  const kbps = useSettingsStore((s) => s.kbps);
  const colorMode = useSettingsStore((s) => s.colorMode);
  const profile = useSettingsStore((s) => s.compressionProfile);
  const setTransmission = useSettingsStore((s) => s.setTransmission);
  const setColorMode = useSettingsStore((s) => s.setColorMode);
  const setProfile = useSettingsStore((s) => s.setCompressionProfile);
  const [error, setError] = useState<string | null>(null);
  const [tab, setTab] = useState('rate');

  const apply = (nextFps: number, nextKbps: number): void => {
    const r = validateTransmission(nextFps, nextKbps);
    if (r.ok) {
      setError(null);
      setTransmission(nextFps, nextKbps);
    } else {
      setError(r.error === 'FPS_RANGE' ? 'Frame rate must be 1 to 30' : 'Bitrate must be 16 to 2000 kbps');
    }
  };

  const rate = (
    <>
      <LabeledSlider label="Frame rate" value={fps} min={1} max={30} unit="fps" onChange={(v) => apply(v, kbps)} />
      <LabeledSlider label="Bitrate" value={kbps} min={16} max={2000} step={8} unit="kbps" onChange={(v) => apply(fps, v)} />
      {error !== null && (
        <p role="alert" className="rvr-panel-alert">
          {error}
        </p>
      )}
      <p aria-label="Measured outgoing rate">
        {measured === null
          ? 'Measured: not sending'
          : `Measured: ${measured.fps.toFixed(1)} fps, ${Math.round(measured.kbps)} kbps`}
      </p>
      {availableKbps !== null && bandwidthWarning(availableKbps, kbps) && (
        <p role="alert" className="rvr-panel-alert">
          Bandwidth warning: about {Math.round(availableKbps)} kbps available, {kbps} kbps configured.
        </p>
      )}
    </>
  );
  const quality = (
    <>
      <MacSelect label="Color mode" value={colorMode} options={COLOR_MODES} onChange={setColorMode} />
      <MacSelect label="Compression profile" value={profile} options={PROFILES} onChange={setProfile} />
    </>
  );
  return (
    <div className="rvr-panel">
      <MacTabs
        label="Transmission settings"
        active={tab}
        onChange={setTab}
        tabs={[
          { id: 'rate', label: 'Rate', content: rate },
          { id: 'quality', label: 'Quality', content: quality },
        ]}
      />
    </div>
  );
}
