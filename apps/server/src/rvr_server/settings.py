"""Server configuration: ``Settings``, ``load_settings``, ``ConfigIssue`` and ``startup``."""

from __future__ import annotations

import json
import math
import re
import secrets
from collections.abc import Mapping
from dataclasses import dataclass
from pathlib import Path
from typing import Annotated, Any, Literal, get_args

import structlog
from dotenv import dotenv_values
from pydantic import (
    AnyHttpUrl,
    BeforeValidator,
    Field,
    SecretStr,
    ValidationError,
    ValidationInfo,
    field_validator,
)
from pydantic_settings import BaseSettings, NoDecode, SettingsConfigDict

from rvr_server.models.restoration import PublicRestorationConfig

ProviderId = Literal["replicate", "huggingface"]
AppEnv = Literal["production", "development"]
ParamValue = str | int | float | bool

# Optional dotenv files, read from the working directory. A later file overrides an earlier one,
# and the process environment overrides both.
DOTENV_FILES = (".env", ".env.local")
_DIGITS = re.compile(r"[0-9]+", re.ASCII)

_log = structlog.get_logger("rvr_server.settings")


def _digits_only(value: Any) -> Any:
    """Accept base-10 digit strings (and plain ints); reject `2.5`, `1e2`, `2.0`, signs, spaces."""
    if isinstance(value, bool):
        raise ValueError("must be a base-10 integer")
    if isinstance(value, int):
        return value
    if isinstance(value, str) and _DIGITS.fullmatch(value):
        try:
            return int(value)
        except ValueError:
            raise ValueError("integer is too large") from None
    raise ValueError("must be a base-10 integer written with digits only")


StrictDigitsInt = Annotated[int, BeforeValidator(_digits_only)]


def _split_csv(value: Any) -> Any:
    if isinstance(value, str):
        if value.strip() == "":
            return []
        return [item.strip() for item in value.split(",")]
    return value


def _parse_params(value: Any) -> Any:
    if isinstance(value, str):
        try:
            value = json.loads(value)
        except ValueError:
            raise ValueError("must be a JSON object") from None
    if not isinstance(value, dict):
        raise ValueError("must be a JSON object")
    for item in value.values():
        if not isinstance(item, str | int | float | bool):
            raise ValueError("values must be strings, numbers, or booleans")
        if isinstance(item, float) and not math.isfinite(item):
            raise ValueError("must not contain NaN or Infinity")
    return value


# Variables a provider needs before it can be used: the key, then the endpoints.
_PROVIDER_VARIABLES: dict[str, tuple[str, ...]] = {
    "replicate": ("REPLICATE_API_TOKEN",),
    "huggingface": ("HF_API_TOKEN", "HF_VIDEO_ENDPOINT_URL", "HF_AUDIO_ENDPOINT_URL"),
}


class Settings(BaseSettings):
    """Validated server configuration. Secrets are ``SecretStr`` and never print."""

    model_config = SettingsConfigDict(extra="ignore", case_sensitive=False)
    app_env: AppEnv = "production"
    signing_secret: SecretStr | None = None
    token_lifetime_seconds: StrictDigitsInt = Field(300, ge=1)
    trusted_proxy: bool = False
    ice_rate_limit_per_min: StrictDigitsInt = Field(30, ge=1)
    ice_rate_limit_window_s: StrictDigitsInt = Field(60, ge=1)
    ice_rate_limit_burst: StrictDigitsInt = Field(10, ge=1)
    ice_rate_limit_burst_window_s: StrictDigitsInt = Field(10, ge=1)
    message_rate_limit_per_s: StrictDigitsInt = Field(10, ge=1)
    message_rate_limit_burst: StrictDigitsInt = Field(20, ge=1)
    connection_cap_per_ip: StrictDigitsInt = Field(5, ge=1)
    connection_cap_global: StrictDigitsInt = Field(100, ge=1)

    port: int = 8080
    allowed_origins: Annotated[list[str], NoDecode] = []
    restoration_provider: ProviderId | None = None
    restoration_fallbacks: Annotated[list[ProviderId], NoDecode] = []
    restoration_video_model: str | None = None
    restoration_audio_model: str | None = None
    restoration_video_params: Annotated[dict[str, ParamValue], NoDecode] = {}
    restoration_audio_params: Annotated[dict[str, ParamValue], NoDecode] = {}
    hf_payload_mode: Literal["bytes", "json"] = "bytes"
    provider_max_attempts: StrictDigitsInt = Field(2, ge=1, le=5)
    provider_max_concurrency: StrictDigitsInt = Field(4, ge=1)
    replicate_api_token: SecretStr | None = None
    hf_api_token: SecretStr | None = None
    hf_video_endpoint_url: AnyHttpUrl | None = None
    hf_audio_endpoint_url: AnyHttpUrl | None = None
    latency_budget_ms: float = Field(3000, ge=500, le=30000, allow_inf_nan=False)
    sampling_rate_fps: float = Field(1, ge=0.5, le=2, allow_inf_nan=False)
    rate_limit_per_min: StrictDigitsInt = Field(120, ge=1)
    max_payload_bytes: StrictDigitsInt = Field(1_048_576, ge=1)
    audio_clip_seconds: float = Field(2, gt=0, allow_inf_nan=False)
    stun_urls: str = "stun:stun.l.google.com:19302"
    turn_urls: str | None = None
    turn_username: str | None = None
    turn_credential: SecretStr | None = None
    turn_shared_secret: SecretStr | None = None
    turn_ttl_seconds: StrictDigitsInt = Field(3600, ge=60)

    @field_validator("allowed_origins", "restoration_fallbacks", mode="before")
    @classmethod
    def _csv(cls, value: Any) -> Any:
        return _split_csv(value)

    @field_validator("restoration_video_params", "restoration_audio_params", mode="before")
    @classmethod
    def _params(cls, value: Any) -> Any:
        return _parse_params(value)

    @field_validator("port", mode="before")
    @classmethod
    def _port(cls, value: Any) -> Any:
        return _digits_only(value)

    @field_validator("port")
    @classmethod
    def _port_range(cls, value: int) -> int:
        if not 0 <= value <= 65535:
            raise ValueError("must be between 0 and 65535")
        return value

    @field_validator("restoration_fallbacks")
    @classmethod
    def _fallbacks(cls, value: list[ProviderId], info: ValidationInfo) -> list[ProviderId]:
        if len(set(value)) != len(value):
            raise ValueError("must not name a provider twice")
        if info.data.get("restoration_provider") in value:
            raise ValueError("must not name the primary provider")
        return value

    # -- secrets and availability -------------------------------------------------------------

    def secret_values(self) -> list[str]:
        """Every non-empty secret value, for ``redact()``."""
        secrets = (
            self.replicate_api_token,
            self.hf_api_token,
            self.turn_credential,
            self.turn_shared_secret,
            self.signing_secret,
        )
        return [s.get_secret_value() for s in secrets if s is not None and s.get_secret_value()]

    def _missing_variables(self, provider: str) -> list[str]:
        present: dict[str, bool] = {
            "REPLICATE_API_TOKEN": _has_secret(self.replicate_api_token),
            "HF_API_TOKEN": _has_secret(self.hf_api_token),
            "HF_VIDEO_ENDPOINT_URL": self.hf_video_endpoint_url is not None,
            "HF_AUDIO_ENDPOINT_URL": self.hf_audio_endpoint_url is not None,
        }
        return [name for name in _PROVIDER_VARIABLES[provider] if not present[name]]

    @property
    def key_missing(self) -> str | None:
        """First missing variable (key, then endpoints) of the primary provider, or None."""
        if self.restoration_provider is None:
            return None
        missing = self._missing_variables(self.restoration_provider)
        return missing[0] if missing else None

    def usable_chain(self) -> tuple[list[str], list[str]]:
        """Provider ids that have their keys and endpoints, and the variables missing for
        dropped fallbacks. Empty when no primary provider is configured."""
        if self.restoration_provider is None:
            return [], []
        usable: list[str] = []
        dropped: list[str] = []
        for index, provider in enumerate([self.restoration_provider, *self.restoration_fallbacks]):
            missing = self._missing_variables(provider)
            if not missing:
                usable.append(provider)
            elif index > 0:
                dropped.extend(missing)
        return usable, dropped

    def to_public(self) -> PublicRestorationConfig:
        """The only object served to the browser."""
        return PublicRestorationConfig(
            latency_budget_ms=self.latency_budget_ms,
            sampling_rate_fps=self.sampling_rate_fps,
            rate_limit_per_min=self.rate_limit_per_min,
            audio_clip_seconds=self.audio_clip_seconds,
            available=self.restoration_provider is not None and self.key_missing is None,
        )


def _has_secret(secret: SecretStr | None) -> bool:
    return secret is not None and secret.get_secret_value() != ""


_SECRET_FIELDS = frozenset(
    name for name, field in Settings.model_fields.items() if SecretStr in get_args(field.annotation)
)
_FIELD_NAMES = frozenset(Settings.model_fields)


@dataclass(frozen=True)
class ConfigIssue:
    field: str  # environment variable name, for example LATENCY_BUDGET_MS
    reason: str
    value: str | None  # copied from the environment only for non-secret fields


def read_dotenv(directory: Path | str = ".") -> dict[str, str]:
    """Values from ``.env`` then ``.env.local`` in ``directory`` when those files exist.

    Empty values count as unset, so placeholder lines such as ``HF_API_TOKEN=`` do not fail
    validation."""
    values: dict[str, str] = {}
    for name in DOTENV_FILES:
        path = Path(directory) / name
        if path.is_file():
            values.update({k: v for k, v in dotenv_values(path).items() if v})
    return values


def environment_with_dotenv(env: Mapping[str, str], directory: Path | str = ".") -> dict[str, str]:
    """``env`` merged over the dotenv files, so real environment variables always win."""
    return {**read_dotenv(directory), **env}


def load_settings(env: Mapping[str, str]) -> tuple[Settings | None, list[ConfigIssue]]:
    """Validate ``env``. The raw ``ValidationError`` text is never logged or returned."""
    lowered = {key.lower(): (key, value) for key, value in env.items()}
    data = {name: lowered[name][1] for name in _FIELD_NAMES if name in lowered}
    try:
        return Settings.model_validate(data), []
    except ValidationError as error:
        issues: list[ConfigIssue] = []
        for item in error.errors(include_input=False, include_url=False):
            loc = item["loc"]
            name = str(loc[0]) if loc else ""
            secret = name in _SECRET_FIELDS
            issues.append(
                ConfigIssue(
                    field=name.upper(),
                    reason=item["msg"],
                    value=None if secret or name not in data else data[name],
                )
            )
        return None, issues


@dataclass(frozen=True)
class StartupResult:
    settings: Settings
    unavailable: bool  # the proxy starts in Unavailable mode
    dropped_variables: list[str]  # variables missing for dropped fallbacks


def _check_environment(settings: Settings) -> None:
    """Production-only checks; in development, generate an ephemeral signing secret."""
    if settings.app_env == "production":
        static_turn = settings.turn_username is not None or _has_secret(settings.turn_credential)
        if static_turn and not _has_secret(settings.turn_shared_secret):
            _log.error(
                "static TURN credentials are not allowed in production",
                variables=["TURN_USERNAME", "TURN_CREDENTIAL", "TURN_SHARED_SECRET"],
            )
            raise SystemExit(1)
        if not _has_secret(settings.signing_secret):
            _log.error("SIGNING_SECRET is required in production", variable="SIGNING_SECRET")
            raise SystemExit(1)
    elif not _has_secret(settings.signing_secret):
        settings.signing_secret = SecretStr(secrets.token_urlsafe(32))
        _log.warning(
            "generated an ephemeral SIGNING_SECRET; Session_Tokens become invalid on restart"
        )


def startup(env: Mapping[str, str]) -> StartupResult:
    """Load settings once. Exit with status 1 on any issue (13.11). A missing key or provider
    is logged by variable name and starts Unavailable mode (14.7, 14.11)."""
    settings, issues = load_settings(env)
    if settings is None:
        for issue in issues:
            _log.error(
                "invalid configuration", field=issue.field, reason=issue.reason, value=issue.value
            )
        raise SystemExit(1)
    _check_environment(settings)
    unavailable = False
    missing = settings.key_missing
    if missing is not None:
        _log.error("missing key", variable=missing)
        unavailable = True
    if settings.restoration_provider is None:
        _log.warning("no restoration provider configured")
        unavailable = True
    _, dropped = settings.usable_chain()
    for name in dropped:
        _log.warning("fallback provider dropped, missing variable", variable=name)
    return StartupResult(settings, unavailable, dropped)
