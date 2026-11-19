import type { components } from '../../contracts/src/api';
export type ColorMode = 'Grayscale_4bit' | 'Color_24bit';
export type CompressionProfile = 'Standard' | 'High_Res';
export type ViewMode = 'Authentic_Only' | 'Restored_Only' | 'Side_By_Side';
export type RestorationState = 'Active' | 'Degraded' | 'Unavailable';

/** Milliseconds on an injected Clock. */
export type Millis = number;

export interface RGB {
  r: number;
  g: number;
  b: number;
}

export interface Frame {
  /** Source sequence number, strictly increasing per slot. */
  seq: number;
  width: number;
  height: number;
  /** RGBA, 4 bytes per pixel. */
  pixels: Uint8ClampedArray;
  /** Receiver-local arrival time of the source frame. */
  receivedAt: Millis;
}

export interface AudioClip {
  /** Index of the clip in the stream. */
  startSeq: number;
  /** 8000 for decoded LPC-10 audio. */
  sampleRate: number;
  samples: Float32Array;
  /** Arrival time of the clip's last sample. */
  receivedAt: Millis;
}

/**
 * Error code returned by the Restoration_Proxy, taken from the generated contract types so the
 * browser cannot drift from the server models. `@rvr/core` does not depend on `@rvr/contracts`
 * (no package.json edits), so the type-only import uses a relative path.
 */
export type ProxyErrorCode = components['schemas']['ProxyErrorCode'];
export type ClientResult<T> =
  | { kind: 'ok'; value: T; returnedAt: Millis }
  | { kind: 'rateLimited'; retryAfterSec: number }
  | { kind: 'error'; code: ProxyErrorCode | 'NETWORK' };
