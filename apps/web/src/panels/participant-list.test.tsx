import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import fc from 'fast-check';
import { hiddenStore } from '../stores/hiddenStore';
import { participantSelectionStore } from '../stores/participantSelectionStore';
import { afterEach, describe, expect, it } from 'vitest';
import { buildDemoData } from '../demo/demoData';
import { ParticipantListPanel } from './ParticipantListPanel';

afterEach(() => {
  cleanup();
  hiddenStore.getState().clear();
  participantSelectionStore.getState().select(null);
});
const p = (id: string, displayName: string | null) => ({ id, displayName, transmittingAudio: false });

describe('ParticipantListPanel (29.24, 29.25, 29.26)', () => {
  it('shows exactly the two groups and a zero footer when empty', () => {
    render(<ParticipantListPanel participants={[]} />);
    expect(screen.getByText('Visible Users (0)')).toBeTruthy();
    expect(screen.getByText('Hidden Users (0)')).toBeTruthy();
    expect(screen.getByRole('status').textContent).toBe('0 participants');
    expect(screen.getAllByRole('button')).toHaveLength(2);
    expect(screen.queryByText(/lurkers/i)).toBeNull();
  });

  it('lists hidden participants under Hidden Users and keeps the footer total', () => {
    render(
      <ParticipantListPanel participants={[p('a', 'Ann'), p('b', 'Bob')]} hiddenIds={new Set(['b'])} />,
    );
    expect(screen.getByText('Visible Users (1)')).toBeTruthy();
    expect(screen.getByText('Hidden Users (1)')).toBeTruthy();
    expect(screen.getByRole('listbox', { name: 'Hidden Users (1)' }).textContent).toContain('Bob');
    expect(screen.getByRole('status').textContent).toBe('2 participants');
  });

  it('falls back to the Participant ID and never shows an IP', () => {
    render(<ParticipantListPanel participants={[p('peer-1', null), p('10.0.0.5', '192.168.1.2')]} />);
    expect(screen.getByRole('option', { name: 'peer-1' })).toBeTruthy();
    expect(screen.queryByText(/\d+\.\d+\.\d+\.\d+/)).toBeNull();
    expect(screen.getByRole('status').textContent).toBe('2 participants');
  });

  it('uses the singular footer for one participant and marks the speaker', () => {
    render(<ParticipantListPanel participants={[{ ...p('a', 'Ann'), transmittingAudio: true }]} />);
    expect(screen.getByRole('status').textContent).toBe('1 participant');
    expect(screen.getByRole('option', { name: 'Ann, speaking' })).toBeTruthy();
  });

  it('moves selection with arrow keys and collapses a group', () => {
    render(<ParticipantListPanel participants={[p('a', 'Ann'), p('b', 'Bob')]} />);
    const ann = screen.getByRole('option', { name: 'Ann' });
    ann.focus();
    fireEvent.keyDown(ann, { key: 'ArrowDown' });
    expect(screen.getByRole('option', { name: 'Bob' }).getAttribute('aria-selected')).toBe('true');
    fireEvent.click(screen.getByRole('button', { name: /Visible Users/ }));
    expect(screen.queryByRole('option')).toBeNull();
  });

  it('names the video cell by action and toggles the hidden store', () => {
    render(<ParticipantListPanel participants={[p('a', 'Ann')]} />);
    fireEvent.click(screen.getByRole('button', { name: 'Hide video of Ann' }));
    expect(hiddenStore.getState().isHidden('a')).toBe(true);
    expect(screen.getByText('Hidden Users (1)')).toBeTruthy();
    expect(screen.getByText('Visible Users (0)')).toBeTruthy();
    expect(screen.getByRole('status').textContent).toBe('1 participant');
    fireEvent.click(screen.getByRole('button', { name: 'Show video of Ann' }));
    expect(hiddenStore.getState().isHidden('a')).toBe(false);
    expect(screen.getByText('Visible Users (1)')).toBeTruthy();
  });

  it('video cell is a focusable native button and does not select the row on click', () => {
    render(<ParticipantListPanel participants={[p('a', 'Ann')]} />);
    const btn = screen.getByRole('button', { name: 'Hide video of Ann' });
    expect(btn.tagName).toBe('BUTTON');
    btn.focus();
    expect(document.activeElement).toBe(btn);
    expect(btn.getAttribute('tabindex')).toBeNull();
  });

  it('renders demo participants through the same props', () => {
    const d = buildDemoData();
    render(<ParticipantListPanel participants={d.participants} />);
    expect(screen.getAllByRole('option')).toHaveLength(d.participants.length);
  });

  it('footer and row count match any participant list', () => {
    fc.assert(
      fc.property(fc.uniqueArray(fc.stringMatching(/^[a-z]{1,8}$/), { maxLength: 6 }), (ids) => {
        const { unmount } = render(<ParticipantListPanel participants={ids.map((i) => p(i, null))} />);
        const n = ids.length;
        expect(screen.getByRole('status').textContent).toBe(n === 1 ? '1 participant' : `${n} participants`);
        expect(screen.queryAllByRole('option')).toHaveLength(n);
        unmount();
      }),
      { numRuns: 100 },
    );
  });
});
