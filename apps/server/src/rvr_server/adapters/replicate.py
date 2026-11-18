"""``ReplicateRunnable``: the Replicate HTTP API through aiohttp (no ``replicate`` package)."""

from __future__ import annotations

import base64
from collections.abc import Collection, Mapping
from typing import Any
from urllib.parse import urlsplit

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

DEFAULT_BASE_URL = "https://api.replicate.com"
DEFAULT_ALLOWED_HOSTS = ("replicate.delivery", "api.replicate.com")
TRANSIENT_STATUSES = frozenset({429, 500, 502, 504})
_PENDING = frozenset({"starting", "processing"})
_EXCERPT = 200


class ReplicateRunnable(RestorationRunnable):
    provider_id = "replicate"

    def __init__(
        self,
        session: aiohttp.ClientSession,
        clock: Clock,
        token: SecretStr,
        video_model_id: str,
        audio_model_id: str,
        *,
        video_params: Mapping[str, str | int | float | bool] | None = None,
        audio_params: Mapping[str, str | int | float | bool] | None = None,
        base_url: str = DEFAULT_BASE_URL,
        allowed_hosts: Collection[str] = DEFAULT_ALLOWED_HOSTS,
        allowed_schemes: Collection[str] = ("https",),
        poll_interval_ms: float = 500.0,
        extra_secrets: Collection[str] = (),
    ) -> None:
        self._session = session
        self._clock = clock
        self._token = token
        self.video_model_id = video_model_id
        self.audio_model_id = audio_model_id
        self._video_params = dict(video_params or {})
        self._audio_params = dict(audio_params or {})
        self._base_url = base_url.rstrip("/")
        self._hosts = tuple(h.lower() for h in allowed_hosts)
        self._schemes = tuple(s.lower() for s in allowed_schemes)
        self._poll_interval_ms = poll_interval_ms
        self._extra_secrets = tuple(extra_secrets)

    # -- helpers ------------------------------------------------------------------------------
    def _redact(self, text: str) -> str:
        secrets = [self._token.get_secret_value(), *self._extra_secrets]
        return redact(text, [s for s in secrets if s])

    def _timeout(self, req: RestorationRequest) -> aiohttp.ClientTimeout:
        remaining = max(0.0, req.deadline_ms - self._clock.now_ms())
        return aiohttp.ClientTimeout(total=(remaining + PROVIDER_GRACE_MS) / 1000.0)

    def _url_allowed(self, url: str) -> bool:
        try:
            parts = urlsplit(url)
            host = (parts.hostname or "").lower()
        except ValueError:
            return False
        if parts.scheme.lower() not in self._schemes or not host:
            return False
        return any(host == h or host.endswith("." + h) for h in self._hosts)

    def _status_error(self, status: int, body: str) -> ProviderError:
        message = f"Replicate returned HTTP {status}: {self._redact(body[:_EXCERPT])}"
        if status in TRANSIENT_STATUSES:
            return TransientProviderError(message)
        return ProviderError(message)

    async def _json(self, resp: aiohttp.ClientResponse) -> dict[str, Any]:
        text = await resp.text()
        if resp.status >= 400:
            raise self._status_error(resp.status, text)
        try:
            data = await resp.json(content_type=None)
        except ValueError:
            raise ProviderError("Replicate returned a body that is not JSON") from None
        if not isinstance(data, dict):
            raise ProviderError("Replicate returned an unexpected JSON body")
        return data

    # -- Runnable -----------------------------------------------------------------------------
    async def ainvoke(
        self, input: RestorationRequest, config: RunnableConfig | None = None, **kwargs: Any
    ) -> RestorationResult:
        try:
            return await self._run(input)
        except (ProviderError, BudgetExhausted):
            raise
        except (aiohttp.ClientError, TimeoutError):
            raise TransientProviderError(
                "Replicate request failed: network error or timeout"
            ) from None
        except Exception:
            raise ProviderError("Replicate request failed unexpectedly") from None

    async def _run(self, req: RestorationRequest) -> RestorationResult:
        is_frame = req.kind is RestorationKind.FRAME
        model = self.model_id_for(req.kind)
        params = self._video_params if is_frame else self._audio_params
        data_uri = f"data:{req.content_type};base64,{base64.b64encode(req.payload).decode()}"
        body = {"version": model, "input": {"image" if is_frame else "audio": data_uri, **params}}
        auth = {"Authorization": f"Bearer {self._token.get_secret_value()}"}
        timeout = self._timeout(req)

        async with self._session.post(
            f"{self._base_url}/v1/predictions",
            json=body,
            headers={**auth, "Prefer": "wait"},
            timeout=timeout,
            allow_redirects=False,
        ) as resp:
            pred = await self._json(resp)

        while pred.get("status") in _PENDING:
            if self._clock.now_ms() >= req.deadline_ms:
                raise TransientProviderError(
                    "Replicate prediction did not finish before the deadline"
                )
            get_url = (pred.get("urls") or {}).get("get")
            if not isinstance(get_url, str) or not self._url_allowed(get_url):
                raise ProviderError("Replicate poll URL is missing or not allowed")
            await self._clock.sleep_ms(
                min(self._poll_interval_ms, max(0.0, req.deadline_ms - self._clock.now_ms()))
            )
            async with self._session.get(
                get_url, headers=auth, timeout=self._timeout(req), allow_redirects=False
            ) as resp:
                pred = await self._json(resp)

        if pred.get("status") != "succeeded":
            error = pred.get("error")
            text = error if isinstance(error, str) else f"prediction {pred.get('status')}"
            raise ProviderError(f"Replicate prediction failed: {self._redact(text[:_EXCERPT])}")

        output = pred.get("output")
        url = output[0] if isinstance(output, list) and output else output
        if not isinstance(url, str) or not self._url_allowed(url):
            raise ProviderError("Replicate output URL is missing or not allowed")

        # No Authorization header and no redirects: the output host is not trusted with the key.
        async with self._session.get(url, timeout=self._timeout(req), allow_redirects=False) as out:
            if out.status >= 400:
                raise self._status_error(out.status, await out.text())
            payload = await out.read()
        return RestorationResult(
            kind=req.kind,
            payload=payload,
            content_type=req.content_type,
            provider_id=self.provider_id,
            model_id=model,
        )
