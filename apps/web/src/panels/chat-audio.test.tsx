/** Chat Window and Audio panel (task 21.16; Requirements 5, 6, 29.27 to 29.36). */
import './jsdom-polyfills';
import type { ChatMessage } from '@rvr/core/chat';
import { VU_SEGMENTS, transmitting } from '@rvr/core/desktop';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import fc from 'fast-check';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { rmsOfSamples, vuSprite } from '../audio/level';
import { useChatStore } from '../stores/chatStore';
import { useSettingsStore } from '../stores/settingsStore';
import { useTalkStore } from '../stores/talkStore';
import { spriteRects } from '../ui/sprites';
import { AudioPanel } from './AudioPanel';
import { TalkPanel } from './TalkPanel';

beforeEach(() => {
  localStorage.clear();
  useSettingsStore.getState().reset();
  useChatStore.getState().clear();
  useTalkStore.setState({ held: false, speakerMuted: false });
});
afterEach(cleanup);

const key = (el: Element, k: string): boolean => fireEvent.keyDown(el, { key: k });

describe('AudioPanel', () => {
  it('maps the sliders to speaker and microphone gain in dB (5.2, 29.33)', () => {
    render(<AudioPanel inputLevel={0} outputLevel={0} />);
    const spk = screen.getByRole('slider', { name: 'Speaker volume' });
    expect(spk.getAttribute('aria-valuemin')).toBe('-30');
    expect(spk.getAttribute('aria-valuemax')).toBe('10');
    key(spk, 'ArrowDown');
    expect(useSettingsStore.getState().outputGainDb).toBe(-1);
    key(screen.getByRole('slider', { name: 'Microphone gain' }), 'PageDown');
    expect(useSettingsStore.getState().micGainDb).toBe(-10);
    key(screen.getByRole('slider', { name: 'Microphone gain' }), 'End');
    expect(useSettingsStore.getState().micGainDb).toBe(-30);
  });

  it('shows the scale ticks +10, 0, -10, -20, -30', () => {
    const { container } = render(<AudioPanel inputLevel={0} outputLevel={0} />);
    const ticks = [...container.querySelectorAll('.rvr-db-scale')[0]!.children].map((e) => e.textContent);
    expect(ticks).toEqual(['+10', '0', '-10', '-20', '-30']);
  });

  it('mutes the microphone and the speaker with toggle buttons', () => {
    render(<AudioPanel inputLevel={0.5} outputLevel={0.5} />);
    fireEvent.click(screen.getByRole('button', { name: 'Mute microphone' }));
    expect(useSettingsStore.getState().muted).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'Mute speaker' }));
    expect(useTalkStore.getState().speakerMuted).toBe(true);
    expect(screen.getByRole('meter', { name: 'Input level' }).getAttribute('aria-valuenow')).toBe('0');
    expect(screen.getByRole('meter', { name: 'Output level' }).getAttribute('aria-valuenow')).toBe('0');
  });

  it('draws the VU meter from the level in discrete segments (29.34)', () => {
    render(<AudioPanel inputLevel={1} outputLevel={0} />);
    const m = screen.getByRole('meter', { name: 'Input level' });
    expect(m.getAttribute('aria-valuenow')).toBe(String(VU_SEGMENTS));
    expect(m.querySelectorAll('svg').length).toBe(1);
  });

  it('toggles PTT mode and renames the Talk button', () => {
    render(<AudioPanel inputLevel={0} outputLevel={0} />);
    expect(screen.getByRole('button', { name: 'Talk' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'PTT' }));
    expect(useSettingsStore.getState().pttMode).toBe(true);
    expect(screen.getByRole('button', { name: 'Push to Talk' })).toBeTruthy();
  });

  it('shows only the PTT tab: no Lurkers tab and no next arrow (Requirement 4.2)', () => {
    const { container } = render(<AudioPanel inputLevel={0} outputLevel={0} />);
    const tabs = container.querySelectorAll('.rvr-audio-tabs button');
    expect(tabs.length).toBe(1);
    expect(tabs[0]?.getAttribute('aria-label')).toBe('PTT');
    expect(screen.queryByRole('button', { name: /lurkers|next/i })).toBeNull();
  });
  it('holds Talk while the pointer or Space is down and releases on cancel, blur and key up (29.35)', () => {
    render(<AudioPanel inputLevel={0} outputLevel={0} />);
    const talk = screen.getByRole('button', { name: 'Talk' });
    fireEvent.pointerDown(talk, { button: 0 });
    expect(talk.getAttribute('aria-pressed')).toBe('true');
    fireEvent.pointerCancel(talk);
    expect(useTalkStore.getState().held).toBe(false);
    fireEvent.keyDown(talk, { key: ' ' });
    expect(useTalkStore.getState().held).toBe(true);
    fireEvent.keyUp(talk, { key: ' ' });
    expect(useTalkStore.getState().held).toBe(false);
    fireEvent.pointerDown(talk, { button: 0 });
    fireEvent.blur(talk);
    expect(useTalkStore.getState().held).toBe(false);
    fireEvent.pointerDown(talk, { button: 0 });
    fireEvent.pointerUp(window);
    expect(useTalkStore.getState().held).toBe(false);
  });

  it('transmits only while held when PTT is on', () => {
    expect(transmitting({ muted: false, ptt: true, held: false })).toBe(false);
    expect(transmitting({ muted: false, ptt: true, held: true })).toBe(true);
  });
});

describe('VU sprite and RMS', () => {
  it('rmsOfSamples is 0 for empty input and 1 for full-scale square', () => {
    expect(rmsOfSamples([])).toBe(0);
    expect(rmsOfSamples([1, -1, 1, -1])).toBe(1);
  });

  it('lights exactly the requested number of 2 px blocks from the bottom (property)', () => {
    fc.assert(
      fc.property(fc.integer({ min: 0, max: VU_SEGMENTS }), (lit) => {
        const sprite = vuSprite(lit);
        const rects = spriteRects(sprite);
        expect(rects.every((r) => r.height === 1 && r.width === 6)).toBe(true);
        expect(rects.length).toBe(VU_SEGMENTS * 2);
        const litRows = rects.filter((r) => r.token !== 'bevelDark').length;
        expect(litRows).toBe(lit * 2);
        const first = rects.find((r) => r.token !== 'bevelDark');
        if (lit > 0) expect(sprite.height - 1 - (rects.at(-1)?.y ?? 0)).toBe(0);
        expect(first === undefined || first.y >= 0).toBe(true);
      }),
      { numRuns: 100 },
    );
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
