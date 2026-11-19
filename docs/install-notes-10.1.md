# Install notes: whiteboard sync wrapper (task 10.1)

Findings from `@excalidraw/excalidraw` 0.18.1 (read from `dist/dev/index.js` and `dist/types`).

## reconcileElements
- Signature: `reconcileElements(localElements, remoteElements, localAppState) => ReconciledExcalidrawElement[]`. It is exported from the package root. Types are branded (`RemoteExcalidrawElement`), so the wrapper casts through `never` at the call site.
- A remote element replaces the local one unless the local one is being edited (`appState.editingTextElement`, `resizingElement` or `newElement` has the same id), has a higher `version`, or has the same `version` and a lower `versionNonce`.
- Local elements that are absent from the remote batch are kept. Duplicate ids in the remote batch are ignored after the first.
- The result is ordered by fractional `index` and `syncInvalidIndices` repairs missing or invalid indices. In dev and test it also validates indices and throws on an invalid set, so test fixtures need valid fractional `index` values (for example `a0`, `a1`).

## Element fields
- `version: number`, `versionNonce: number`, `isDeleted: boolean`, `index: FractionalIndex | null` (non-null on ordered elements), `updated: number` (epoch ms).
- Deletion is a flag: Excalidraw keeps the element with `isDeleted: true` and bumps `version`. `makeClearedElements` follows the same rule, so `reconcileElements` accepts the cleared copy on every peer.
- The built-in reset canvas does not bump versions, so the wrapper's `clear` is used instead.

## Vitest
- Importing the package in jsdom needs two things:
  - `server: { deps: { inline: ['@excalidraw/excalidraw'] } }` in the `@rvr/web` project of the root `vitest.config.ts`. Without it the import fails with `open-color.json needs an import attribute of "type: json"`. This is the only shared-file change, and it is required.
  - A stub `HTMLCanvasElement.prototype.getContext` before the dynamic import, because jsdom has no canvas and Excalidraw probes `'filter' in ctx`. The stub lives in `sync.test.ts`.
- `sync.ts` has no import from `@excalidraw/excalidraw`, so it stays in the main chunk.
