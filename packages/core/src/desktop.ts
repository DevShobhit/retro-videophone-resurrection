import type { ChatMessage } from './chat';
import type { WindowId } from './theme';
import type { ViewMode } from './types';

/**
 * Pure functions for the faithful CU-SeeMe desktop: full-viewport layout,
 * fit-into-view, view modes, status text, participant list, chat filter, audio gain
 * and the Reflector message. Nothing here reads a clock or the DOM.
 */

/** Smallest viewport the layout guarantees. Below it the page scrolls. */
export const MIN_VIEWPORT = { width: 320, height: 240 } as const;
/** Viewport assumed when the default layout is built without a real one. */
const REFERENCE_VIEWPORT = { width: 1024, height: 768 } as const;
/** Top and bottom outline of the window frame, added to the title bar when collapsed. */
export const FRAME_OUTLINE = 2;
/** Number of 2 px blocks in the Audio panel level meter. */
export const VU_SEGMENTS = 24;
/** 19 px bar plus the 1 px black line. Windows start at this y. */
export const MENU_BAR_HEIGHT = 20;
/** Height of the title bar content (17 rows plus the black bottom line). */
export const TITLE_BAR_HEIGHT = 18;
/** Arrow keys move a window by this many desktop pixels; Shift+arrows resize by the same. */
export const KEYBOARD_STEP = 8;
export const CASCADE_ORIGIN = 40;
export const CASCADE_STEP = 16;
export const FALLBACK_NAME = 'CU-SeeMe User';
export const SLOT_FULL_MESSAGE = 'Sorry, maximum number of users exceeded.';
export const REFLECTOR_REFUSED_FALLBACK = 'The reflector refused the connection.';
/** Layout version. Bumped from 2 (fixed 640x480 desktop); older layouts are dropped. */
export const LAYOUT_VERSION = 3;
export const MAC_LAYOUT_STORAGE_KEY = 'rvr.layout.v3';
/** Keys of earlier layouts (pixel layout and the 640x480 layout). They are removed, not converted. */
export const LEGACY_LAYOUT_KEYS = ['rvr.layout', 'rvr.layout.v2'] as const;
export const MIN_DB = -30;
export const MAX_DB = 10;

/** The eight existing ids (unchanged in theme.ts) plus the three added by the Mac layout. */
export const MAC_WINDOW_IDS = [
  'video',
  'remote',
  'restored',
  'audio',
  'talk',
  'participants',
  'local',
  'picture',
  'transmission',
  'phonebook',
  'whiteboard',
  'clipinfo',
] as const;
export type MacWindowId = WindowId | 'remote' | 'restored' | 'participants' | 'clipinfo';

export interface Point {
  x: number;
  y: number;
}
export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}
export interface Viewport {
  width: number;
  height: number;
}
export interface MacRect {
  x: number;
  y: number;
  width: number;
  height: number;
  collapsed: boolean;
}
export type MacLayout = Record<MacWindowId, MacRect>;
export interface MacLayoutState {
  layout: MacLayout;
  open: MacWindowId[];
}

/* ------------------------------ desktop area ------------------------------ */
function finiteOr(n: number, fallback: number): number {
  return Number.isFinite(n) ? n : fallback;
}
/** Window area below the menu bar. The viewport is raised to {@link MIN_VIEWPORT}. */
export function desktopArea(viewport: Viewport): Rect {
  const w = Math.max(finiteOr(viewport.width, 0), MIN_VIEWPORT.width);
  const h = Math.max(finiteOr(viewport.height, 0), MIN_VIEWPORT.height);
  return { x: 0, y: MENU_BAR_HEIGHT, width: w, height: h - MENU_BAR_HEIGHT };
}
function clamp(n: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, n));
}
/** Moves a rectangle into the area first and shrinks it only when it is larger than the area. */
export function fitIntoView(r: Rect, area: Rect): Rect {
  const width = Math.min(r.width, area.width);
  const height = Math.min(r.height, area.height);
  return {
    x: clamp(r.x, area.x, area.x + area.width - width),
    y: clamp(r.y, area.y, area.y + area.height - height),
    width,
    height,
  };
}
/** Drawn height: the full height, or the title bar plus frame when collapsed. */
export function outerHeight(r: MacRect): number {
  return r.collapsed ? visibleHeight(r) + FRAME_OUTLINE : r.height;
}
/** Fits one window. A collapsed window is placed by its drawn height and keeps its full height. */
export function fitMacRect(r: MacRect, area: Rect): MacRect {
  const fitted = fitIntoView({ x: r.x, y: r.y, width: r.width, height: outerHeight(r) }, area);
  return {
    x: fitted.x,
    y: fitted.y,
    width: fitted.width,
    height: r.collapsed ? Math.min(r.height, area.height) : fitted.height,
    collapsed: r.collapsed,
  };
}
/** Fits every window into the area. Pure: the stored layout is not changed. */
export function fitLayout(layout: MacLayout, area: Rect): MacLayout {
  const out = {} as MacLayout;
  for (const id of MAC_WINDOW_IDS) out[id] = fitMacRect(layout[id], area);
  return out;
}
/* --------------------------------- layout --------------------------------- */
/** Windows open at start. The remote window opens only for a call (Requirement 2); its rect stays in the layout. */
const DEFAULT_OPEN: readonly MacWindowId[] = ['video', 'audio', 'talk', 'participants'];
/** Sizes for the windows that cascade (fixed; the design says "per window"). */
const CASCADE_SIZES = {
  restored: { width: 162, height: 186 },
  phonebook: { width: 260, height: 300 },
  picture: { width: 240, height: 180 },
  transmission: { width: 240, height: 160 },
  local: { width: 200, height: 280 },
  whiteboard: { width: 400, height: 300 },
  clipinfo: { width: 360, height: 320 },
} as const;
const CASCADE_ORDER = [
  'restored',
  'phonebook',
  'picture',
  'transmission',
  'local',
  'whiteboard',
  'clipinfo',
] as const;
/** Rectangle of the n-th cascaded window: (40, 40) plus 16 px per step, kept inside the area. */
export function cascade(n: number, size: { width: number; height: number }, area: Rect): Rect {
  const i = Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
  return fitIntoView(
    { x: CASCADE_ORIGIN + CASCADE_STEP * i, y: CASCADE_ORIGIN + CASCADE_STEP * i, ...size },
    area,
  );
}
function rect(x: number, y: number, width: number, height: number): MacRect {
  return { x, y, width, height, collapsed: false };
}

/** Windows that are open on first launch, in z-order (back to front). */
export function defaultOpenWindows(): MacWindowId[] {
  return [...DEFAULT_OPEN];
}

/** Restored window: fixed default beside the remote window (ends at x = 468), 16 px gap. */
export const RESTORED_DEFAULT_RECT = { x: 484, y: 36, width: 162, height: 186 } as const;
/** Default grid: 16 px margins below the menu bar. Other secondary windows cascade from (40, 40). */
export function defaultMacLayout(): MacLayout {
  const out: MacLayout = {
    video: rect(128, 36, 162, 186),
    remote: rect(306, 36, 162, 186),
    audio: rect(16, 36, 96, 222),
    talk: rect(128, 238, 402, 149),
    participants: rect(546, 238, 204, 82),
  } as MacLayout;
  const area = desktopArea(REFERENCE_VIEWPORT);
  CASCADE_ORDER.forEach((id, n) => {
    const size = CASCADE_SIZES[id];
    const p = cascade(n, size, area);
    out[id] = rect(p.x, p.y, p.width, p.height);
  });
  // The restored window keeps its cascade slot (so the others stay where they were) but has a fixed rect.
  const r = RESTORED_DEFAULT_RECT;
  out.restored = rect(r.x, r.y, r.width, r.height);
  return out;
}
function validMacRect(v: unknown): v is MacRect {
  if (typeof v !== 'object' || v === null) return false;
  const r = v as Record<string, unknown>;
  return (
    Number.isFinite(r.x) &&
    Number.isFinite(r.y) &&
    Number.isFinite(r.width) &&
    Number.isFinite(r.height) &&
    (r.width as number) >= 0 &&
    (r.height as number) >= 0 &&
    typeof r.collapsed === 'boolean'
  );
}

function isMacId(v: unknown): v is MacWindowId {
  return typeof v === 'string' && (MAC_WINDOW_IDS as readonly string[]).includes(v);
}

/** JSON for localStorage under {@link MAC_LAYOUT_STORAGE_KEY}. */
export function saveMacLayout(state: MacLayoutState): string {
  return JSON.stringify({ version: LAYOUT_VERSION, layout: state.layout, open: state.open });
}

/**
 * Parses a saved version 3 layout. Null, unparseable input and anything that is not
 * `{ version: 3, ... }` (including the older `rvr.layout` and `rvr.layout.v2` layouts) give the defaults.
 * A missing or malformed rectangle for one window falls back to that window's default.
 */
export function loadMacLayout(s: string | null): MacLayoutState {
  const defaults: MacLayoutState = { layout: defaultMacLayout(), open: defaultOpenWindows() };
  if (s === null) return defaults;
  let parsed: unknown;
  try {
    parsed = JSON.parse(s);
  } catch {
    return defaults;
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return defaults;
  const rec = parsed as Record<string, unknown>;
  if (rec.version !== LAYOUT_VERSION) return defaults;
  const layout = defaultMacLayout();
  const saved = rec.layout;
  if (typeof saved === 'object' && saved !== null && !Array.isArray(saved)) {
    for (const id of MAC_WINDOW_IDS) {
      const v = (saved as Record<string, unknown>)[id];
      if (validMacRect(v)) {
        layout[id] = { x: v.x, y: v.y, width: v.width, height: v.height, collapsed: v.collapsed };
      }
    }
  }
  const open = Array.isArray(rec.open)
    ? [...new Set((rec.open as unknown[]).filter(isMacId))]
    : defaultOpenWindows();
  return { layout, open };
}

/* ---------------------------------- zoom ---------------------------------- */

export interface ZoomState {
  /** `height` is always the full height; a collapsed window shows {@link visibleHeight}. */
  rect: MacRect;
  /** Size to return to for resizable windows. Null until the first zoom. */
  previous: MacRect | null;
}

/** Height actually drawn: the title bar only when collapsed. */
export function visibleHeight(r: MacRect): number {
  return r.collapsed ? TITLE_BAR_HEIGHT : r.height;
}

/**
 * Zoom box. Fixed-size windows toggle `collapsed`. Resizable windows toggle between the
 * default size and the previous size, keeping the position. Applying it twice restores
 * the rectangle and the collapsed flag.
 */
export function toggleZoom(z: ZoomState, defaultRect: MacRect, resizable: boolean): ZoomState {
  if (!resizable) {
    return { rect: { ...z.rect, collapsed: !z.rect.collapsed }, previous: z.previous };
  }
  const atDefault = z.rect.width === defaultRect.width && z.rect.height === defaultRect.height;
  const target = atDefault ? z.previous : defaultRect;
  if (target === null) return z;
  return {
    rect: { ...z.rect, width: target.width, height: target.height },
    previous: { ...z.rect },
  };
}

/* --------------------------------- view mode ------------------------------ */

/**
 * Window sets for a view mode. The remote window is open in every mode (Property 53),
 * the restored window only in Side_By_Side and Restored_Only, and the remote window is
 * collapsed only in Restored_Only. Idempotent.
 */
export function windowsForViewMode(
  mode: ViewMode,
  open: ReadonlySet<MacWindowId>,
): { open: ReadonlySet<MacWindowId>; collapsed: ReadonlySet<MacWindowId> } {
  const next = new Set(open);
  next.add('remote');
  if (mode === 'Authentic_Only') {
    next.delete('restored');
    return { open: next, collapsed: new Set() };
  }
  next.add('restored');
  return {
    open: next,
    collapsed: mode === 'Restored_Only' ? new Set<MacWindowId>(['remote']) : new Set(),
  };
}

/* ------------------------------ status strips ----------------------------- */

export interface StripStats {
  /** Measured frame rate. Missing, negative or non-finite counts as 0. */
  fps?: number | null;
  kbps?: number | null;
  /** Frame rate cap and bitrate cap from the Transmission_Control. */
  fpsCap?: number | null;
  kbpsCap?: number | null;
  /** Connection state text, shown between asterisks. */
  state: string;
  /** "Receiving" (default, remote window) or "Sending" (local window). */
  direction?: 'receiving' | 'sending';
  /** Present for the restored window: strip 2 shows lag or "fallback" instead of the rate. */
  restored?: { lagSec: number | null; fallback: boolean };
  /**
   * How much strip 1 is shortened, used only when the full text is wider than the strip:
   * 0 full ("12 fps  *LIVE*  (15 cap)"), 1 single spaces between the fields, 2 also no space before
   * the units ("12fps *LIVE* (15cap)"), 3 also without the cap field ("12fps *LIVE*").
   */
  strip1Level?: number;
}

function nonNegative(n: number | null | undefined): number {
  return typeof n === 'number' && Number.isFinite(n) && n > 0 ? n : 0;
}

/** 0.5 -> ".5", 0 -> "0", 12 -> "12", 12.34 -> "12.3". */
export function formatFps(fps: number | null | undefined): string {
  const t = nonNegative(fps).toFixed(1);
  if (t === '0.0') return '0';
  if (t.endsWith('.0')) return t.slice(0, -2);
  return t.startsWith('0.') ? t.slice(1) : t;
}

/** Number of strip 1 shortening levels (see {@link StripStats.strip1Level}). */
export const STRIP1_LEVELS = 4;
export function statusStrips(s: StripStats): { strip1: string; strip2: string } {
  const level = Math.min(STRIP1_LEVELS - 1, Math.max(0, Math.floor(s.strip1Level ?? 0)));
  const gap = level >= 1 ? ' ' : '  ';
  const unit = level >= 2 ? '' : ' ';
  const fps = `${formatFps(s.fps)}${unit}fps${gap}*${s.state}*`;
  const strip1 = level >= 3 ? fps : `${fps}${gap}(${Math.round(nonNegative(s.fpsCap))}${unit}cap)`;
  let strip2: string;
  if (s.restored) {
    strip2 = s.restored.fallback ? 'fallback' : `Lag ${nonNegative(s.restored.lagSec).toFixed(1)}s`;
  } else {
    const label = s.direction === 'sending' ? 'Sending' : 'Receiving';
    strip2 = `${label}:  ${Math.round(nonNegative(s.kbps))} Kbps(${Math.round(nonNegative(s.kbpsCap))} cap)`;
  }
  return { strip1, strip2 };
}

/* -------------------------- titles and participants ----------------------- */

const IPV4 = /^(?:25[0-5]|2[0-4]\d|1?\d?\d)(?:\.(?:25[0-5]|2[0-4]\d|1?\d?\d)){3}$/;
const IPV6_CHARS = /^[0-9a-f:]+$/i;
const HEX_GROUP = /^[0-9a-f]{1,4}$/i;

function isIpv6(host: string): boolean {
  let h = host;
  let groups = 8;
  const v4 = h.lastIndexOf(':') >= 0 ? h.slice(h.lastIndexOf(':') + 1) : '';
  if (v4.includes('.')) {
    if (!IPV4.test(v4)) return false;
    h = `${h.slice(0, h.lastIndexOf(':') + 1)}0:0`;
    groups = 8;
  }
  if (!IPV6_CHARS.test(h) || h.split(':').length < 3) return false;
  const doubles = h.split('::').length - 1;
  if (doubles > 1) return false;
  const parts = h.split(':').filter((p) => p !== '');
  if (!parts.every((p) => HEX_GROUP.test(p))) return false;
  if (doubles === 1) return parts.length < groups;
  return h.split(':').length === groups && parts.length === groups;
}

/**
 * True for an IPv4 address, an IPv6 literal (optionally in brackets), or one of these with a
 * port. Used so that no address is ever shown as a name (Requirement 29.55).
 */
export function looksLikeIp(s: string): boolean {
  const t = s.trim();
  if (t === '') return false;
  const bracket = /^\[([^\]]*)\](?::\d{1,5})?$/.exec(t);
  if (bracket) return isIpv6(bracket[1]!);
  const hostPort = /^(.*):\d{1,5}$/.exec(t);
  if (hostPort && IPV4.test(hostPort[1]!)) return true;
  return IPV4.test(t) || isIpv6(t);
}

function usableName(s: string | null | undefined): string | null {
  const t = s?.trim() ?? '';
  return t !== '' && !looksLikeIp(t) ? t : null;
}

/**
 * Source label (local window with a Video_File_Source), else display name, else peer id, else
 * "CU-SeeMe User". An IP address is never used.
 */
export function windowTitle(
  kind: 'local' | 'remote' | 'restored',
  who: { displayName?: string | null; peerId?: string | null; sourceLabel?: string | null } = {},
): string {
  const name = (kind === 'local' ? usableName(who.sourceLabel) : null) ?? usableName(who.displayName) ?? usableName(who.peerId) ?? FALLBACK_NAME;
  return kind === 'restored' ? `${name} (Restored)` : name;
}

export interface ParticipantInfo {
  id: string;
  displayName: string | null;
  /** True while this participant is transmitting audio. */
  transmittingAudio: boolean;
}
export interface ParticipantRow {
  id: string;
  name: string;
  transmittingAudio: boolean;
  /** True when this participant's video is hidden. */
  hidden: boolean;
}
export interface ParticipantGroup {
  id: 'visible' | 'hidden';
  label: string;
  count: number;
  rows: ParticipantRow[];
}
export interface ParticipantListModel {
  groups: [ParticipantGroup, ParticipantGroup];
  footer: string;
}
/**
 * Visible Users lists connected participants that are not hidden; Hidden Users lists those in
 * `hiddenIds`. Both counts and the footer derive from the same `rows` array.
 */
export function participantRows(
  participants: ReadonlyArray<ParticipantInfo>,
  hiddenIds: ReadonlySet<string> = new Set(),
): ParticipantListModel {
  const rows: ParticipantRow[] = participants.map((p) => ({
    id: p.id,
    name: usableName(p.displayName) ?? usableName(p.id) ?? FALLBACK_NAME,
    transmittingAudio: p.transmittingAudio,
    hidden: hiddenIds.has(p.id),
  }));
  const visible = rows.filter((r) => !r.hidden);
  const hiddenRows = rows.filter((r) => r.hidden);
  return {
    groups: [
      { id: 'visible', label: `Visible Users (${visible.length})`, count: visible.length, rows: visible },
      { id: 'hidden', label: `Hidden Users (${hiddenRows.length})`, count: hiddenRows.length, rows: hiddenRows },
    ],
    footer: rows.length === 1 ? '1 participant' : `${rows.length} participants`,
  };
}
/* ----------------------------------- chat --------------------------------- */

export type ChatFilter = 'all' | 'public' | 'private';

export function filterChat(
  msgs: ReadonlyArray<ChatMessage>,
  filter: ChatFilter,
): ChatMessage[] {
  if (filter === 'all') return [...msgs];
  const kind = filter === 'public' ? 'Public' : 'Private';
  return msgs.filter((m) => m.visibility.kind === kind);
}

/** Entered messages are private only while the filter is Private. */
export function sendVisibilityKind(filter: ChatFilter): 'Public' | 'Private' {
  return filter === 'private' ? 'Private' : 'Public';
}

/* ----------------------------------- audio -------------------------------- */

export function clampDb(db: number): number {
  if (Number.isNaN(db)) return MIN_DB;
  return Math.min(MAX_DB, Math.max(MIN_DB, db));
}

/** -30 dB and below is silence, otherwise 10^(db/20) with db clamped to at most +10. */
export function dbToGain(db: number): number {
  const c = clampDb(db);
  return c <= MIN_DB ? 0 : 10 ** (c / 20);
}

/** The microphone transmits when not muted and (PTT is off or the button is held). */
export function transmitting(s: { muted: boolean; ptt: boolean; held: boolean }): boolean {
  return !s.muted && (!s.ptt || s.held);
}

/* --------------------------------- reflector ------------------------------ */

export type RefusalEvent = { kind: 'slot_full' } | { kind: 'closed'; code: number; reason: string };

/** Text for the "Reflector Message" dialog, or null when the close needs no dialog. */
export function reflectorMessage(r: RefusalEvent): string | null {
  if (r.kind === 'slot_full') return SLOT_FULL_MESSAGE;
  if (r.code !== 1008) return null;
  return r.reason.length > 0 ? r.reason : REFLECTOR_REFUSED_FALLBACK;
}

/* ------------------------------ level meter, ids --------------------------- */

/** Number of lit blocks (0..n) for a microphone RMS level in 0..1. Monotonic, floor at -60 dBFS. */
export function levelToSegments(rms: number, segments: number = VU_SEGMENTS): number {
  if (!Number.isFinite(rms) || rms <= 0) return 0;
  const db = clamp(20 * Math.log10(rms), -60, 0);
  return clamp(Math.floor(((db + 60) / 60) * segments), 0, segments);
}

const PEER_ID = /^[A-Za-z0-9._:-]{1,64}$/;

/** Trimmed peer id when it passes the signaling identifier rules, else null. */
export function parsePeerId(input: string): string | null {
  const t = input.trim();
  return PEER_ID.test(t) ? t : null;
}
