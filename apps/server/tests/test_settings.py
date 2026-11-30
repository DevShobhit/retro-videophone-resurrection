from __future__ import annotations

import pytest
from hypothesis import given
from hypothesis import strategies as st

from rvr_server.settings import load_settings, startup


def test_defaults() -> None:
    s, issues = load_settings({})
    assert issues == [] and s is not None
    assert (s.port, s.latency_budget_ms, s.sampling_rate_fps) == (8080, 3000, 1)
    assert (s.rate_limit_per_min, s.provider_max_attempts, s.provider_max_concurrency) == (
        120,
        2,
        4,
    )
    assert s.allowed_origins == [] and s.restoration_fallbacks == []
    assert s.to_public().available is False


def test_csv_and_params() -> None:
    s, issues = load_settings(
        {
            "ALLOWED_ORIGINS": "http://a.test, http://b.test",
            "RESTORATION_PROVIDER": "replicate",
            "RESTORATION_FALLBACKS": "huggingface",
            "RESTORATION_VIDEO_PARAMS": '{"scale": 2, "face": true}',
        }
    )
    assert issues == [] and s is not None
    assert s.allowed_origins == ["http://a.test", "http://b.test"]
    assert s.restoration_video_params == {"scale": 2, "face": True}


@pytest.mark.parametrize(
    ("var", "value"),
    [
        ("LATENCY_BUDGET_MS", "499"),
        ("LATENCY_BUDGET_MS", "NaN"),
        ("SAMPLING_RATE_FPS", "2.5"),
        ("RATE_LIMIT_PER_MIN", "2.0"),
        ("RATE_LIMIT_PER_MIN", "1e2"),
        ("RATE_LIMIT_PER_MIN", "0"),
        ("PROVIDER_MAX_ATTEMPTS", "6"),
        ("PROVIDER_MAX_CONCURRENCY", "0"),
        ("RESTORATION_PROVIDER", "openai"),
        ("RESTORATION_FALLBACKS", "huggingface,huggingface"),
        ("RESTORATION_VIDEO_PARAMS", '{"a": [1]}'),
        ("RESTORATION_VIDEO_PARAMS", "not json"),
        ("HF_PAYLOAD_MODE", "xml"),
    ],
)
def test_invalid_values_are_issues(var: str, value: str) -> None:
    s, issues = load_settings({var: value})
    assert s is None
    assert [i.field for i in issues] == [var]


def test_primary_as_fallback_rejected() -> None:
    _, issues = load_settings(
        {"RESTORATION_PROVIDER": "replicate", "RESTORATION_FALLBACKS": "replicate"}
    )
    assert [i.field for i in issues] == ["RESTORATION_FALLBACKS"]


def test_secret_value_omitted_from_issue() -> None:
    _, issues = load_settings({"HF_VIDEO_ENDPOINT_URL": "nope", "LATENCY_BUDGET_MS": "1"})
    by_field = {i.field: i for i in issues}
    assert by_field["LATENCY_BUDGET_MS"].value == "1"
    assert "secret" not in repr(by_field)


def test_secrets_hidden_and_listed() -> None:
    s, _ = load_settings({"REPLICATE_API_TOKEN": "tok-123", "TURN_CREDENTIAL": "cred"})
    assert s is not None
    assert "tok-123" not in repr(s) and "tok-123" not in str(s.model_dump())
    assert sorted(s.secret_values()) == ["cred", "tok-123"]
    assert "tok-123" not in s.to_public().model_dump_json()


def test_key_missing_and_usable_chain() -> None:
    s, _ = load_settings(
        {"RESTORATION_PROVIDER": "replicate", "RESTORATION_FALLBACKS": "huggingface"}
    )
    assert s is not None
    assert s.key_missing == "REPLICATE_API_TOKEN"
    assert s.usable_chain() == (
        [],
        ["HF_API_TOKEN", "HF_VIDEO_ENDPOINT_URL", "HF_AUDIO_ENDPOINT_URL"],
    )
    s2, _ = load_settings(
        {
            "RESTORATION_PROVIDER": "replicate",
            "REPLICATE_API_TOKEN": "t",
            "RESTORATION_FALLBACKS": "huggingface",
        }
    )
    assert s2 is not None and s2.key_missing is None and s2.to_public().available
    assert s2.usable_chain()[0] == ["replicate"]


def test_startup_exits_on_issue_and_unavailable_on_missing_key() -> None:
    with pytest.raises(SystemExit) as exit_info:
        startup({"LATENCY_BUDGET_MS": "1"})
    assert exit_info.value.code == 1
    result = startup({"RESTORATION_PROVIDER": "replicate"})
    assert result.unavailable
    assert not startup({}).settings.to_public().available


@given(st.integers(min_value=500, max_value=30000))
def test_budget_in_range_accepted(value: int) -> None:
    s, issues = load_settings({"LATENCY_BUDGET_MS": str(value)})
    assert issues == [] and s is not None and s.latency_budget_ms == value


def test_production_requires_signing_secret_and_hmac_turn() -> None:
    with pytest.raises(SystemExit) as exit_info:
        startup({"APP_ENV": "production"})
    assert exit_info.value.code == 1
    ok = startup({"APP_ENV": "production", "SIGNING_SECRET": "s" * 32})
    assert ok.settings.app_env == "production"
    with pytest.raises(SystemExit):
        startup(
            {
                "APP_ENV": "production",
                "SIGNING_SECRET": "x",
                "TURN_USERNAME": "u",
                "TURN_CREDENTIAL": "c",
            }
        )


def test_development_generates_ephemeral_secret_and_invalid_env_exits() -> None:
    settings = startup({"APP_ENV": "development"}).settings
    assert settings.signing_secret is not None
    assert settings.signing_secret.get_secret_value() in settings.secret_values()
    with pytest.raises(SystemExit):
        startup({"APP_ENV": "staging"})
