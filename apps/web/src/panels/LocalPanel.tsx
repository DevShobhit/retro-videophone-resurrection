import { useEffect, useRef, type ReactElement } from 'react';
import { MacSelect } from './MacFields';
import './secondary-panels.css';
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
  /** Opens the file chooser and switches to the chosen Video_File_Source (Requirement 1.1). */
  onUseVideoFile?: () => void;
  /** Returns to the camera and microphone (Requirement 1.15). */
  onUseCamera?: () => void;
  /** Demo Mode: the file source is unavailable. */
  demo?: boolean;
  /** Source_Message to show, or null (Requirements 1.11 to 1.14). */
  sourceMessage?: string | null;
  /** Name of the chosen video file, or null while the camera is the source. */
  sourceLabel?: string | null;
}

/** Local preview, camera switch and camera select (Requirement 7). */
export function LocalPanel(props: LocalPanelProps): ReactElement {
  const { stream, cameraOn, onCameraOnChange, cameras, selectedCameraId, onSelectCamera, error = null,
    onUseVideoFile, onUseCamera, demo = false, sourceMessage = null, sourceLabel = null,
  } = props;
  const video = useRef<HTMLVideoElement>(null);
  useEffect(() => {
    const el = video.current;
    if (el !== null) el.srcObject = cameraOn ? stream : null;
  }, [stream, cameraOn, error]);
  return (
    <div className="rvr-panel" role="group" aria-label="Local camera">
      {error !== null ? (
        <p role="alert" className="rvr-panel-alert">
          {error} Continuing with audio only.
        </p>
      ) : cameraOn && stream !== null ? (
        <video ref={video} autoPlay muted playsInline aria-label="Local camera preview" className="rvr-panel-preview" />
      ) : (
        <p role="status">Camera off</p>
      )}
      {sourceLabel !== null && <p>Source: {sourceLabel}</p>}
      {sourceMessage !== null && <p role="status" data-testid="source-message">{sourceMessage}</p>}
      {onUseVideoFile && (
        <button
          type="button"
          className="rvr-button"
          disabled={demo}
          aria-label="Use Video File..."
          {...(demo ? { 'aria-description': 'Not available in Demo Mode' } : {})}
          onClick={onUseVideoFile}
        >
          <span className="rvr-button-label">Use Video File...</span>
        </button>
      )}
      {onUseCamera && (
        <button type="button" className="rvr-button" aria-label="Use Camera and Microphone" onClick={onUseCamera}>
          <span className="rvr-button-label">Use Camera and Microphone</span>
        </button>
      )}
      <label className="rvr-panel-check" htmlFor="rvr-camera">
        <input
          id="rvr-camera"
          type="checkbox"
          role="switch"
          className="rvr-checkbox"
          checked={cameraOn}
          onChange={(e) => onCameraOnChange(e.target.checked)}
        />
        Camera on
      </label>
      <MacSelect
        label="Camera"
        value={selectedCameraId}
        placeholder="No camera found"
        disabled={cameras.length === 0}
        options={cameras.map((c) => [c.deviceId, c.label || c.deviceId] as const)}
        onChange={onSelectCamera}
      />
    </div>
  );
}
