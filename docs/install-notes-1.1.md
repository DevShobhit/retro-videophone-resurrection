# Install notes for task 1.1 (TypeScript workspace)

Dates are from `npm view <pkg> version time.modified` on 2026-11-18. All pinned packages were modified within about 12 months and none is deprecated.

| Package | Range | Resolved | Last modified |
|---|---|---|---|
| pnpm | packageManager | 12.21.0 | 2026-11-17 |
| turbo | ^2.11.12 | 2.11.12 | 2026-11-17 |
| typescript (alias of @typescript/typescript6) | ^6.0.2 | 6.0.2 | 2026-07-06 |
| @typescript/native (alias of typescript) | ^7.0.2 | 7.0.2 | 2026-11-17 |
| vitest | ^5.1.0 | 5.1.0 | 2026-11-02 |
| fast-check | ^4.10.2 | 4.10.2 | 2026-09-19 |
| msw | ^3.0.7 | 3.0.7 | 2026-11-18 |
| @testing-library/react | ^16.3.3 | 16.3.3 | 2026-08-27 |
| @testing-library/dom (peer of RTL) | ^10.4.2 | 10.4.2 | 2026-09-13 |
| jsdom | ^31.0.1 | 31.0.1 | 2026-11-13 |
| fake-indexeddb | ^6.2.8 | 6.2.8 | 2026-11-08 |
| @playwright/test | ^1.65.1 | 1.65.1 | 2026-11-18 |
| eslint, @eslint/js | ^10.15.0, ^10.0.1 | 10.15.0, 10.0.1 | 2026-11-16, 2026-07-10 |
| typescript-eslint | ^8.73.0 | 8.73.0 | 2026-11-17 |
| tsx | ^4.23.15 | 4.23.15 | 2026-09-20 |
| @types/node | ^26.6.6 | 26.6.6 | 2026-10-28 |
| react, react-dom | ^19.3.1 | 19.3.1 | 2026-11-17 |
| vite | ^8.3.8 | 8.3.8 | 2026-11-16 |
| @vitejs/plugin-react | ^6.3.0 | 6.3.0 | 2026-11-09 |
| idb | ^8.0.4 | 8.0.4 | 2026-10-06 |
| zustand | ^5.1.0 | 5.1.0 | 2026-11-06 |
| react-rnd | ^10.5.3 | 10.5.3 | 2026-03-10 (oldest, about 8 months) |
| zod | ^4.6.7 | 4.6.7 | 2026-10-12 |
| react-hook-form | ^7.92.0 | 7.92.0 | 2026-11-11 |
| @hookform/resolvers | ^7.0.7 | 7.0.7 | 2026-11-17 |
| @excalidraw/excalidraw | 0.18.1 (exact) | 0.18.1 | 2026-11-17 |
| openapi-typescript | 7.13.0 (exact) | 7.13.0 | 2026-06-15 |
| @types/react, @types/react-dom | ^19.3.0 | 19.3.0 | 2026-10-04 |

Additions beyond the task list: `turbo` (runs the pipeline), `@eslint/js` (flat config base), `@testing-library/dom` (peer of `@testing-library/react`), `@types/react` and `@types/react-dom` (apps/web typecheck), and the `@typescript/native` alias (see `install-notes-web.md`).

## Notes

- `pnpm approve-builds '!esbuild'` denied the esbuild install script (`allowBuilds: esbuild: false`). esbuild ships its binary through optional platform packages; tsx and vite run without the script.
- pnpm 12 added `minimumReleaseAgeExclude` entries for packages published in the last days (`@hookform/resolvers@7.0.7`, `msw@3.0.7`, `turbo@2.11.12` and its platform binaries). Remove them once the releases age past the policy window.
- Peer warnings from `pnpm peers check`: `typescript` for typescript-eslint (see `install-notes-web.md`) and `react` for old `@radix-ui` packages pulled in by `@excalidraw/excalidraw@0.18.1`. Neither blocks install.
- `@rvr/server` does not exist until task 1.7. `pnpm turbo run gen:contracts` fails with "Could not find package @rvr/server" until then, and `@rvr/web#build` fails with `index.html` missing until the web app is written. Package `typecheck`, `lint`, and `test` pass.
- Each package `test` script adds `--passWithNoTests` so an empty package passes. Each `lint` script adds `--no-error-on-unmatched-pattern` for the same reason. Each package `tsconfig.json` includes `types/workspace.d.ts` (`export {}`) so `tsc` has an input before sources exist (TS18003 otherwise).
