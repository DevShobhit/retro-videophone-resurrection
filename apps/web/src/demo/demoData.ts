import type { ChatMessage } from '@rvr/core/chat';
import type { ParticipantInfo, StripStats } from '@rvr/core/desktop';
import type { Contact } from '../phone-book/validation';
import { DEMO_SEED, mulberry32, randInt } from './seed';

/** Every demo name carries this marker so demo content is never mistaken for real data. */
export const DEMO_MARKER = 'Demo';
export const DEMO_LOCAL_ID = 'demo-1';
export const DEMO_REMOTE_ID = 'demo-2';

export interface DemoStats {
  local: StripStats;
  remote: StripStats;
}

export interface DemoData {
  seed: number;
  participants: ParticipantInfo[];
  /** Id of the participant transmitting audio at each step of the seeded sequence. */
  speakingSequence: string[];
  stats: DemoStats[];
  chat: ChatMessage[];
  phoneBook: Contact[];
}

const CHAT_LINES: ReadonlyArray<{ from: 0 | 1; text: string; private?: boolean }> = [
  { from: 1, text: 'Hello from the demo reflector.' },
  { from: 0, text: 'Hi! The picture is coming through.' },
  { from: 1, text: 'This is a fictional conversation.', private: true },
  { from: 0, text: 'Nothing here is real data.' },
  { from: 1, text: 'Switch Demo Mode off to see your own session.' },
];

/** Pure and deterministic: the same seed always yields the same value. */
export function buildDemoData(seed: number = DEMO_SEED): DemoData {
  const rand = mulberry32(seed);
  const names = [`${DEMO_MARKER} Caller 1`, `${DEMO_MARKER} Caller 2`];
  const ids = [DEMO_LOCAL_ID, DEMO_REMOTE_ID];

  const speakingSequence = Array.from({ length: 16 }, () => ids[randInt(rand, 0, 1)] as string);
  const participants: ParticipantInfo[] = ids.map((id, i) => ({
    id,
    displayName: names[i] as string,
    transmittingAudio: speakingSequence[0] === id,
  }));

  const stats: DemoStats[] = Array.from({ length: 16 }, () => ({
    local: {
      fps: randInt(rand, 8, 15) / 2,
      kbps: randInt(rand, 20, 90),
      fpsCap: 15,
      kbpsCap: 105,
      state: 'SENDING',
      direction: 'sending',
    },
    remote: {
      fps: randInt(rand, 8, 15) / 2,
      kbps: randInt(rand, 20, 90),
      fpsCap: 15,
      kbpsCap: 105,
      state: 'LIVE',
      direction: 'receiving',
    },
  }));

  const base = 1_700_000_000_000 + randInt(rand, 0, 3_600_000);
  const chat: ChatMessage[] = CHAT_LINES.map((l, i) => ({
    id: `demo-msg-${i + 1}`,
    sender: names[l.from] as string,
    text: l.text,
    timestamp: base + i * 15_000,
    visibility: l.private
      ? { kind: 'Private', target: ids[l.from === 0 ? 1 : 0] as string }
      : { kind: 'Public' },
    status: 'Sent',
  }));

  const phoneBook: Contact[] = [
    { name: `${DEMO_MARKER} Caller 2`, participantId: DEMO_REMOTE_ID },
    { name: `${DEMO_MARKER} Caller 3`, participantId: 'demo-3' },
    { name: `${DEMO_MARKER} Caller 4`, participantId: 'demo-4' },
  ];

  return { seed, participants, speakingSequence, stats, chat, phoneBook };
}
