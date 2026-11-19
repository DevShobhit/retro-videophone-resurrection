export type TransmissionResult =
  | { ok: true }
  | { ok: false; error: 'FPS_RANGE' | 'BITRATE_RANGE' };

export function validateTransmission(fps: number, kbps: number): TransmissionResult {
  if (!Number.isInteger(fps) || fps < 1 || fps > 30) return { ok: false, error: 'FPS_RANGE' };
  if (!Number.isInteger(kbps) || kbps < 16 || kbps > 2000) {
    return { ok: false, error: 'BITRATE_RANGE' };
  }
  return { ok: true };
}

export function bandwidthWarning(availableKbps: number, configuredKbps: number): boolean {
  return availableKbps < configuredKbps;
}
