"""Fallback scenario generation (Requirements 25.5, 16.1 to 16.4, 15.3).

Each scenario drives the real Restoration_Proxy (``create_app``) through an in-memory ASGI call
with a faulty runnable and a ``ManualClock``, and records the HTTP status, error code,
retry-after and elapsed time of every request. The expected Requirement 16 result per step comes
from ``_Reference``, a small model written from the requirements text, so the recorded file
checks the TypeScript restoration controller instead of mirroring it. Nothing here sleeps or
uses a network: time moves only when the faulty runnable or an ``advance`` step moves the clock.

``packages/contracts/vectors/fallback-scenarios.json`` is the output (see ``SCHEMA_DOC``).
Regenerate with ``uv run python -m rvr_eval.fallback`` from ``apps/server``; ``--check`` fails if
the committed file is stale.
"""

from __future__ import annotations

import argparse
import asyncio
import json
import sys
from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Literal

from langchain_core.runnables import RunnableConfig

from rvr_server.adapters.base import (
    BudgetExhausted,
    ProviderError,
    RestorationRequest,
    RestorationResult,
    RestorationRunnable,
)
from rvr_server.app import create_app
from rvr_server.clock import ManualClock
from rvr_server.registry import SessionRegistry
from rvr_server.settings import Settings

SCHEMA_VERSION = 1
LATE_LIMIT = 3
PROBE_INTERVAL_MS = 30_000
BUDGET_MS = 3000
SESSION_ID = "fallback"
ORIGIN = "http://allowed.test"
PNG = b"\x89PNG\r\n\x1a\n" + b"fallback-scenario-frame"

SCHEMA_DOC = """\
fallback-scenarios.json (schemaVersion 1)
{ "schemaVersion": 1, "description": str, "lateLimit": 3, "probeIntervalMs": 30000,
  "scenarios": [ { "name": str, "description": str, "budgetMs": number,
                   "rateLimitPerMin": number, "available": bool, "steps": [Step] } ] }
Step (all times are ms on the scenario clock, which starts at 0):
  { "op": "frame" | "probe",   // POST /restore/frame, or GET /restore/health while suspended
    "response": { "status": int, "code": str | null, "retryAfterSec": int | null,
                  "elapsedMs": number },   // body "code" of the error response, null on 200
    "atMs": number,            // clock when the response arrived
    "expected": Expected }
  { "op": "advance", "ms": number, "atMs": number, "expected": Expected }
Expected (the controller after the step, evaluated at atMs):
  { "outcome": "InBudget" | "Late" | "Error" | "RateLimited" | null,  // null for advance
    "state": "Active" | "Degraded" | "Unavailable", "consecutiveLate": int,
    "rateLimitedUntilMs": number | null, "mayRequest": bool,         // with restoration enabled
    "nextProbeAtMs": number | null,   // set while Unavailable
    "pane": "restored" | "authentic",  // authentic = authentic frame shown, lag 0.0
    "indicator": null | "restoration-unavailable" | "rate-limited" }
Outcome rules: 200 within budgetMs is InBudget, 200 after budgetMs is Late, 504
PROVIDER_TIMEOUT is Late, 429 is RateLimited (overlay, state unchanged), anything else is Error.
"""

Fault = Literal["provider_error", "timeout", "internal"] | None


@dataclass(frozen=True)
class Action:
    """One scripted event. ``frame`` and ``probe`` reach the proxy, ``advance`` moves the clock."""

    op: Literal["frame", "probe", "advance"]
    latency_ms: float = 0.0
    fault: Fault = None
    ms: float = 0.0


@dataclass(frozen=True)
class ScenarioSpec:
    name: str
    description: str
    actions: tuple[Action, ...]
    rate_limit_per_min: int = 120
    available: bool = True


def _frame(latency_ms: float = 200.0, fault: Fault = None) -> Action:
    return Action("frame", latency_ms, fault)


def _probe(latency_ms: float = 200.0, fault: Fault = None) -> Action:
    return Action("probe", latency_ms, fault)


def _advance(ms: float) -> Action:
    return Action("advance", ms=ms)


LATE_MS = 3500.0

SCENARIOS: tuple[ScenarioSpec, ...] = (
    ScenarioSpec(
        "in-budget",
        "A restored frame inside the budget keeps restoration Active.",
        (_frame(200), _frame(2999), _frame(3000)),
    ),
    ScenarioSpec(
        "late-frame",
        "A frame returned after the budget shows the authentic frame (Degraded); an in-budget "
        "frame resets the late counter.",
        (_frame(LATE_MS), _frame(200), _frame(LATE_MS)),
    ),
    ScenarioSpec(
        "late-counter-resets",
        "Two late frames then an in-budget frame never reach three consecutive late frames.",
        (_frame(LATE_MS), _frame(LATE_MS), _frame(200), _frame(LATE_MS), _frame(LATE_MS)),
    ),
    ScenarioSpec(
        "three-late-suspends-then-probe-resumes",
        "Three consecutive late frames (a slow 200, a proxy 504, a slow 200) suspend "
        "restoration; no probe is due at 29.999 s; a probe at 30 s within the budget resumes.",
        (
            _frame(LATE_MS),
            _frame(0, "timeout"),
            _frame(LATE_MS),
            _advance(PROBE_INTERVAL_MS - 1),
            _advance(1),
            _probe(200),
            _frame(200),
        ),
    ),
    ScenarioSpec(
        "late-probe-stays-suspended",
        "A late probe and a failed probe keep restoration Unavailable and schedule the next "
        "probe 30 s later; a later in-budget probe resumes.",
        (
            _frame(LATE_MS),
            _frame(LATE_MS),
            _frame(LATE_MS),
            _advance(PROBE_INTERVAL_MS),
            _probe(LATE_MS),
            _advance(PROBE_INTERVAL_MS),
            _probe(0, "provider_error"),
            _advance(PROBE_INTERVAL_MS),
            _probe(200),
        ),
    ),
    ScenarioSpec(
        "provider-error",
        "A proxy 502 shows the authentic frame and the restoration-unavailable indicator; the "
        "30 s probe resumes restoration.",
        (_frame(0, "provider_error"), _advance(PROBE_INTERVAL_MS), _probe(200)),
    ),
    ScenarioSpec(
        "internal-error",
        "A proxy 500 gives Unavailable.",
        (_frame(0, "internal"),),
    ),
    ScenarioSpec(
        "proxy-unavailable",
        "A proxy with no usable provider answers 503 RESTORATION_UNAVAILABLE: Unavailable.",
        (_frame(0),),
        available=False,
    ),
    ScenarioSpec(
        "rate-limited-overlay",
        "A 429 shows the rate-limited indicator without changing the Active state; requests "
        "resume at the Retry-After time.",
        (
            _frame(LATE_MS),
            _frame(200),
            _frame(200),
            _advance(1000),
            _advance(59_000),
            _frame(200),
        ),
        rate_limit_per_min=2,
    ),
    ScenarioSpec(
        "rate-limited-keeps-late-count",
        "A late frame, a 429, and the next late frame count as consecutive late frames.",
        (
            _frame(LATE_MS),
            _frame(LATE_MS),
            _frame(200),
            _advance(60_000),
            _frame(LATE_MS),
        ),
        rate_limit_per_min=2,
    ),
)


class _FaultyRunnable(RestorationRunnable):
    """Takes ``latency_ms`` on the manual clock, then returns the payload or raises the fault."""

    provider_id = "faulty"

    def __init__(self, clock: ManualClock) -> None:
        self.video_model_id = "faulty-video"
        self.audio_model_id = "faulty-audio"
        self._clock = clock
        self.action = Action("frame")  # set by the driver before each request

    async def ainvoke(
        self, input: RestorationRequest, config: RunnableConfig | None = None, **kwargs: Any
    ) -> RestorationResult:
        action = self.action
        self._clock.advance(action.latency_ms)
        if action.fault == "provider_error":
            raise ProviderError("scripted provider failure")
        if action.fault == "timeout":
            raise BudgetExhausted("scripted budget exhaustion")
        if action.fault == "internal":
            raise RuntimeError("scripted internal failure")
        return RestorationResult(
            kind=input.kind,
            payload=input.payload,
            content_type=input.content_type,
            provider_id=self.provider_id,
            model_id=self.model_id_for(input.kind),
        )


@dataclass(frozen=True)
class _Response:
    status: int
    headers: Mapping[str, str]
    body: bytes


async def _call(
    app: Any, method: str, path: str, headers: Mapping[str, str], body: bytes
) -> _Response:
    scope = {
        "type": "http",
        "asgi": {"version": "3.0"},
        "http_version": "1.1",
        "method": method,
        "scheme": "http",
        "path": path,
        "raw_path": path.encode(),
        "query_string": b"",
        "root_path": "",
        "headers": [(k.lower().encode(), v.encode()) for k, v in headers.items()],
        "client": ("127.0.0.1", 50000),
        "server": ("testserver", 80),
    }
    sent = False

    async def receive() -> dict[str, Any]:
        nonlocal sent
        if not sent:
            sent = True
            return {"type": "http.request", "body": body, "more_body": False}
        await asyncio.Event().wait()
        raise AssertionError("unreachable")

    status = 0
    out_headers: dict[str, str] = {}
    chunks: list[bytes] = []

    async def send(message: dict[str, Any]) -> None:
        nonlocal status
        if message["type"] == "http.response.start":
            status = message["status"]
            out_headers.update(
                {k.decode().lower(): v.decode("latin-1") for k, v in message.get("headers", [])}
            )
        elif message["type"] == "http.response.body":
            chunks.append(message.get("body", b""))

    await app(scope, receive, send)
    return _Response(status, out_headers, b"".join(chunks))


@dataclass
class _Reference:
    """Requirement 16 and 15.3 written out directly (not copied from the TypeScript)."""

    state: str = "Active"
    late: int = 0
    limited_until: float | None = None
    next_probe: float | None = None

    def may_request(self, now: float) -> bool:
        return self.state != "Unavailable" and (
            self.limited_until is None or now >= self.limited_until
        )

    def apply(self, outcome: str, now: float, retry_after_sec: int | None, probe: bool) -> None:
        if outcome == "RateLimited":
            assert retry_after_sec is not None
            until = now + 1000.0 * retry_after_sec
            # Overlapping 429s keep the longest window (Property 32).
            if self.limited_until is None or until > self.limited_until:
                self.limited_until = until
        elif probe:
            if outcome == "InBudget":
                self.state, self.late, self.limited_until, self.next_probe = "Active", 0, None, None
            else:
                self.next_probe = now + PROBE_INTERVAL_MS
        elif outcome == "InBudget":
            self.state, self.late = "Active", 0
        elif outcome == "Error":
            self.state = "Unavailable"
        else:
            self.late += 1
            self.state = "Unavailable" if self.late >= LATE_LIMIT else "Degraded"
        if self.state == "Unavailable" and self.next_probe is None:
            self.next_probe = now + PROBE_INTERVAL_MS

    def expected(self, outcome: str | None, now: float) -> dict[str, Any]:
        if outcome == "RateLimited":
            indicator = "rate-limited"
        elif self.state == "Unavailable":
            indicator = "restoration-unavailable"
        else:
            indicator = None
        return {
            "outcome": outcome,
            "state": self.state,
            "consecutiveLate": self.late,
            "rateLimitedUntilMs": None
            if self.limited_until is None
            else _number(self.limited_until),
            "mayRequest": self.may_request(now),
            "nextProbeAtMs": None if self.next_probe is None else _number(self.next_probe),
            "pane": "restored" if outcome == "InBudget" else "authentic",
            "indicator": indicator,
        }


def _classify(status: int, code: str | None, elapsed_ms: float) -> str:
    if status == 200:
        return "InBudget" if elapsed_ms <= BUDGET_MS else "Late"
    if status == 429:
        return "RateLimited"
    return "Late" if code == "PROVIDER_TIMEOUT" else "Error"


def _number(value: float) -> int | float:
    return int(value) if float(value).is_integer() else value


async def run_scenario(spec: ScenarioSpec) -> dict[str, Any]:
    """Run one scenario against a fresh proxy and return its JSON object."""
    clock = ManualClock()
    runnable = _FaultyRunnable(clock)
    values: dict[str, Any] = {
        "app_env": "development",  # offline harness: no SIGNING_SECRET needed
        "restoration_provider": "replicate",
        "allowed_origins": [ORIGIN],
        "latency_budget_ms": BUDGET_MS,
        "rate_limit_per_min": spec.rate_limit_per_min,
    }
    if spec.available:
        values["replicate_api_token"] = "fallback-scenario-key"
    settings = Settings(**values)
    registry = SessionRegistry()
    registry.open(SESSION_ID, ("a", "b"))
    app = create_app(settings, adapter=runnable, clock=clock, registry=registry)
    ref = _Reference()
    steps: list[dict[str, Any]] = []
    for action in spec.actions:
        if action.op == "advance":
            clock.advance(action.ms)
            steps.append(
                {
                    "op": "advance",
                    "ms": _number(action.ms),
                    "atMs": _number(clock.now_ms()),
                    "expected": ref.expected(None, clock.now_ms()),
                }
            )
            continue
        if action.op == "probe":
            if ref.next_probe is None or clock.now_ms() < ref.next_probe:
                raise ValueError(f"{spec.name}: probe sent before it is due")
        elif spec.available and not ref.may_request(clock.now_ms()):
            raise ValueError(f"{spec.name}: frame sent while the controller forbids requests")
        runnable.action = action
        started = clock.now_ms()
        if action.op == "frame":
            response = await _call(
                app,
                "POST",
                "/restore/frame",
                {"x-session-id": SESSION_ID, "x-frame-seq": "0", "content-type": "image/png"},
                PNG,
            )
        else:
            response = await _call(app, "GET", "/restore/health", {"x-session-id": SESSION_ID}, b"")
        now = clock.now_ms()
        code = None
        if response.status != 200:
            code = json.loads(response.body)["code"]
        retry = response.headers.get("retry-after")
        retry_after = int(retry) if retry is not None else None
        elapsed = now - started
        outcome = _classify(response.status, code, elapsed)
        ref.apply(outcome, now, retry_after, action.op == "probe")
        steps.append(
            {
                "op": action.op,
                "response": {
                    "status": response.status,
                    "code": code,
                    "retryAfterSec": retry_after,
                    "elapsedMs": _number(elapsed),
                },
                "atMs": _number(now),
                "expected": ref.expected(outcome, now),
            }
        )
    return {
        "name": spec.name,
        "description": spec.description,
        "budgetMs": BUDGET_MS,
        "rateLimitPerMin": spec.rate_limit_per_min,
        "available": spec.available,
        "steps": steps,
    }


async def generate_scenarios(
    specs: Sequence[ScenarioSpec] = SCENARIOS,
) -> dict[str, Any]:
    return {
        "schemaVersion": SCHEMA_VERSION,
        "description": (
            "Proxy responses recorded by rvr_eval.fallback with a faulty runnable and a manual "
            "clock, with the expected Requirement 16 controller result per step. Replayed by "
            "apps/web/test/fallback-scenarios.test.ts. Regenerate: cd apps/server && "
            "uv run python -m rvr_eval.fallback"
        ),
        "lateLimit": LATE_LIMIT,
        "probeIntervalMs": PROBE_INTERVAL_MS,
        "scenarios": [await run_scenario(spec) for spec in specs],
    }


def scenarios_json(document: Mapping[str, Any]) -> str:
    return json.dumps(document, indent=2, sort_keys=True) + "\n"


DEFAULT_OUT = (
    Path(__file__).resolve().parents[4]
    / "packages"
    / "contracts"
    / "vectors"
    / "fallback-scenarios.json"
)


def main(argv: Sequence[str] | None = None) -> int:
    parser = argparse.ArgumentParser(prog="python -m rvr_eval.fallback", description=__doc__)
    parser.add_argument("--out", type=Path, default=DEFAULT_OUT)
    parser.add_argument("--check", action="store_true", help="fail if --out is not up to date")
    args = parser.parse_args(argv)
    text = scenarios_json(asyncio.run(generate_scenarios()))
    if args.check:
        if not args.out.is_file() or args.out.read_text(encoding="utf-8") != text:
            print(f"{args.out} is stale; regenerate it", file=sys.stderr)
            return 1
        return 0
    args.out.parent.mkdir(parents=True, exist_ok=True)
    args.out.write_text(text, encoding="utf-8")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
