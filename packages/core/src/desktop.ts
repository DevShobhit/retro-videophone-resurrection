import type { ChatMessage } from './chat';
import type { WindowId } from './theme';
import type { ViewMode } from './types';

/**
 * Pure functions for the faithful CU-SeeMe desktop: scaling, pointer mapping,
 * layout, view modes, status text, participant list, chat filter, audio gain
 * and the Reflector message. Nothing here reads a clock or the DOM.
 */

export const DESKTOP = { width: 640, height: 480 } as const;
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
export const MAC_LAYOUT_STORAGE_KEY = 'rvr.layout.v2';
export const MAC_LAYOUT_VERSION = 2;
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
] as const;
export type MacWindowId = WindowId | 'remote' | 'restored' | 'participants';

export interface Point {
  x: number;
  y: number;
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

/* ---------------------------------- scale --------------------------------- */

function finitePositive(n: number): number {
  return Number.isFinite(n) && n > 0 ? n : 0;
}

/** Largest whole-number scale (>= 1) at which the 640x480 desktop fits the viewport. */
export function chooseScale(viewportW: number, viewportH: number): number {
  const s = Math.floor(
    Math.min(finitePositive(viewportW) / DESKTOP.width, finitePositive(viewportH) / DESKTOP.height),
  );
  return Math.max(1, s);
}

/** Client position of the desktop's top-left corner, centring the scaled desktop. */
export function desktopOrigin(viewportW: number, viewportH: number, scale: number): Point {
  return {
    x: Math.floor((viewportW - DESKTOP.width * scale) / 2),
    y: Math.floor((viewportH - DESKTOP.height * scale) / 2),
  };
}

export function toDesktop(clientX: number, clientY: number, origin: Point, scale: number): Point {
  return { x: (clientX - origin.x) / scale, y: (clientY - origin.y) / scale };
}

export function toClient(dx: number, dy: number, origin: Point, scale: number): Point {
  return { x: dx * scale + origin.x, y: dy * scale + origin.y };
}

/* --------------------------------- layout --------------------------------- */

const DEFAULT_OPEN: readonly MacWindowId[] = ['video', 'remote', 'audio', 'talk', 'participants'];

/** Sizes for the windows that cascade (fixed; the design says "per window"). */
const CASCADE_SIZES = {
  phonebook: { width: 260, height: 300 },
  picture: { width: 240, height: 180 },
  transmission: { width: 240, height: 160 },
  local: { width: 200, height: 180 },
  whiteboard: { width: 400, height: 300 },
} as const;
const CASCADE_ORDER = ['phonebook', 'picture', 'transmission', 'local', 'whiteboard'] as const;

/** Top-left of the n-th cascaded window, clamped inside the desktop below the menu bar. */
export function cascade(n: number, size: { width: number; height: number }): Point {
  const i = Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
  const maxX = Math.max(0, DESKTOP.width - size.width);
  const maxY = Math.max(MENU_BAR_HEIGHT, DESKTOP.height - size.height);
  return {
    x: Math.min(maxX, CASCADE_ORIGIN + CASCADE_STEP * i),
    y: Math.min(maxY, Math.max(MENU_BAR_HEIGHT, CASCADE_ORIGIN + CASCADE_STEP * i)),
  };
}

function rect(x: number, y: number, width: number, height: number): MacRect {
  return { x, y, width, height, collapsed: false };
}

/** Windows that are open on first launch, in z-order (back to front). */
export function defaultOpenWindows(): MacWindowId[] {
  return [...DEFAULT_OPEN];
}

/** Default rectangles on the 640x480 desktop (steering "Default windows" table). */
export function defaultMacLayout(): MacLayout {
  const out: MacLayout = {
    video: rect(156, 48, 162, 186),
    remote: rect(397, 58, 162, 186),
    audio: rect(52, 187, 96, 222),
    talk: rect(181, 252, 402, 149),
    participants: rect(331, 292, 204, 82),
    restored: rect(478, 48, 162, 186),
  } as MacLayout;
  CASCADE_ORDER.forEach((id, n) => {
    const size = CASCADE_SIZES[id];
    const p = cascade(n, size);
    out[id] = rect(p.x, p.y, size.width, size.height);
  });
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
  return JSON.stringify({ version: MAC_LAYOUT_VERSION, layout: state.layout, open: state.open });
}

/**
 * Parses a saved version 2 layout. Null, unparseable input and anything that is not
 * `{ version: 2, ... }` (including the old `rvr.layout` pixel layout) give the defaults.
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
  if (rec.version !== MAC_LAYOUT_VERSION) return defaults;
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

export function statusStrips(s: StripStats): { strip1: string; strip2: string } {
  const strip1 = `${formatFps(s.fps)} fps  *${s.state}*  (${Math.round(nonNegative(s.fpsCap))} cap)`;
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

export function windowTitle(
  kind: 'local' | 'remote' | 'restored',
  displayName: string | null,
): string {
  const name = displayName?.trim() ? displayName.trim() : FALLBACK_NAME;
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
}
export interface ParticipantGroup {
  id: 'visible' | 'hidden' | 'lurkers';
  label: string;
  count: number;
  rows: ParticipantRow[];
}
export interface ParticipantListModel {
  groups: [ParticipantGroup, ParticipantGroup, ParticipantGroup];
  footer: string;
}

/** Visible Users lists every connected participant; Hidden Users and Lurkers are 0 in v1. */
export function participantRows(participants: ReadonlyArray<ParticipantInfo>): ParticipantListModel {
  const rows = participants.map((p) => ({
    id: p.id,
    name: p.displayName?.trim() ? p.displayName.trim() : FALLBACK_NAME,
    transmittingAudio: p.transmittingAudio,
  }));
  const n = rows.length;
  return {
    groups: [
      { id: 'visible', label: `Visible Users (${n})`, count: n, rows },
      { id: 'hidden', label: 'Hidden Users (0)', count: 0, rows: [] },
      { id: 'lurkers', label: 'Lurkers (0)', count: 0, rows: [] },
    ],
    footer: n === 1 ? '1 participant' : `${n} participants`,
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
