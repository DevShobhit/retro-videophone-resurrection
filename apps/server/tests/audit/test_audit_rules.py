"""Property tests for the Dependency_Audit decision rules (Requirement 27). No network access."""

from __future__ import annotations

from datetime import UTC, datetime, timedelta

import audit_deps
import pytest
from audit_deps import PackageMeta, Policy, evaluate_dependency
from hypothesis import given
from hypothesis import strategies as st

_names = st.from_regex(r"[a-z][a-z0-9]{0,8}(?:[-_.][a-z0-9]{1,5}){0,2}", fullmatch=True)
_ecosystems = st.sampled_from(["npm", "pypi"])
# Day <= 28 so that "same day, N months earlier" exists in every month.
_now = st.builds(
    lambda y, m, d, s: datetime(y, m, d, tzinfo=UTC) + timedelta(seconds=s),
    st.integers(2000, 2090),
    st.integers(1, 12),
    st.integers(1, 28),
    st.integers(0, 86399),
)
_policies = st.integers(1, 24).flatmap(
    lambda warn: st.integers(warn + 1, warn + 24).map(lambda fail: Policy(warn, fail))
)


def _months_before(moment: datetime, months: int) -> datetime:
    year, month0 = divmod(moment.year * 12 + moment.month - 1 - months, 12)
    return moment.replace(year=year, month=month0 + 1)


@pytest.fixture(autouse=True)
def _no_registry(monkeypatch: pytest.MonkeyPatch) -> None:
    def forbidden(*_: object, **__: object) -> PackageMeta:
        raise AssertionError("fetch_meta must not be called")

    monkeypatch.setattr(audit_deps, "fetch_meta", forbidden)


@pytest.mark.property(42)
@given(
    eco=_ecosystems,
    name=_names,
    now=_now,
    policy=_policies,
    offset=st.integers(-400 * 86400, 400 * 86400),
    boundary=st.sampled_from(["warn", "fail"]),
)
def test_property_42_age_thresholds(
    eco: str, name: str, now: datetime, policy: Policy, offset: int, boundary: str
) -> None:
    """Feature: retro-videophone-resurrection, Property 42: Dependency audit decision rules
    **Validates: Requirements 27.3, 27.4, 27.5, 27.6, 27.10**
    """

    def meta_of(released: datetime) -> PackageMeta:
        return PackageMeta(eco, name, "1.0", released)  # type: ignore[arg-type]

    warn_at = _months_before(now, policy.warn_months)
    fail_at = _months_before(now, policy.fail_months)
    # Exactly at a threshold is not older than it.
    assert evaluate_dependency(meta_of(warn_at), now, policy).status == "pass"
    assert evaluate_dependency(meta_of(fail_at), now, policy).status == "warn"
    just_past = timedelta(seconds=1)
    assert evaluate_dependency(meta_of(warn_at - just_past), now, policy).status == "warn"
    assert evaluate_dependency(meta_of(fail_at - just_past), now, policy).status == "fail"
    # Arbitrary release dates around the thresholds.
    anchor = warn_at if boundary == "warn" else fail_at
    released = anchor + timedelta(seconds=offset)
    expected = "fail" if released < fail_at else "warn" if released < warn_at else "pass"
    result = evaluate_dependency(meta_of(released), now, policy)
    assert result.status == expected
    assert name in result.reason
    # direct=False never fails and keeps the reason.
    soft = evaluate_dependency(meta_of(released), now, policy, direct=False)
    assert soft.reason == result.reason
    assert soft.status == ("warn" if expected == "fail" else expected)


@pytest.mark.property(42)
@given(
    eco=_ecosystems,
    name=_names,
    now=_now,
    flags=st.tuples(st.booleans(), st.booleans(), st.booleans(), st.booleans()).filter(any),
    age_days=st.integers(0, 3000),
    direct=st.booleans(),
)
def test_property_42_flags_and_unknown_date_fail(
    eco: str,
    name: str,
    now: datetime,
    flags: tuple[bool, bool, bool, bool],
    age_days: int,
    direct: bool,
) -> None:
    """Feature: retro-videophone-resurrection, Property 42: Dependency audit decision rules
    **Validates: Requirements 27.3, 27.4, 27.5, 27.6, 27.10**
    """
    deprecated, yanked, inactive, unknown = flags
    released = None if unknown else now - timedelta(days=age_days)
    meta = PackageMeta(
        eco,  # type: ignore[arg-type]
        name,
        "1.0",
        released,
        deprecated=deprecated,
        yanked=yanked,
        inactive=inactive,
    )
    policy = Policy()
    strict = evaluate_dependency(meta, now, policy)
    assert strict.status == "fail"
    assert name in strict.reason
    result = evaluate_dependency(meta, now, policy, direct=direct)
    assert result.reason == strict.reason
    assert result.status == ("fail" if direct else "warn")


@pytest.mark.property(42)
@given(
    eco=_ecosystems,
    name=_names,
    reason=st.text(min_size=1, max_size=20),
    now=_now,
    direct=st.booleans(),
)
def test_property_42_rejected_names_fail_even_when_fresh(
    eco: str, name: str, reason: str, now: datetime, direct: bool
) -> None:
    """Feature: retro-videophone-resurrection, Property 42: Dependency audit decision rules
    **Validates: Requirements 27.3, 27.4, 27.5, 27.6, 27.10**
    """
    policy = Policy(rejected={eco: {name: reason}})
    fresh = PackageMeta(eco, name, "1.0", now)  # type: ignore[arg-type]
    result = evaluate_dependency(fresh, now, policy, direct=direct)
    assert result.status == ("fail" if direct else "warn")
    assert reason in result.reason
    # A different ecosystem's list does not apply.
    other = "pypi" if eco == "npm" else "npm"
    assert evaluate_dependency(PackageMeta(other, name, "1.0", now), now, policy).status == "pass"  # type: ignore[arg-type]


@pytest.mark.property(42)
@given(name=_names, now=_now, data=st.data())
def test_property_42_pypi_normalizes_npm_is_exact(
    name: str, now: datetime, data: st.DataObject
) -> None:
    """Feature: retro-videophone-resurrection, Property 42: Dependency audit decision rules
    **Validates: Requirements 27.3, 27.4, 27.5, 27.6, 27.10**
    """
    sep = st.sampled_from(["-", "_", ".", "--", "_."])
    variant = "".join(
        (data.draw(sep) if c in "-_." else data.draw(st.sampled_from([c, c.upper()]))) for c in name
    )
    policy = Policy(rejected={"pypi": {name: "no"}, "npm": {name: "no"}})
    assert evaluate_dependency(PackageMeta("pypi", variant, "1", now), now, policy).status == "fail"
    npm_status = evaluate_dependency(PackageMeta("npm", variant, "1", now), now, policy).status
    assert npm_status == ("fail" if variant == name else "pass")
