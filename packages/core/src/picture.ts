import type { ColorMode } from './types';

export interface PictureSettings {
  brightness: number;
  contrast: number;
  saturation: number;
}

export const DEFAULT_PICTURE: PictureSettings = { brightness: 50, contrast: 50, saturation: 50 };

export type SetPictureResult =
  | { ok: true; value: PictureSettings }
  | { ok: false; error: 'OUT_OF_RANGE' | 'DISABLED' };

export function isSaturationEnabled(mode: ColorMode): boolean {
  return mode === 'Color_24bit';
}

/** Returns new settings, or a rejection that leaves `s` unchanged. */
export function setPicture(
  s: PictureSettings,
  field: keyof PictureSettings,
  value: number,
  mode: ColorMode,
): SetPictureResult {
  if (!Number.isInteger(value) || value < 0 || value > 100) {
    return { ok: false, error: 'OUT_OF_RANGE' };
  }
  if (field === 'saturation' && !isSaturationEnabled(mode)) {
    return { ok: false, error: 'DISABLED' };
  }
  return { ok: true, value: { ...s, [field]: value } };
}

export function resetPicture(): PictureSettings {
  return { ...DEFAULT_PICTURE };
}
