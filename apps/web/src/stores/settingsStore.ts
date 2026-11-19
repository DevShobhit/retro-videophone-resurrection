import {
  DEFAULT_PICTURE,
  resetPicture,
  setPicture,
  type PictureSettings,
  type SetPictureResult,
} from '@rvr/core/picture';
import type { ColorMode, CompressionProfile, ViewMode } from '@rvr/core/types';
import { validateTransmission, type TransmissionResult } from '@rvr/core/transmission';
import { allowedViewModes } from '@rvr/core/view';
import { create } from 'zustand';
import { persist } from 'zustand/middleware';

/** localStorage key for caller preferences (Requirement 21.4). */
export const SETTINGS_STORAGE_KEY = 'rvr.settings';

export const DEFAULT_FPS = 15;
export const DEFAULT_KBPS = 256;

export interface SettingsData {
  colorMode: ColorMode;
  compressionProfile: CompressionProfile;
  picture: PictureSettings;
  fps: number;
  kbps: number;
  /** Output gain from 0 to 1. */
  volume: number;
  muted: boolean;
  viewMode: ViewMode;
  /** Show the matched authentic frame in Side_By_Side (Requirement 18.4). */
  matchedFrame: boolean;
  /** Whether restoration is on. When off, View_Mode is restricted to Authentic_Only (18.5). */
  restorationEnabled: boolean;
}

export interface SettingsState extends SettingsData {
  setColorMode(mode: ColorMode): void;
  setCompressionProfile(profile: CompressionProfile): void;
  /** Rejected values leave the state unchanged. */
  setPictureField(field: keyof PictureSettings, value: number): SetPictureResult;
  resetPicture(): void;
  /** Rejected values leave the state unchanged. */
  setTransmission(fps: number, kbps: number): TransmissionResult;
  setVolume(volume: number): void;
  setMuted(muted: boolean): void;
  setViewMode(mode: ViewMode): void;
  setMatchedFrame(on: boolean): void;
  setRestorationEnabled(on: boolean): void;
  reset(): void;
}

export const DEFAULT_SETTINGS: SettingsData = {
  colorMode: 'Grayscale_4bit',
  compressionProfile: 'Standard',
  picture: { ...DEFAULT_PICTURE },
  fps: DEFAULT_FPS,
  kbps: DEFAULT_KBPS,
  volume: 1,
  muted: false,
  viewMode: 'Authentic_Only',
  matchedFrame: false,
  restorationEnabled: false,
};

const clampVolume = (v: number): number => (Number.isFinite(v) ? Math.min(1, Math.max(0, v)) : 1);

export const useSettingsStore = create<SettingsState>()(
  persist(
    (set, get) => ({
      ...DEFAULT_SETTINGS,
      setColorMode: (colorMode) => set({ colorMode }),
      setCompressionProfile: (compressionProfile) => set({ compressionProfile }),
      setPictureField(field, value) {
        const r = setPicture(get().picture, field, value, get().colorMode);
        if (r.ok) set({ picture: r.value });
        return r;
      },
      resetPicture: () => set({ picture: resetPicture() }),
      setTransmission(fps, kbps) {
        const r = validateTransmission(fps, kbps);
        if (r.ok) set({ fps, kbps });
        return r;
      },
      setVolume: (volume) => set({ volume: clampVolume(volume) }),
      setMuted: (muted) => set({ muted }),
      setViewMode(mode) {
        if (allowedViewModes(get().restorationEnabled).includes(mode)) set({ viewMode: mode });
      },
      setMatchedFrame: (matchedFrame) => set({ matchedFrame }),
      setRestorationEnabled: (restorationEnabled) =>
        set((s) => ({
          restorationEnabled,
          viewMode: allowedViewModes(restorationEnabled).includes(s.viewMode)
            ? s.viewMode
            : 'Authentic_Only',
        })),
      reset: () => set({ ...DEFAULT_SETTINGS, picture: { ...DEFAULT_PICTURE } }),
    }),
    {
      name: SETTINGS_STORAGE_KEY,
      version: 1,
      partialize: (s): SettingsData => ({
        colorMode: s.colorMode,
        compressionProfile: s.compressionProfile,
        picture: s.picture,
        fps: s.fps,
        kbps: s.kbps,
        volume: s.volume,
        muted: s.muted,
        viewMode: s.viewMode,
        matchedFrame: s.matchedFrame,
        restorationEnabled: s.restorationEnabled,
      }),
    },
  ),
);
