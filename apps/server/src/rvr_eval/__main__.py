"""Command line: ``python -m rvr_eval run ...`` and ``python -m rvr_eval compare ...``.

``run`` evaluates the images in a directory with one of three adapters:

* ``--baseline passthrough`` returns the degraded frame unchanged. No network.
* ``--replay DIR`` replays recorded provider responses (``JsonDirStore``) on a ``ManualClock``,
  so the report is identical across runs. No network. Suitable for CI.
* ``--live replicate`` calls the provider and needs ``--allow-network`` and the
  ``REPLICATE_API_TOKEN`` environment variable. ``--record-dir`` stores the responses for replay.

Exit codes: 0 ok, 1 the run or comparison failed, 2 bad arguments.
"""

from __future__ import annotations

import argparse
import asyncio
import os
import sys
from collections.abc import Sequence
from pathlib import Path

from rvr_eval.degrade import RESOLUTION
from rvr_eval.harness import EvalOptions, LoadedSample, run_evaluation
from rvr_eval.imageio import load_frame
from rvr_eval.report import compare_reports, load_report, write_report
from rvr_server.adapters.base import RestorationError, RestorationRunnable
from rvr_server.adapters.passthrough import PassthroughRunnable
from rvr_server.adapters.recording import JsonDirStore, RecordRunnable, ReplayRunnable
from rvr_server.clock import Clock, ManualClock, MonotonicClock

IMAGE_SUFFIXES = frozenset({".png", ".jpg", ".jpeg"})
DEFAULT_BUDGET_MS = 3000.0
DEFAULT_RATE_LIMIT = 120


def load_samples(directory: Path) -> list[LoadedSample]:
    """Load every PNG or JPEG in ``directory`` in file name order. The id is the file stem."""
    paths = sorted(
        p for p in directory.iterdir() if p.is_file() and p.suffix.lower() in IMAGE_SUFFIXES
    )
    return [LoadedSample(id=p.stem, rgb=load_frame(p)) for p in paths]


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(prog="rvr_eval", description="Restoration evaluation harness")
    sub = parser.add_subparsers(dest="command", required=True)

    run = sub.add_parser("run", help="evaluate a directory of images")
    run.add_argument("--images", type=Path, required=True, help="directory of PNG or JPEG files")
    run.add_argument("--out", type=Path, required=True, help="report JSON path")
    run.add_argument("--mode", choices=["Grayscale_4bit", "Color_24bit"], default="Grayscale_4bit")
    run.add_argument("--profile", choices=sorted(RESOLUTION), default="Standard")
    run.add_argument("--budget-ms", type=float, default=DEFAULT_BUDGET_MS)
    run.add_argument(
        "--rate-limit", type=int, default=DEFAULT_RATE_LIMIT, help="requests per minute"
    )
    run.add_argument("--model-id", default="replay", help="video model id (replay and live)")
    run.add_argument("--provider-id", default="replay", help="provider id (replay)")
    source = run.add_mutually_exclusive_group(required=True)
    source.add_argument("--baseline", choices=["passthrough"])
    source.add_argument("--replay", type=Path, metavar="DIR", help="directory of recordings")
    source.add_argument("--live", choices=["replicate"])
    run.add_argument("--allow-network", action="store_true", help="required for --live")
    run.add_argument("--record-dir", type=Path, help="with --live, store responses here")

    compare = sub.add_parser("compare", help="compare two report files")
    compare.add_argument("report_a", type=Path)
    compare.add_argument("report_b", type=Path)
    compare.add_argument("--out", type=Path, required=True)
    return parser


async def _run_live(args: argparse.Namespace, samples: list[LoadedSample]) -> int:
    import aiohttp  # imported here so offline modes never load a network client
    from pydantic import SecretStr

    from rvr_server.adapters.replicate import ReplicateRunnable

    token = os.environ.get("REPLICATE_API_TOKEN", "")
    if not token:
        print("REPLICATE_API_TOKEN is not set", file=sys.stderr)
        return 1
    clock = MonotonicClock()
    async with aiohttp.ClientSession() as session:
        adapter: RestorationRunnable = ReplicateRunnable(
            session, clock, SecretStr(token), args.model_id, args.model_id
        )
        if args.record_dir is not None:
            adapter = RecordRunnable(adapter, JsonDirStore(args.record_dir), clock)
        return await _evaluate(args, samples, adapter, clock)


async def _evaluate(
    args: argparse.Namespace,
    samples: list[LoadedSample],
    adapter: RestorationRunnable,
    clock: Clock,
) -> int:
    opts = EvalOptions(
        mode=args.mode,
        profile=args.profile,
        budget_ms=args.budget_ms,
        adapter=adapter,
        rate_limit_per_min=args.rate_limit,
        clock=clock,
    )
    report = await run_evaluation(samples, opts)
    write_report(report, args.out)
    return 0


def _cmd_run(args: argparse.Namespace) -> int:
    if args.rate_limit < 1 or args.budget_ms <= 0:
        print("--rate-limit and --budget-ms must be positive", file=sys.stderr)
        return 2
    if args.live is not None and not args.allow_network:
        print("--live needs --allow-network", file=sys.stderr)
        return 2
    if not args.images.is_dir():
        print(f"not a directory: {args.images}", file=sys.stderr)
        return 1
    samples = load_samples(args.images)
    if not samples:
        print(f"no images in {args.images}", file=sys.stderr)
        return 1
    if args.live is not None:
        return asyncio.run(_run_live(args, samples))
    if args.replay is not None:
        manual = ManualClock()
        adapter: RestorationRunnable = ReplayRunnable(
            JsonDirStore(args.replay), args.provider_id, args.model_id, args.model_id, manual
        )
        return asyncio.run(_evaluate(args, samples, adapter, manual))
    return asyncio.run(_evaluate(args, samples, PassthroughRunnable(), ManualClock()))


def _cmd_compare(args: argparse.Namespace) -> int:
    comparison = compare_reports(load_report(args.report_a), load_report(args.report_b))
    write_report(comparison, args.out)
    return 0


def main(argv: Sequence[str] | None = None) -> int:
    args = build_parser().parse_args(argv)
    try:
        if args.command == "run":
            return _cmd_run(args)
        return _cmd_compare(args)
    except (RestorationError, ValueError, OSError) as exc:
        print(f"error: {exc}", file=sys.stderr)
        return 1


if __name__ == "__main__":
    sys.exit(main())
