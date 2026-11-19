import { WINDOW_IDS, type WindowId } from '@rvr/core/theme';
import type { ReactNode } from 'react';
import { RndWindow } from './RndWindow';

export const WINDOW_TITLES: Record<WindowId, string> = {
  video: 'Video',
  audio: 'Audio',
  talk: 'Talk',
  local: 'Local',
  picture: 'Picture Adjust',
  transmission: 'Transmission',
  phonebook: 'Phone Book',
  whiteboard: 'Whiteboard',
};

export interface WindowHostProps {
  /** Panel content per window. Windows without content render empty. */
  panels?: Partial<Record<WindowId, ReactNode>>;
}

/** Renders the eight windows inside a positioned container. */
export function WindowHost({ panels = {} }: WindowHostProps) {
  return (
    <div style={{ position: 'relative', width: '100%', height: '100%', overflow: 'hidden' }}>
      {WINDOW_IDS.map((id) => (
        <RndWindow key={id} id={id} title={WINDOW_TITLES[id]}>
          {panels[id]}
        </RndWindow>
      ))}
    </div>
  );
}
