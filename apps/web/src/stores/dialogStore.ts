import { create } from 'zustand';
export interface DialogState {
  /** The Connect dialog (File > Connect...) is open. The dialog itself is built in task 21.33. */
  connectOpen: boolean;
  openConnect(): void;
  closeConnect(): void;
}
export const dialogStore = create<DialogState>()((set) => ({
  connectOpen: false,
  openConnect: () => set({ connectOpen: true }),
  closeConnect: () => set({ connectOpen: false }),
}));
export function useDialogStore<T>(selector: (s: DialogState) => T): T {
  return dialogStore(selector);
}
