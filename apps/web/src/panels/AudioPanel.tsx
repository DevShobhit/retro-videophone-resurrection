import type { ReactElement } from 'react';
import { Label } from '../components/ui/label';
import { Switch } from '../components/ui/switch';
import { useSettingsStore } from '../stores/settingsStore';
import { LabeledSlider } from './LabeledSlider';

export interface AudioPanelProps {
  /** Microphone level 0 to 1. The app refreshes it at least 10 times per second (Requirement 5.1). */
  inputLevel: number;
  /** Playback level 0 to 1. */
  outputLevel: number;
}

const clamp01 = (n: number): number => (Number.isFinite(n) ? Math.min(1, Math.max(0, n)) : 0);

function Meter({ label, level }: { label: string; level: number }): ReactElement {
  const pct = Math.round(clamp01(level) * 100);
  return (
    <div className="grid gap-1">
      <span className="text-sm">{label}</span>
      <div role="meter" aria-label={label} aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct} className="rvr-bevel-in h-3 w-full">
        <div className="h-full bg-primary" style={{ width: `${pct}%` }} />
      </div>
    </div>
  );
}

/** Level meters, mute switch and output volume (Requirement 5). */
export function AudioPanel({ inputLevel, outputLevel }: AudioPanelProps): ReactElement {
  const muted = useSettingsStore((s) => s.muted);
  const volume = useSettingsStore((s) => s.volume);
  const setMuted = useSettingsStore((s) => s.setMuted);
  const setVolume = useSettingsStore((s) => s.setVolume);
  return (
    <div className="grid gap-3 p-2" role="group" aria-label="Audio controls">
      <Meter label="Input level" level={muted ? 0 : inputLevel} />
      <Meter label="Output level" level={outputLevel} />
      <div className="flex items-center gap-2">
        <Switch id="rvr-mute" checked={muted} onCheckedChange={setMuted} aria-label="Mute microphone" />
        <Label htmlFor="rvr-mute">Mute microphone</Label>
      </div>
      <LabeledSlider label="Volume" value={Math.round(volume * 100)} min={0} max={100} unit="%" onChange={(v) => setVolume(v / 100)} />
    </div>
  );
}
