import fc from 'fast-check';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { dialogStore } from '../stores/dialogStore';
import { demoStore } from '../stores/demoStore';
import { useSettingsStore } from '../stores/settingsStore';
import { useLayoutStore } from '../windows/layoutStore';
import { dispatchMenuAction, menuActions } from './menuActions';
import { buildMenus, openAction, toggleAction, viewModeAction, type MenuState } from './menuModel';
const base: MenuState = {
  openWindows: [],
  theme: 'classic',
  viewMode: 'Authentic_Only',
  restorationEnabled: true,
  hasSession: true,
  matchedFrame: false,
  demo: false,
};
const actionsOf = (s: MenuState): string[] => {
  const { menus, themeItem } = buildMenus(s);
  return [...menus.flatMap((m) => m.items), themeItem]
    .filter((i) => i.kind !== 'separator')
    .map((i) => i.action);
};
beforeEach(() => {
  useLayoutStore.getState().reset();
  useSettingsStore.getState().reset();
  dialogStore.setState({ connectOpen: false });
  demoStore.setState({ enabled: false });
});
describe('menuActions', () => {
  it('has exactly one handler for every action the menu model produces', () => {
    const produced = new Set(actionsOf(base));
    expect(new Set(Object.keys(menuActions))).toEqual(produced);
  });
  it('property: the action set does not depend on the menu state', () => {
    const expected = new Set(Object.keys(menuActions));
    fc.assert(
      fc.property(
        fc.record({
          openWindows: fc.subarray(['video', 'remote', 'restored', 'audio', 'talk'] as const),
          theme: fc.constantFrom('classic', 'halloween'),
          viewMode: fc.constantFrom('Authentic_Only', 'Side_By_Side', 'Restored_Only'),
          restorationEnabled: fc.boolean(),
          hasSession: fc.boolean(),
          matchedFrame: fc.boolean(),
          demo: fc.boolean(),
        }),
        (s) => {
          expect(new Set(actionsOf(s as MenuState))).toEqual(expected);
        },
      ),
      { numRuns: 100 },
    );
  });
  it('File > Connect opens the Connect dialog state', () => {
    dispatchMenuAction('file.connect', { hangUp: vi.fn() });
    expect(dialogStore.getState().connectOpen).toBe(true);
  });
  it('Demo Mode and Hang Up reach their targets', () => {
    const hangUp = vi.fn();
    dispatchMenuAction('demo.toggle', { hangUp });
    expect(demoStore.getState().enabled).toBe(true);
    dispatchMenuAction('session.hangUp', { hangUp });
    expect(hangUp).toHaveBeenCalledTimes(1);
  });
  it('theme.toggle flips the persisted theme', () => {
    dispatchMenuAction('theme.toggle', { hangUp: vi.fn() });
    expect(useSettingsStore.getState().theme).toBe('halloween');
    dispatchMenuAction('theme.toggle', { hangUp: vi.fn() });
    expect(useSettingsStore.getState().theme).toBe('classic');
  });
  it('opens a secondary window and toggles a Participants window', () => {
    dispatchMenuAction(openAction('phonebook'), { hangUp: vi.fn() });
    expect(useLayoutStore.getState().open).toContain('phonebook');
    dispatchMenuAction(toggleAction('audio'), { hangUp: vi.fn() });
    expect(useLayoutStore.getState().open).not.toContain('audio');
    dispatchMenuAction(toggleAction('audio'), { hangUp: vi.fn() });
    expect(useLayoutStore.getState().open).toContain('audio');
  });
  it('view modes set the settings and the window set in one step', () => {
    useSettingsStore.getState().setRestorationEnabled(true);
    const ctx = { hangUp: vi.fn() };
    dispatchMenuAction(viewModeAction('Side_By_Side'), ctx);
    expect(useSettingsStore.getState().viewMode).toBe('Side_By_Side');
    expect(useLayoutStore.getState().open).toEqual(expect.arrayContaining(['remote', 'restored']));
    dispatchMenuAction(viewModeAction('Restored_Only'), ctx);
    expect(useLayoutStore.getState().layout.remote.collapsed).toBe(true);
    dispatchMenuAction(viewModeAction('Authentic_Only'), ctx);
    expect(useLayoutStore.getState().open).not.toContain('restored');
    expect(useLayoutStore.getState().layout.remote.collapsed).toBeFalsy();
  });
  it('ignores unknown action ids', () => {
    expect(() => dispatchMenuAction('nope', { hangUp: vi.fn() })).not.toThrow();
  });
});
