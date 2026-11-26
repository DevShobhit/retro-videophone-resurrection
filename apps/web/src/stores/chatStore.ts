import {
  paneFor,
  sendChat,
  type ChatMessage,
  type Pane,
  type SendOutcome,
  type Visibility,
} from '@rvr/core/chat';
import type { ChatFilter } from '@rvr/core/desktop';
import { create } from 'zustand';

export interface ChatDraft {
  sender: string;
  text: string;
  visibility: Visibility;
  timestamp: number;
}

export interface ChatState {
  messages: readonly ChatMessage[];
  /** Transcript view filter. Also selects the visibility of entered messages. */
  filter: ChatFilter;
  /** Messages before this index are hidden from the local transcript view (Reset). */
  viewStart: number;
  setFilter(filter: ChatFilter): void;
  /** Reset: hides the displayed transcript locally and sets the filter to All. Stored messages stay. */
  clearView(): void;
  /**
   * Validates and transmits a message. A rejected message (over 1000 characters) is not stored.
   * A failed transmit stores the message as Undelivered (Requirements 6.4, 6.5).
   */
  send(draft: ChatDraft, transmit: (msg: ChatMessage) => boolean | void): SendOutcome;
  /** Stores a message that arrived from a peer. */
  receive(msg: ChatMessage): void;
  clear(): void;
}

let counter = 0;
/** Locally unique message id. */
export function nextMessageId(timestamp: number): string {
  counter += 1;
  return `m${timestamp}-${counter}`;
}

export const useChatStore = create<ChatState>()((set) => ({
  messages: [],
  filter: 'all',
  viewStart: 0,
  setFilter: (filter) => set({ filter }),
  clearView: () => set((s) => ({ viewStart: s.messages.length, filter: 'all' })),
  send(draft, transmit) {
    const msg: ChatMessage = {
      id: nextMessageId(draft.timestamp),
      sender: draft.sender,
      text: draft.text,
      timestamp: draft.timestamp,
      visibility: draft.visibility,
      status: 'Sent',
    };
    const outcome = sendChat(msg, transmit);
    if (outcome.kind !== 'rejected') {
      set((s) => ({ messages: [...s.messages, outcome.message] }));
    }
    return outcome;
  },
  receive: (msg) =>
    set((s) => (s.messages.some((m) => m.id === msg.id) ? s : { messages: [...s.messages, msg] })),
  clear: () => set({ messages: [], viewStart: 0, filter: 'all' }),
}));

/** Messages shown in one pane. */
export function messagesForPane(messages: readonly ChatMessage[], pane: Pane): ChatMessage[] {
  return messages.filter((m) => paneFor(m) === pane);
}
