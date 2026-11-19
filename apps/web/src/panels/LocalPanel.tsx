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

export interface CameraOption {
  deviceId: string;
  label: string;
}

export interface LocalPanelProps {
  /** Local capture stream, or null. Shown while the camera is on (Requirement 7.1). */
  stream: MediaStream | null;
  cameraOn: boolean;
  /** Toggling off stops capture and transmission (7.2). Handled by the app. */
  onCameraOnChange(on: boolean): void;
  cameras: readonly CameraOption[];
  selectedCameraId: string | null;
  /** Switches capture source without ending the Session (7.3). */
  onSelectCamera(deviceId: string): void;
  /** Camera denied or unavailable (7.4). The session continues with audio only. */
  error?: string | null;
}

/** Local preview, camera switch and camera select (Requirement 7). */
export function LocalPanel(props: LocalPanelProps): ReactElement {
  const { stream, cameraOn, onCameraOnChange, cameras, selectedCameraId, onSelectCamera, error = null } = props;
  const video = useRef<HTMLVideoElement>(null);
  useEffect(() => {
    const el = video.current;
    if (el !== null) el.srcObject = cameraOn ? stream : null;
  }, [stream, cameraOn, error]);
  return (
    <div className="grid gap-3 p-2" role="group" aria-label="Local camera">
      {error !== null ? (
        <p role="alert">{error} Continuing with audio only.</p>
      ) : cameraOn && stream !== null ? (
        <video ref={video} autoPlay muted playsInline aria-label="Local camera preview" className="w-full" />
      ) : (
        <p role="status">Camera off</p>
      )}
      <div className="flex items-center gap-2">
        <Switch id="rvr-camera" checked={cameraOn} onCheckedChange={onCameraOnChange} aria-label="Camera on" />
        <Label htmlFor="rvr-camera">Camera on</Label>
      </div>
      <div className="grid gap-1">
        <Label>Camera</Label>
        <Select value={selectedCameraId ?? undefined} onValueChange={onSelectCamera} disabled={cameras.length === 0}>
          <SelectTrigger aria-label="Camera">
            <SelectValue placeholder="No camera found" />
          </SelectTrigger>
          <SelectContent>
            {cameras.map((c) => (
              <SelectItem key={c.deviceId} value={c.deviceId}>
                {c.label || c.deviceId}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>
    </div>
  );
}
