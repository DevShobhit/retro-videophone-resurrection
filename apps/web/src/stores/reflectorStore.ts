import { create } from 'zustand';
export interface ReflectorState {
  /** Text of the open "Reflector Message" dialog, or null when it is closed. */
  message: string | null;
  show(message: string): void;
  dismiss(): void;
}
export const reflectorStore = create<ReflectorState>()((set) => ({
  message: null,
  show: (message) => set({ message }),
  dismiss: () => set({ message: null }),
}));
export function useReflectorStore<T>(selector: (s: ReflectorState) => T): T {
  return reflectorStore(selector);
}
