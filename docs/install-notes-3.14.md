# Task 3.14 notes: langchain-core compatibility check
Checked with `langchain-core` 1.8.2, pydantic 2.14.3, `langsmith` 0.15.0, CPython 3.13. Every item is asserted in `apps/server/tests/test_langchain_compat.py`. No behavior differs from the design, so task 3.15 needs no chain change from these results.
| Item | Result |
|---|---|
| Imports on 3.13 | Pass. |
| Async-only `RestorationRunnable` with `with_retry` and `with_fallbacks` through `ainvoke` | Pass. A subclass that implements only `ainvoke` (`invoke` raises `NotImplementedError`) retries a `TransientProviderError` and falls back to the next leg. `InputType` and `OutputType` resolve from the generic arguments. |
| `with_retry` argument names | `retry_if_exception_type`, `wait_exponential_jitter`, `exponential_jitter_params`, `stop_after_attempt`. Defaults: `(Exception,)`, `True`, `None`, `3`. |
| `with_fallbacks` argument names | `fallbacks`, `exceptions_to_handle` (default `(Exception,)`), `exception_key`. |
| No wait between attempts with `wait_exponential_jitter=False` | Pass. Three attempts finish in under 0.5 s of real time. The jittered default starts near 1 s. A non-matching exception is not retried. When attempts run out, the last exception is raised. |
| `with_fallbacks` error handling | When every leg raises a handled error, the first leg's error is re-raised. An unhandled exception (for example `ValueError` when only `ProviderError` is handled) propagates at once and later legs are not called. |
| `RunnableConfig.max_concurrency` scope | It does not cap independent `ainvoke` calls: five concurrent `ainvoke` calls with `max_concurrency=1` reached a peak of 5 in flight. It does cap inside one `abatch` call (peak 1). The cross-request cap therefore stays in `GuardedRunnable` (task 3.15). |
| pydantic models with `bytes` fields as Input and Output | Pass. The input and output JSON schemas build, and `repr` still hides the payload. |
| Callback handlers | A chain invoked with `{"callbacks": []}` reaches the leaf with no handlers (`ProbeRunnable`). |
| `get_debug()` and `get_verbose()` | Both `False`. |
| `huggingface_hub` | Not installed, not in `uv.lock`, and not imported by any module under `src`. |
| `httpx` provenance | `httpx` 0.28.1 is required directly by `langchain-core` 1.8.2. `langsmith` 0.15.0 requires `httpx2` and not `httpx`. |
## Tracing variable names and guard ordering
- The flag and credential names match the task 2.8 list in `docs/install-notes-server.md`: `LANGSMITH_TRACING`, `LANGCHAIN_TRACING_V2`, and the `*_API_KEY`, `*_ENDPOINT` family.
- Ordering matters. In a fresh process with `LANGSMITH_TRACING=true`, `langsmith.utils.tracing_is_enabled()` returns `True` when `langsmith` is imported alone. After `import rvr_server` first (which runs `force_tracing_off`), the same call returns `False` and `STARTUP_TRACING_ISSUES` lists both offending variables.
- Mixed values are order sensitive: with `LANGSMITH_TRACING=true` inherited next to `LANGCHAIN_TRACING_V2=false`, `tracing_is_enabled()` returned `False`. The guard still sets both variables to `false`, so this does not change the design.
## Test fakes
`tests/support/fakes.py` holds `ScriptedRunnable` (per-call script of bytes, `TransientProviderError`, `ProviderError`, or `HANG`; the last step repeats; scripted latency advances the `ManualClock`; records `provider_id`, `deadline_ms`, and start time; optional shared `call_log` for cross-leg ordering) and `ProbeRunnable` (records the handlers it receives, accepting a list or a callback manager).
