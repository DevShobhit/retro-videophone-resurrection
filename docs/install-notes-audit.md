# Dependency_Audit notes
Findings from task 1.4, recorded on 2026-11-18. Run: `pnpm audit:deps` (`uv run python scripts/audit_deps.py`).
Options: `--output <file>` (default `deps-audit.json` in the repository root), `--skip-vuln` (registry checks only).
## Design correction: the httpx exception
The design says `httpx` arrives through `langsmith`. The task 1.7 lock file shows otherwise (see `docs/install-notes-server.md`).
| Package | Locked | Required by | Latest release | Audit result |
|---|---|---|---|---|
| httpx | 0.28.1 | `langchain-core` 1.8.2, directly | 2024-12-06 (about 23 months) | Warning. Rejected as a direct dependency, accepted as transitive |
| httpx2 | 2.16.2 | `langsmith` 0.15.0 (a different package from httpx) | 2026-11-16 | Pass |
| langsmith | 0.15.0 | `langchain-core` | 2026-11-17 | Pass |
| langchain-protocol | 0.0.21 | `langchain-core` | 2026-11-05 | Pass. Missing from the design's transitive list |
The "Known transitive exceptions" row for httpx in `design.md` must say "required by `langchain-core`", not "`langsmith`". The same applies to the sentence in the Rejected packages table. The audit evaluates `httpx` and `httpx2` from `uv.lock` as transitive packages, so both appear in the `transitive` list of `deps-audit.json`. A direct-dependency failure becomes a warning that keeps its reason, and the exit code does not change.
Why httpx is accepted: project code never imports it (ruff `TID251` bans it), provider HTTP uses aiohttp, Starlette's `TestClient` is not used, and tracing is disabled. A new `langchain-core` release that drops httpx removes the warning.
## Behavior notes
- Rejected-package names match exactly. PyPI names are normalized first (case, `-`, `_`, `.`), so `Langchain_Core` is not rejected but `LangChain` is. `langchain-core` passes.
- npm aliases (`"typescript": "npm:@typescript/typescript6@^6.0.2"`) are audited under the real registry name. `workspace:`, `file:`, and `link:` specs are skipped.
- `version` for a PyPI package is the locked version from `uv.lock`. For an npm package it is the latest registry version, because the audit does not parse `pnpm-lock.yaml`. `declared` holds the specifier.
- The "requiring direct dependency" of a transitive package is the nearest direct dependency in the `uv.lock` graph. `required_by` is its immediate parent.
- `uv export` runs with `--all-extras` in addition to `--all-groups`, so the `eval` extra (numpy, Pillow, scikit-image) is audited.
- `pip-audit` 2.10.1 accepts `-r <file> --no-deps --disable-pip`. With a hash-free export both flags are needed, because pip would otherwise resolve the requirements again. The report has no severity field, so any known vulnerability fails the audit.
- A registry fetch error yields an unknown release date, which fails a direct dependency and warns for a transitive one.
## First run (2026-11-18)
- 51 direct dependencies (npm and PyPI): all pass, none warn.
- 81 locked transitive Python packages: 18 warnings. Examples: `httpx` (above), `httpcore`, `h11`, `sniffio`, `distro`, `requests-toolbelt`, `zstandard`, `pyyaml`, `aiosignal`, `frozenlist`. Most come from `pip-audit`, `pytest`, `hypothesis`, `uvicorn`, `aiohttp`, and `langchain-core`.
- `pnpm audit --audit-level=high` fails: `lodash-es` (>=4.0.0 <=4.17.23, GHSA-r5fr-rjxr-66jc), `nanoid` (several ranges, for example <5.1.16 and <3.3.16, GHSA-28wg-ghj8-5hjv), and `picomatch` (<=4.0.7). All are transitive packages of `@excalidraw/excalidraw` (through `@excalidraw/mermaid-to-excalidraw`, `langium`, and `sass`). They need a pnpm `overrides` entry or an upstream update, which is outside this task.
- `pip-audit`: no findings.
