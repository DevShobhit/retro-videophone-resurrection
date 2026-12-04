import fc from 'fast-check';
import { beforeEach, describe, expect, it } from 'vitest';
import { createPhoneBook, type PhoneBookStore } from '../phone-book/idb-store';
import type { Contact } from '../phone-book/validation';
import type { PendingAlert } from '../session/caller-id';
import { useCallerIdStore } from './callerIdStore';
import { useChatStore } from './chatStore';
import { createPhoneBookStore } from './phoneBookStore';
import { DEFAULT_SETTINGS, useSettingsStore } from './settingsStore';

beforeEach(() => {
  localStorage.clear();
  useSettingsStore.getState().reset();
  useChatStore.getState().clear();
});

describe('settingsStore theme and audio settings', () => {
  it('defaults to the classic theme, 0 dB gains, and PTT off', () => {
    expect(DEFAULT_SETTINGS).toMatchObject({ theme: 'classic', outputGainDb: 0, micGainDb: 0, pttMode: false });
  });
  it('applies data-theme on the document root, persists it, and ignores invalid ids', () => {
    expect(document.documentElement.getAttribute('data-theme')).toBe('classic');
    useSettingsStore.getState().setTheme('halloween');
    expect(document.documentElement.getAttribute('data-theme')).toBe('halloween');
    expect(JSON.parse(localStorage.getItem('rvr.settings') ?? '{}').state.theme).toBe('halloween');
    useSettingsStore.getState().setTheme('bogus' as never);
    expect(useSettingsStore.getState().theme).toBe('classic');
    expect(document.documentElement.getAttribute('data-theme')).toBe('classic');
  });
  it('clamps gains to +10..-30 dB and derives volume from the output gain', () => {
    fc.assert(
      fc.property(fc.integer({ min: -100, max: 100 }), (db) => {
        const s = useSettingsStore.getState();
        s.setOutputGainDb(db);
        s.setMicGainDb(db);
        const st = useSettingsStore.getState();
        const c = Math.min(10, Math.max(-30, db));
        expect(st.outputGainDb).toBe(c);
        expect(st.micGainDb).toBe(c);
        expect(st.volume).toBeCloseTo(Math.min(1, 10 ** (c / 20)), 10);
      }),
      { numRuns: 100 },
    );
  });
  it('keeps outputGainDb in step with setVolume and toggles PTT', () => {
    useSettingsStore.getState().setVolume(0.5);
    expect(useSettingsStore.getState().outputGainDb).toBeCloseTo(-6.02, 1);
    useSettingsStore.getState().setPttMode(true);
    expect(useSettingsStore.getState().pttMode).toBe(true);
  });
});
describe('settingsStore', () => {
  it('starts with the specified defaults (10.5, 11.5, 8.3)', () => {
    const s = useSettingsStore.getState();
    expect(s.colorMode).toBe('Grayscale_4bit');
    expect(s.compressionProfile).toBe('Standard');
    expect(s.picture).toEqual({ brightness: 50, contrast: 50, saturation: 50 });
  });

  it('accepts picture values 0..100 and rejects others, keeping the previous value (8.2)', () => {
    fc.assert(
      fc.property(fc.integer({ min: -300, max: 300 }), (v) => {
        useSettingsStore.getState().reset();
        const r = useSettingsStore.getState().setPictureField('brightness', v);
        const inRange = v >= 0 && v <= 100;
        expect(r.ok).toBe(inRange);
        expect(useSettingsStore.getState().picture.brightness).toBe(inRange ? v : 50);
      }),
      { numRuns: 100 },
    );
  });

  it('rejects saturation in grayscale and resets picture (8.3, 8.4)', () => {
    const s = useSettingsStore.getState();
    expect(s.setPictureField('saturation', 10)).toEqual({ ok: false, error: 'DISABLED' });
    s.setColorMode('Color_24bit');
    expect(s.setPictureField('saturation', 10).ok).toBe(true);
    s.resetPicture();
    expect(useSettingsStore.getState().picture.saturation).toBe(50);
  });

  it('validates transmission and keeps the previous pair on rejection (9.1, 9.2)', () => {
    const s = useSettingsStore.getState();
    expect(s.setTransmission(30, 2000).ok).toBe(true);
    expect(s.setTransmission(31, 100)).toEqual({ ok: false, error: 'FPS_RANGE' });
    expect(s.setTransmission(10, 15)).toEqual({ ok: false, error: 'BITRATE_RANGE' });
    expect(useSettingsStore.getState()).toMatchObject({ fps: 30, kbps: 2000 });
  });

  it('restricts View_Mode to Authentic_Only while restoration is disabled (18.5)', () => {
    const s = useSettingsStore.getState();
    s.setViewMode('Side_By_Side');
    expect(useSettingsStore.getState().viewMode).toBe('Authentic_Only');
    s.setRestorationEnabled(true);
    s.setViewMode('Side_By_Side');
    expect(useSettingsStore.getState().viewMode).toBe('Side_By_Side');
    s.setRestorationEnabled(false);
    expect(useSettingsStore.getState().viewMode).toBe('Authentic_Only');
  });

  it('persists preferences to localStorage (21.4)', () => {
    useSettingsStore.getState().setMuted(true);
    expect(JSON.parse(localStorage.getItem('rvr.settings') ?? '{}').state.muted).toBe(true);
  });

  it('clamps volume to 0..1', () => {
    useSettingsStore.getState().setVolume(5);
    expect(useSettingsStore.getState().volume).toBe(1);
    expect(DEFAULT_SETTINGS.volume).toBe(1);
  });
});

describe('chatStore', () => {
  const draft = { sender: 'me', text: 'hi', timestamp: 0, visibility: { kind: 'Public' } as const };

  it('stores sent messages and rejects over-length ones without transmitting (6.5)', () => {
    let calls = 0;
    const transmit = () => {
      calls += 1;
    };
    expect(useChatStore.getState().send(draft, transmit).kind).toBe('sent');
    expect(useChatStore.getState().send({ ...draft, text: 'x'.repeat(1001) }, transmit).kind).toBe('rejected');
    expect(calls).toBe(1);
    expect(useChatStore.getState().messages).toHaveLength(1);
  });

  it('marks a failed transmit as Undelivered (6.4)', () => {
    useChatStore.getState().send(draft, () => false);
    expect(useChatStore.getState().messages[0]?.status).toBe('Undelivered');
  });

  it('ignores a duplicate received message id', () => {
    const msg = { ...draft, id: 'r1', status: 'Sent' as const };
    useChatStore.getState().receive(msg);
    useChatStore.getState().receive(msg);
    expect(useChatStore.getState().messages).toHaveLength(1);
  });
});

function memoryStore(): PhoneBookStore {
  let contacts: Contact[] = [];
  return {
    list: async () => contacts,
    put: async (c) => {
      contacts = [...contacts.filter((x) => x.participantId !== c.participantId), c];
    },
    delete: async (a) => {
      contacts = contacts.filter((x) => x.participantId !== a);
    },
    replace: async (old, c) => {
      contacts = [...contacts.filter((x) => x.participantId !== old), c];
    },
    recordMissedCall: async () => {},
    listMissedCalls: async () => [],
  };
}

describe('phoneBookStore', () => {
  it('adds, rejects duplicates and empties, edits and removes (19.1, 19.2, 19.5, 19.6)', async () => {
    const store = createPhoneBookStore(createPhoneBook(memoryStore()));
    const s = store.getState();
    await s.load();
    expect(await s.add({ name: 'Ann', participantId: 'a-x' })).toBeNull();
    expect(await s.add({ name: 'Bob', participantId: 'a-x' })).toBe('DUPLICATE');
    expect(await s.add({ name: '', participantId: 'b-x' })).toBe('EMPTY');
    expect(await s.edit('a-x', { name: 'Ann B', participantId: 'c-x' })).toBeNull();
    expect(store.getState().contacts).toEqual([{ name: 'Ann B', participantId: 'c-x' }]);
    await s.remove('c-x');
    expect(store.getState().contacts).toEqual([]);
  });

  it('reports a persistence failure and keeps the list', async () => {
    const failing = { ...memoryStore(), put: async () => Promise.reject(new Error('disk full')) };
    const store = createPhoneBookStore(createPhoneBook(failing));
    await store.getState().add({ name: 'A', participantId: 'a' });
    expect(store.getState().persistError).toBe('disk full');
    expect(store.getState().contacts).toEqual([]);
  });
});

describe('callerIdStore', () => {
  it('tracks shown and dismissed alerts', () => {
    const alert = { sessionId: 's', state: 'Ringing' } as unknown as PendingAlert;
    const { showCallerIdAlert, dismissCallerIdAlert } = useCallerIdStore.getState();
    showCallerIdAlert('Ann', alert);
    expect(useCallerIdStore.getState().alerts).toEqual([alert]);
    dismissCallerIdAlert?.(alert);
    expect(useCallerIdStore.getState().alerts).toEqual([]);
  });
});
