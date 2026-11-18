# Task 3.3 notes

Checked locally with langchain-core 1.8.2, pydantic 2.14.3, CPython 3.13 (task 3.14 does the full compatibility check).

- An async-only `Runnable[RestorationRequest, RestorationResult]` subclass needs only `invoke` and `ainvoke`. `InputType` and `OutputType` resolve from the generic arguments, and `input_schema` builds for the pydantic models that hold `bytes` fields with `repr=False`.
- `runnable.with_retry(retry_if_exception_type=(TransientProviderError,), wait_exponential_jitter=False, stop_after_attempt=3).ainvoke(req, {"callbacks": []})` retried once on a `TransientProviderError` and returned the result.
- `PROVIDER_GRACE_MS` is not defined by the spec. It is 1000 ms in `adapters/base.py`.
- Replicate input keys are `image` (frame) and `audio` (audio clip). Model parameters are merged after them, so a configured parameter can override the key.
- The poll URL (`urls.get`) is checked against the same host allowlist as the output URL, because the Authorization header is sent to it. Redirects are not followed on any provider call.
- Tests inject `allowed_schemes=("http",)` and the fake server host. The default scheme list is `("https",)`.
