# Build context: apps/server (see render.yaml and fly.toml).
# The system ffmpeg is not installed: only the dataset curation script and the eval harness use it.

FROM ghcr.io/astral-sh/uv:0.13.14 AS uv

# ---- builder: resolve the locked, runtime-only environment into /app/.venv ----
FROM python:3.13-slim AS builder
COPY --from=uv /uv /usr/local/bin/uv
ENV UV_LINK_MODE=copy \
    UV_COMPILE_BYTECODE=1 \
    UV_PYTHON_DOWNLOADS=never \
    UV_NO_CACHE=1
WORKDIR /app
# Dependencies first, so this layer is cached until pyproject.toml or uv.lock change.
# --no-dev drops the dev group. The `eval` extra (numpy, pillow, scikit-image) is optional and
# is not requested, so it stays out of the image.
COPY pyproject.toml uv.lock ./
RUN uv sync --frozen --no-dev --no-install-project
COPY src ./src
RUN uv sync --frozen --no-dev --no-editable

# ---- runtime: slim image, virtual environment only, non-root ----
FROM python:3.13-slim AS runtime
ENV PATH="/app/.venv/bin:$PATH" \
    PYTHONUNBUFFERED=1 \
    PYTHONDONTWRITEBYTECODE=1 \
    PORT=8080
RUN groupadd --system --gid 10001 rvr \
 && useradd --system --uid 10001 --gid rvr --no-create-home --shell /usr/sbin/nologin rvr
WORKDIR /app
COPY --from=builder --chown=rvr:rvr /app/.venv /app/.venv
USER rvr
EXPOSE 8080
# One worker and one instance only: the session registry and the rate limiter are in memory.
# No --reload (that is `python -m rvr_server`, for development).
# --no-access-log keeps the `token` query parameter out of access log lines.
# Secrets (provider tokens, TURN_SHARED_SECRET) come from the platform at run time, never the image.
CMD ["sh", "-c", "exec uvicorn rvr_server.app:create_app --factory --host 0.0.0.0 --port ${PORT:-8080} --ws websockets-sansio --ws-max-size 65536 --workers 1 --no-access-log"]
