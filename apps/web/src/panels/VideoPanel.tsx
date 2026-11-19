import { DELAYED_LABEL, FALLBACK_LABEL, formatLag } from '@rvr/core/presenter';
import type { ViewMode } from '@rvr/core/types';
import { allowedViewModes, type PaneSpec } from '@rvr/core/view';
import { useEffect, useRef, type ReactElement } from 'react';
import { Label } from '../components/ui/label';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '../components/ui/select';
import { Switch } from '../components/ui/switch';
import { useSettingsStore } from '../stores/settingsStore';

export interface VideoPanelProps {
  /** Panes from `compose(...)`, rebuilt by the app on every frame and view-mode change. */
  panes: readonly PaneSpec[];
  /** The restored pane currently shows the authentic signal (Requirement 17.4). */
  fallback?: boolean;
  /** Restoration requests are being rate limited. */
  rateLimited?: boolean;
  /** Restoration is unavailable. */
  restorationUnavailable?: boolean;
  /** No frame for 3 s. */
  noSignal?: boolean;
}

export const VIEW_MODE_LABELS: Record<ViewMode, string> = {
  Authentic_Only: 'Authentic only',
  Restored_Only: 'Restored only',
  Side_By_Side: 'Side by side',
};

function PaneCanvas({ pane }: { pane: PaneSpec }): ReactElement {
  const ref = useRef<HTMLCanvasElement>(null);
  const { frame } = pane;
  useEffect(() => {
    const ctx = ref.current?.getContext('2d');
    if (!ctx || typeof ImageData === 'undefined') return; // no canvas in jsdom
    ctx.putImageData(new ImageData(new Uint8ClampedArray(frame.pixels), frame.width, frame.height), 0, 0);
  }, [frame]);
  return (
    <canvas
      ref={ref}
      width={frame.width}
      height={frame.height}
      role="img"
      aria-label={`${pane.label} video`}
      className="w-full"
    />
  );
}

/** Video window: composed panes with labels, lag and indicators, plus the view-mode select (Requirements 17, 18). */
export function VideoPanel({
  panes,
  fallback = false,
  rateLimited = false,
  restorationUnavailable = false,
  noSignal = false,
}: VideoPanelProps): ReactElement {
  const viewMode = useSettingsStore((s) => s.viewMode);
  const restorationEnabled = useSettingsStore((s) => s.restorationEnabled);
  const matchedFrame = useSettingsStore((s) => s.matchedFrame);
  const setViewMode = useSettingsStore((s) => s.setViewMode);
  const setMatchedFrame = useSettingsStore((s) => s.setMatchedFrame);
  const modes = allowedViewModes(restorationEnabled);
  return (
    <div className="grid gap-2 p-2">
      <div className="flex items-center gap-2">
        <Label>View mode</Label>
        <Select value={viewMode} onValueChange={(v) => setViewMode(v as ViewMode)}>
          <SelectTrigger aria-label="View mode">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {modes.map((m) => (
              <SelectItem key={m} value={m}>
                {VIEW_MODE_LABELS[m]}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>
      {viewMode === 'Side_By_Side' && (
        <div className="flex items-center gap-2">
          <Switch id="rvr-matched" checked={matchedFrame} onCheckedChange={setMatchedFrame} aria-label="Matched frame" />
          <Label htmlFor="rvr-matched">Matched frame</Label>
        </div>
      )}
      <div className="flex gap-2">
        {panes.map((pane) => (
          <figure key={pane.label} className="m-0 flex-1" aria-label={pane.label}>
            <PaneCanvas pane={pane} />
            <figcaption className="text-sm">
              {pane.label}
              {pane.lagSec !== undefined && (
                <>
                  {' '}
                  <span>{fallback ? FALLBACK_LABEL : DELAYED_LABEL}</span>
                  {' '}
                  <span aria-label="Restoration lag">Lag {formatLag(fallback ? 0 : pane.lagSec)}</span>
                </>
              )}
            </figcaption>
          </figure>
        ))}
        {panes.length === 0 && <p role="status">Waiting for video</p>}
      </div>
      <div role="status" aria-label="Video status" className="text-sm">
        {noSignal && <p>No signal</p>}
        {restorationUnavailable && <p>Restoration unavailable. Showing the live signal.</p>}
        {rateLimited && <p>Restoration rate limited. Showing the live signal.</p>}
      </div>
    </div>
  );
}
