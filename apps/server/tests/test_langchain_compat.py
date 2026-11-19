"""langchain-core 1.8.2 compatibility check (task 3.14). Findings: docs/install-notes-3.14.md."""

from __future__ import annotations

import ast
import asyncio
import inspect
import os
import subprocess
import sys
import time
from importlib import metadata
from pathlib import Path

import pytest
from langchain_core.globals import get_debug, get_verbose
from langchain_core.runnables import Runnable, RunnableConfig

from rvr_server.adapters.base import (
    ProviderError,
    RestorationKind,
    RestorationRequest,
    RestorationResult,
    RestorationRunnable,
    TransientProviderError,
)
from rvr_server.clock import ManualClock
from tests.support.fakes import HANG, ProbeRunnable, ScriptedRunnable

SERVER_DIR = Path(__file__).resolve().parents[1]
REPO_DIR = SERVER_DIR.parents[1]
SRC_DIR = SERVER_DIR / "src"


def make_request(deadline_ms: float = 10_000.0) -> RestorationRequest:
    return RestorationRequest(
        kind=RestorationKind.FRAME,
        payload=b"\x89PNG-in",
        content_type="image/png",
        deadline_ms=deadline_ms,
    )


def leg(
    name: str, clock: ManualClock, *script: bytes | ProviderError | TransientProviderError
) -> ScriptedRunnable:
    return ScriptedRunnable(provider_id=name, clock=clock, script=script)


def test_langchain_core_version_and_python() -> None:
    assert sys.version_info[:2] == (3, 13)
    assert metadata.version("langchain-core") == "1.8.2"
    assert metadata.version("pydantic").startswith("2.14")


async def test_async_only_runnable_with_retry_and_fallbacks() -> None:
    clock = ManualClock(0)
    primary = leg("primary", clock, TransientProviderError("t1"), b"ok-primary")
    backup = leg("backup", clock, b"ok-backup")
    assert isinstance(primary, RestorationRunnable)
    chain = primary.with_retry(
        retry_if_exception_type=(TransientProviderError,),
        wait_exponential_jitter=False,
        stop_after_attempt=3,
    ).with_fallbacks([backup], exceptions_to_handle=(ProviderError,))
    result = await chain.ainvoke(make_request(), {"callbacks": []})
    assert result.payload == b"ok-primary"
    assert len(primary.calls) == 2
    assert backup.calls == []
    with pytest.raises(NotImplementedError):
        primary.invoke(make_request())


def test_with_retry_and_with_fallbacks_argument_names() -> None:
    retry = inspect.signature(Runnable.with_retry).parameters
    assert {
        "retry_if_exception_type",
        "wait_exponential_jitter",
        "exponential_jitter_params",
        "stop_after_attempt",
    } <= set(retry)
    fallbacks = inspect.signature(Runnable.with_fallbacks).parameters
    assert {"fallbacks", "exceptions_to_handle", "exception_key"} <= set(fallbacks)


async def test_no_wait_between_attempts_without_jitter() -> None:
    clock = ManualClock(0)
    flaky = leg("flaky", clock, TransientProviderError("a"), TransientProviderError("b"), b"ok")
    chain = flaky.with_retry(
        retry_if_exception_type=(TransientProviderError,),
        wait_exponential_jitter=False,
        stop_after_attempt=3,
    )
    started = time.monotonic()
    result = await chain.ainvoke(make_request(), {"callbacks": []})
    elapsed = time.monotonic() - started
    assert result.payload == b"ok"
    assert len(flaky.calls) == 3
    assert elapsed < 0.5  # the default jittered wait starts at about 1 s


async def test_retry_does_not_retry_other_errors_and_exhaustion_raises_last() -> None:
    clock = ManualClock(0)
    hard = leg("hard", clock, ProviderError("hard"))
    chain = hard.with_retry(
        retry_if_exception_type=(TransientProviderError,),
        wait_exponential_jitter=False,
        stop_after_attempt=3,
    )
    with pytest.raises(ProviderError, match="hard"):
        await chain.ainvoke(make_request(), {"callbacks": []})
    assert len(hard.calls) == 1
    soft = leg("soft", clock, TransientProviderError("soft"))
    with pytest.raises(TransientProviderError, match="soft"):
        await soft.with_retry(
            retry_if_exception_type=(TransientProviderError,),
            wait_exponential_jitter=False,
            stop_after_attempt=2,
        ).ainvoke(make_request(), {"callbacks": []})
    assert len(soft.calls) == 2


async def test_with_fallbacks_reraises_first_handled_error() -> None:
    clock = ManualClock(0)
    one = leg("one", clock, ProviderError("first"))
    two = leg("two", clock, ProviderError("second"))
    chain = one.with_fallbacks([two], exceptions_to_handle=(ProviderError,))
    with pytest.raises(ProviderError, match="first"):
        await chain.ainvoke(make_request(), {"callbacks": []})
    assert len(one.calls) == 1
    assert len(two.calls) == 1


async def test_with_fallbacks_unhandled_exception_propagates_at_once() -> None:
    clock = ManualClock(0)

    class Boom(RestorationRunnable):
        provider_id = "boom"
        video_model_id = "v"
        audio_model_id = "a"

        async def ainvoke(
            self, input: RestorationRequest, config: RunnableConfig | None = None, **kwargs: object
        ) -> RestorationResult:
            raise ValueError("unhandled")

    backup = leg("backup", clock, b"ok")
    chain = Boom().with_fallbacks([backup], exceptions_to_handle=(ProviderError,))
    with pytest.raises(ValueError, match="unhandled"):
        await chain.ainvoke(make_request(), {"callbacks": []})
    assert backup.calls == []


async def test_scripted_runnable_records_deadline_latency_and_hang() -> None:
    clock = ManualClock(5)
    scripted = ScriptedRunnable(
        provider_id="s", clock=clock, script=[b"x", HANG], latencies_ms=[250.0]
    )
    await scripted.ainvoke(make_request(deadline_ms=900.0))
    assert clock.now_ms() == 255.0
    assert [(c.deadline_ms, c.started_ms) for c in scripted.calls] == [(900.0, 5.0)]
    with pytest.raises(TimeoutError):
        await asyncio.wait_for(scripted.ainvoke(make_request()), timeout=0.05)
    assert len(scripted.calls) == 2


async def test_max_concurrency_does_not_cap_independent_ainvoke_calls() -> None:
    state = {"now": 0, "peak": 0}

    class Slow(RestorationRunnable):
        provider_id = "slow"
        video_model_id = "v"
        audio_model_id = "a"

        async def ainvoke(
            self, input: RestorationRequest, config: RunnableConfig | None = None, **kwargs: object
        ) -> RestorationResult:
            state["now"] += 1
            state["peak"] = max(state["peak"], state["now"])
            await asyncio.sleep(0.02)
            state["now"] -= 1
            return RestorationResult(
                kind=input.kind,
                payload=b"r",
                content_type=input.content_type,
                provider_id="slow",
                model_id="v",
            )

    chain = Slow().with_retry(wait_exponential_jitter=False)
    config: RunnableConfig = {"callbacks": [], "max_concurrency": 1}
    await asyncio.gather(*(chain.ainvoke(make_request(), config) for _ in range(5)))
    assert state["peak"] == 5
    # Inside one abatch call the same setting does cap concurrency.
    state["peak"] = 0
    await Slow().abatch([make_request() for _ in range(5)], config)
    assert state["peak"] == 1


def test_bytes_fields_work_as_runnable_input_and_output() -> None:
    clock = ManualClock(0)
    runnable = leg("b", clock, b"\x00\xffout")
    assert runnable.InputType is RestorationRequest
    assert runnable.OutputType is RestorationResult
    runnable.get_input_jsonschema()
    runnable.get_output_jsonschema()
    result = asyncio.run(runnable.ainvoke(make_request()))
    assert result.payload == b"\x00\xffout"
    assert "out" not in repr(result)  # payload stays out of repr


async def test_probe_runnable_sees_no_callback_handlers() -> None:
    probe = ProbeRunnable()
    chain = probe.with_retry(wait_exponential_jitter=False).with_fallbacks(
        [ProbeRunnable()], exceptions_to_handle=(ProviderError,)
    )
    await chain.ainvoke(make_request(), {"callbacks": []})
    assert probe.seen_handlers == [[]]


def test_get_debug_and_get_verbose_are_false() -> None:
    assert get_debug() is False
    assert get_verbose() is False


def test_huggingface_hub_not_installed_or_imported() -> None:
    with pytest.raises(metadata.PackageNotFoundError):
        metadata.version("huggingface-hub")
    assert "huggingface-hub" not in (REPO_DIR / "apps/server/uv.lock").read_text()
    for path in SRC_DIR.rglob("*.py"):
        for node in ast.walk(ast.parse(path.read_text())):
            names: list[str] = []
            if isinstance(node, ast.Import):
                names = [alias.name for alias in node.names]
            elif isinstance(node, ast.ImportFrom) and node.module:
                names = [node.module]
            assert not any(n.split(".")[0] == "huggingface_hub" for n in names), path


def test_httpx_comes_from_langchain_core_and_langsmith_uses_httpx2() -> None:
    def requirement_names(dist: str) -> set[str]:
        return {
            r.split(";")[0].split("[")[0].split(">")[0].split("<")[0].split("=")[0].strip().lower()
            for r in (metadata.requires(dist) or [])
        }

    assert "httpx" in requirement_names("langchain-core")
    assert metadata.version("httpx") == "0.28.1"
    langsmith = requirement_names("langsmith")
    assert "httpx2" in langsmith
    assert "httpx" not in langsmith


def test_tracing_guard_runs_before_langsmith_reads_environment() -> None:
    script = (
        "import os\n"
        "os.environ['LANGSMITH_TRACING']='true'\n"
        "os.environ['LANGCHAIN_TRACING_V2']='true'\n"
        "import rvr_server\n"
        "from langsmith.utils import tracing_is_enabled\n"
        "print(tracing_is_enabled(), len(rvr_server.STARTUP_TRACING_ISSUES))\n"
    )
    guarded = subprocess.run(
        [sys.executable, "-c", script], capture_output=True, text=True, check=True, cwd=SERVER_DIR
    )
    assert guarded.stdout.split() == ["False", "2"]
    unguarded = subprocess.run(
        [
            sys.executable,
            "-c",
            "from langsmith.utils import tracing_is_enabled; print(tracing_is_enabled())",
        ],
        capture_output=True,
        text=True,
        check=True,
        cwd=SERVER_DIR,
        env={
            **{
                k: v
                for k, v in os.environ.items()
                if not k.startswith(("LANGSMITH_", "LANGCHAIN_"))
            },
            "LANGSMITH_TRACING": "true",
        },
    )
    assert unguarded.stdout.split() == ["True"]
