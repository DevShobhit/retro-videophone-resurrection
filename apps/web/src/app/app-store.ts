import type { SessionState } from '../session/session-manager';
import type { SignalingStatus } from '../session/signaling-client';
import type { PaneSpec } from '@rvr/core/view';
import { createStore, type StoreApi } from 'zustand/vanilla';
import type { LocalSourceKind } from './local-source';
import type { DataChannelLike } from './types';

export interface CameraInfo {
  deviceId: string;
  label: string;
}

/** UI state owned by the composition root. Settings, layout, chat, and phone book have their own stores. */
export interface AppState {
  selfId: string;
  signaling: SignalingStatus;
  /** Signaling reconnection is in progress (Requirement 23.5). */
  reconnecting: boolean;
  signalingConfigured: boolean;
  callState: SessionState | 'None';
  peerName: string | null;
  participants: readonly string[];
  localStream: MediaStream | null;
  /** Demo Mode only: the stream shown in the remote window (clip or test pattern). Null shows the local stream. */
  remoteStream: MediaStream | null;
  cameraOn: boolean;
  cameras: readonly CameraInfo[];
  selectedCameraId: string | null;
  cameraError: string | null;
  /** The Local_Source the next or current Session sends (Requirement 1.9). */
  localSourceKind: LocalSourceKind;
  /** File name while the Video_File_Source is chosen, else null (Requirement 1.11). */
  localSourceLabel: string | null;
  /** Source_Message for the Local_Window (Requirement 1.12 to 1.15), null when there is none. */
  sourceMessage: string | null;
  inputLevel: number;
  outputLevel: number;
  /** Measured send rate. */
  measured: { fps: number; kbps: number } | null;
  /** Measured receive rate of the remote video, null until measured. */
  receiveStats: { fps: number; kbps: number } | null;
  availableKbps: number | null;
  panes: readonly PaneSpec[];
  fallback: boolean;
  rateLimited: boolean;
  restorationUnavailable: boolean;
  noSignal: boolean;
  turnHint: boolean;
  whiteboardChannel: DataChannelLike | null;
}

export type AppStore = StoreApi<AppState>;

export function createAppStore(selfId: string, signalingConfigured: boolean): AppStore {
  return createStore<AppState>()(() => ({
    selfId,
    signaling: 'closed',
    reconnecting: false,
    signalingConfigured,
    callState: 'None',
    peerName: null,
    participants: [],
    localStream: null,
    remoteStream: null,
    cameraOn: true,
    cameras: [],
    selectedCameraId: null,
    cameraError: null,
    localSourceKind: 'camera',
    localSourceLabel: null,
    sourceMessage: null,
    inputLevel: 0,
    outputLevel: 0,
    measured: null,
    receiveStats: null,
    availableKbps: null,
    panes: [],
    fallback: false,
    rateLimited: false,
    restorationUnavailable: false,
    noSignal: false,
    turnHint: false,
    whiteboardChannel: null,
  }));
}

/** Fields that describe one call and return to these values when it ends. */
export const CALL_RESET: Partial<AppState> = {
  inputLevel: 0,
  outputLevel: 0,
  measured: null,
  receiveStats: null,
  availableKbps: null,
  panes: [],
  fallback: false,
  rateLimited: false,
  restorationUnavailable: false,
  noSignal: false,
  whiteboardChannel: null,
};
