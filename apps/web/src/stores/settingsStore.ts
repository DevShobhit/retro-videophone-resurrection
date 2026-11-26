import {
  DEFAULT_PICTURE,
  resetPicture,
  setPicture,
  type PictureSettings,
  type SetPictureResult,
} from '@rvr/core/picture';
import type { ColorMode, CompressionProfile, ViewMode } from '@rvr/core/types';
import { validateTransmission, type TransmissionResult } from '@rvr/core/transmission';
import { DEFAULT_THEME, isThemeId, type ThemeId } from '@rvr/core/theme';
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
  /** Active theme (Requirement 21.7, 21.8). */
  theme: ThemeId;
  /** Speaker gain in dB, +10 to -30. `volume` is derived from it. */
  outputGainDb: number;
  /** Microphone gain in dB, +10 to -30. */
  micGainDb: number;
  /** Push-to-talk mode on. */
  pttMode: boolean;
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
  setTheme(theme: ThemeId): void;
  setOutputGainDb(db: number): void;
  setMicGainDb(db: number): void;
  setPttMode(on: boolean): void;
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
  theme: DEFAULT_THEME,
  outputGainDb: 0,
  micGainDb: 0,
  pttMode: false,
};
export const MIN_GAIN_DB = -30;
export const MAX_GAIN_DB = 10;
const clampDb = (db: number): number =>
  Number.isFinite(db) ? Math.min(MAX_GAIN_DB, Math.max(MIN_GAIN_DB, db)) : 0;
/** Playback volume (0..1) for a gain in dB. The output stage cannot amplify, so +dB maps to 1. */
export const volumeFromDb = (db: number): number => Math.min(1, 10 ** (clampDb(db) / 20));
/** Applies the theme to `document.documentElement` as `data-theme`. No-op without a DOM. */
export function applyTheme(theme: ThemeId): void {
  if (typeof document !== 'undefined') document.documentElement.setAttribute('data-theme', theme);
}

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
      setVolume(volume) {
        const v = clampVolume(volume);
        set({ volume: v, outputGainDb: v <= 0 ? MIN_GAIN_DB : clampDb(20 * Math.log10(v)) });
      },
      setTheme: (theme) => set({ theme: isThemeId(theme) ? theme : DEFAULT_THEME }),
      setOutputGainDb(db) {
        const outputGainDb = clampDb(db);
        set({ outputGainDb, volume: volumeFromDb(outputGainDb) });
      },
      setMicGainDb: (db) => set({ micGainDb: clampDb(db) }),
      setPttMode: (pttMode) => set({ pttMode }),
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
        theme: s.theme,
        outputGainDb: s.outputGainDb,
        micGainDb: s.micGainDb,
        pttMode: s.pttMode,
      }),
      merge: (persisted, current) => {
        const p = (persisted ?? {}) as Partial<SettingsData>;
        const merged = { ...current, ...p };
        return {
          ...merged,
          theme: isThemeId(p.theme) ? p.theme : DEFAULT_THEME,
          outputGainDb: clampDb(merged.outputGainDb),
          micGainDb: clampDb(merged.micGainDb),
        };
      },
    },
  ),
);

applyTheme(useSettingsStore.getState().theme);
useSettingsStore.subscribe((s, prev) => {
  if (s.theme !== prev.theme) applyTheme(s.theme);
});
