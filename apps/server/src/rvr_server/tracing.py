"""Tracing guard (Requirements 14.8 and 14.9).

LangSmith can ship run inputs to a third party, and LangSmith caches its environment reads.
``rvr_server/__init__.py`` therefore calls these functions before any module imports LangChain.
Variable names were confirmed against the installed ``langchain-core`` 1.8.2 and ``langsmith``
0.15.0 (see docs/install-notes-server.md).
"""

from __future__ import annotations

import re
from collections.abc import Mapping, MutableMapping
from typing import TYPE_CHECKING

if TYPE_CHECKING:
    from rvr_server.settings import ConfigIssue

# Flags: must be false-like or unset. ``OTEL_ONLY`` is a legacy flag read by langsmith 0.15.
FLAG_PATTERN = re.compile(r"^(LANGSMITH|LANGCHAIN)_(TRACING(_V2)?|OTEL_ENABLED|OTEL_ONLY)$")
# Credentials and endpoints: must be unset or empty. langsmith 0.15 also reads ``BASE_URL``
# and ``RUNS_ENDPOINTS``.
FORBIDDEN_PATTERN = re.compile(
    r"^(LANGSMITH|LANGCHAIN)_(API_KEY|ENDPOINT|API_URL|BASE_URL|RUNS_ENDPOINTS)$"
)
TRUE_LIKE = frozenset({"1", "true", "yes", "on", "local"})


def tracing_issues(env: Mapping[str, str]) -> list[ConfigIssue]:
    """Return one issue per offending variable, sorted by name. Values are never included."""
    from rvr_server.settings import ConfigIssue

    issues: list[ConfigIssue] = []
    for name, value in env.items():
        if FLAG_PATTERN.match(name) and value.strip().lower() in TRUE_LIKE:
            issues.append(ConfigIssue(field=name, reason="tracing enabled", value=None))
        if FORBIDDEN_PATTERN.match(name) and value.strip() != "":
            issues.append(
                ConfigIssue(field=name, reason="tracing credential or endpoint set", value=None)
            )
    return sorted(issues, key=lambda issue: (issue.field, issue.reason))


def force_tracing_off(environ: MutableMapping[str, str]) -> None:
    environ["LANGSMITH_TRACING"] = "false"
    environ["LANGCHAIN_TRACING_V2"] = "false"
