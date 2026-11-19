"""``HuggingFaceEndpointRunnable``: dedicated Inference Endpoints through aiohttp only."""

from __future__ import annotations

import base64
from collections.abc import Collection, Mapping
from typing import Any, Literal

import aiohttp
from langchain_core.runnables import RunnableConfig
from pydantic import SecretStr

from rvr_server.adapters.base import (
    PROVIDER_GRACE_MS,
    BudgetExhausted,
    ProviderError,
    RestorationKind,
    RestorationRequest,
    RestorationResult,
    RestorationRunnable,
    TransientProviderError,
)
from rvr_server.clock import Clock
from rvr_server.logging import redact

TRANSIENT_STATUSES = frozenset({429, 500, 502, 504})
_EXCERPT = 200


class HuggingFaceEndpointRunnable(RestorationRunnable):
    provider_id = "huggingface"

    def __init__(
        self,
        session: aiohttp.ClientSession,
        clock: Clock,
        token: SecretStr,
        video_endpoint_url: str,
        audio_endpoint_url: str,
        video_model_id: str,
        audio_model_id: str,
        *,
        payload_mode: Literal["bytes", "json"] = "bytes",
        video_params: Mapping[str, str | int | float | bool] | None = None,
        audio_params: Mapping[str, str | int | float | bool] | None = None,
        extra_secrets: Collection[str] = (),
    ) -> None:
        self._session = session
        self._clock = clock
        self._token = token
        self._video_url = video_endpoint_url
        self._audio_url = audio_endpoint_url
        self.video_model_id = video_model_id
        self.audio_model_id = audio_model_id
        self._payload_mode = payload_mode
        self._video_params = dict(video_params or {})
        self._audio_params = dict(audio_params or {})
        self._extra_secrets = tuple(extra_secrets)

    def _redact(self, text: str) -> str:
        secrets = [
            self._token.get_secret_value(),
            self._video_url,
            self._audio_url,
            *self._extra_secrets,
        ]
        return redact(text, [s for s in secrets if s])

    def _timeout(self, req: RestorationRequest) -> aiohttp.ClientTimeout:
        remaining = max(0.0, req.deadline_ms - self._clock.now_ms())
        return aiohttp.ClientTimeout(total=(remaining + PROVIDER_GRACE_MS) / 1000.0)

    def _status_error(self, status: int, body: str) -> ProviderError:
        message = f"Hugging Face endpoint returned HTTP {status}: {self._redact(body[:_EXCERPT])}"
        if status in TRANSIENT_STATUSES:
            return TransientProviderError(message)
        # 503 (model loading) is deliberately a permanent error: no retry on this endpoint.
        return ProviderError(message)

    async def ainvoke(
        self, input: RestorationRequest, config: RunnableConfig | None = None, **kwargs: Any
    ) -> RestorationResult:
        try:
            return await self._run(input)
        except (ProviderError, BudgetExhausted):
            raise
        except (aiohttp.ClientError, TimeoutError):
            raise TransientProviderError(
                "Hugging Face request failed: network error or timeout"
            ) from None
        except Exception:
            raise ProviderError("Hugging Face request failed unexpectedly") from None

    async def _run(self, req: RestorationRequest) -> RestorationResult:
        is_frame = req.kind is RestorationKind.FRAME
        url = self._video_url if is_frame else self._audio_url
        params = self._video_params if is_frame else self._audio_params
        headers = {"Authorization": f"Bearer {self._token.get_secret_value()}"}
        timeout = self._timeout(req)

        if self._payload_mode == "json":
            body: dict[str, Any] = {
                "inputs": base64.b64encode(req.payload).decode(),
                "parameters": params,
            }
            kw: dict[str, Any] = {"json": body}
        else:
            headers["Content-Type"] = req.content_type
            kw = {"data": req.payload}

        async with self._session.post(
            url, headers=headers, timeout=timeout, allow_redirects=False, **kw
        ) as resp:
            if resp.status >= 400:
                raise self._status_error(resp.status, await resp.text(errors="replace"))
            if resp.status != 200:
                raise ProviderError(f"Hugging Face endpoint returned HTTP {resp.status}")
            payload = await resp.read()
        if not payload:
            raise ProviderError("Hugging Face endpoint returned an empty body")
        return RestorationResult(
            kind=req.kind,
            payload=payload,
            content_type=req.content_type,
            provider_id=self.provider_id,
            model_id=self.model_id_for(req.kind),
        )
