"""Restoration wire models.

Minimal stand-in holding only ``PublicRestorationConfig`` so that ``Settings.to_public`` has a
return type. Task 2.5 replaces this module with the full set of models and the shared
``WireModel`` base.
"""

from __future__ import annotations

from pydantic import BaseModel, ConfigDict
from pydantic.alias_generators import to_camel


class PublicRestorationConfig(BaseModel):
    """The only configuration object served to the browser. Holds no secrets."""

    model_config = ConfigDict(
        frozen=True, extra="forbid", alias_generator=to_camel, populate_by_name=True
    )

    latency_budget_ms: float
    sampling_rate_fps: float
    rate_limit_per_min: int
    audio_clip_seconds: float
    available: bool
