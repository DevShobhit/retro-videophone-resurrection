"""Retro Videophone Resurrection server."""

import os as _os

from rvr_server.tracing import force_tracing_off as _force_tracing_off
from rvr_server.tracing import tracing_issues as _tracing_issues

# Must stay before any import that can load LangChain or LangSmith: they cache environment reads.
STARTUP_TRACING_ISSUES = _tracing_issues(_os.environ)
_force_tracing_off(_os.environ)
