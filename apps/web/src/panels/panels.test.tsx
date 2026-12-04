import './jsdom-polyfills';
import type { Frame } from '@rvr/core/types';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fc from 'fast-check';
import { createPhoneBook, type PhoneBookStore } from '../phone-book/idb-store';
import type { Contact } from '../phone-book/validation';
import type { PendingAlert, PendingAlertState } from '../session/caller-id';
import { useChatStore } from '../stores/chatStore';
import { createDemoPhoneBook } from '../demo/demoPhoneBook';
import { createPhoneBookStore } from '../stores/phoneBookStore';
import { useSettingsStore } from '../stores/settingsStore';
import { CallerIdDialog } from './CallerIdDialog';
import { LocalPanel } from './LocalPanel';
import { PhoneBookPanel } from './PhoneBookPanel';
import { PicturePanel } from './PicturePanel';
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
  it('offers the source buttons and shows the Source_Message (1.1, 1.11, 1.15, 1.17)', () => {
    const onUseVideoFile = vi.fn();
    const onUseCamera = vi.fn();
    render(<LocalPanel {...base} onUseVideoFile={onUseVideoFile} onUseCamera={onUseCamera} sourceMessage="Cannot play this file." />);
    fireEvent.click(screen.getByRole('button', { name: 'Use Video File...' }));
    fireEvent.click(screen.getByRole('button', { name: 'Use Camera and Microphone' }));
    expect([onUseVideoFile.mock.calls.length, onUseCamera.mock.calls.length]).toEqual([1, 1]);
    expect(screen.getByTestId('source-message').textContent).toBe('Cannot play this file.');
  });
  it('disables Use Video File in Demo Mode with a description (1.17)', () => {
    render(<LocalPanel {...base} demo onUseVideoFile={() => {}} onUseCamera={() => {}} />);
    const b = screen.getByRole('button', { name: 'Use Video File...' });
    expect((b as HTMLButtonElement).disabled).toBe(true);
    expect(b.getAttribute('aria-description')).toBe('Not available in Demo Mode');
  });
});

function frame(seq: number): Frame {
  return { seq, width: 2, height: 2, pixels: new Uint8ClampedArray(16), receivedAt: 0 };
}

describe('VideoPanel', () => {
  it('shows 0 fps and 0 Kbps in the strips when no statistics exist yet (29.13, 29.14)', () => {
    render(<VideoPanel direction="receiving" />);
    expect(screen.getByTestId('video-strip-1').textContent).toBe('0 fps  *WAITING*  (0 cap)');
    expect(screen.getByTestId('video-strip-2').textContent).toBe('Receiving:  0 Kbps(0 cap)');
  });
  it('formats real receive statistics and the caps (4.1, 29.14)', () => {
    render(<VideoPanel direction="receiving" frame={frame(1)} stats={{ fps: 0.5, kbps: 45.4 }} fpsCap={15} kbpsCap={105} />);
    expect(screen.getByTestId('video-strip-1').textContent).toBe('.5 fps  *LIVE*  (15 cap)');
    expect(screen.getByTestId('video-strip-2').textContent).toBe('Receiving:  45 Kbps(105 cap)');
  });
  it('labels the local window Sending (29.14)', () => {
    render(<VideoPanel direction="sending" stats={{ fps: 12, kbps: 80 }} fpsCap={15} kbpsCap={105} />);
    expect(screen.getByTestId('video-strip-2').textContent).toBe('Sending:  80 Kbps(105 cap)');
  });
  it('draws a 160 by 120 canvas with no smoothing and pixelated scaling (29.3)', () => {
    const ctx = { imageSmoothingEnabled: true, putImageData: vi.fn() };
    const original = HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.getContext = (() => ctx) as never;
    try {
      render(<VideoPanel direction="receiving" frame={frame(1)} />);
    } finally {
      HTMLCanvasElement.prototype.getContext = original;
    }
    const canvas = screen.getByRole('img', { name: 'Remote video' }) as HTMLCanvasElement;
    expect(ctx.imageSmoothingEnabled).toBe(false);
    expect(canvas.classList.contains('rvr-video-canvas')).toBe(true);
  });
  it('shows the no-signal, reconnecting and bandwidth indicators (4.2, 4.3)', () => {
    render(<VideoPanel direction="receiving" noSignal bandwidthWarning />);
    const status = screen.getByRole('status', { name: 'Video status' }).textContent ?? '';
    expect(status).toContain('No signal');
    expect(status).toContain('Low bandwidth');
    expect(screen.getByTestId('video-strip-1').textContent).toContain('*NO SIGNAL*');
    cleanup();
    render(<VideoPanel direction="receiving" reconnecting />);
    expect(screen.getByRole('status', { name: 'Video status' }).textContent).toContain('Reconnecting');
    expect(screen.getByTestId('video-strip-1').textContent).toContain('*RECONNECTING*');
  });
  it('draws the icon buttons always and enables them when handlers are given', () => {
    const onPicture = vi.fn();
    const { rerender } = render(<VideoPanel direction="receiving" />);
    for (const name of ['Picture Adjust', 'Transmission', 'Settings']) {
      const b = screen.getByRole('button', { name });
      expect((b as HTMLButtonElement).disabled).toBe(true);
      expect(b.getAttribute('aria-description')).toBeTruthy();
    }
    rerender(<VideoPanel direction="sending" onPictureAdjust={onPicture} onTransmission={() => undefined} />);
    fireEvent.click(screen.getByRole('button', { name: 'Picture Adjust' }));
    expect(onPicture).toHaveBeenCalledOnce();
    expect(screen.getByRole('button', { name: 'Transmission' })).toBeTruthy();
  });
  it('property: strips never show a negative, NaN or undefined value', () => {
    fc.assert(
      fc.property(
        fc.option(fc.double({ noNaN: false, min: -1e6, max: 1e6 }), { nil: null }),
        fc.option(fc.double({ noNaN: false, min: -1e6, max: 1e6 }), { nil: null }),
        (fps, kbps) => {
          const { unmount } = render(
            <VideoPanel direction="receiving" stats={fps === null || kbps === null ? null : { fps, kbps }} />,
          );
          const text = `${screen.getByTestId('video-strip-1').textContent}${screen.getByTestId('video-strip-2').textContent}`;
          unmount();
          return !/NaN|undefined|-\d|Infinity/.test(text);
        },
      ),
      { numRuns: 100 },
    );
  });
});
function fakeAlert(state: PendingAlertState = 'Ringing') {
  const alert = {
    sessionId: 's1',
    fromParticipant: 'ann-x',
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

function memoryBook(initial: Contact[] = [{ name: 'Ann', participantId: 'ann-x' }]): PhoneBookStore {
  let contacts: Contact[] = initial;
  return {
    list: async () => contacts,
    put: async (c) => {
      contacts = [...contacts.filter((x) => x.participantId !== c.participantId), c];
    },
    delete: async (a) => {
      contacts = contacts.filter((x) => x.participantId !== a);
    },
    replace: async (old, c) => {
      contacts = contacts.map((x) => (x.participantId === old ? c : x));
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
  const fill = (name: string, id: string) => {
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: name } });
    fireEvent.change(screen.getByLabelText('Participant ID'), { target: { value: id } });
  };

  it('calls a contact (19.3)', async () => {
    const { onCall } = await setup();
    fireEvent.click(screen.getByRole('button', { name: 'Call Ann' }));
    expect(onCall).toHaveBeenCalledWith({ name: 'Ann', participantId: 'ann-x' });
  });

  it('adds a contact (19.1)', async () => {
    const { store } = await setup();
    fireEvent.click(screen.getByRole('button', { name: 'Add contact' }));
    fill('Bob', 'bob-x');
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await screen.findByRole('button', { name: 'Call Bob' });
    expect(store.getState().contacts.map((c) => c.participantId)).toEqual(['ann-x', 'bob-x']);
  });

  it('shows a validation message for an empty name or Participant ID (19.5)', async () => {
    const { store } = await setup();
    fireEvent.click(screen.getByRole('button', { name: 'Add contact' }));
    fill('', 'bob-x');
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByText('Name is required')).toBeTruthy();
    expect(store.getState().contacts).toHaveLength(1);
  });

  it('shows a duplicate message for an existing Participant ID (19.6)', async () => {
    const { store } = await setup();
    fireEvent.click(screen.getByRole('button', { name: 'Add contact' }));
    fill('Other', 'ann-x');
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByText('A contact with this Participant ID already exists')).toBeTruthy();
    expect(store.getState().contacts).toHaveLength(1);
  });

  it('edits and deletes (19.2)', async () => {
    const { store } = await setup();
    fireEvent.click(screen.getByRole('button', { name: 'Edit Ann' }));
    fill('Ann B', 'ann-x');
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await screen.findByRole('button', { name: 'Call Ann B' });
    fireEvent.click(screen.getByRole('button', { name: 'Delete Ann B' }));
    await waitFor(() => expect(store.getState().contacts).toEqual([]));
  });

  it('opens a context menu with Call, Edit and Delete', async () => {
    const { onCall } = await setup();
    fireEvent.contextMenu(screen.getByRole('option', { name: 'Ann' }));
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Call' }));
    expect(onCall).toHaveBeenCalledTimes(1);
  });
  it('lists names only and keeps the reference-dialog controls disabled with a reason', async () => {
    await setup();
    expect(screen.queryByText('ann-x')).toBeNull();
    for (const name of ['Directory Services', 'Help']) {
      const b = screen.getByRole('button', { name });
      expect((b as HTMLButtonElement).disabled).toBe(true);
      expect(b.getAttribute('aria-description')).toBe('Not available in this version');
    }
    for (const gone of ['Password', 'Conference ID', 'Send Video', 'Receive Video', 'Address']) {
      expect(screen.queryByLabelText(gone)).toBeNull();
    }
  });
  it('flags a contact with an invalid stored id and blocks Call until it is fixed (5.9)', async () => {
    const store = createPhoneBookStore(createPhoneBook(memoryBook([{ name: 'Old', participantId: 'bad id!' }])));
    const onCall = vi.fn();
    render(<PhoneBookPanel store={store} onCall={onCall} />);
    const call = await screen.findByRole('button', { name: 'Call Old' });
    expect((call as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByRole('status').textContent).toContain('not valid');
    fireEvent.doubleClick(screen.getByRole('option', { name: /Old/ }));
    expect(onCall).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Edit Old' }));
    fill('Old', 'old-x');
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect((screen.getByRole('button', { name: 'Call Old' }) as HTMLButtonElement).disabled).toBe(false));
    expect(screen.queryByRole('status')).toBeNull();
  });
  it('closes through the Close button', async () => {
    const store = createPhoneBookStore(createPhoneBook(memoryBook()));
    const onClose = vi.fn();
    render(<PhoneBookPanel store={store} onCall={() => {}} onClose={onClose} />);
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });
  it('lists only the demo entries from an in-memory source and writes nothing to IndexedDB (30.6)', async () => {
    const open = vi.fn();
    vi.stubGlobal('indexedDB', { open });
    const store = createPhoneBookStore(createDemoPhoneBook([{ name: 'Demo Dana', participantId: 'demo-dana' }]));
    render(<PhoneBookPanel store={store} onCall={() => {}} />);
    await screen.findByRole('option', { name: 'Demo Dana' });
    fireEvent.click(screen.getByRole('button', { name: 'Add contact' }));
    fill('Demo Eli', 'demo-eli');
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await screen.findByRole('option', { name: 'Demo Eli' });
    expect(screen.queryByRole('option', { name: 'Ann' })).toBeNull();
    expect(open).not.toHaveBeenCalled();
    vi.unstubAllGlobals();
  });
});
