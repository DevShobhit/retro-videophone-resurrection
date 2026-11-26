import { create } from 'zustand';

/** Transient audio state that is not persisted: the Talk button hold and the speaker mute. */
export interface TalkState {
  /** The Talk / Push to Talk button is held down. */
  held: boolean;
  /** Playback is muted (the speaker button). */
  speakerMuted: boolean;
  setHeld(held: boolean): void;
  setSpeakerMuted(muted: boolean): void;
}

export const useTalkStore = create<TalkState>()((set) => ({
  held: false,
  speakerMuted: false,
  setHeld: (held) => set({ held }),
  setSpeakerMuted: (speakerMuted) => set({ speakerMuted }),
}));
