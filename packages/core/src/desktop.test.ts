import { describe, expect, it } from 'vitest';
import type { ChatMessage } from './chat';
import {
  DESKTOP,
  KEYBOARD_STEP,
  MAC_LAYOUT_STORAGE_KEY,
  MAC_WINDOW_IDS,
  MENU_BAR_HEIGHT,
  TITLE_BAR_HEIGHT,
  cascade,
  chooseScale,
  dbToGain,
  defaultMacLayout,
  defaultOpenWindows,
  desktopOrigin,
  filterChat,
  loadMacLayout,
  participantRows,
  reflectorMessage,
  saveMacLayout,
  statusStrips,
  toClient,
  toDesktop,
  toggleZoom,
  transmitting,
  visibleHeight,
  windowTitle,
  windowsForViewMode,
  type MacWindowId,
} from './desktop';
import { LAYOUT_STORAGE_KEY, saveLayout, DEFAULT_LAYOUT } from './theme';

describe('scale and pointer mapping', () => {
  it('uses max(1, floor(min(w/640, h/480)))', () => {
    expect(chooseScale(640, 480)).toBe(1);
    expect(chooseScale(1280, 960)).toBe(2);
    expect(chooseScale(1279, 960)).toBe(1);
    expect(chooseScale(1920, 1080)).toBe(2);
    expect(chooseScale(100, 100)).toBe(1);
    expect(chooseScale(0, 0)).toBe(1);
  });
  it('centres the scaled desktop and round-trips pointers', () => {
    const o = desktopOrigin(1920, 1080, 2);
    expect(o).toEqual({ x: 320, y: 60 });
    expect(toDesktop(o.x + 10, o.y + 20, o, 2)).toEqual({ x: 5, y: 10 });
    expect(toClient(5, 10, o, 2)).toEqual({ x: o.x + 10, y: o.y + 20 });
  });
  it('keyboard step is 8 desktop pixels', () => {
    expect(KEYBOARD_STEP).toBe(8);
  });
});

describe('default layout', () => {
  it('matches the steering table exactly', () => {
    const l = defaultMacLayout();
    const r = (id: MacWindowId) => [l[id].x, l[id].y, l[id].width, l[id].height];
    expect(r('video')).toEqual([156, 48, 162, 186]);
    expect(r('remote')).toEqual([397, 58, 162, 186]);
    expect(r('audio')).toEqual([52, 187, 96, 222]);
    expect(r('talk')).toEqual([181, 252, 402, 149]);
    expect(r('participants')).toEqual([331, 292, 204, 82]);
    expect(r('restored')).toEqual([478, 48, 162, 186]);
    expect(defaultOpenWindows()).toEqual(['video', 'remote', 'audio', 'talk', 'participants']);
  });
  it('keeps every window inside the desktop below the menu bar', () => {
    const l = defaultMacLayout();
    for (const id of MAC_WINDOW_IDS) {
      const w = l[id];
      expect(w.x).toBeGreaterThanOrEqual(0);
      expect(w.y).toBeGreaterThanOrEqual(MENU_BAR_HEIGHT);
      expect(w.x + w.width).toBeLessThanOrEqual(DESKTOP.width);
      expect(w.y + w.height).toBeLessThanOrEqual(DESKTOP.height);
    }
  });
  it('cascades from (40,40) in 16 px steps and clamps', () => {
    expect(cascade(0, { width: 100, height: 100 })).toEqual({ x: 40, y: 40 });
    expect(cascade(2, { width: 100, height: 100 })).toEqual({ x: 72, y: 72 });
    expect(cascade(1000, { width: 100, height: 100 })).toEqual({ x: 540, y: 380 });
  });
  it('round-trips through save and load, and ignores the old rvr.layout', () => {
    expect(MAC_LAYOUT_STORAGE_KEY).toBe('rvr.layout.v2');
    expect(LAYOUT_STORAGE_KEY).toBe('rvr.layout');
    const state = {
      layout: { ...defaultMacLayout(), audio: { x: 1, y: 30, width: 96, height: 222, collapsed: true } },
      open: ['audio', 'talk'] as MacWindowId[],
    };
    expect(loadMacLayout(saveMacLayout(state))).toEqual(state);
    const defaults = { layout: defaultMacLayout(), open: defaultOpenWindows() };
    expect(loadMacLayout(saveLayout(DEFAULT_LAYOUT))).toEqual(defaults);
    expect(loadMacLayout(null)).toEqual(defaults);
    expect(loadMacLayout('{nope')).toEqual(defaults);
  });
});

describe('zoom', () => {
  const d = { x: 0, y: 20, width: 100, height: 80, collapsed: false };
  it('collapses a fixed window to the title bar and back', () => {
    const z = { rect: d, previous: null };
    const c = toggleZoom(z, d, false);
    expect(c.rect.collapsed).toBe(true);
    expect(visibleHeight(c.rect)).toBe(TITLE_BAR_HEIGHT);
    expect(toggleZoom(c, d, false).rect).toEqual(d);
  });
  it('toggles a resizable window between default and previous size', () => {
    const r = { x: 10, y: 30, width: 200, height: 150, collapsed: false };
    const a = toggleZoom({ rect: r, previous: null }, d, true);
    expect([a.rect.width, a.rect.height]).toEqual([100, 80]);
    expect(toggleZoom(a, d, true).rect).toEqual(r);
  });
});

describe('view modes', () => {
  const none = new Set<MacWindowId>();
  it('Authentic_Only closes restored', () => {
    const r = windowsForViewMode('Authentic_Only', new Set<MacWindowId>(['restored']));
    expect(r.open.has('restored')).toBe(false);
    expect(r.open.has('remote')).toBe(true);
    expect(r.collapsed.size).toBe(0);
  });
  it('Side_By_Side opens both, nothing collapsed', () => {
    const r = windowsForViewMode('Side_By_Side', none);
    expect([...r.open].sort()).toEqual(['remote', 'restored']);
    expect(r.collapsed.size).toBe(0);
  });
  it('Restored_Only opens restored and collapses remote', () => {
    const r = windowsForViewMode('Restored_Only', none);
    expect(r.open.has('restored')).toBe(true);
    expect([...r.collapsed]).toEqual(['remote']);
  });
  it('is idempotent', () => {
    const once = windowsForViewMode('Restored_Only', none);
    expect(windowsForViewMode('Restored_Only', once.open)).toEqual(once);
  });
});

describe('status strips and titles', () => {
  it('formats the reference strings', () => {
    expect(statusStrips({ fps: 0.5, kbps: 0, fpsCap: 45, kbpsCap: 105, state: 'WAITING' })).toEqual({
      strip1: '.5 fps  *WAITING*  (45 cap)',
      strip2: 'Receiving:  0 Kbps(105 cap)',
    });
  });
  it('shows 0 for missing statistics', () => {
    const s = statusStrips({ state: 'WAITING' });
    expect(s.strip1).toBe('0 fps  *WAITING*  (0 cap)');
    expect(s.strip2).toBe('Receiving:  0 Kbps(0 cap)');
    expect(statusStrips({ fps: 12, kbps: 33.6, state: 'OK', direction: 'sending' }).strip2).toBe(
      'Sending:  34 Kbps(0 cap)',
    );
  });
  it('restored strip 2 shows lag or fallback', () => {
    expect(statusStrips({ state: 'OK', restored: { lagSec: 2.44, fallback: false } }).strip2).toBe('Lag 2.4s');
    expect(statusStrips({ state: 'OK', restored: { lagSec: 2.4, fallback: true } }).strip2).toBe('fallback');
  });
  it('titles use the name or CU-SeeMe User', () => {
    expect(windowTitle('remote', '  Ann ')).toBe('Ann');
    expect(windowTitle('local', null)).toBe('CU-SeeMe User');
    expect(windowTitle('remote', '   ')).toBe('CU-SeeMe User');
    expect(windowTitle('restored', 'Ann')).toBe('Ann (Restored)');
    expect(windowTitle('restored', null)).toBe('CU-SeeMe User (Restored)');
  });
});

describe('participant list', () => {
  it('has no rows and 0 participants when nobody is connected', () => {
    const m = participantRows([]);
    expect(m.groups.map((g) => g.label)).toEqual(['Visible Users (0)', 'Hidden Users (0)', 'Lurkers (0)']);
    expect(m.footer).toBe('0 participants');
  });
  it('pluralises the footer from real participants', () => {
    const a = { id: 'a', displayName: 'Ann', transmittingAudio: true };
    const b = { id: 'b', displayName: 'Bob', transmittingAudio: false };
    expect(participantRows([a]).footer).toBe('1 participant');
    const m = participantRows([a, b]);
    expect(m.footer).toBe('2 participants');
    expect(m.groups[0].label).toBe('Visible Users (2)');
    expect(m.groups[0].rows.map((r) => r.name)).toEqual(['Ann', 'Bob']);
    expect(m.groups[1].rows).toEqual([]);
    expect(m.groups[2].count).toBe(0);
  });
});

describe('chat filter', () => {
  const mk = (id: string, visibility: ChatMessage['visibility']): ChatMessage => ({
    id,
    sender: 's',
    text: id,
    timestamp: 0,
    visibility,
    status: 'Sent',
  });
  const msgs = [mk('1', { kind: 'Public' }), mk('2', { kind: 'Private', target: 'x' }), mk('3', { kind: 'Public' })];
  it('filters by visibility keeping order', () => {
    expect(filterChat(msgs, 'all').map((m) => m.id)).toEqual(['1', '2', '3']);
    expect(filterChat(msgs, 'public').map((m) => m.id)).toEqual(['1', '3']);
    expect(filterChat(msgs, 'private').map((m) => m.id)).toEqual(['2']);
  });
});

describe('audio', () => {
  it('maps dB to gain', () => {
    expect(dbToGain(-30)).toBe(0);
    expect(dbToGain(-100)).toBe(0);
    expect(dbToGain(0)).toBe(1);
    expect(dbToGain(10)).toBeCloseTo(10 ** 0.5, 12);
    expect(dbToGain(50)).toBeCloseTo(10 ** 0.5, 12);
  });
  it('transmits when not muted and (PTT off or held)', () => {
    expect(transmitting({ muted: false, ptt: false, held: false })).toBe(true);
    expect(transmitting({ muted: false, ptt: true, held: false })).toBe(false);
    expect(transmitting({ muted: false, ptt: true, held: true })).toBe(true);
    expect(transmitting({ muted: true, ptt: false, held: true })).toBe(false);
  });
});

describe('reflector message', () => {
  it('handles slot full and 1008', () => {
    expect(reflectorMessage({ kind: 'slot_full' })).toBe('Sorry, maximum number of users exceeded.');
    expect(reflectorMessage({ kind: 'closed', code: 1008, reason: 'duplicate id' })).toBe('duplicate id');
    expect(reflectorMessage({ kind: 'closed', code: 1008, reason: '' })).toBe(
      'The reflector refused the connection.',
    );
    expect(reflectorMessage({ kind: 'closed', code: 1006, reason: 'x' })).toBeNull();
  });
});
