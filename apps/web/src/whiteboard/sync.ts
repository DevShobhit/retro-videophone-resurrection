import type { Clock } from '@rvr/core/clock';
import { z } from 'zod';

/** Subset of Excalidraw's OrderedExcalidrawElement that the wrapper reads. */
export interface WbElement {
  id: string;
  version: number;
  versionNonce: number;
  isDeleted: boolean;
  index: string | null;
  updated: number;
  [key: string]: unknown;
}

export type WbMessage = { type: 'WB_ELEMENTS'; elements: WbElement[] };

/** Validates untrusted peer data. Unknown element fields pass through untouched. */
export const WbMessageSchema = z.object({
  type: z.literal('WB_ELEMENTS'),
  elements: z.array(
    z.looseObject({
      id: z.string().min(1),
      version: z.number().int().nonnegative(),
      versionNonce: z.number().int(),
      isDeleted: z.boolean(),
      index: z.string().nullable(),
      updated: z.number(),
    }),
  ),
});

export interface WhiteboardSyncDeps {
  /** Excalidraw's `reconcileElements`. */
  reconcile(
    local: readonly WbElement[],
    remote: readonly WbElement[],
    appState: unknown,
  ): WbElement[];
  /** Data channel send. Must be a no-op while the channel is closed. */
  send(msg: WbMessage): void;
  readScene(): { elements: readonly WbElement[]; appState: unknown };
  /** `excalidrawAPI.updateScene({ elements, captureUpdate: CaptureUpdateAction.NEVER })`. */
  applyScene(elements: WbElement[]): void;
  clock: Clock;
  /** Random version nonce source for `clear`. Defaults to a random 31-bit integer. */
  nonce?: () => number;
}

export interface WhiteboardSync {
  attachScene(deps: Pick<WhiteboardSyncDeps, 'reconcile' | 'readScene' | 'applyScene'>): void;
  onLocalChange(elements: readonly WbElement[]): void;
  onRemoteMessage(raw: unknown): void;
  onChannelOpen(): void;
  clear(): void;
}

/** Coalescing interval for outgoing changes (Requirement 20.1). */
export const FLUSH_INTERVAL_MS = 50;

const randomNonce = (): number => Math.floor(Math.random() * 0x7fffffff);

/** Copies of the live elements, deleted with a bumped version (how Excalidraw deletes). */
export function makeClearedElements(
  elements: readonly WbElement[],
  now: number,
  nonce: () => number,
): WbElement[] {
  return elements
    .filter((e) => !e.isDeleted)
    .map((e) => ({
      ...e,
      isDeleted: true,
      version: e.version + 1,
      versionNonce: nonce(),
      updated: now,
    }));
}

export function createWhiteboardSync(
  base: Pick<WhiteboardSyncDeps, 'send' | 'clock'> & { nonce?: () => number },
): WhiteboardSync {
  const { send, clock } = base;
  const nonce = base.nonce ?? randomNonce;
  const sent = new Map<string, number>();
  const outbox = new Map<string, WbElement>();
  let pending: WbElement[][] = [];
  let scene: Pick<WhiteboardSyncDeps, 'reconcile' | 'readScene' | 'applyScene'> | null = null;
  let timer: number | null = null;

  function flush(): void {
    timer = null;
    if (outbox.size === 0) return;
    const elements = [...outbox.values()];
    outbox.clear();
    send({ type: 'WB_ELEMENTS', elements });
  }

  function onLocalChange(elements: readonly WbElement[]): void {
    for (const e of elements) {
      if (sent.get(e.id) !== e.version) {
        outbox.set(e.id, e);
        sent.set(e.id, e.version);
      }
    }
    if (outbox.size > 0 && timer === null) {
      timer = clock.schedule(FLUSH_INTERVAL_MS, flush);
    }
  }

  function apply(s: NonNullable<typeof scene>, remote: WbElement[]): void {
    const { elements, appState } = s.readScene();
    const merged = s.reconcile(elements, remote, appState);
    // Remote versions count as already known so they are never echoed back.
    for (const e of remote) {
      sent.set(e.id, Math.max(sent.get(e.id) ?? e.version, e.version));
    }
    s.applyScene(merged);
  }

  return {
    attachScene(deps) {
      scene = deps;
      const batches = pending;
      pending = [];
      for (const batch of batches) apply(deps, batch);
    },
    onLocalChange,
    onRemoteMessage(raw) {
      const parsed = WbMessageSchema.safeParse(raw);
      if (!parsed.success) return;
      const elements = parsed.data.elements as WbElement[];
      if (scene === null) {
        pending.push(elements);
        return;
      }
      apply(scene, elements);
    },
    onChannelOpen() {
      if (scene === null) return;
      send({ type: 'WB_ELEMENTS', elements: [...scene.readScene().elements] });
    },
    clear() {
      if (scene === null) return;
      const current = scene.readScene().elements;
      const cleared = makeClearedElements(current, clock.now(), nonce);
      if (cleared.length === 0) return;
      const byId = new Map(cleared.map((e) => [e.id, e]));
      scene.applyScene(current.map((e) => byId.get(e.id) ?? { ...e }));
      // Excalidraw's onChange will report these too, but the version check dedupes.
      onLocalChange(cleared);
    },
  };
}
