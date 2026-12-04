import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import fc from 'fast-check';
import { useState } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MenuBar } from './MenuBar';
import {
  ACTION_HANG_UP,
  ACTION_THEME_TOGGLE,
  buildMenus,
  openAction,
  viewModeAction,
  type MenuState,
} from './menuModel';

afterEach(cleanup);

const base: MenuState = {
  openWindows: ['video', 'remote', 'audio', 'talk', 'participants'],
  theme: 'classic',
  viewMode: 'Authentic_Only',
  restorationEnabled: false,
  hasSession: false,
  matchedFrame: false,
  demo: false,
};
const find = (s: MenuState, menu: string, id: string) =>
  buildMenus(s)
    .menus.find((m) => m.id === menu)!
    .items.find((i) => i.id === id)!;

describe('buildMenus', () => {
  it('lists the four menus and the theme item', () => {
    const m = buildMenus(base);
    expect(m.menus.map((x) => x.label)).toEqual(['File', 'Edit', 'Conference', 'Participants']);
    expect(m.themeItem.label).toBe('Theme: Classic');
    expect(buildMenus({ ...base, theme: 'halloween' }).themeItem.label).toBe('Theme: Halloween');
    expect(m.themeItem.action).toBe(ACTION_THEME_TOGGLE);
  });
  it('disables Hang Up without a session and explains why', () => {
    const off = find(base, 'file', 'file.hangup');
    expect(off.enabled).toBe(false);
    expect(off.description).toBeTruthy();
    expect(find({ ...base, hasSession: true }, 'file', 'file.hangup').enabled).toBe(true);
  });
  it('enables only Authentic Only when restoration is disabled', () => {
    expect(find(base, 'conference', 'conf.view.Authentic_Only').enabled).toBe(true);
    expect(find(base, 'conference', 'conf.view.Side_By_Side').enabled).toBe(false);
    expect(find(base, 'conference', 'conf.view.Restored_Only').description).toBeTruthy();
    expect(find({ ...base, restorationEnabled: true, hasSession: true }, 'conference', 'conf.view.Restored_Only').enabled).toBe(true);
  });
  it('enables Side By Side and Restored Only only with restoration and a call', () => {
    const on = { ...base, restorationEnabled: true };
    const noCall = find(on, 'conference', 'conf.view.Side_By_Side');
    expect(noCall.enabled).toBe(false);
    expect(noCall.description).toBe('Available during a call');
    expect(find({ ...on, hasSession: true }, 'conference', 'conf.view.Restored_Only').enabled).toBe(true);
    expect(find({ ...base, hasSession: true }, 'conference', 'conf.view.Side_By_Side').enabled).toBe(false);
    expect(find(on, 'conference', 'conf.view.Authentic_Only').enabled).toBe(true);
  });
  it('labels the local video toggle and disables Restored Window outside a call', () => {
    expect(find(base, 'participants', 'part.video').label).toBe('Local Video Window');
    expect(find(base, 'participants', 'part.video').action).toBe('window.toggle:video');
    const r = find(base, 'participants', 'part.restored');
    expect(r.enabled).toBe(false);
    expect(r.description).toBe('Available during a call');
    expect(find({ ...base, hasSession: true }, 'participants', 'part.restored').enabled).toBe(true);
  });
  it('reflects open windows in checkbox state', () => {
    expect(find(base, 'participants', 'part.audio').checked).toBe(true);
    expect(find(base, 'participants', 'part.restored').checked).toBe(false);
    expect(find({ ...base, openWindows: new Set(['remote']) }, 'participants', 'part.video').checked).toBe(false);
  });
  it('property: ids are unique, actions are strings, checked only on checkbox/radio', () => {
    const states = fc.record({
      openWindows: fc.subarray(['video', 'remote', 'restored', 'audio', 'talk', 'participants'] as const),
      theme: fc.constantFrom('classic', 'halloween'),
      viewMode: fc.constantFrom('Authentic_Only', 'Side_By_Side', 'Restored_Only'),
      restorationEnabled: fc.boolean(),
      hasSession: fc.boolean(),
      matchedFrame: fc.boolean(),
      demo: fc.boolean(),
    });
    fc.assert(
      fc.property(states, (s) => {
        const { menus, themeItem } = buildMenus(s as MenuState);
        const items = [...menus.flatMap((x) => x.items), themeItem];
        expect(new Set(items.map((i) => i.id)).size).toBe(items.length);
        for (const i of items) {
          if (i.kind === 'action' || i.kind === 'separator' || i.kind === 'heading') expect(i.checked).toBeUndefined();
          if (i.kind !== 'separator' && i.kind !== 'heading') expect(i.action).not.toBe('');
        }
        const radios = menus.find((x) => x.id === 'conference')!.items.filter((i) => i.kind === 'radio');
        expect(radios.filter((r) => r.checked)).toHaveLength(1);
      }),
      { numRuns: 100 },
    );
  });
});

describe('Hide_Show_Item', () => {
  const item = (s: Partial<MenuState>) => find({ ...base, hasSession: true, ...s }, 'participants', 'part.hideShow');
  it('is disabled with a description when no participant is selected', () => {
    const i = item({ selectedParticipantHidden: null });
    expect(i.enabled).toBe(false);
    expect(i.description).toBe('Select a participant first');
  });
  it('is disabled without a call', () => {
    const i = find({ ...base, selectedParticipantHidden: false }, 'participants', 'part.hideShow');
    expect(i.enabled).toBe(false);
    expect(i.description).toBe('Available during a call');
  });
  it('reads Hide Video / Show Video with a named accessible label', () => {
    const hide = item({ selectedParticipantHidden: false, selectedParticipantName: 'Ann' });
    expect([hide.label, hide.ariaLabel, hide.enabled]).toEqual(['Hide Video', 'Hide video of Ann', true]);
    const show = item({ selectedParticipantHidden: true, selectedParticipantName: 'Ann' });
    expect([show.label, show.ariaLabel]).toEqual(['Show Video', 'Show video of Ann']);
  });
});
describe('MenuBar', () => {
  const setup = (state: Partial<MenuState> = {}) => {
    const onAction = vi.fn();
    render(<MenuBar state={{ ...base, ...state }} onAction={onAction} />);
    return onAction;
  };
  const key = (el: Element, k: string) => fireEvent.keyDown(el, { key: k });

  it('exposes menubar semantics with accessible names', () => {
    setup();
    const bar = screen.getByRole('menubar', { name: 'Menu bar' });
    expect(within(bar).getAllByRole('menuitem').map((e) => e.textContent)).toEqual([
      'File',
      'Edit',
      'Conference',
      'Participants',
      'Theme: Classic',
    ]);
    expect(screen.getByRole('menuitem', { name: 'File' }).getAttribute('aria-haspopup')).toBe('menu');
  });
  it('opens with Down, navigates, and activates with Enter', () => {
    const onAction = setup();
    const file = screen.getByRole('menuitem', { name: 'File' });
    file.focus();
    key(file, 'ArrowDown');
    const menu = screen.getByRole('menu', { name: 'File' });
    expect(document.activeElement).toBe(within(menu).getByRole('menuitem', { name: 'Connect...' }));
    key(document.activeElement!, 'ArrowDown');
    expect(document.activeElement).toBe(within(menu).getByRole('menuitem', { name: 'Phone Book...' }));
    key(document.activeElement!, 'Enter');
    expect(onAction).toHaveBeenCalledWith(openAction('phonebook'));
    expect(screen.queryByRole('menu')).toBeNull();
    expect(document.activeElement).toBe(file);
  });
  it('wraps Up/Down and keeps disabled items focusable but inert', () => {
    const onAction = setup();
    const file = screen.getByRole('menuitem', { name: 'File' });
    file.focus();
    key(file, 'ArrowDown');
    key(document.activeElement!, 'ArrowUp');
    const hang = screen.getByRole('menuitem', { name: 'Hang Up' });
    expect(document.activeElement).toBe(hang);
    expect(hang.getAttribute('aria-disabled')).toBe('true');
    expect(hang.getAttribute('aria-description')).toBeTruthy();
    key(hang, ' ');
    expect(onAction).not.toHaveBeenCalled();
    key(hang, 'ArrowDown');
    expect(document.activeElement).toBe(screen.getByRole('menuitem', { name: 'Connect...' }));
    key(document.activeElement!, 'ArrowUp');
    expect(document.activeElement).toBe(hang);
  });
  it('moves between menus with Left/Right and closes on Escape', () => {
    setup();
    const file = screen.getByRole('menuitem', { name: 'File' });
    act(() => file.focus());
    key(file, 'ArrowDown');
    key(document.activeElement!, 'ArrowRight');
    expect(screen.getByRole('menu', { name: 'Edit' })).toBeTruthy();
    key(document.activeElement!, 'ArrowLeft');
    expect(screen.getByRole('menu', { name: 'File' })).toBeTruthy();
    key(document.activeElement!, 'ArrowRight');
    key(document.activeElement!, 'ArrowRight');
    key(document.activeElement!, 'ArrowRight');
    expect(screen.getByRole('menu', { name: 'Participants' })).toBeTruthy();
    key(document.activeElement!, 'Escape');
    expect(screen.queryByRole('menu')).toBeNull();
    expect(document.activeElement).toBe(screen.getByRole('menuitem', { name: 'Participants' }));
  });
  it('uses menuitemradio and menuitemcheckbox roles with checked state', () => {
    const onAction = setup({ restorationEnabled: true, hasSession: true });
    const conf = screen.getByRole('menuitem', { name: 'Conference' });
    fireEvent.pointerDown(conf);
    expect(screen.getByRole('menuitemradio', { name: /Authentic Only/ }).getAttribute('aria-checked')).toBe('true');
    expect(screen.getByRole('menuitemcheckbox', { name: /Matched Frame/ }).getAttribute('aria-checked')).toBe('false');
    fireEvent.click(screen.getByRole('menuitemradio', { name: /Side By Side/ }));
    expect(onAction).toHaveBeenCalledWith(viewModeAction('Side_By_Side'));
  });
  it('Participants menu shows window checkboxes', () => {
    setup();
    fireEvent.pointerDown(screen.getByRole('menuitem', { name: 'Participants' }));
    expect(screen.getByRole('menuitemcheckbox', { name: /Audio/ }).getAttribute('aria-checked')).toBe('true');
    expect(screen.getByRole('menuitemcheckbox', { name: /Restored Window/ }).getAttribute('aria-checked')).toBe('false');
  });
  it('theme item reports the toggle action and the label follows the state', () => {
    function Host() {
      const [theme, setTheme] = useState<'classic' | 'halloween'>('classic');
      return (
        <MenuBar
          state={{ ...base, theme }}
          onAction={(a) => a === ACTION_THEME_TOGGLE && setTheme((t) => (t === 'classic' ? 'halloween' : 'classic'))}
        />
      );
    }
    render(<Host />);
    const t = screen.getByRole('menuitem', { name: 'Theme: Classic' });
    act(() => t.focus());
    key(t, 'Enter');
    expect(screen.getByRole('menuitem', { name: 'Theme: Halloween' })).toBeTruthy();
    fireEvent.click(screen.getByRole('menuitem', { name: 'Theme: Halloween' }));
    expect(screen.getByRole('menuitem', { name: 'Theme: Classic' })).toBeTruthy();
  });
  it('hang up fires when a session exists', () => {
    const onAction = setup({ hasSession: true });
    fireEvent.pointerDown(screen.getByRole('menuitem', { name: 'File' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Hang Up' }));
    expect(onAction).toHaveBeenCalledWith(ACTION_HANG_UP);
  });
});

describe('Demo label and Demo Mode item', () => {
  it('shows the Demo label only while Demo Mode is on', () => {
    expect(buildMenus(base).demoLabel).toBeNull();
    expect(buildMenus({ ...base, demo: true }).demoLabel).toBe('Demo');
    const { rerender } = render(<MenuBar state={base} onAction={vi.fn()} />);
    expect(screen.queryByTestId('demo-label')).toBeNull();
    rerender(<MenuBar state={{ ...base, demo: true }} onAction={vi.fn()} />);
    expect(screen.getByTestId('demo-label').textContent).toBe('Demo');
  });
  it('lists Connect and a Demo Mode checkbox in the File menu', () => {
    expect(find(base, 'file', 'file.connect').action).toBe('file.connect');
    const demo = find({ ...base, demo: true }, 'file', 'demo.toggle');
    expect(demo.kind).toBe('checkbox');
    expect(demo.checked).toBe(true);
  });
});

describe('Edit menu source items', () => {
  it('enables both items outside Demo Mode', () => {
    expect(find(base, 'edit', 'edit.useFile').label).toBe('Use Video File...');
    expect(find(base, 'edit', 'edit.useFile').enabled).toBe(true);
    expect(find(base, 'edit', 'edit.useCamera').label).toBe('Use Camera and Microphone');
    expect(find(base, 'edit', 'edit.useCamera').enabled).toBe(true);
  });
  it('disables Use Video File in Demo Mode with a description', () => {
    const item = find({ ...base, demo: true }, 'edit', 'edit.useFile');
    expect(item.enabled).toBe(false);
    expect(item.description).toBe('Not available in Demo Mode');
  });
});
