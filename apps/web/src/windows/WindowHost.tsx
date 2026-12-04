import { MAC_WINDOW_IDS, windowTitle, type MacWindowId, type ParticipantInfo } from '@rvr/core/desktop';
import type { ReactNode } from 'react';
import { ParticipantListPanel } from '../panels/ParticipantListPanel';
import { RndWindow } from './RndWindow';

/** Window titles. Video titles use the participant name once task 21.7 passes it in. */
export const WINDOW_TITLES: Record<MacWindowId, string> = {
  video: windowTitle('local'),
  remote: windowTitle('remote'),
  restored: windowTitle('restored'),
  audio: 'Audio',
  talk: 'Chat Window',
  participants: 'Participant List',
  local: 'Local',
  picture: 'Picture Adjust',
  transmission: 'Transmission',
  phonebook: 'Phone Book',
  whiteboard: 'Whiteboard',
  clipinfo: 'Demo Clip Info',
};

export interface WindowHostProps {
  /** Panel content per window. Windows without content render empty. */
  panels?: Partial<Record<MacWindowId, ReactNode>>;
  /** Overrides for the default titles, such as the participant name. */
  titles?: Partial<Record<MacWindowId, string>>;
  /** Connected participants for the Participant List (real, or demo in Demo Mode). */
  participants?: ReadonlyArray<ParticipantInfo>;
  /** Replaces the close box of the remote window (it hides the participant). */
  onRemoteClose?: (() => void) | undefined;
}

/**
 * Renders every window inside a positioned container. Closed windows stay mounted but hidden,
 * so panel state (whiteboard, camera) survives closing and reopening.
 */
export function WindowHost({ panels = {}, titles = {}, participants = [], onRemoteClose }: WindowHostProps) {
  // One map for every window id: caller panels override the built-in Participant List.
  const content: Record<MacWindowId, ReactNode> = {
    video: null,
    remote: null,
    restored: null,
    audio: null,
    talk: null,
    participants: <ParticipantListPanel participants={participants} />,
    local: null,
    picture: null,
    transmission: null,
    phonebook: null,
    whiteboard: null,
    clipinfo: null,
    ...panels,
  };
  return (
    <div style={{ position: 'relative', width: '100%', height: '100%', overflow: 'hidden' }}>
      {MAC_WINDOW_IDS.map((id) => (
        <RndWindow key={id} id={id} title={titles[id] ?? WINDOW_TITLES[id]}
          onClose={id === 'remote' ? onRemoteClose : undefined}
        >
          {content[id]}
        </RndWindow>
      ))}
    </div>
  );
}
