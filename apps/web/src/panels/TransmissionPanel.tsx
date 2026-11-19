import { bandwidthWarning, validateTransmission } from '@rvr/core/transmission';
import type { ColorMode, CompressionProfile } from '@rvr/core/types';
import { useState, type ReactElement } from 'react';
import { Label } from '../components/ui/label';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '../components/ui/select';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '../components/ui/tabs';
import { useSettingsStore } from '../stores/settingsStore';
import { LabeledSlider } from './LabeledSlider';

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

  const apply = (nextFps: number, nextKbps: number): void => {
    const r = validateTransmission(nextFps, nextKbps);
    if (r.ok) {
      setError(null);
      setTransmission(nextFps, nextKbps);
    } else {
      setError(r.error === 'FPS_RANGE' ? 'Frame rate must be 1 to 30' : 'Bitrate must be 16 to 2000 kbps');
    }
  };

  return (
    <div className="p-2">
      <Tabs defaultValue="rate">
        <TabsList aria-label="Transmission settings">
          <TabsTrigger value="rate">Rate</TabsTrigger>
          <TabsTrigger value="quality">Quality</TabsTrigger>
        </TabsList>
        <TabsContent value="rate" className="grid gap-3 pt-2">
          <LabeledSlider label="Frame rate" value={fps} min={1} max={30} unit="fps" onChange={(v) => apply(v, kbps)} />
          <LabeledSlider label="Bitrate" value={kbps} min={16} max={2000} step={8} unit="kbps" onChange={(v) => apply(fps, v)} />
          {error !== null && <p role="alert">{error}</p>}
          <p aria-label="Measured outgoing rate">
            {measured === null
              ? 'Measured: not sending'
              : `Measured: ${measured.fps.toFixed(1)} fps, ${Math.round(measured.kbps)} kbps`}
          </p>
          {availableKbps !== null && bandwidthWarning(availableKbps, kbps) && (
            <p role="alert">
              Bandwidth warning: about {Math.round(availableKbps)} kbps available, {kbps} kbps configured.
            </p>
          )}
        </TabsContent>
        <TabsContent value="quality" className="grid gap-3 pt-2">
          <div className="grid gap-1">
            <Label>Color mode</Label>
            <Select value={colorMode} onValueChange={(v) => setColorMode(v as ColorMode)}>
              <SelectTrigger aria-label="Color mode">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {COLOR_MODES.map(([v, l]) => (
                  <SelectItem key={v} value={v}>
                    {l}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div className="grid gap-1">
            <Label>Compression profile</Label>
            <Select value={profile} onValueChange={(v) => setProfile(v as CompressionProfile)}>
              <SelectTrigger aria-label="Compression profile">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {PROFILES.map(([v, l]) => (
                  <SelectItem key={v} value={v}>
                    {l}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        </TabsContent>
      </Tabs>
    </div>
  );
}
