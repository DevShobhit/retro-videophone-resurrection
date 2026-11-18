# Install notes: TypeScript toolchain (task 1.1)

## TypeScript version

- `tsc` is TypeScript **7.0.2** (released 2026-11, `npm view typescript version` = 7.0.2). It type-checks every package (`packages/core`, `packages/contracts`, `apps/web`) with `pnpm turbo run typecheck`.
- TypeScript 7 ships no programmatic API. `typescript-eslint@8.73.0` throws "does not support TS 7.0" and declares `typescript <6.1.0`. A tool requires the 6.x API, so the fallback applies to that tool only.
- Following the TypeScript 7 announcement, the root `package.json` installs both:
  - `"typescript": "npm:@typescript/typescript6@^6.0.2"` (resolves 6.0.2; the API used by typescript-eslint; binary `tsc6`)
  - `"@typescript/native": "npm:typescript@^7.0.2"` (resolves 7.0.2; provides the `tsc` binary used by the package scripts)
- `openapi-typescript@7.13.0` declares peer `typescript ^5.x`. It only emits types and runs on the 6.x API; the peer warning is expected.
- Revisit when typescript-eslint supports TS 7.1 or later: point `typescript` back at `^7`, and drop `@typescript/native`.
