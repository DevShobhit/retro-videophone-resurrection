import './jsdom-polyfills';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ConnectDialog } from '../dialogs/ConnectDialog';
import { ReflectorDialog } from '../dialogs/ReflectorDialog';
import { dispatchMenuAction } from '../menus/menuActions';
import { ACTION_CONNECT } from '../menus/menuModel';
import { createPhoneBook, type PhoneBookStore } from '../phone-book/idb-store';
import type { Contact } from '../phone-book/validation';
import { dialogStore } from '../stores/dialogStore';
import { createPhoneBookStore } from '../stores/phoneBookStore';
import { useSettingsStore } from '../stores/settingsStore';
import { AudioPanel } from './AudioPanel';
import { LocalPanel } from './LocalPanel';
import { PhoneBookPanel } from './PhoneBookPanel';
import { PicturePanel } from './PicturePanel';
import { TalkPanel } from './TalkPanel';
import { TransmissionPanel } from './TransmissionPanel';

vi.mock('sonner', () => ({ toast: { warning: vi.fn() } }));
beforeEach(() => {
  HTMLCanvasElement.prototype.getContext = (() => null) as never;
  localStorage.clear();
  useSettingsStore.getState().reset();
});
afterEach(() => {
  cleanup();
  dialogStore.setState({ connectOpen: false });
});

function memoryBook(): PhoneBookStore {
  const contacts: Contact[] = [{ name: 'Ann', participantId: 'ann-x' }];
  return {
    list: async () => contacts,
    put: async () => {},
    delete: async () => {},
    replace: async () => {},
    recordMissedCall: async () => {},
    listMissedCalls: async () => [],
  };
}

/** Every Text_Button (.rvr-button or .rvr-tab with text) has exactly one .rvr-button-label child. */
function expectWrapped(): number {
  let checked = 0;
  for (const el of document.querySelectorAll('.rvr-button, .rvr-tab')) {
    if ((el.textContent ?? '').trim() === '') continue; // icon-only and sprite buttons
    const labels = [...el.children].filter((c) => c.classList.contains('rvr-button-label'));
    expect(labels.length, `${el.outerHTML.slice(0, 140)} needs one .rvr-button-label`).toBe(1);
    expect(el.textContent).toBe(labels[0]?.textContent);
    checked += 1;
  }
  return checked;
}

describe('Text_Button labels are wrapped (Requirement 10.1, 10.4)', () => {
  it('holds across the panels, the Phone Book edit form and PTT mode', async () => {
    render(
      <>
        <PicturePanel />
        <TransmissionPanel />
        <AudioPanel inputLevel={0} outputLevel={0} />
        <LocalPanel
          stream={null}
          cameraOn
          onCameraOnChange={() => {}}
          cameras={[]}
          selectedCameraId={null}
          onSelectCamera={() => {}}
          onUseVideoFile={() => {}}
          onUseCamera={() => {}}
        />
        <TalkPanel selfName="me" participants={['bob']} transmit={() => true} now={() => 0} />
        <PhoneBookPanel store={createPhoneBookStore(createPhoneBook(memoryBook()))} onCall={() => {}} onClose={() => {}} />
      </>,
    );
    await screen.findByRole('button', { name: 'Call Ann' });
    expect(expectWrapped()).toBeGreaterThan(12);
    fireEvent.click(screen.getByRole('button', { name: 'PTT' }));
    fireEvent.click(screen.getByRole('button', { name: 'Add contact' }));
    expect(screen.getByRole('button', { name: 'Save' })).toBeTruthy();
    expectWrapped();
  });

  it('holds in the Connect and Reflector dialogs', () => {
    render(
      <>
        <ConnectDialog onConnect={() => {}} />
        <ReflectorDialog message="Sorry, maximum number of users exceeded." onClose={() => {}} />
      </>,
    );
    act(() => dispatchMenuAction(ACTION_CONNECT, { hangUp: () => undefined }));
    expect(screen.getByRole('button', { name: 'Connect' })).toBeTruthy();
    expect(expectWrapped()).toBe(3);
  });
});
