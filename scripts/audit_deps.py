"""Dependency_Audit (Requirement 27). Standard library only.

Usage: ``uv run python scripts/audit_deps.py [--output deps-audit.json] [--skip-vuln]``

Direct dependencies of every ``package.json`` and of ``apps/server/pyproject.toml`` are checked
against the registry. Locked Python packages that are not direct dependencies are checked too, but
their findings are warnings and never change the exit code.
"""

from __future__ import annotations

import argparse
import calendar
import json
import re
import shutil
import subprocess
import sys
import tomllib
import urllib.error
import urllib.request
from collections import deque
from collections.abc import Callable, Iterable, Mapping
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass, field
from datetime import UTC, datetime
from pathlib import Path
from typing import Any, Literal

Status = Literal["pass", "warn", "fail"]
Ecosystem = Literal["npm", "pypi"]

ROOT = Path(__file__).resolve().parent.parent
REJECTED_FILE = Path(__file__).resolve().parent / "rejected-packages.json"
SKIP_DIRS = {"node_modules", ".git", ".venv", "dist", ".turbo", "__pycache__"}
INACTIVE_CLASSIFIER = "Development Status :: 7 - Inactive"
REQ_NAME = re.compile(r"^\s*([A-Za-z0-9][A-Za-z0-9._-]*)")
USER_AGENT = "rvr-dependency-audit/1.0"


@dataclass(frozen=True)
class Policy:
    """Age thresholds in calendar months and the rejected names per ecosystem."""

    warn_months: int = 12
    fail_months: int = 18
    rejected: Mapping[str, Mapping[str, str]] = field(default_factory=dict)


@dataclass(frozen=True)
class PackageMeta:
    """Registry metadata of the latest release of one package."""

    ecosystem: Ecosystem
    name: str
    version: str | None = None
    release_date: datetime | None = None
    deprecated: bool = False
    yanked: bool = False
    inactive: bool = False


@dataclass(frozen=True)
class Result:
    status: Status
    reason: str


def normalize_name(ecosystem: str, name: str) -> str:
    """PyPI names compare case-insensitively with ``-``, ``_`` and ``.`` equal. npm is exact."""
    if ecosystem == "pypi":
        return re.sub(r"[-_.]+", "-", name).lower()
    return name


def subtract_months(moment: datetime, months: int) -> datetime:
    """Subtract calendar months and clamp the day to the length of the target month."""
    index = moment.year * 12 + (moment.month - 1) - months
    year, month = divmod(index, 12)
    month += 1
    day = min(moment.day, calendar.monthrange(year, month)[1])
    return moment.replace(year=year, month=month, day=day)


def _utc(moment: datetime) -> datetime:
    return moment.replace(tzinfo=UTC) if moment.tzinfo is None else moment.astimezone(UTC)


def rejected_reason(policy: Policy, ecosystem: str, name: str) -> str | None:
    table = policy.rejected.get(ecosystem, {})
    wanted = normalize_name(ecosystem, name)
    for rejected_name, reason in table.items():
        if normalize_name(ecosystem, rejected_name) == wanted:
            return reason
    return None


def evaluate_dependency(
    meta: PackageMeta, now: datetime, policy: Policy, *, direct: bool = True
) -> Result:
    """Pure decision rule. With ``direct=False`` a fail becomes a warn that keeps the reason."""
    result = _evaluate_direct(meta, _utc(now), policy)
    if not direct and result.status == "fail":
        return Result("warn", result.reason)
    return result


def _evaluate_direct(meta: PackageMeta, now: datetime, policy: Policy) -> Result:
    name = meta.name
    rejected = rejected_reason(policy, meta.ecosystem, name)
    if rejected is not None:
        return Result("fail", f"{name} is on the rejected package list: {rejected}")
    if meta.deprecated:
        return Result("fail", f"{name} is deprecated")
    if meta.yanked:
        return Result("fail", f"{name} is yanked")
    if meta.inactive:
        return Result("fail", f"{name} is marked inactive")
    if meta.release_date is None:
        return Result("fail", f"{name} has an unknown release date")
    released = _utc(meta.release_date)
    day = released.date().isoformat()
    if released < subtract_months(now, policy.fail_months):
        return Result(
            "fail", f"{name} latest release {day} is older than {policy.fail_months} months"
        )
    if released < subtract_months(now, policy.warn_months):
        return Result(
            "warn", f"{name} latest release {day} is older than {policy.warn_months} months"
        )
    return Result("pass", f"{name} latest release {day}")


def _get_json(url: str, timeout: float = 30.0) -> Any:
    request = urllib.request.Request(
        url, headers={"User-Agent": USER_AGENT, "Accept": "application/json"}
    )
    with urllib.request.urlopen(request, timeout=timeout) as response:
        return json.load(response)


def _parse_time(text: object) -> datetime | None:
    if not isinstance(text, str):
        return None
    try:
        return _utc(datetime.fromisoformat(text.replace("Z", "+00:00")))
    except ValueError:
        return None


def parse_npm(name: str, doc: Mapping[str, Any]) -> PackageMeta:
    latest = (doc.get("dist-tags") or {}).get("latest")
    if not isinstance(latest, str):
        return PackageMeta("npm", name)
    version_doc = (doc.get("versions") or {}).get(latest) or {}
    return PackageMeta(
        "npm",
        name,
        version=latest,
        release_date=_parse_time((doc.get("time") or {}).get(latest)),
        deprecated=bool(version_doc.get("deprecated")),
    )


def parse_pypi(name: str, doc: Mapping[str, Any]) -> PackageMeta:
    info = doc.get("info") or {}
    files = doc.get("urls") or []
    dates = [d for d in (_parse_time(f.get("upload_time_iso_8601")) for f in files) if d]
    return PackageMeta(
        "pypi",
        name,
        version=info.get("version"),
        release_date=max(dates) if dates else None,
        yanked=any(bool(f.get("yanked")) for f in files),
        inactive=INACTIVE_CLASSIFIER in (info.get("classifiers") or []),
    )


def fetch_meta(ecosystem: str, name: str) -> PackageMeta:
    """Read the latest release metadata from the registry. A fetch error yields unknown metadata."""
    try:
        if ecosystem == "npm":
            # Scoped names keep the "@" and encode only the slash.
            doc = _get_json("https://registry.npmjs.org/" + name.replace("/", "%2F"))
            return parse_npm(name, doc)
        doc = _get_json(f"https://pypi.org/pypi/{name}/json")
        return parse_pypi(name, doc)
    except (urllib.error.URLError, TimeoutError, ValueError, OSError):
        return PackageMeta(ecosystem, name)  # type: ignore[arg-type]


# ---------------------------------------------------------------- collection


def npm_real_name(name: str, spec: str) -> str:
    """Resolve ``alias: npm:real@range`` to the real registry name."""
    if spec.startswith("npm:"):
        target = spec[4:]
        at = target.rfind("@")
        return target[:at] if at > 0 else target
    return name


def collect_npm(root: Path) -> dict[str, dict[str, Any]]:
    found: dict[str, dict[str, Any]] = {}
    for path in sorted(root.rglob("package.json")):
        if SKIP_DIRS & set(path.relative_to(root).parts):
            continue
        data = json.loads(path.read_text(encoding="utf-8"))
        for section in (
            "dependencies",
            "devDependencies",
            "optionalDependencies",
            "peerDependencies",
        ):
            for dep, spec in (data.get(section) or {}).items():
                if str(spec).startswith(("workspace:", "file:", "link:")):
                    continue
                real = npm_real_name(dep, str(spec))
                entry = found.setdefault(real, {"declared": str(spec), "sources": []})
                entry["sources"].append(str(path.relative_to(root)))
    return found


def requirement_name(requirement: str) -> str | None:
    match = REQ_NAME.match(requirement)
    return normalize_name("pypi", match.group(1)) if match else None


def collect_pypi(pyproject: Path) -> dict[str, dict[str, Any]]:
    data = tomllib.loads(pyproject.read_text(encoding="utf-8"))
    project = data.get("project", {})
    lists: list[tuple[str, Iterable[object]]] = [
        ("project.dependencies", project.get("dependencies", []))
    ]
    for extra, reqs in (project.get("optional-dependencies") or {}).items():
        lists.append((f"optional-dependencies.{extra}", reqs))
    for group, reqs in (data.get("dependency-groups") or {}).items():
        lists.append((f"dependency-groups.{group}", reqs))
    found: dict[str, dict[str, Any]] = {}
    for source, reqs in lists:
        for req in reqs:
            if not isinstance(req, str):  # {include-group = ...} entries
                continue
            name = requirement_name(req)
            if name:
                entry = found.setdefault(name, {"declared": req.strip(), "sources": []})
                entry["sources"].append(source)
    return found


def read_lock(lock_path: Path) -> tuple[dict[str, str], dict[str, set[str]], str | None]:
    """Return locked versions, the dependency graph, and the name of the project package."""
    data = tomllib.loads(lock_path.read_text(encoding="utf-8"))
    versions: dict[str, str] = {}
    graph: dict[str, set[str]] = {}
    project: str | None = None
    for pkg in data.get("package", []):
        name = normalize_name("pypi", pkg["name"])
        source = pkg.get("source", {})
        if "registry" not in source:
            project = name
        versions[name] = pkg.get("version", "")
        edges: set[str] = set()
        for dep in pkg.get("dependencies", []):
            edges.add(normalize_name("pypi", dep["name"]))
        for dep_list in (pkg.get("optional-dependencies") or {}).values():
            edges.update(normalize_name("pypi", d["name"]) for d in dep_list)
        for dep_list in (pkg.get("dev-dependencies") or {}).values():
            edges.update(normalize_name("pypi", d["name"]) for d in dep_list)
        graph[name] = edges
    return versions, graph, project


def find_transitive(
    direct: Iterable[str],
    versions: Mapping[str, str],
    graph: Mapping[str, set[str]],
    project: str | None,
) -> dict[str, dict[str, str]]:
    """Map each non-direct locked package to its nearest requiring direct dependency and parent."""
    direct_set = set(direct)
    found: dict[str, dict[str, str]] = {}
    for root in sorted(direct_set):
        queue: deque[tuple[str, str, int]] = deque(
            (child, root, 1) for child in sorted(graph.get(root, ()))
        )
        seen = {root}
        depths: dict[str, tuple[int, str]] = {}
        while queue:
            node, parent, depth = queue.popleft()
            if node in seen:
                continue
            seen.add(node)
            if node not in direct_set and node != project:
                depths[node] = (depth, parent)
            for child in sorted(graph.get(node, ())):
                queue.append((child, node, depth + 1))
        for node, (depth, parent) in depths.items():
            best = found.get(node)
            if best is None or depth < int(best["depth"]):
                found[node] = {"requiring_direct": root, "required_by": parent, "depth": str(depth)}
    return {n: v for n, v in found.items() if n in versions}


# --------------------------------------------------------------------- audit


def load_policy(path: Path = REJECTED_FILE) -> Policy:
    return Policy(rejected=json.loads(path.read_text(encoding="utf-8")))


def _iso(moment: datetime | None) -> str | None:
    return _utc(moment).date().isoformat() if moment else None


def run_audit(
    root: Path,
    now: datetime,
    policy: Policy,
    fetch: Callable[[str, str], PackageMeta] = fetch_meta,
) -> dict[str, Any]:
    npm = collect_npm(root)
    pyproject = root / "apps" / "server" / "pyproject.toml"
    pypi = collect_pypi(pyproject) if pyproject.exists() else {}
    lock_path = root / "apps" / "server" / "uv.lock"
    versions: dict[str, str] = {}
    transitive: dict[str, dict[str, str]] = {}
    if lock_path.exists():
        versions, graph, project = read_lock(lock_path)
        transitive = find_transitive(pypi, versions, graph, project)

    jobs: list[tuple[str, str, bool]] = [("npm", n, True) for n in sorted(npm)]
    jobs += [("pypi", n, True) for n in sorted(pypi)]
    jobs += [("pypi", n, False) for n in sorted(transitive)]
    with ThreadPoolExecutor(max_workers=16) as pool:
        metas = list(pool.map(lambda j: fetch(j[0], j[1]), jobs))

    direct_records: list[dict[str, Any]] = []
    transitive_records: list[dict[str, Any]] = []
    for (eco, name, is_direct), meta in zip(jobs, metas, strict=True):
        result = evaluate_dependency(meta, now, policy, direct=is_direct)
        record: dict[str, Any] = {
            "ecosystem": eco,
            "name": name,
            "version": versions.get(name) if eco == "pypi" else meta.version,
            "latest_version": meta.version,
            "latest_release_date": _iso(meta.release_date),
            "deprecated": meta.deprecated or meta.yanked or meta.inactive,
            "status": result.status,
            "reason": result.reason,
        }
        if is_direct:
            info = npm[name] if eco == "npm" else pypi[name]
            record["declared"] = info["declared"]
            record["sources"] = info["sources"]
            direct_records.append(record)
        else:
            record["requiring_direct"] = transitive[name]["requiring_direct"]
            record["required_by"] = transitive[name]["required_by"]
            transitive_records.append(record)
    return {
        "generated_at": now.isoformat(),
        "direct": direct_records,
        "transitive": transitive_records,
    }


# ------------------------------------------------------- vulnerability audits


def _run(cmd: list[str], cwd: Path) -> subprocess.CompletedProcess[str]:
    return subprocess.run(cmd, cwd=cwd, capture_output=True, text=True, check=False)


def audit_npm_vulns(root: Path) -> list[str]:
    """Run ``pnpm audit --audit-level=high``. Return failure lines (empty when clean)."""
    if shutil.which("pnpm") is None:
        return ["pnpm audit could not run: pnpm not found"]
    proc = _run(["pnpm", "audit", "--audit-level=high", "--json"], root)
    if proc.returncode == 0:
        return []
    names: set[str] = set()
    try:
        data = json.loads(proc.stdout)
        for advisory in (data.get("advisories") or {}).values():
            if advisory.get("severity") in ("high", "critical"):
                names.add(str(advisory.get("module_name")))
    except (ValueError, AttributeError):
        pass
    if names:
        return [f"pnpm audit: high or critical vulnerability in {n}" for n in sorted(names)]
    tail = (proc.stdout + proc.stderr).strip().splitlines()[-5:]
    return ["pnpm audit failed (exit {}): {}".format(proc.returncode, " | ".join(tail))]


def audit_python_vulns(root: Path) -> list[str]:
    """Export the lock file and run pip-audit on it. pip-audit does not report severity, so any
    known vulnerability fails the audit."""
    server = root / "apps" / "server"
    export = _run(
        [
            "uv",
            "export",
            "--frozen",
            "--all-groups",
            "--all-extras",
            "--no-hashes",
            "--no-emit-project",
        ],
        server,
    )
    if export.returncode != 0:
        return [f"uv export failed: {export.stderr.strip()}"]
    requirements = server / ".audit-requirements.txt"
    requirements.write_text(export.stdout, encoding="utf-8")
    try:
        proc = _run(
            [
                "uv",
                "run",
                "--frozen",
                "pip-audit",
                "-r",
                str(requirements),
                "--no-deps",
                "--disable-pip",
                "-f",
                "json",
                "--progress-spinner",
                "off",
            ],
            server,
        )
    finally:
        requirements.unlink(missing_ok=True)
    try:
        data = json.loads(proc.stdout)
    except ValueError:
        return [f"pip-audit failed (exit {proc.returncode}): {proc.stderr.strip()[-300:]}"]
    problems: list[str] = []
    for dep in data.get("dependencies", []):
        for vuln in dep.get("vulns", []):
            problems.append(f"pip-audit: {dep['name']} {dep.get('version')} has {vuln.get('id')}")
    return problems


# ---------------------------------------------------------------------- main


def render_report(report: Mapping[str, Any], vuln_failures: list[str]) -> tuple[str, int]:
    lines: list[str] = []
    failures = 0
    for rec in report["direct"]:
        if rec["status"] == "fail":
            failures += 1
            lines.append(f"FAIL  {rec['ecosystem']}:{rec['name']}: {rec['reason']}")
        elif rec["status"] == "warn":
            lines.append(f"WARN  {rec['ecosystem']}:{rec['name']}: {rec['reason']}")
    for rec in report["transitive"]:
        if rec["status"] != "pass":
            via = (
                ""
                if rec["required_by"] == rec["requiring_direct"]
                else f" via {rec['required_by']}"
            )
            lines.append(
                f"WARN  transitive {rec['name']} (required by {rec['requiring_direct']}{via}): "
                f"{rec['reason']}"
            )
    for problem in vuln_failures:
        failures += 1
        lines.append(f"FAIL  {problem}")
    lines.append(
        f"{len(report['direct'])} direct and {len(report['transitive'])} transitive packages, "
        f"{failures} failure(s)"
    )
    return "\n".join(lines), (1 if failures else 0)


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Dependency_Audit (Requirement 27)")
    parser.add_argument("--root", type=Path, default=ROOT)
    parser.add_argument("--output", type=Path, default=None, help="default: <root>/deps-audit.json")
    parser.add_argument("--skip-vuln", action="store_true", help="skip pnpm audit and pip-audit")
    args = parser.parse_args(argv)
    root: Path = args.root.resolve()
    report = run_audit(root, datetime.now(UTC), load_policy())
    vuln: list[str] = [] if args.skip_vuln else audit_npm_vulns(root) + audit_python_vulns(root)
    report["vulnerabilities"] = vuln
    output: Path = args.output or root / "deps-audit.json"
    output.write_text(json.dumps(report, indent=2) + "\n", encoding="utf-8")
    text, code = render_report(report, vuln)
    print(text)
    return code


if __name__ == "__main__":
    sys.exit(main())
