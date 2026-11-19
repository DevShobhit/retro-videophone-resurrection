import type { CallerIdUi, PendingAlert } from '../session/caller-id';
import { create } from 'zustand';

export interface CallerIdState extends CallerIdUi {
  /** Alerts still ringing, oldest first. */
  alerts: readonly PendingAlert[];
}

/**
 * Bridges `createCallerId`'s `ui` dependency to React. Pass `{ showCallerIdAlert, dismissCallerIdAlert }`
 * from `useCallerIdStore.getState()` as `deps.ui`.
 */
export const useCallerIdStore = create<CallerIdState>()((set) => ({
  alerts: [],
  showCallerIdAlert: (_name, alert) =>
    set((s) => (s.alerts.includes(alert) ? s : { alerts: [...s.alerts, alert] })),
  dismissCallerIdAlert: (alert) => set((s) => ({ alerts: s.alerts.filter((a) => a !== alert) })),
}));
