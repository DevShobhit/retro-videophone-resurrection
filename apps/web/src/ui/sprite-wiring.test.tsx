/** Sprite_Slots are drawn from spriteFor(slot, theme) (task 7.3; Requirements 6.2, 6.3, 6.6, 6.7). */
import '../panels/jsdom-polyfills';
import type { ThemeId } from '@rvr/core/theme';
import { cleanup, render, screen } from '@testing-library/react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ReflectorDialog } from '../dialogs/ReflectorDialog';
import { MenuBar } from '../menus/MenuBar';
import type { MenuState } from '../menus/menuModel';
import { AudioPanel } from '../panels/AudioPanel';
import { VideoPanel } from '../panels/VideoPanel';
import { useSettingsStore } from '../stores/settingsStore';
import { useTalkStore } from '../stores/talkStore';
import { MacWindow } from '../windows/MacWindow';
import { PixelSprite } from './PixelSprite';
import { spriteFor, type SpriteSlot } from './sprites';

beforeEach(() => {
  localStorage.clear();
  useSettingsStore.getState().reset();
  useTalkStore.setState({ held: false, speakerMuted: false });
});
afterEach(cleanup);

const markup = (slot: SpriteSlot, theme: ThemeId): string =>
  renderToStaticMarkup(<PixelSprite sprite={spriteFor(slot, theme)} />);

const menuState: MenuState = {
  openWindows: [],
  theme: 'classic',
  viewMode: 'Authentic_Only',
  restorationEnabled: false,
  hasSession: false,
  matchedFrame: false,
  demo: false,
};

const noop = (): void => undefined;

/** Renders one component per slot group and returns the host element that must contain the sprite. */
const CASES: Array<{
  slot: SpriteSlot;
  mount: () => Element;
  setup?: () => void;
}> = [
  {
    slot: 'appIcon',
    mount: () => render(<MenuBar state={menuState} onAction={noop} />).container.querySelector('.rvr-menu-icon')!.parentElement!,
  },
  { slot: 'speaker', mount: () => render(<AudioPanel inputLevel={0} outputLevel={0} />).getByRole('button', { name: 'Mute speaker' }) },
  { slot: 'mic', mount: () => render(<AudioPanel inputLevel={0} outputLevel={0} />).getByRole('button', { name: 'Mute microphone' }) },
  {
    slot: 'speakerMuted',
    setup: () => useTalkStore.setState({ speakerMuted: true }),
    mount: () => render(<AudioPanel inputLevel={0} outputLevel={0} />).getByRole('button', { name: 'Mute speaker' }),
  },
  {
    slot: 'micMuted',
    setup: () => useSettingsStore.getState().setMuted(true),
    mount: () => render(<AudioPanel inputLevel={0} outputLevel={0} />).getByRole('button', { name: 'Mute microphone' }),
  },
  { slot: 'picture', mount: () => render(<VideoPanel direction="receiving" />).getByRole('button', { name: 'Picture Adjust' }) },
  { slot: 'transmission', mount: () => render(<VideoPanel direction="receiving" />).getByRole('button', { name: 'Transmission' }) },
  { slot: 'settings', mount: () => render(<VideoPanel direction="receiving" />).getByRole('button', { name: 'Settings' }) },
  { slot: 'document', mount: () => render(<ReflectorDialog message="Sorry." onClose={noop} />).baseElement.querySelector('.rvr-reflector-icon')!.parentElement! },
  { slot: 'closeBox', mount: () => render(<MacWindow title="T" active resizable={false} collapsed={false} onClose={noop} onZoom={noop} onArrowKey={noop} />).getByRole('button', { name: 'Close T' }) },
  { slot: 'zoomBox', mount: () => render(<MacWindow title="T" active resizable={false} collapsed={false} onClose={noop} onZoom={noop} onArrowKey={noop} />).getByRole('button', { name: 'Zoom T' }) },
  { slot: 'growBox', mount: () => render(<MacWindow title="T" active resizable collapsed={false} onClose={noop} onZoom={noop} onArrowKey={noop} />).container.querySelector('.rvr-grow-box')! },
];

describe('spriteFor wiring', () => {
  for (const { slot, mount, setup } of CASES) {
    it(`${slot}: Halloween sprite in Halloween, Classic otherwise, same element size`, () => {
      const sizes: Record<string, string> = {};
      for (const theme of ['classic', 'halloween'] as const) {
        cleanup();
        useSettingsStore.getState().reset();
        useTalkStore.setState({ held: false, speakerMuted: false });
        useSettingsStore.getState().setTheme(theme);
        setup?.();
        const host = mount();
        expect(host.innerHTML.replace(/<svg class="[^"]*"/g, '<svg')).toContain(markup(slot, theme));
        const svg = host.querySelector('svg')!;
        expect(svg.getAttribute('aria-hidden')).toBe('true');
        sizes[theme] = `${svg.getAttribute('width')}x${svg.getAttribute('height')}`;
      }
      expect(sizes['halloween']).toBe(sizes['classic']);
      expect(markup(slot, 'halloween')).not.toBe(markup(slot, 'classic'));
    });
  }

  it('keeps accessible names when the theme changes', () => {
    useSettingsStore.getState().setTheme('halloween');
    render(<AudioPanel inputLevel={0} outputLevel={0} />);
    expect(screen.getByRole('button', { name: 'Mute speaker' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Mute microphone' })).toBeTruthy();
  });
});
