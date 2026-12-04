import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import type { ChatMessage } from './chat';
import {
  KEYBOARD_STEP,
  MAC_LAYOUT_STORAGE_KEY,
  MAC_WINDOW_IDS,
  MENU_BAR_HEIGHT,
  TITLE_BAR_HEIGHT,
  LAYOUT_VERSION,
  MIN_VIEWPORT,
  VU_SEGMENTS,
  cascade,
  desktopArea,
  fitIntoView,
  fitLayout,
  levelToSegments,
  looksLikeIp,
  parsePeerId,
  dbToGain,
  defaultMacLayout,
  defaultOpenWindows,
  filterChat,
  loadMacLayout,
  participantRows,
  reflectorMessage,
  saveMacLayout,
  statusStrips,
  toggleZoom,
  transmitting,
  visibleHeight,
  windowTitle,
  windowsForViewMode,
  type MacWindowId,
} from './desktop';
import { saveLayout, DEFAULT_LAYOUT } from './theme';

describe('desktop area and fit into view', () => {
  it('starts below the 20 px menu bar and honours the minimum viewport', () => {
    expect(desktopArea({ width: 1024, height: 768 })).toEqual({ x: 0, y: 20, width: 1024, height: 748 });
    expect(desktopArea({ width: 100, height: 100 })).toEqual({
      x: 0,
      y: 20,
      width: MIN_VIEWPORT.width,
      height: MIN_VIEWPORT.height - 20,
    });
  });
  it('moves a window into view and shrinks it only when larger than the area', () => {
    const a = desktopArea({ width: 400, height: 300 });
    expect(fitIntoView({ x: 350, y: 10, width: 100, height: 100 }, a)).toEqual({ x: 300, y: 20, width: 100, height: 100 });
    expect(fitIntoView({ x: 0, y: 0, width: 500, height: 400 }, a)).toEqual({ x: 0, y: 20, width: 400, height: 280 });
  });
  it('keeps every fitted rectangle inside the area and is idempotent', () => {
    fc.assert(
      fc.property(
        fc.record({
          x: fc.integer({ min: -2000, max: 2000 }),
          y: fc.integer({ min: -2000, max: 2000 }),
          width: fc.integer({ min: 1, max: 1500 }),
          height: fc.integer({ min: 1, max: 1500 }),
        }),
        fc.integer({ min: 0, max: 3000 }),
        fc.integer({ min: 0, max: 2000 }),
        (r, vw, vh) => {
          const a = desktopArea({ width: vw, height: vh });
          const f = fitIntoView(r, a);
          expect(f.x).toBeGreaterThanOrEqual(a.x);
          expect(f.y).toBeGreaterThanOrEqual(a.y);
          expect(f.x + f.width).toBeLessThanOrEqual(a.x + a.width);
          expect(f.y + f.height).toBeLessThanOrEqual(a.y + a.height);
          expect(f.width).toBe(Math.min(r.width, a.width));
          expect(fitIntoView(f, a)).toEqual(f);
        },
      ),
      { numRuns: 100 },
    );
  });
  it('fitLayout fits all windows and leaves the input unchanged', () => {
    const l = defaultMacLayout();
    const copy = structuredClone(l);
    const a = desktopArea({ width: 320, height: 240 });
    const f = fitLayout(l, a);
    expect(l).toEqual(copy);
    for (const id of MAC_WINDOW_IDS) {
      expect(f[id].x + f[id].width).toBeLessThanOrEqual(a.width);
      expect(f[id].y).toBeGreaterThanOrEqual(a.y);
    }
    expect(fitLayout(l, desktopArea({ width: 1024, height: 768 }))).toEqual(l);
  });
  it('keyboard step is 8 pixels', () => {
    expect(KEYBOARD_STEP).toBe(8);
  });
});

describe('default layout', () => {
  it('matches the steering table exactly', () => {
    const l = defaultMacLayout();
    const r = (id: MacWindowId) => [l[id].x, l[id].y, l[id].width, l[id].height];
    expect(r('video')).toEqual([128, 36, 162, 186]);
    expect(r('remote')).toEqual([306, 36, 162, 186]);
    expect(r('audio')).toEqual([16, 36, 96, 222]);
    expect(r('talk')).toEqual([128, 238, 402, 149]);
    expect(r('participants')).toEqual([546, 238, 204, 82]);
    expect(defaultOpenWindows()).toEqual(['video', 'audio', 'talk', 'participants']);
  });
  it('has no overlapping default windows', () => {
    const l = defaultMacLayout();
    const ids = defaultOpenWindows();
    for (const a of ids)
      for (const b of ids) {
        if (a >= b) continue;
        const A = l[a];
        const B = l[b];
        const apart =
          A.x + A.width <= B.x || B.x + B.width <= A.x || A.y + A.height <= B.y || B.y + B.height <= A.y;
        expect(apart, `${a} vs ${b}`).toBe(true);
      }
    const right = Math.max(...ids.map((i) => l[i].x + l[i].width));
    const bottom = Math.max(...ids.map((i) => l[i].y + l[i].height));
    expect(right).toBeLessThanOrEqual(766);
    expect(bottom).toBeLessThanOrEqual(403);
  });
  it('cascades the other secondary windows from (40,40) in 16 px steps', () => {
    const l = defaultMacLayout();
    expect([l.phonebook.x, l.phonebook.y]).toEqual([56, 56]);
    expect([l.picture.x, l.picture.y]).toEqual([72, 72]);
  });
  it('places the restored window beside the remote window without overlap', () => {
    const l = defaultMacLayout();
    expect(l.restored).toEqual({ x: 484, y: 36, width: 162, height: 186, collapsed: false });
    expect(l.restored.x - (l.remote.x + l.remote.width)).toBe(16);
    for (const id of ['video', 'remote', 'audio', 'talk', 'participants'] as const) {
      const w = l[id];
      const apart =
        l.restored.x >= w.x + w.width ||
        w.x >= l.restored.x + l.restored.width ||
        l.restored.y >= w.y + w.height ||
        w.y >= l.restored.y + l.restored.height;
      expect(apart, id).toBe(true);
    }
    expect(l.restored.x + l.restored.width).toBeLessThanOrEqual(766);
    expect(l.restored.y + l.restored.height).toBeLessThanOrEqual(403);
  });
  it('keeps every window inside a 1024x768 desktop area', () => {
    const a = desktopArea({ width: 1024, height: 768 });
    const l = defaultMacLayout();
    for (const id of MAC_WINDOW_IDS) {
      const w = l[id];
      expect(w.x).toBeGreaterThanOrEqual(0);
      expect(w.y).toBeGreaterThanOrEqual(MENU_BAR_HEIGHT);
      expect(w.x + w.width).toBeLessThanOrEqual(a.width);
      expect(w.y + w.height).toBeLessThanOrEqual(a.y + a.height);
    }
  });
  it('cascade steps and stays inside the area', () => {
    const a = desktopArea({ width: 1024, height: 768 });
    const size = { width: 100, height: 100 };
    expect(cascade(0, size, a)).toEqual({ x: 40, y: 40, ...size });
    expect(cascade(2, size, a)).toEqual({ x: 72, y: 72, ...size });
    expect(cascade(1000, size, a)).toEqual({ x: 924, y: 668, ...size });
  });
  it('uses version 3 under rvr.layout.v3 and drops older layouts', () => {
    expect(MAC_LAYOUT_STORAGE_KEY).toBe('rvr.layout.v3');
    expect(LAYOUT_VERSION).toBe(3);
    const state = {
      layout: { ...defaultMacLayout(), audio: { x: 1, y: 30, width: 96, height: 222, collapsed: true } },
      open: ['audio', 'talk'] as MacWindowId[],
    };
    expect(loadMacLayout(saveMacLayout(state))).toEqual(state);
    const defaults = { layout: defaultMacLayout(), open: defaultOpenWindows() };
    expect(loadMacLayout(saveLayout(DEFAULT_LAYOUT))).toEqual(defaults);
    const v2 = JSON.stringify({ version: 2, layout: state.layout, open: state.open });
    expect(loadMacLayout(v2)).toEqual(defaults);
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
  it('strip 1 shortens step by step only when asked', () => {
    const base = { fps: 15, fpsCap: 15, state: 'RESTORED' };
    expect(statusStrips(base).strip1).toBe('15 fps  *RESTORED*  (15 cap)');
    expect(statusStrips({ ...base, strip1Level: 1 }).strip1).toBe('15 fps *RESTORED* (15 cap)');
    expect(statusStrips({ ...base, strip1Level: 2 }).strip1).toBe('15fps *RESTORED* (15cap)');
    expect(statusStrips({ ...base, strip1Level: 3 }).strip1).toBe('15fps *RESTORED*');
    expect(statusStrips({ ...base, strip1Level: 9 }).strip1).toBe('15fps *RESTORED*');
    expect(statusStrips({ ...base, strip1Level: -1 }).strip1).toBe(statusStrips(base).strip1);
  });
  it('restored strip 2 shows lag or fallback', () => {
    expect(statusStrips({ state: 'OK', restored: { lagSec: 2.44, fallback: false } }).strip2).toBe('Lag 2.4s');
    expect(statusStrips({ state: 'OK', restored: { lagSec: 2.4, fallback: true } }).strip2).toBe('fallback');
  });
  it('titles use the name, then the peer id, then CU-SeeMe User', () => {
    expect(windowTitle('remote', { displayName: '  Ann ' })).toBe('Ann');
    expect(windowTitle('remote', { displayName: ' ', peerId: 'bob-1' })).toBe('bob-1');
    expect(windowTitle('local', {})).toBe('CU-SeeMe User');
    expect(windowTitle('local', { sourceLabel: 'clip.mp4', peerId: 'me' })).toBe('clip.mp4');
    expect(windowTitle('local', { sourceLabel: '10.0.0.1', peerId: 'me' })).toBe('me');
    expect(windowTitle('remote', { sourceLabel: 'clip.mp4', peerId: 'bob' })).toBe('bob');
    expect(windowTitle('remote', { displayName: '   ' })).toBe('CU-SeeMe User');
    expect(windowTitle('restored', { displayName: 'Ann' })).toBe('Ann (Restored)');
    expect(windowTitle('restored', { peerId: null })).toBe('CU-SeeMe User (Restored)');
  });
  it('never shows an IP address as a title', () => {
    expect(windowTitle('remote', { displayName: '192.168.0.4', peerId: '10.0.0.1:8080' })).toBe('CU-SeeMe User');
    expect(windowTitle('remote', { displayName: '::1', peerId: 'ann' })).toBe('ann');
    fc.assert(
      fc.property(fc.ipV4(), (ip) => windowTitle('remote', { displayName: ip, peerId: ip }) === 'CU-SeeMe User'),
      { numRuns: 100 },
    );
    fc.assert(
      fc.property(fc.ipV6(), (ip) => windowTitle('remote', { displayName: ip, peerId: ip }) === 'CU-SeeMe User'),
      { numRuns: 100 },
    );
  });
  it('looksLikeIp recognises addresses and ordinary names', () => {
    for (const ip of ['1.2.3.4', '1.2.3.4:5000', '2001:db8::1', '[::1]:8080', '::ffff:1.2.3.4', 'fe80:0:0:0:0:0:0:1'])
      expect(looksLikeIp(ip)).toBe(true);
    for (const n of ['', 'Ann', 'ann.smith', 'a:b', '1.2.3', '999.1.1.1', 'peer-1:2', 'cafe:babe']) expect(looksLikeIp(n)).toBe(false);
  });
});

describe('level meter and peer id', () => {
  it('maps rms to 0..24 blocks monotonically', () => {
    expect(VU_SEGMENTS).toBe(24);
    expect(levelToSegments(0)).toBe(0);
    expect(levelToSegments(Number.NaN)).toBe(0);
    expect(levelToSegments(1)).toBe(24);
    expect(levelToSegments(10)).toBe(24);
    expect(levelToSegments(0.001)).toBe(0);
    fc.assert(
      fc.property(fc.double({ min: 0, max: 2, noNaN: true }), fc.double({ min: 0, max: 2, noNaN: true }), (a, b) => {
        const [lo, hi] = a <= b ? [a, b] : [b, a];
        const s = levelToSegments(lo);
        return s >= 0 && s <= 24 && s <= levelToSegments(hi);
      }),
      { numRuns: 100 },
    );
  });
  it('parsePeerId trims and applies the signaling identifier rules', () => {
    expect(parsePeerId('  ann-1  ')).toBe('ann-1');
    expect(parsePeerId('')).toBeNull();
    expect(parsePeerId('a b')).toBeNull();
    expect(parsePeerId('x'.repeat(65))).toBeNull();
    expect(parsePeerId('x'.repeat(64))).toBe('x'.repeat(64));
  });
});

describe('participant list', () => {
  it('has no rows and 0 participants when nobody is connected', () => {
    const m = participantRows([]);
    expect(m.groups.map((g) => g.label)).toEqual(['Visible Users (0)', 'Hidden Users (0)']);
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
    expect(m.groups[1].count).toBe(0);
  });
  it('moves hidden participants to Hidden Users and keeps the footer at the total', () => {
    const a = { id: 'a', displayName: 'Ann', transmittingAudio: true };
    const b = { id: 'b', displayName: 'Bob', transmittingAudio: false };
    const m = participantRows([a, b], new Set(['b']));
    expect(m.groups.map((g) => g.label)).toEqual(['Visible Users (1)', 'Hidden Users (1)']);
    expect(m.groups[0].rows.map((r) => [r.id, r.hidden])).toEqual([['a', false]]);
    expect(m.groups[1].rows.map((r) => [r.id, r.hidden])).toEqual([['b', true]]);
    expect(m.footer).toBe('2 participants');
    expect(participantRows([b], new Set(['b'])).footer).toBe('1 participant');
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
