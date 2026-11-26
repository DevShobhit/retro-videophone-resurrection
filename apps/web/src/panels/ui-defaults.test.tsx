import './jsdom-polyfills';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LPC_PROCESSOR_NAME } from '../audio/lpc-worklet-core';
import { createPhoneBook, type PhoneBookStore } from '../phone-book/idb-store';
import type { Contact } from '../phone-book/validation';
import type { PendingAlert } from '../session/caller-id';
import { useChatStore } from '../stores/chatStore';
import { createPhoneBookStore } from '../stores/phoneBookStore';
import { SETTINGS_STORAGE_KEY, useSettingsStore } from '../stores/settingsStore';
import { AudioPanel } from './AudioPanel';
import { CallerIdDialog } from './CallerIdDialog';
import { LocalPanel } from './LocalPanel';
import { PhoneBookPanel } from './PhoneBookPanel';
import { PicturePanel } from './PicturePanel';
import { TalkPanel } from './TalkPanel';
import { TransmissionPanel } from './TransmissionPanel';
import { VideoPanel } from './VideoPanel';

vi.mock('sonner', () => ({ toast: { warning: vi.fn() } }));

beforeEach(() => {
  HTMLCanvasElement.prototype.getContext = (() => null) as never; // jsdom has no canvas
  localStorage.clear();
  useSettingsStore.getState().reset();
  useChatStore.getState().clear();
});
afterEach(cleanup);

const valueNow = (name: string): string | null =>
  screen.getByRole('slider', { name }).getAttribute('aria-valuenow');

describe('default settings on first render (10.5, 11.5)', () => {
  it('shows 15 fps, 256 kbps, volume 1 and 50/50/50 picture values', () => {
    render(
      <>
        <TransmissionPanel />
        <AudioPanel inputLevel={0} outputLevel={0} />
        <PicturePanel />
      </>,
    );
    expect(valueNow('Frame rate')).toBe('15');
    expect(valueNow('Bitrate')).toBe('256');
    expect(valueNow('Speaker volume')).toBe('0'); // 0 dB, gain 1
    expect(valueNow('Brightness')).toBe('50');
    expect(valueNow('Contrast')).toBe('50');
    expect(valueNow('Color saturation')).toBe('50');
  });

  it('shows Grayscale 4-bit and Standard in the quality selects', () => {
    render(<TransmissionPanel />);
    const tab = screen.getByRole('tab', { name: 'Quality' });
    fireEvent.mouseDown(tab, { button: 0 });
    fireEvent.focus(tab);
    fireEvent.click(tab);
    expect(screen.getByRole('combobox', { name: 'Color mode' }).textContent).toContain('Grayscale 4-bit');
    expect(screen.getByRole('combobox', { name: 'Compression profile' }).textContent).toContain('Standard');
  });

  it('starts the video panel on Authentic only, and explains why saturation is disabled', () => {
    render(
      <>
        <VideoPanel panes={[]} />
        <PicturePanel />
      </>,
    );
    expect(screen.getByRole('combobox', { name: 'View mode' }).textContent).toContain('Authentic only');
    expect(screen.getByText(/needs 24-bit color mode/)).toBeTruthy();
    expect(screen.getByRole('slider', { name: 'Color saturation' }).getAttribute('data-disabled')).not.toBeNull();
  });

  it('removes the saturation hint when color mode is 24-bit', () => {
    act(() => useSettingsStore.getState().setColorMode('Color_24bit'));
    render(<PicturePanel />);
    expect(screen.queryByText(/needs 24-bit color mode/)).toBeNull();
  });
});

describe('persisted settings restored on reload (21.4)', () => {
  it('rehydrates stored values and the panels show them', async () => {
    localStorage.setItem(
      SETTINGS_STORAGE_KEY,
      JSON.stringify({
        version: 1,
        state: {
          colorMode: 'Color_24bit',
          compressionProfile: 'High_Res',
          picture: { brightness: 70, contrast: 30, saturation: 90 },
          fps: 24,
          kbps: 512,
          volume: 0.4,
          muted: true,
          viewMode: 'Side_By_Side',
          matchedFrame: true,
          restorationEnabled: true,
        },
      }),
    );
    await act(async () => {
      await useSettingsStore.persist.rehydrate();
    });
    render(
      <>
        <TransmissionPanel />
        <AudioPanel inputLevel={0} outputLevel={0} />
        <PicturePanel />
        <VideoPanel panes={[]} />
      </>,
    );
    expect(valueNow('Frame rate')).toBe('24');
    expect(valueNow('Bitrate')).toBe('512');
    expect(valueNow('Speaker volume')).toBe('0'); // volume alone does not carry the dB gain
    expect(valueNow('Brightness')).toBe('70');
    expect(valueNow('Color saturation')).toBe('90');
    expect(screen.getByRole('button', { name: 'Mute microphone' }).getAttribute('aria-pressed')).toBe('true');
    expect(screen.getByRole('combobox', { name: 'View mode' }).textContent).toContain('Side by side');
  });
});

function memoryBook(): PhoneBookStore {
  const contacts: Contact[] = [{ name: 'Ann', address: 'ann@x' }];
  return {
    list: async () => contacts,
    put: async () => {},
    delete: async () => {},
    replace: async () => {},
    recordMissedCall: async () => {},
    listMissedCalls: async () => [],
  };
}

/** Accessible name from aria-label, aria-labelledby, an associated label, or text content. */
function nameOf(el: HTMLElement): string {
  const aria = el.getAttribute('aria-label');
  if (aria) return aria.trim();
  const by = el.getAttribute('aria-labelledby');
  if (by) {
    const text = by
      .split(/\s+/)
      .map((id) => document.getElementById(id)?.textContent ?? '')
      .join(' ')
      .trim();
    if (text) return text;
  }
  const labelled = (el as HTMLInputElement).labels?.[0]?.textContent?.trim();
  if (labelled) return labelled;
  return (el.textContent ?? '').trim();
}

describe('every interactive control has an accessible name and is keyboard reachable (21.5)', () => {
  it('holds across all panels', async () => {
    const alert = {
      sessionId: 's1',
      fromParticipant: 'ann@x',
      displayName: 'Ann',
      state: 'Ringing',
      accept: vi.fn(async () => {}),
      decline: vi.fn(),
    } as unknown as PendingAlert;
    const store = createPhoneBookStore(createPhoneBook(memoryBook()));
    render(
      <>
        <PicturePanel />
        <TransmissionPanel />
        <AudioPanel inputLevel={0.1} outputLevel={0.1} />
        <LocalPanel
          stream={null}
          cameraOn
          onCameraOnChange={() => {}}
          cameras={[{ deviceId: 'c1', label: 'Front' }]}
          selectedCameraId="c1"
          onSelectCamera={() => {}}
        />
        <TalkPanel selfName="me" participants={['bob']} transmit={() => true} now={() => 0} />
        <PhoneBookPanel store={store} onCall={() => {}} />
        <VideoPanel panes={[]} />
        <CallerIdDialog alerts={[alert]} />
      </>,
    );
    await screen.findByRole('button', { name: 'Call Ann', hidden: true });

    const roles = ['button', 'slider', 'switch', 'combobox', 'tab', 'textbox'];
    const controls = roles.flatMap((r) => screen.getAllByRole(r, { hidden: true }));
    expect(controls.length).toBeGreaterThan(15);
    for (const el of controls) {
      expect(nameOf(el), `${el.outerHTML.slice(0, 120)} has no accessible name`).not.toBe('');
      // tabindex -1 is allowed only for roving-tabindex tabs and for disabled controls
      const disabled = el.hasAttribute('disabled') || el.hasAttribute('data-disabled');
      const rovingTab = el.getAttribute('role') === 'tab';
      // Scrollbar arrow buttons are pointer targets: the focusable scrollbar handles the keys.
      const scrollArrow = el.closest('[role="scrollbar"]') !== null;
      if (!disabled && !rovingTab && !scrollArrow) {
        expect(el.tabIndex, `${el.outerHTML.slice(0, 120)} is not keyboard reachable`).toBeGreaterThanOrEqual(0);
      }
    }
  });
});

describe('AudioWorklet registration (12.6)', () => {
  it('LpcNode.create adds the worklet module and creates a node for the LPC-10 processor', async () => {
    const addModule = vi.fn(async () => {});
    const ctor = vi.fn<(ctx: unknown, name: string, opts: object) => void>(function (this: { port: unknown }) {
      this.port = { postMessage: vi.fn(), onmessage: null };
    });
    vi.stubGlobal('AudioWorkletNode', ctor);
    try {
      const { LpcNode } = await import('../audio/lpc-node');
      const ctx = { audioWorklet: { addModule } } as unknown as BaseAudioContext;
      await LpcNode.create(ctx, { onFrame: () => {}, onLevel: () => {} });
      expect(addModule).toHaveBeenCalledTimes(1);
      expect(ctor.mock.calls[0]?.[1]).toBe(LPC_PROCESSOR_NAME);
      expect(ctor.mock.calls[0]?.[2]).toMatchObject({ numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [1] });
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('the worklet module registers the processor under the same name', async () => {
    const registerProcessor = vi.fn();
    vi.stubGlobal('registerProcessor', registerProcessor);
    vi.stubGlobal('sampleRate', 48000);
    vi.stubGlobal(
      'AudioWorkletProcessor',
      class {
        port = {} as MessagePort;
      },
    );
    try {
      vi.resetModules();
      const mod = await import('../audio/lpc-worklet');
      expect(registerProcessor).toHaveBeenCalledWith(LPC_PROCESSOR_NAME, mod.LpcWorkletProcessor);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
