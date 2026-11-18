from __future__ import annotations

import subprocess
import sys

from hypothesis import given
from hypothesis import strategies as st

from rvr_server.tracing import force_tracing_off, tracing_issues

_PREFIX = st.sampled_from(["LANGSMITH", "LANGCHAIN"])
_FLAGS = ["TRACING", "TRACING_V2", "OTEL_ENABLED"]
_FORBIDDEN = ["API_KEY", "ENDPOINT", "API_URL"]


def test_flags_true_like_are_reported_by_name_only() -> None:
    env = {"LANGSMITH_TRACING": " TRUE ", "LANGCHAIN_TRACING_V2": "false", "OTHER": "1"}
    issues = tracing_issues(env)
    assert [i.field for i in issues] == ["LANGSMITH_TRACING"]
    assert all(i.value is None for i in issues)


def test_credentials_reported_when_non_empty() -> None:
    env = {"LANGSMITH_API_KEY": "lsv2_secret", "LANGCHAIN_ENDPOINT": "  ", "LANGSMITH_API_URL": "x"}
    issues = tracing_issues(env)
    assert [i.field for i in issues] == ["LANGSMITH_API_KEY", "LANGSMITH_API_URL"]
    assert "lsv2_secret" not in repr(issues)


def test_force_tracing_off_sets_both_flags() -> None:
    environ = {"LANGSMITH_TRACING": "true"}
    force_tracing_off(environ)
    assert environ == {"LANGSMITH_TRACING": "false", "LANGCHAIN_TRACING_V2": "false"}


@given(
    prefix=_PREFIX,
    flag=st.sampled_from(_FLAGS),
    cred=st.sampled_from(_FORBIDDEN),
    on=st.sampled_from(["1", "true", "True", "yes", "ON"]),
    off=st.sampled_from(["", "0", "false", "no", "off"]),
    secret=st.text(min_size=1, alphabet="abc123"),
)
def test_issues_match_violations_and_force_off_clears_flags(
    prefix: str, flag: str, cred: str, on: str, off: str, secret: str
) -> None:
    flag_name = f"{prefix}_{flag}"
    cred_name = f"{prefix}_{cred}"
    assert [i.field for i in tracing_issues({flag_name: on, cred_name: secret})] == sorted(
        [flag_name, cred_name]
    )
    assert tracing_issues({flag_name: off, cred_name: ""}) == []
    environ = {flag_name: on}
    force_tracing_off(environ)
    assert environ["LANGSMITH_TRACING"] == environ["LANGCHAIN_TRACING_V2"] == "false"


def test_package_import_records_issues_and_forces_flags_off_before_langchain() -> None:
    code = (
        "import os, sys\n"
        "import rvr_server\n"
        "assert 'langchain_core' not in sys.modules and 'langsmith' not in sys.modules\n"
        "assert [i.field for i in rvr_server.STARTUP_TRACING_ISSUES] == "
        "['LANGCHAIN_API_KEY', 'LANGSMITH_TRACING']\n"
        "assert os.environ['LANGSMITH_TRACING'] == os.environ['LANGCHAIN_TRACING_V2'] == 'false'\n"
        "from langsmith import utils\n"
        "assert utils.tracing_is_enabled() is False\n"
    )
    env = {"PATH": "", "LANGSMITH_TRACING": "true", "LANGCHAIN_API_KEY": "k"}
    result = subprocess.run([sys.executable, "-c", code], env=env, capture_output=True, text=True)
    assert result.returncode == 0, result.stderr
