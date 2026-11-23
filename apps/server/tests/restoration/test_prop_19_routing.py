"""Property 19: provider and model routing with proxy-attached key (requirements 13.3, 13.4,
13.5, 14.5).

The chain comes from ``build_restoration_chain`` and the proxy is driven through the in-house ASGI
driver. Hugging Face reaches the fake provider through its configured endpoint URLs. Replicate is
pointed at loopback through the adapter's own injection points (``base_url``, ``allowed_hosts``,
``allowed_schemes``) by replacing the registry factory for the duration of one example.
"""

from __future__ import annotations

import asyncio
import json
from typing import Any, Literal
from unittest.mock import patch

import aiohttp
import pytest
from hypothesis import given
from hypothesis import strategies as st
from langchain_core.runnables import Runnable

from rvr_server.adapters.base import (
    RestorationKind,
    RestorationRequest,
    RestorationResult,
    RestorationRunnable,
)
from rvr_server.adapters.chain import RESTORATION_CONFIG, build_restoration_chain
from rvr_server.adapters.registry import MODEL_REGISTRY, ProviderSpec
from rvr_server.adapters.replicate import ReplicateRunnable
from rvr_server.clock import Clock, ManualClock
from rvr_server.registry import SessionRegistry
from rvr_server.routers.restore import HEALTH_PNG
from rvr_server.settings import Settings
from tests.support.apps import make_app
from tests.support.asgi import http_request
from tests.support.provider import ProviderServer

SID = "s1"
WAV = b"RIFF\x00\x00\x00\x00WAVEfmt "
OUT_PATH = "/out/result"

_slug = st.text(alphabet="abcdefghijklmnopqrstuvwxyz0123456789-_", min_size=1, max_size=20)
key_st = st.text(
    alphabet=st.characters(min_codepoint=33, max_codepoint=126), min_size=1, max_size=40
).map("KEY::".__add__)
client_key_st = st.text(
    alphabet=st.characters(min_codepoint=33, max_codepoint=126), min_size=1, max_size=40
).map("CLIENT::".__add__)
out_st = st.binary(max_size=64).map(b"OUT:".__add__)

HOSTILE_HEADERS = (
    "Authorization",
    "Proxy-Authorization",
    "X-Api-Key",
    "Api-Key",
    "X-Replicate-Token",
    "X-HF-Token",
    "X-Auth-Token",
)


def _replicate_factory(
    provider: ProviderServer,
) -> Any:
    def factory(
        settings: Settings, session: aiohttp.ClientSession, clock: Clock
    ) -> RestorationRunnable:
        token = settings.replicate_api_token
        assert token is not None
        return ReplicateRunnable(
            session,
            clock,
            token,
            settings.restoration_video_model or "",
            settings.restoration_audio_model or "",
            base_url=provider.url,
            allowed_hosts=("127.0.0.1",),
            allowed_schemes=("http",),
        )

    return factory


def _install_provider(provider: ProviderServer, out: bytes, hf_paths: tuple[str, str]) -> None:
    provider.clear()
    provider.server.expect_request("/v1/predictions", method="POST").respond_with_json(
        {"status": "succeeded", "output": [provider.url_for(OUT_PATH)]}
    )
    provider.server.expect_request(OUT_PATH, method="GET").respond_with_data(out)
    for path in hf_paths:
        provider.server.expect_request(path, method="POST").respond_with_data(out)


@pytest.mark.property(19)
@given(
    primary=st.sampled_from(["replicate", "huggingface"]),
    video_model=_slug,
    audio_model=_slug,
    kind=st.sampled_from([RestorationKind.FRAME, RestorationKind.AUDIO]),
    key=key_st,
    fallback_key=key_st.map("2nd:".__add__),
    with_fallback=st.booleans(),
    hf_ids=st.tuples(_slug, _slug).filter(lambda p: p[0] != p[1]),
    hostile=st.booleans(),
    client_key=client_key_st,
    out=out_st,
)
def test_property_19_routing_with_proxy_attached_key(
    provider_server: ProviderServer,
    primary: str,
    video_model: str,
    audio_model: str,
    kind: RestorationKind,
    key: str,
    fallback_key: str,
    with_fallback: bool,
    hf_ids: tuple[str, str],
    hostile: bool,
    client_key: str,
    out: bytes,
) -> None:
    """Feature: retro-videophone-resurrection, Property 19: Provider and model routing with
    proxy-attached key.

    **Validates: Requirements 13.3, 13.4, 13.5, 14.5**
    """
    hf_video, hf_audio = (f"/hf/video/{hf_ids[0]}", f"/hf/audio/{hf_ids[1]}")
    _install_provider(provider_server, out, (hf_video, hf_audio))
    other = "huggingface" if primary == "replicate" else "replicate"
    values: dict[str, Any] = {
        "restoration_provider": primary,
        "restoration_fallbacks": [other] if with_fallback else [],
        "restoration_video_model": video_model,
        "restoration_audio_model": audio_model,
        "hf_video_endpoint_url": provider_server.url_for(hf_video),
        "hf_audio_endpoint_url": provider_server.url_for(hf_audio),
    }
    primary_key, secondary_key = key, fallback_key
    if primary == "replicate":
        values["replicate_api_token"], values["hf_api_token"] = primary_key, secondary_key
    else:
        values["hf_api_token"], values["replicate_api_token"] = primary_key, secondary_key
    settings = Settings(**values)
    is_frame = kind is RestorationKind.FRAME
    model = video_model if is_frame else audio_model
    path = "/v1/predictions" if primary == "replicate" else hf_video if is_frame else hf_audio
    content_type: Literal["image/png", "audio/wav"] = "image/png" if is_frame else "audio/wav"
    body = HEALTH_PNG if is_frame else WAV

    spec = MODEL_REGISTRY["replicate"]
    patched = {
        "replicate": ProviderSpec("replicate", _replicate_factory(provider_server), spec.required)
    }

    async def run() -> None:
        clock = ManualClock()
        async with aiohttp.ClientSession() as session:
            with patch.dict(MODEL_REGISTRY, patched):
                chain: Runnable[RestorationRequest, RestorationResult] = build_restoration_chain(
                    settings, session, clock
                )
            registry = SessionRegistry()
            registry.open(SID, ("a", "b"))
            app = make_app(
                **values,
                adapter=chain,
                registry=registry,
                clock=clock,
                rate_limit_per_min=1000,
            )
            headers = [
                ("Content-Type", content_type),
                ("X-Session-Id", SID),
                ("X-Frame-Seq" if is_frame else "X-Clip-Seq", "0"),
            ]
            if hostile:
                headers += [(name, f"Bearer {client_key}") for name in HOSTILE_HEADERS]
            query = f"api_key={client_key}&token={client_key}" if hostile else ""
            response = await http_request(
                app,
                "POST",
                "/restore/frame" if is_frame else "/restore/audio",
                headers=headers,
                body=body,
                query=query,
            )
            # The proxy answers with the provider's bytes and never with the key.
            assert response.status == 200
            assert response.body == out
            wire = "\n".join(
                f"{k.decode('latin-1')}: {v.decode('latin-1')}" for k, v in response.headers
            )
            for secret in (key, fallback_key):
                assert secret not in wire
                assert secret.encode() not in response.body.replace(out, b"")

            # The first outbound call targets the configured provider, endpoint and model.
            calls = provider_server.requests
            first = calls[0]
            assert first.method == "POST"
            assert first.path == path
            assert first.headers.get("Authorization") == f"Bearer {primary_key}"
            if primary == "replicate":
                sent = json.loads(first.get_data())
                assert sent["version"] == model
                assert ("image" if is_frame else "audio") in sent["input"]
                # The result download carries no key.
                assert [c.path for c in calls] == ["/v1/predictions", OUT_PATH]
                assert "Authorization" not in calls[1].headers
            else:
                assert first.get_data() == body
                assert first.headers.get("Content-Type") == content_type
                assert len(calls) == 1
            # Nothing the client sent reached the provider, and the fallback was not called.
            for call in calls:
                assert client_key not in str(call.headers)
                assert client_key not in call.full_path
                assert client_key.encode() not in call.get_data()
                assert secondary_key not in str(call.headers)

            # The chain itself honors the Runnable contract and reports the configured ids.
            provider_server.clear()
            _install_provider(provider_server, out, (hf_video, hf_audio))
            result = await chain.ainvoke(
                RestorationRequest(
                    kind=kind,
                    payload=body,
                    content_type=content_type,
                    deadline_ms=clock.now_ms() + 5000,
                ),
                RESTORATION_CONFIG,
            )
            assert isinstance(result, RestorationResult)
            assert result.kind is kind
            assert result.payload == out
            assert result.provider_id == primary
            assert result.model_id == model

    asyncio.run(run())
