"""Dataset curation: metadata and Attribution_Record assembly, frame extraction, manifest output.

Requirements 24.1, 24.3, 24.4, 24.6.

The script is offline by default. A curation spec (JSON) lists clips. Each clip either points at
a local media file (`local_path`) with its metadata given inline, or names a remote item
(`item_id`) that a ``ClipFetcher`` resolves. Remote fetching is only possible when the caller
passes ``--allow-network`` and gets a ``UrllibFetcher``; tests inject a fake fetcher.

Spec shape::

    {"clips": [{"id": "...", "source": "nasa-images" | "internet-archive",
                "split": "tuning" | "held_out",
                "item_id": "...",            # remote item (needs a fetcher), or
                "local_path": "clip.mp4",    # local media, relative to the spec file
                "metadata": {"license": "...", "attribution_text": "...", ...}}]}

``metadata`` overrides whatever the fetcher returns. A clip with no recorded license is rejected;
there is no default license. The NASA API exposes no license field, so NASA clips need an
explicit, human-attested ``metadata.license`` in the spec.

Official API references (checked when this module was written):

* NASA Image and Video Library API, https://images.nasa.gov/docs/images.nasa.gov_api_docs.pdf
  (base ``https://images-api.nasa.gov``): ``/search?q=...&media_type=video`` returns
  ``collection.items[].data[]`` with ``nasa_id``, ``title``, ``date_created``, ``media_type``,
  ``center``, ``description``; ``/asset/{nasa_id}`` returns ``collection.items[].href`` file URLs.
* Internet Archive Item Metadata API read,
  https://archive.org/developers/md-read.html: ``GET https://archive.org/metadata/{identifier}``
  returns ``metadata`` (``mediatype``, ``title``, ``date``/``year``, ``licenseurl``, ``creator``)
  and ``files[]`` (``name``, ``format``, ``length``). Files download from
  ``https://archive.org/download/{identifier}/{name}``.
"""

from __future__ import annotations

import argparse
import json
import re
import shutil
import subprocess
import sys
import urllib.error
import urllib.parse
import urllib.request
from collections.abc import Mapping, Sequence
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Literal, Protocol

from pydantic import ValidationError

from rvr_eval.dataset import (
    DatasetManifest,
    SampleMeta,
    SampleRejection,
    check_split,
    validate_sample,
)
from rvr_eval.imageio import load_frame

FFMPEG_INSTALL_MESSAGE = (
    "ffmpeg is required for frame extraction but was not found or did not run. "
    "Install it (for example `sudo apt install ffmpeg` or `brew install ffmpeg`) and retry."
)
FFMPEG_TIMEOUT_SEC = 120.0
NASA_API_BASE = "https://images-api.nasa.gov"
ARCHIVE_BASE = "https://archive.org"
ALLOWED_HOST_SUFFIXES = ("nasa.gov", "archive.org")
MAX_DOWNLOAD_BYTES = 2 * 1024 * 1024 * 1024
LICENSE_URL_MAP: dict[str, str] = {
    "https://creativecommons.org/publicdomain/mark/1.0/": "public-domain",
    "https://creativecommons.org/publicdomain/zero/1.0/": "CC0-1.0",
    "https://creativecommons.org/licenses/by/4.0/": "CC-BY-4.0",
    "https://creativecommons.org/licenses/by-sa/4.0/": "CC-BY-SA-4.0",
}
Source = Literal["nasa-images", "internet-archive"]


class CurationError(Exception):
    """A fatal, user-facing curation failure."""


class FfmpegMissingError(CurationError):
    """ffmpeg is not installed or does not run."""


# --------------------------------------------------------------------------- fetcher interface


class ClipFetcher(Protocol):
    """Resolves a remote item. Implementations perform all network access.

    ``fetch_metadata`` returns a mapping with any of the SampleMeta fields it can determine
    (``source_url``, ``license``, ``attribution_text``, ``capture_year``, ``media_type``,
    ``duration_sec``). Absent fields are left absent; nothing is defaulted.
    ``download`` saves the media into ``dest_dir`` and returns its path.
    """

    def fetch_metadata(self, source: Source, item_id: str) -> Mapping[str, object]: ...

    def download(self, source: Source, item_id: str, dest_dir: Path) -> Path: ...


def _check_url(url: str) -> str:
    parts = urllib.parse.urlsplit(url)
    host = parts.hostname or ""
    if not any(host == s or host.endswith("." + s) for s in ALLOWED_HOST_SUFFIXES):
        raise CurationError(f"refusing to fetch from host {host!r}")
    return urllib.parse.urlunsplit(("https",) + tuple(parts)[1:])


class _HostCheckedRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(  # type: ignore[no-untyped-def]
        self, req, fp, code, msg, headers, newurl
    ):
        _check_url(newurl)
        return super().redirect_request(req, fp, code, msg, headers, newurl)


class UrllibFetcher:
    """Real fetcher for images.nasa.gov and archive.org using stdlib ``urllib``.

    Construction requires ``allow_network=True`` so that it cannot be used by accident.
    """

    def __init__(self, *, allow_network: bool, timeout: float = 30.0) -> None:
        if not allow_network:
            raise CurationError("network access is disabled; pass --allow-network to enable it")
        self._timeout = timeout
        self._opener = urllib.request.build_opener(_HostCheckedRedirect())

    def _open(self, url: str) -> Any:
        request = urllib.request.Request(  # noqa: S310 - scheme and host are checked
            _check_url(url), headers={"User-Agent": "rvr-eval-curate/1.0"}
        )
        return self._opener.open(request, timeout=self._timeout)

    def _get_json(self, url: str) -> Any:
        with self._open(url) as resp:
            return json.loads(resp.read(16 * 1024 * 1024))

    def fetch_metadata(self, source: Source, item_id: str) -> Mapping[str, object]:
        quoted = urllib.parse.quote(item_id, safe="")
        if source == "nasa-images":
            return nasa_metadata_from_search(
                self._get_json(f"{NASA_API_BASE}/search?nasa_id={quoted}"), item_id
            )
        return archive_metadata_from_item(self._get_json(f"{ARCHIVE_BASE}/metadata/{quoted}"))

    def download(self, source: Source, item_id: str, dest_dir: Path) -> Path:
        quoted = urllib.parse.quote(item_id, safe="")
        if source == "nasa-images":
            url = pick_nasa_asset(self._get_json(f"{NASA_API_BASE}/asset/{quoted}"))
        else:
            item = self._get_json(f"{ARCHIVE_BASE}/metadata/{quoted}")
            name = pick_archive_file(item)
            url = f"{ARCHIVE_BASE}/download/{quoted}/{urllib.parse.quote(name)}"
        dest = dest_dir / Path(urllib.parse.urlsplit(url).path).name
        dest_dir.mkdir(parents=True, exist_ok=True)
        written = 0
        with self._open(url) as resp, dest.open("wb") as out:
            while chunk := resp.read(1024 * 1024):
                written += len(chunk)
                if written > MAX_DOWNLOAD_BYTES:
                    raise CurationError(f"download of {item_id} exceeds the size limit")
                out.write(chunk)
        return dest


def nasa_metadata_from_search(payload: Mapping[str, Any], nasa_id: str) -> dict[str, object]:
    """Map a ``/search?nasa_id=`` response to SampleMeta fields. No license is inferred."""
    for item in payload.get("collection", {}).get("items", []):
        data = (item.get("data") or [{}])[0]
        if data.get("nasa_id") != nasa_id:
            continue
        out: dict[str, object] = {
            "source_url": f"https://images.nasa.gov/details/{urllib.parse.quote(nasa_id)}"
        }
        year = re.match(r"(\d{4})", str(data.get("date_created", "")))
        if year:
            out["capture_year"] = int(year.group(1))
        if data.get("media_type") == "video":
            out["media_type"] = "Video"
        elif data.get("media_type") == "audio":
            out["media_type"] = "Audio"
        return out
    raise CurationError(f"NASA item {nasa_id!r} not found")


def pick_nasa_asset(payload: Mapping[str, Any]) -> str:
    """Choose a media file URL from a ``/asset/{nasa_id}`` response (small mp4 or audio)."""
    hrefs = [str(i["href"]) for i in payload.get("collection", {}).get("items", []) if "href" in i]
    for wanted in ("~medium.mp4", "~mobile.mp4", ".mp4", ".mp3", ".m4a"):
        for href in hrefs:
            if href.lower().endswith(wanted):
                return href
    raise CurationError("no downloadable media file in NASA asset list")


def archive_metadata_from_item(payload: Mapping[str, Any]) -> dict[str, object]:
    """Map an Internet Archive ``/metadata/{id}`` response to SampleMeta fields.

    The license comes only from ``metadata.licenseurl`` and only when it is a known URL.
    Any other value is passed through verbatim so that validation rejects it.
    """
    meta = payload.get("metadata")
    if not meta:
        raise CurationError("Internet Archive item not found")
    out: dict[str, object] = {}
    ident = meta.get("identifier")
    if ident:
        out["source_url"] = f"{ARCHIVE_BASE}/details/{urllib.parse.quote(str(ident))}"
    licenseurl = meta.get("licenseurl")
    if isinstance(licenseurl, str) and licenseurl.strip():
        out["license"] = LICENSE_URL_MAP.get(licenseurl.strip(), licenseurl.strip())
    year = re.match(r"(\d{4})", str(meta.get("date") or meta.get("year") or ""))
    if year:
        out["capture_year"] = int(year.group(1))
    mediatype = meta.get("mediatype")
    if mediatype == "movies":
        out["media_type"] = "Video"
    elif mediatype == "audio":
        out["media_type"] = "Audio"
    try:
        out["duration_sec"] = float(pick_archive_file(payload, key="length"))
    except (CurationError, ValueError):
        pass
    return out


def pick_archive_file(payload: Mapping[str, Any], key: str = "name") -> str:
    for f in payload.get("files", []):
        if str(f.get("name", "")).lower().endswith((".mp4", ".ogv", ".mp3", ".ogg")) and (
            f.get("source") != "metadata"
        ):
            if key in f:
                return str(f[key])
    raise CurationError("no suitable media file in Internet Archive item")


# --------------------------------------------------------------------------- ffmpeg


def check_ffmpeg() -> str:
    """Return the ffmpeg path, or raise ``FfmpegMissingError`` if it is absent or broken."""
    path = shutil.which("ffmpeg")
    if path is None:
        raise FfmpegMissingError(FFMPEG_INSTALL_MESSAGE)
    try:
        subprocess.run(
            [path, "-version"],
            shell=False,
            check=True,
            capture_output=True,
            timeout=15,
        )
    except (subprocess.SubprocessError, OSError) as exc:
        raise FfmpegMissingError(FFMPEG_INSTALL_MESSAGE) from exc
    return path


def extract_frames(
    video: Path,
    out_dir: Path,
    *,
    ffmpeg: str,
    count: int = 4,
    interval_sec: float = 1.0,
    timeout: float = FFMPEG_TIMEOUT_SEC,
) -> list[Path]:
    """Extract up to ``count`` PNG frames, one every ``interval_sec``, using system ffmpeg."""
    if count < 1 or interval_sec <= 0:
        raise ValueError("count must be >= 1 and interval_sec > 0")
    out_dir.mkdir(parents=True, exist_ok=True)
    for stale in out_dir.glob("frame_*.png"):
        stale.unlink()
    cmd = [
        ffmpeg,
        "-nostdin",
        "-v",
        "error",
        "-y",
        "-i",
        str(video),
        "-vf",
        f"fps=1/{interval_sec:g}",
        "-frames:v",
        str(count),
        str(out_dir / "frame_%04d.png"),
    ]
    try:
        subprocess.run(cmd, shell=False, check=True, capture_output=True, timeout=timeout)
    except subprocess.CalledProcessError as exc:
        detail = exc.stderr.decode("utf-8", "replace").strip()[-300:]
        raise CurationError(f"ffmpeg failed on {video.name}: {detail}") from exc
    except subprocess.TimeoutExpired as exc:
        raise CurationError(f"ffmpeg timed out on {video.name}") from exc
    frames = sorted(out_dir.glob("frame_*.png"))
    if not frames:
        raise CurationError(f"ffmpeg produced no frames for {video.name}")
    for frame in frames:
        load_frame(frame)  # raises if the output is not a decodable image
    return frames


# --------------------------------------------------------------------------- curation


@dataclass(frozen=True)
class ClipRejection:
    clip_id: str
    reason: str
    field: str = ""


@dataclass
class CurationResult:
    samples: list[SampleMeta] = field(default_factory=list)
    tuning: list[str] = field(default_factory=list)
    held_out: list[str] = field(default_factory=list)
    rejected: list[ClipRejection] = field(default_factory=list)
    frames: dict[str, list[Path]] = field(default_factory=dict)

    def manifest(self) -> DatasetManifest:
        return DatasetManifest(samples=self.samples, tuning=self.tuning, held_out=self.held_out)


def _has_text(value: object) -> bool:
    return isinstance(value, str) and bool(value.strip())


def curate(
    spec: Mapping[str, Any],
    spec_dir: Path,
    work_dir: Path,
    *,
    ffmpeg: str,
    fetcher: ClipFetcher | None = None,
    frame_count: int = 4,
    frame_interval_sec: float = 1.0,
) -> CurationResult:
    """Curate the clips of ``spec``. Invalid clips are rejected and reported, not fatal."""
    result = CurationResult()
    seen: set[str] = set()
    for raw in spec.get("clips", []):
        clip_id = str(raw.get("id", ""))
        rejection = _curate_clip(
            raw,
            clip_id,
            seen,
            spec_dir,
            work_dir,
            ffmpeg,
            fetcher,
            frame_count,
            frame_interval_sec,
            result,
        )
        if rejection is not None:
            result.rejected.append(rejection)
    if not check_split(result.manifest()):
        raise CurationError("tuning and held_out sets overlap")
    return result


def _curate_clip(
    raw: Mapping[str, Any],
    clip_id: str,
    seen: set[str],
    spec_dir: Path,
    work_dir: Path,
    ffmpeg: str,
    fetcher: ClipFetcher | None,
    frame_count: int,
    frame_interval_sec: float,
    result: CurationResult,
) -> ClipRejection | None:
    if not clip_id or clip_id in seen:
        return ClipRejection(clip_id, "INVALID_FIELD", "id")
    split = raw.get("split")
    if split not in ("tuning", "held_out"):
        return ClipRejection(clip_id, "INVALID_FIELD", "split")
    source = raw.get("source")
    if source not in ("nasa-images", "internet-archive"):
        return ClipRejection(clip_id, "INVALID_FIELD", "source")

    metadata: dict[str, object] = {}
    local_path = raw.get("local_path")
    item_id = raw.get("item_id")
    media: Path | None = None
    if _has_text(local_path):
        media = (spec_dir / str(local_path)).resolve()
    elif _has_text(item_id):
        if fetcher is None:
            return ClipRejection(clip_id, "NETWORK_DISABLED", "item_id")
        try:
            metadata.update(fetcher.fetch_metadata(source, str(item_id)))
        except CurationError as exc:
            return ClipRejection(clip_id, f"FETCH_FAILED: {exc}", "item_id")
    else:
        return ClipRejection(clip_id, "MISSING_FIELD", "item_id")
    metadata.update(raw.get("metadata") or {})
    metadata["id"] = clip_id
    metadata["source"] = source

    # No license, no clip: never default one (24.2, 24.3).
    if not _has_text(metadata.get("license")):
        return ClipRejection(clip_id, "LICENSE", "license")
    checked = validate_sample(metadata)
    if isinstance(checked, SampleRejection):
        return ClipRejection(clip_id, checked.reason, checked.field)

    if media is None and fetcher is not None and checked.media_type != "Audio":
        try:
            media = fetcher.download(source, str(item_id), work_dir / "downloads" / clip_id)
        except (CurationError, OSError, urllib.error.URLError) as exc:
            return ClipRejection(clip_id, f"FETCH_FAILED: {exc}", "item_id")
    if checked.media_type != "Audio":
        if media is None or not media.is_file():
            return ClipRejection(clip_id, "MISSING_MEDIA", "local_path")
        try:
            result.frames[clip_id] = extract_frames(
                media,
                work_dir / "frames" / clip_id,
                ffmpeg=ffmpeg,
                count=frame_count,
                interval_sec=frame_interval_sec,
            )
        except (CurationError, OSError, ValueError) as exc:
            return ClipRejection(clip_id, f"FRAME_EXTRACTION_FAILED: {exc}", "local_path")

    seen.add(clip_id)
    result.samples.append(checked)
    (result.tuning if split == "tuning" else result.held_out).append(clip_id)
    return None


# --------------------------------------------------------------------------- CLI


def build_parser() -> argparse.ArgumentParser:
    p = argparse.ArgumentParser(
        prog="python -m rvr_eval.curate",
        description="Curate the evaluation dataset. Offline unless --allow-network is given.",
    )
    p.add_argument("spec", type=Path, help="curation spec JSON")
    p.add_argument("--out-dir", type=Path, required=True, help="output directory")
    p.add_argument("--manifest-name", default="manifest.json")
    p.add_argument("--frame-count", type=int, default=4)
    p.add_argument("--frame-interval-sec", type=float, default=1.0)
    p.add_argument(
        "--allow-network",
        action="store_true",
        help="allow downloads from images.nasa.gov and archive.org (off by default)",
    )
    return p


def main(argv: Sequence[str] | None = None, fetcher: ClipFetcher | None = None) -> int:
    """CLI entry. Exit codes: 0 ok, 1 some clips rejected, 2 ffmpeg missing, 3 fatal error."""
    args = build_parser().parse_args(argv)
    try:
        ffmpeg = check_ffmpeg()
    except FfmpegMissingError as exc:
        print(f"error: {exc}", file=sys.stderr)
        return 2
    try:
        spec = json.loads(args.spec.read_text(encoding="utf-8"))
        if args.allow_network and fetcher is None:
            fetcher = UrllibFetcher(allow_network=True)
        if not args.allow_network:
            fetcher = None
        args.out_dir.mkdir(parents=True, exist_ok=True)
        result = curate(
            spec,
            args.spec.resolve().parent,
            args.out_dir,
            ffmpeg=ffmpeg,
            fetcher=fetcher,
            frame_count=args.frame_count,
            frame_interval_sec=args.frame_interval_sec,
        )
        manifest_path = args.out_dir / args.manifest_name
        manifest_path.write_text(result.manifest().model_dump_json(indent=2), encoding="utf-8")
    except (CurationError, OSError, ValueError, ValidationError) as exc:
        print(f"error: {exc}", file=sys.stderr)
        return 3
    for rej in result.rejected:
        print(f"rejected {rej.clip_id or '<no id>'}: {rej.reason} ({rej.field})", file=sys.stderr)
    print(f"wrote {manifest_path} with {len(result.samples)} samples")
    return 1 if result.rejected else 0


if __name__ == "__main__":
    raise SystemExit(main())
