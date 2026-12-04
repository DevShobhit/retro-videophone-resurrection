import fc from 'fast-check';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { clipStore } from '../stores/clipStore';
import { dialogStore } from '../stores/dialogStore';
import { demoStore } from '../stores/demoStore';
import { hiddenStore } from '../stores/hiddenStore';
import { participantSelectionStore } from '../stores/participantSelectionStore';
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
/** Actions of every non-separator item. `demo.clip:<id>` actions are dispatched by prefix, not listed. */
const actionsOf = (s: MenuState): string[] => {
  const { menus, themeItem } = buildMenus(s);
  return [...menus.flatMap((m) => m.items), themeItem]
    .filter((i) => i.kind !== 'separator' && i.kind !== 'heading' && !i.action.startsWith('demo.clip:'))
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
    const produced = new Set(actionsOf({ ...base, demo: true }));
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
          // The Demo Clip group (and its Info action) exists only while Demo Mode is on.
          const got = new Set(actionsOf(s as MenuState));
          for (const a of got) expect(expected.has(a)).toBe(true);
          if (s.demo) expect(got).toEqual(expected);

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
    useLayoutStore.getState().openRemoteWindow();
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
  it('Local Video Window toggles only the local video', () => {
    const ctx = { hangUp: vi.fn() };
    const before = useLayoutStore.getState().open.includes('remote');
    dispatchMenuAction(toggleAction('video'), ctx);
    expect(useLayoutStore.getState().open).not.toContain('video');
    expect(useLayoutStore.getState().open.includes('remote')).toBe(before);
  });
  it('Side_By_Side and Restored_Only do nothing without a session', () => {
    useSettingsStore.getState().setRestorationEnabled(true);
    const ctx = { hangUp: vi.fn(), hasSession: () => false };
    dispatchMenuAction(viewModeAction('Side_By_Side'), ctx);
    expect(useSettingsStore.getState().viewMode).toBe('Authentic_Only');
    expect(useLayoutStore.getState().open).not.toContain('restored');
    dispatchMenuAction(viewModeAction('Authentic_Only'), ctx);
    expect(useSettingsStore.getState().viewMode).toBe('Authentic_Only');
  });
  it('Demo Clip actions select the remote clip and open the info window', () => {
    clipStore.getState().reset();
    clipStore.getState().set({
      status: 'ready',
      entries: [{ id: 'a', title: 'A', file: 'a.webm', license: 'CC0-1.0', attribution_text: 'x', source_url: 'u', duration: 20 }],
    });
    dispatchMenuAction('demo.clip:a', { hangUp: vi.fn() });
    expect(clipStore.getState().remoteId).toBe('a');
    dispatchMenuAction('window.open:clipinfo', { hangUp: vi.fn() });
    expect(useLayoutStore.getState().open).toContain('clipinfo');
    clipStore.getState().reset();
  });
  it('ignores unknown action ids', () => {
    expect(() => dispatchMenuAction('nope', { hangUp: vi.fn() })).not.toThrow();
  });
});
describe('part.hideShow', () => {
  beforeEach(() => {
    hiddenStore.getState().clear();
    participantSelectionStore.setState({ selected: null });
  });
  it('toggles the selected participant, falling back to the only participant', () => {
    const ctx = { hangUp: vi.fn(), onlyParticipantId: () => 'only' };
    dispatchMenuAction('part.hideShow', ctx);
    expect(hiddenStore.getState().isHidden('only')).toBe(true);
    participantSelectionStore.setState({ selected: 'sel' });
    dispatchMenuAction('part.hideShow', ctx);
    expect(hiddenStore.getState().isHidden('sel')).toBe(true);
    dispatchMenuAction('part.hideShow', ctx);
    expect(hiddenStore.getState().isHidden('sel')).toBe(false);
  });
  it('does nothing without a participant or a call', () => {
    dispatchMenuAction('part.hideShow', { hangUp: vi.fn() });
    participantSelectionStore.setState({ selected: 'x' });
    dispatchMenuAction('part.hideShow', { hangUp: vi.fn(), hasSession: () => false });
    expect(hiddenStore.getState().hidden.size).toBe(0);
  });
});

describe('Edit menu source items', () => {
  it('dispatches Use Video File and Use Camera to the context handlers', () => {
    const useVideoFile = vi.fn();
    const useCamera = vi.fn();
    const ctx = { hangUp: vi.fn(), useVideoFile, useCamera };
    dispatchMenuAction('edit.useFile', ctx);
    expect(useVideoFile).toHaveBeenCalledOnce();
    expect(useCamera).not.toHaveBeenCalled();
    dispatchMenuAction('edit.useCamera', ctx);
    expect(useCamera).toHaveBeenCalledOnce();
  });
});
