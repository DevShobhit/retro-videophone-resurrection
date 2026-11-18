# Server install-time notes

Findings from task 1.7, recorded on 2026-11-18 with uv 0.13.9 and CPython 3.13.16.
Task 1.4 copies these into the design's install-time table. Task 3.14 appends its own findings below.

## Python version decision

- `apps/server/.python-version` is `3.13` and `requires-python = ">=3.13"`. uv installed CPython 3.13.16 (`uv python install 3.13`).
- The system `python3` is 3.14.4. It is not used.
- No pinned package needed a different Python version or a different pin.

## Results

| Item | Result |
|---|---|
| Every pinned package installs on 3.13 | Pass. `uv lock` resolved 103 packages. `uv sync --all-extras` installed all of them, including the `eval` extra (numpy 2.5.5, Pillow 13.0.0, scikit-image 0.26.0) and the dev group. Imports of all runtime and eval packages succeed. |
| `langchain-core` 1.8.2 with pydantic 2.14.3 and aiohttp 3.14.5 | Pass. Resolves and imports. `get_debug()` and `get_verbose()` return `False`. |
| `websockets` 17.4 with uvicorn 0.54.0 | Pass for both `ws="websockets"` and `ws="websockets-sansio"`: a real uvicorn server echoes a text frame to a `websockets` 17.4 client (`tests/test_scaffold.py`). The legacy `websockets` implementation emits two deprecation warnings (uvicorn says `--ws websockets` will point at sansio later), so prefer `--ws websockets-sansio` or `--ws auto` in the Dockerfile and entry point. |
| Hypothesis `@given` next to `pytest-asyncio` 1.5 | Pass. A synchronous `@given` test that drives a coroutine with `asyncio.run` runs next to `async def` tests in `asyncio_mode = "auto"`. |
| `uv.lock` contains no `huggingface-hub` | Pass (zero matches). |
| `uv tree --invert --package httpx` | **Differs from the design.** httpx 0.28.1 (released 2024-12-06) is required directly by `langchain-core` 1.8.2, not by `langsmith`. The inverted tree is `httpx -> langchain-core -> rvr-server`. `langsmith` 0.15.0 depends on a different package, `httpx2` 2.16.2, and does not list `httpx`. The "Known transitive exceptions" row for httpx should say it is required by `langchain-core`. Project code does not import it: ruff `TID251` bans `httpx`, `huggingface_hub`, and `langsmith` (verified with a scratch file, 3 findings). |
| `httpx2` | New transitive package, required by `langsmith`. The audit (task 1.4) must evaluate it. |
| `langchain-protocol` 0.0.21 | New transitive package, required by `langchain-core` 1.8.2 and absent from the design's transitive list. |
| Other transitive packages of `langchain-core` | certifi, jsonpatch, packaging, pyyaml, tenacity, typing-extensions, uuid-utils. `langsmith` adds anyio, distro, httpx2, orjson, requests, requests-toolbelt, sniffio, websockets, xxhash, zstandard. `requests` 2.34.2 is installed through `langsmith`. |
| `schemathesis` 4.33.4 | Installs on 3.13. It does not pull in `httpx` (the inverted tree with `--all-groups` shows only `langchain-core`). |
| Starlette `TestClient` | Not used. `tests/support/asgi.py` drives HTTP and WebSocket scopes directly. |
| `pip-audit` 2.10.1 | Installs and runs (`--version`). Flag behavior with an exported lock file is checked in task 1.4. |

## Layout notes

- `apps/server/pyproject.toml` uses `hatchling` and builds both `rvr_server` and `rvr_eval` (`uv build` succeeds).
- Pytest has `asyncio_mode = "auto"`, `pythonpath = ["../../scripts"]`, markers `property` and `live`, and a Hypothesis profile (`max_examples=100`, `deadline=None`) loaded in `tests/conftest.py`.
- mypy strict covers `src` and `tests`. `../../scripts` is on `mypy_path`.

## Tracing guard variable names (task 2.8)
Checked against `langchain-core` 1.8.2 and `langsmith` 0.15.0. `langsmith.utils.get_env_var` is `lru_cache`d and searches the `LANGSMITH` then `LANGCHAIN` prefixes, so the guard must run before the first import. `is_truish` accepts only `true` (any case) and `1`.
- Flags read: `*_TRACING`, `*_TRACING_V2`, `*_OTEL_ENABLED`, `*_OTEL_ONLY`. The guard treats `1`, `true`, `yes`, `on`, and `local` as enabling.
- Credentials and endpoints read: `*_API_KEY`, `*_ENDPOINT`, `*_BASE_URL` (`LANGCHAIN_` only), `*_RUNS_ENDPOINTS`. `*_API_URL` is not read by the installed code but stays in the guard as the design lists it.
- Differs from the design: `OTEL_ONLY`, `BASE_URL`, and `RUNS_ENDPOINTS` were added to the patterns, and `LANGSMITH_TRACING_MODE` is not covered (the forced-false flags already disable tracing).
