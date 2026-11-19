"""``ProviderSpec`` and ``MODEL_REGISTRY``: the providers a chain can be built from."""

from __future__ import annotations

from collections.abc import Callable
from dataclasses import dataclass

import aiohttp

from rvr_server.adapters.base import RestorationRunnable
from rvr_server.adapters.huggingface import HuggingFaceEndpointRunnable
from rvr_server.adapters.replicate import ReplicateRunnable
from rvr_server.clock import Clock
from rvr_server.settings import Settings


@dataclass(frozen=True)
class ProviderSpec:
    provider_id: str
    factory: Callable[[Settings, aiohttp.ClientSession, Clock], RestorationRunnable]
    required: Callable[[Settings], list[str]]  # missing environment variables; empty when usable


def _extras(settings: Settings) -> list[str]:
    return settings.secret_values()


def _replicate(
    settings: Settings, session: aiohttp.ClientSession, clock: Clock
) -> RestorationRunnable:
    token = settings.replicate_api_token
    if token is None:
        raise ValueError("REPLICATE_API_TOKEN is not set")
    return ReplicateRunnable(
        session,
        clock,
        token,
        settings.restoration_video_model or "",
        settings.restoration_audio_model or "",
        video_params=settings.restoration_video_params,
        audio_params=settings.restoration_audio_params,
        extra_secrets=_extras(settings),
    )


def _huggingface(
    settings: Settings, session: aiohttp.ClientSession, clock: Clock
) -> RestorationRunnable:
    token = settings.hf_api_token
    video_url = settings.hf_video_endpoint_url
    audio_url = settings.hf_audio_endpoint_url
    if token is None or video_url is None or audio_url is None:
        raise ValueError("HF_API_TOKEN and both HF endpoint URLs are required")
    return HuggingFaceEndpointRunnable(
        session,
        clock,
        token,
        str(video_url),
        str(audio_url),
        settings.restoration_video_model or "",
        settings.restoration_audio_model or "",
        payload_mode=settings.hf_payload_mode,
        video_params=settings.restoration_video_params,
        audio_params=settings.restoration_audio_params,
        extra_secrets=_extras(settings),
    )


def _present(secret: object) -> bool:
    return secret is not None and bool(getattr(secret, "get_secret_value", lambda: "x")())


def _replicate_required(settings: Settings) -> list[str]:
    return [] if _present(settings.replicate_api_token) else ["REPLICATE_API_TOKEN"]


def _huggingface_required(settings: Settings) -> list[str]:
    checks = (
        ("HF_API_TOKEN", settings.hf_api_token),
        ("HF_VIDEO_ENDPOINT_URL", settings.hf_video_endpoint_url),
        ("HF_AUDIO_ENDPOINT_URL", settings.hf_audio_endpoint_url),
    )
    return [name for name, value in checks if not _present(value)]


MODEL_REGISTRY: dict[str, ProviderSpec] = {
    "replicate": ProviderSpec("replicate", _replicate, _replicate_required),
    "huggingface": ProviderSpec("huggingface", _huggingface, _huggingface_required),
}
