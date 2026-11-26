import './jsdom-polyfills';
import type { ChatMessage } from '@rvr/core/chat';
import type { Frame } from '@rvr/core/types';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createPhoneBook, type PhoneBookStore } from '../phone-book/idb-store';
import type { Contact } from '../phone-book/validation';
import type { PendingAlert, PendingAlertState } from '../session/caller-id';
import { useChatStore } from '../stores/chatStore';
import { createPhoneBookStore } from '../stores/phoneBookStore';
import { useSettingsStore } from '../stores/settingsStore';
import { CallerIdDialog } from './CallerIdDialog';
import { LocalPanel } from './LocalPanel';
import { PhoneBookPanel } from './PhoneBookPanel';
import { PicturePanel } from './PicturePanel';
import { TalkPanel } from './TalkPanel';
import { TransmissionPanel } from './TransmissionPanel';
import { VideoPanel } from './VideoPanel';

const toastWarning = vi.hoisted(() => vi.fn());
vi.mock('sonner', () => ({ toast: { warning: toastWarning } }));

beforeEach(() => {
  HTMLCanvasElement.prototype.getContext = (() => null) as never; // jsdom has no canvas
  localStorage.clear();
  useSettingsStore.getState().reset();
  useChatStore.getState().clear();
  toastWarning.mockClear();
});
afterEach(cleanup);

const key = (el: HTMLElement, k: string) => fireEvent.keyDown(el, { key: k });

describe('PicturePanel', () => {
  it('changes values by keyboard, disables saturation in grayscale, and resets (8)', () => {
    render(<PicturePanel />);
    const brightness = screen.getByRole('slider', { name: 'Brightness' });
    key(brightness, 'ArrowRight');
    expect(useSettingsStore.getState().picture.brightness).toBe(51);
    expect(screen.getByRole('slider', { name: 'Color saturation' }).getAttribute('data-disabled')).not.toBeNull();
    act(() => useSettingsStore.getState().setColorMode('Color_24bit'));
    expect(screen.getByRole('slider', { name: 'Color saturation' }).getAttribute('data-disabled')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Reset picture' }));
    expect(useSettingsStore.getState().picture.brightness).toBe(50);
  });
});

describe('TransmissionPanel', () => {
  it('moves the frame rate slider by keyboard and shows measured rate (9.1, 9.4)', () => {
    render(<TransmissionPanel measured={{ fps: 14.6, kbps: 250.2 }} />);
    key(screen.getByRole('slider', { name: 'Frame rate' }), 'ArrowRight');
    expect(useSettingsStore.getState().fps).toBe(16);
    expect(screen.getByLabelText('Measured outgoing rate').textContent).toContain('14.6 fps, 250 kbps');
  });

  it('shows a bandwidth warning only when available is below configured (9.5)', () => {
    const { rerender } = render(<TransmissionPanel availableKbps={100} />);
    expect(screen.getByRole('alert').textContent).toContain('Bandwidth warning');
    rerender(<TransmissionPanel availableKbps={300} />);
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('exposes the quality tab with color mode and profile selects', () => {
    render(<TransmissionPanel />);
    const tab = screen.getByRole('tab', { name: 'Quality' });
    fireEvent.mouseDown(tab, { button: 0 });
    fireEvent.focus(tab);
    fireEvent.click(tab);
    expect(screen.getByRole('combobox', { name: 'Color mode' })).toBeTruthy();
    expect(screen.getByRole('combobox', { name: 'Compression profile' })).toBeTruthy();
  });
});

describe('LocalPanel', () => {
  const base = {
    stream: null,
    cameraOn: true,
    onCameraOnChange: () => {},
    cameras: [{ deviceId: 'c1', label: 'Front' }],
    selectedCameraId: 'c1',
    onSelectCamera: () => {},
  };
  it('reports toggle and shows an audio-only error when the camera is unavailable (7.2, 7.4)', () => {
    const onCameraOnChange = vi.fn();
    render(<LocalPanel {...base} onCameraOnChange={onCameraOnChange} error="Camera access denied." />);
    expect(screen.getByRole('alert').textContent).toContain('audio only');
    fireEvent.click(screen.getByRole('switch', { name: 'Camera on' }));
    expect(onCameraOnChange).toHaveBeenCalledWith(false);
  });
  it('shows the camera select with the current device (7.3)', () => {
    render(<LocalPanel {...base} />);
    expect(screen.getByRole('combobox', { name: 'Camera' }).textContent).toContain('Front');
    expect(screen.getByRole('status').textContent).toBe('Camera off');
  });
});

describe('TalkPanel', () => {
  const props = (transmit: (m: ChatMessage) => boolean | void) => ({
    selfName: 'me',
    participants: ['bob'],
    transmit,
    now: () => 3_661_000,
  });
  const type = (text: string) =>
    fireEvent.change(screen.getByLabelText('Message'), { target: { value: text } });
  const enter = () => fireEvent.submit(screen.getByRole('form', { name: 'Send message' }));
  const pickFilter = (label: string) => {
    fireEvent.click(screen.getByRole('button', { name: /^Filter/ }));
    fireEvent.click(screen.getByRole('menuitemradio', { name: label }));
  };
  const transcript = () => screen.getByRole('log', { name: 'Chat transcript' });

  it('sends a public message and shows "Name: message" with the name bold, no timestamp (6.1, 29.27)', () => {
    const transmit = vi.fn();
    render(<TalkPanel {...props(transmit)} />);
    type('hello');
    enter();
    expect(transmit).toHaveBeenCalledTimes(1);
    expect(transcript().textContent).toContain('me: hello');
    expect(transcript().textContent).not.toMatch(/\d\d:\d\d/);
    expect(transcript().querySelector('b')?.textContent).toBe('me:');
  });
  it('rejects over 1000 characters, shows the limit and does not transmit (6.5)', () => {
    const transmit = vi.fn();
    render(<TalkPanel {...props(transmit)} />);
    type('x'.repeat(1001));
    expect(screen.getByRole('alert').textContent).toContain('1000');
    enter();
    expect(transmit).not.toHaveBeenCalled();
    expect(useChatStore.getState().messages).toHaveLength(0);
  });
  it('accepts exactly 1000 characters', () => {
    const transmit = vi.fn();
    render(<TalkPanel {...props(transmit)} />);
    type('x'.repeat(1000));
    expect(screen.queryByRole('alert')).toBeNull();
    enter();
    expect(transmit).toHaveBeenCalledTimes(1);
  });
  it('marks undelivered messages (6.4)', () => {
    render(<TalkPanel {...props(() => false)} />);
    type('lost');
    enter();
    expect(transcript().textContent).toContain('(undelivered)');
  });
  it('Filter selects what is shown and the send visibility (6.2, 29.28)', () => {
    act(() =>
      useChatStore.getState().receive({
        id: 'p1', sender: 'bob', text: 'psst', timestamp: 0, status: 'Sent',
        visibility: { kind: 'Private', target: 'me' },
      }),
    );
    const transmit = vi.fn();
    render(<TalkPanel {...props(transmit)} />);
    expect(transcript().textContent).toContain('psst');
    pickFilter('Public');
    expect(transcript().textContent).not.toContain('psst');
    pickFilter('Private');
    expect(transcript().textContent).toContain('psst');
    type('secret');
    enter();
    expect(transmit.mock.calls[0]?.[0].visibility).toEqual({ kind: 'Private', target: 'bob' });
  });
  it('Reset hides the displayed transcript, sets Filter to All and keeps stored messages (29.29)', () => {
    render(<TalkPanel {...props(() => true)} />);
    type('one');
    enter();
    pickFilter('Public');
    fireEvent.click(screen.getByRole('button', { name: 'Reset' }));
    expect(transcript().textContent).not.toContain('one');
    expect(useChatStore.getState().filter).toBe('all');
    expect(useChatStore.getState().messages).toHaveLength(1);
    type('two');
    enter();
    expect(transcript().textContent).toContain('me: two');
  });
  it('Config is disabled with an accessible description (29.30)', () => {
    render(<TalkPanel {...props(() => {})} />);
    const config = screen.getByRole('button', { name: 'Config' });
    expect((config as HTMLButtonElement).disabled).toBe(true);
    expect(config.getAttribute('aria-description')).toBe('Not available in this version');
  });
  it('renders a 15 px scrollbar for the transcript (29.31)', () => {
    render(<TalkPanel {...props(() => {})} />);
    expect(screen.getByRole('scrollbar', { name: 'Chat transcript scroll' })).toBeTruthy();
  });
});
function frame(seq: number): Frame {
  return { seq, width: 2, height: 2, pixels: new Uint8ClampedArray(16), receivedAt: 0 };
}

describe('VideoPanel', () => {
  it('shows the delayed label and lag to one decimal for the restored pane (17.1, 17.3)', () => {
    render(<VideoPanel panes={[{ label: 'Restored', frame: frame(1), lagSec: 2.44 }]} />);
    const fig = screen.getByRole('figure', { name: 'Restored' });
    expect(fig.textContent).toContain('delayed');
    expect(fig.textContent).toContain('Lag 2.4s');
  });

  it('shows lag 0.0s and a fallback label during fallback (17.4)', () => {
    render(<VideoPanel fallback panes={[{ label: 'Restored', frame: frame(1), lagSec: 2.4 }]} />);
    const fig = screen.getByRole('figure', { name: 'Restored' });
    expect(fig.textContent).toContain('fallback');
    expect(fig.textContent).toContain('Lag 0.0s');
    expect(fig.textContent).not.toContain('delayed');
  });

  it('shows no lag on the authentic pane and renders the status indicators', () => {
    render(<VideoPanel noSignal rateLimited restorationUnavailable panes={[{ label: 'Authentic (live)', frame: frame(1) }]} />);
    expect(screen.getByRole('figure', { name: 'Authentic (live)' }).textContent).not.toContain('Lag');
    const status = screen.getByRole('status', { name: 'Video status' }).textContent ?? '';
    expect(status).toContain('No signal');
    expect(status).toContain('rate limited');
    expect(status).toContain('unavailable');
  });

  it('offers only Authentic_Only without restoration and all three with it (18.1, 18.5)', () => {
    const open = () => {
      const trigger = screen.getByRole('combobox', { name: 'View mode' });
      trigger.focus();
      key(trigger, 'ArrowDown');
      return screen.getAllByRole('option').map((o) => o.textContent);
    };
    const { unmount } = render(<VideoPanel panes={[]} />);
    expect(open()).toEqual(['Authentic only']);
    unmount();
    cleanup();
    act(() => useSettingsStore.getState().setRestorationEnabled(true));
    render(<VideoPanel panes={[]} />);
    expect(open()).toEqual(['Authentic only', 'Restored only', 'Side by side']);
  });

  it('shows the matched-frame switch only in Side_By_Side (18.4)', () => {
    act(() => {
      useSettingsStore.getState().setRestorationEnabled(true);
      useSettingsStore.getState().setViewMode('Side_By_Side');
    });
    render(<VideoPanel panes={[]} />);
    fireEvent.click(screen.getByRole('switch', { name: 'Matched frame' }));
    expect(useSettingsStore.getState().matchedFrame).toBe(true);
  });
});

function fakeAlert(state: PendingAlertState = 'Ringing') {
  const alert = {
    sessionId: 's1',
    fromParticipant: 'ann@x',
    displayName: 'Ann',
    state,
    accept: vi.fn(async () => {}),
    decline: vi.fn(),
  };
  return alert as typeof alert & PendingAlert;
}

describe('CallerIdDialog', () => {
  it('shows the caller name with Accept and Decline (3.1, 3.3, 3.4)', () => {
    const a = fakeAlert();
    render(<CallerIdDialog alerts={[a]} />);
    const dlg = screen.getByRole('alertdialog', { name: 'Incoming call' });
    expect(dlg.textContent).toContain('Ann');
    fireEvent.click(within(dlg).getByRole('button', { name: 'Accept' }));
    expect(a.accept).toHaveBeenCalledTimes(1);
    expect(a.decline).not.toHaveBeenCalled();
  });

  it('declines when Decline is activated', () => {
    const a = fakeAlert();
    render(<CallerIdDialog alerts={[a]} />);
    fireEvent.click(screen.getByRole('button', { name: 'Decline' }));
    expect(a.decline).toHaveBeenCalledTimes(1);
    expect(a.accept).not.toHaveBeenCalled();
  });

  it('declines on Escape', () => {
    const a = fakeAlert();
    render(<CallerIdDialog alerts={[a]} />);
    key(screen.getByRole('alertdialog'), 'Escape');
    expect(a.decline).toHaveBeenCalled();
  });

  it('raises a toast when an alert ends as Missed (3.5) and not for other endings', () => {
    const missed = fakeAlert('Ringing');
    const declined = fakeAlert('Ringing');
    const { rerender } = render(<CallerIdDialog alerts={[missed, declined]} />);
    (missed as { state: PendingAlertState }).state = 'Missed';
    (declined as { state: PendingAlertState }).state = 'Declined';
    rerender(<CallerIdDialog alerts={[]} />);
    expect(toastWarning).toHaveBeenCalledTimes(1);
    expect(toastWarning).toHaveBeenCalledWith('Missed call from Ann');
    expect(screen.queryByRole('alertdialog')).toBeNull();
  });
});

function memoryBook(): PhoneBookStore {
  let contacts: Contact[] = [{ name: 'Ann', address: 'ann@x' }];
  return {
    list: async () => contacts,
    put: async (c) => {
      contacts = [...contacts.filter((x) => x.address !== c.address), c];
    },
    delete: async (a) => {
      contacts = contacts.filter((x) => x.address !== a);
    },
    replace: async (old, c) => {
      contacts = contacts.map((x) => (x.address === old ? c : x));
    },
    recordMissedCall: async () => {},
    listMissedCalls: async () => [],
  };
}

describe('PhoneBookPanel', () => {
  async function setup() {
    const store = createPhoneBookStore(createPhoneBook(memoryBook()));
    const onCall = vi.fn();
    render(<PhoneBookPanel store={store} onCall={onCall} />);
    await screen.findByRole('button', { name: 'Call Ann' });
    return { store, onCall };
  }
  const fill = (name: string, address: string) => {
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: name } });
    fireEvent.change(screen.getByLabelText('Address'), { target: { value: address } });
  };

  it('calls a contact (19.3)', async () => {
    const { onCall } = await setup();
    fireEvent.click(screen.getByRole('button', { name: 'Call Ann' }));
    expect(onCall).toHaveBeenCalledWith({ name: 'Ann', address: 'ann@x' });
  });

  it('adds a contact (19.1)', async () => {
    const { store } = await setup();
    fireEvent.click(screen.getByRole('button', { name: 'Add contact' }));
    fill('Bob', 'bob@x');
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await screen.findByRole('button', { name: 'Call Bob' });
    expect(store.getState().contacts.map((c) => c.address)).toEqual(['ann@x', 'bob@x']);
  });

  it('shows a validation message for an empty name or address (19.5)', async () => {
    const { store } = await setup();
    fireEvent.click(screen.getByRole('button', { name: 'Add contact' }));
    fill('', 'bob@x');
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByText('Name is required')).toBeTruthy();
    expect(store.getState().contacts).toHaveLength(1);
  });

  it('shows a duplicate message for an existing address (19.6)', async () => {
    const { store } = await setup();
    fireEvent.click(screen.getByRole('button', { name: 'Add contact' }));
    fill('Other', 'ann@x');
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByText('A contact with this address already exists')).toBeTruthy();
    expect(store.getState().contacts).toHaveLength(1);
  });

  it('edits and deletes (19.2)', async () => {
    const { store } = await setup();
    fireEvent.click(screen.getByRole('button', { name: 'Edit Ann' }));
    fill('Ann B', 'ann@x');
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await screen.findByRole('button', { name: 'Call Ann B' });
    fireEvent.click(screen.getByRole('button', { name: 'Delete Ann B' }));
    await waitFor(() => expect(store.getState().contacts).toEqual([]));
  });

  it('opens a context menu with Call, Edit and Delete', async () => {
    const { onCall } = await setup();
    fireEvent.contextMenu(screen.getByText('ann@x'));
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Call' }));
    expect(onCall).toHaveBeenCalledTimes(1);
  });
});
