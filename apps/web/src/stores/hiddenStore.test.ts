import { createStore } from 'zustand/vanilla';
import { beforeEach, describe, expect, it } from 'vitest';
import { useSettingsStore } from './settingsStore';
import { hiddenStore } from './hiddenStore';
import { installRemoteWindowBridge } from './remoteWindowBridge';
import { installViewModeBridge } from './viewModeBridge';
import { participantSelectionStore } from './participantSelectionStore';
import { useLayoutStore } from '../windows/layoutStore';

beforeEach(() => {
  localStorage.clear();
  useSettingsStore.getState().reset();
  useLayoutStore.getState().reset();
  hiddenStore.getState().clear();
  participantSelectionStore.getState().select(null);
});

describe('hiddenStore (Requirements 3.1, 3.2, 3.7, 3.10, 3.11)', () => {
  it('hide, show and toggle update the set', () => {
    const h = hiddenStore.getState();
    h.hide('a');
    expect(hiddenStore.getState().isHidden('a')).toBe(true);
    hiddenStore.getState().toggle('a');
    expect(hiddenStore.getState().isHidden('a')).toBe(false);
    hiddenStore.getState().toggle('a');
    hiddenStore.getState().clear();
    expect(hiddenStore.getState().hidden.size).toBe(0);
  });
  it('is not persisted', () => {
    hiddenStore.getState().hide('a');
    expect(JSON.stringify(Object.entries(localStorage))).not.toContain('"a"');
    expect(localStorage.getItem('rvr.hidden')).toBeNull();
  });
  it('closes remote and restored when hidden and reopens remote when shown', () => {
    useLayoutStore.getState().openRemoteWindow();
    useLayoutStore.getState().openWindow('restored');
    hiddenStore.getState().hide('a');
    expect(useLayoutStore.getState().open).not.toContain('remote');
    expect(useLayoutStore.getState().open).not.toContain('restored');
    hiddenStore.getState().show('a');
    expect(useLayoutStore.getState().open).toContain('remote');
  });
  it('applyViewMode keeps remote and restored closed while hidden', () => {
    useLayoutStore.getState().openRemoteWindow();
    hiddenStore.getState().hide('a');
    for (const m of ['Side_By_Side', 'Restored_Only', 'Authentic_Only'] as const) {
      useLayoutStore.getState().applyViewMode(m);
      expect(useLayoutStore.getState().open).not.toContain('remote');
      expect(useLayoutStore.getState().open).not.toContain('restored');
    }
    expect(hiddenStore.getState().isHidden('a')).toBe(true);
  });
  it('after the call ends no view mode reopens the remote or restored window (Requirement 2.3)', () => {
    const s = createStore<{ callState: string }>(() => ({ callState: 'Active' }));
    const stop = installRemoteWindowBridge(s as unknown as Parameters<typeof installRemoteWindowBridge>[0]);
    useSettingsStore.getState().setRestorationEnabled(true);
    const stopModes = installViewModeBridge();
    useSettingsStore.getState().setViewMode('Side_By_Side');
    expect(useLayoutStore.getState().open).toEqual(expect.arrayContaining(['remote', 'restored']));
    s.setState({ callState: 'Closed' });
    expect(useLayoutStore.getState().open).not.toContain('remote');
    expect(useLayoutStore.getState().open).not.toContain('restored');
    for (const m of ['Side_By_Side', 'Restored_Only', 'Authentic_Only'] as const) {
      useLayoutStore.getState().applyViewMode(m);
      expect(useLayoutStore.getState().open).not.toContain('remote');
      expect(useLayoutStore.getState().open).not.toContain('restored');
    }
    stopModes();
    stop();
  });
  it('showing re-applies the saved view mode', () => {
    useLayoutStore.getState().openRemoteWindow();
    useSettingsStore.setState({ viewMode: 'Side_By_Side' });
    hiddenStore.getState().hide('a');
    hiddenStore.getState().show('a');
    expect(useLayoutStore.getState().open).toEqual(expect.arrayContaining(['remote', 'restored']));
  });
  it('the remote bridge clears hidden state when the call leaves Active', () => {
    const s = createStore<{ callState: string }>(() => ({ callState: 'Active' }));
    const stop = installRemoteWindowBridge(s as unknown as Parameters<typeof installRemoteWindowBridge>[0]);
    hiddenStore.getState().hide('a');
    s.setState({ callState: 'Closed' });
    expect(hiddenStore.getState().hidden.size).toBe(0);
    stop();
  });
});

describe('participantSelectionStore', () => {
  it('selects and deselects', () => {
    participantSelectionStore.getState().select('p');
    expect(participantSelectionStore.getState().selected).toBe('p');
    participantSelectionStore.getState().select(null);
    expect(participantSelectionStore.getState().selected).toBeNull();
  });
});
