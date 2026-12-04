import { create } from 'zustand';

/** The participant selected in the Participant_List, shared with the Participants menu. */
export interface ParticipantSelectionState {
  selected: string | null;
  select(id: string | null): void;
}

export const participantSelectionStore = create<ParticipantSelectionState>()((set) => ({
  selected: null,
  select: (selected) => set({ selected }),
}));
