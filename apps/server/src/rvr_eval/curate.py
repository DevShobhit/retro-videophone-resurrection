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

Optional ``clip_start_sec`` (>= 0) and ``clip_duration_sec`` (> 0, at most ``MAX_CLIP_SEC``)
cut one segment out of a long source with ffmpeg instead of downloading the whole file. For
remote items ffmpeg reads the HTTPS URL directly, so only the needed byte ranges are fetched.
The sample's ``duration_sec`` is then the clip duration.

Official API references (checked when this module was written):

* NASA Image and Video Library API, https://images.nasa.gov/docs/images.nasa.gov_api_docs.pdf
  (base ``https://images-api.nasa.gov``): ``/search?q=...&media_type=video`` returns
  ``collection.items[].data[]`` with ``nasa_id``, ``title``, ``date_created``, ``media_type``,
  ``center``, ``description``; ``/asset/{nasa_id}`` returns ``collection.items[].href`` file URLs.
* Internet Archive Item Metadata API read,
  https://archive.org/developers/md-read.html: ``GET https://archive.org/metadata/{identifier}``
  returns ``metadata`` (``mediatype``, ``title``, ``date``/``year``, ``licenseurl`` or
  ``rights``, ``creator``) and ``files[]`` (``name``, ``format``, ``size`` and ``length`` as
  strings). Files download from ``https://archive.org/download/{identifier}/{name}``.
* Live check of 2026-11-20 (see ``eval/README.md``): NASA ``/metadata/{id}`` returns
  ``{"location": url}``; that URL holds exiftool-style keys (``AVAIL:Title``, ``AVAIL:Center``,
  ``AVAIL:DateCreated``, ``QuickTime:MediaDuration``). No NASA record states a license.
"""

from __future__ import annotations

import argparse
import json
import math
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
FFMPEG_SEGMENT_TIMEOUT_SEC = 300.0
MAX_CLIP_SEC = 120.0
MAX_SEGMENT_BYTES = 256 * 1024 * 1024
SEGMENT_PROTOCOL_WHITELIST = "https,tls,tcp"
LICENSE_URL_MAP: dict[str, str] = {
    "https://creativecommons.org/publicdomain/mark/1.0/": "public-domain",
    "https://creativecommons.org/publicdomain/zero/1.0/": "CC0-1.0",
    "https://creativecommons.org/licenses/by/4.0/": "CC-BY-4.0",
    "https://creativecommons.org/licenses/by-sa/4.0/": "CC-BY-SA-4.0",
}


def _normalize_license_url(url: str) -> str:
    """Compare license URLs ignoring scheme (http or https), case, and a trailing slash."""
    return re.sub(r"^https?://", "", url.strip().lower()).rstrip("/")


_LICENSE_BY_NORMALIZED_URL = {_normalize_license_url(k): v for k, v in LICENSE_URL_MAP.items()}
#: Internet Archive ``rights`` text that is accepted as public domain (exact, case-insensitive).
RIGHTS_PUBLIC_DOMAIN = "public domain"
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


def _host_allowed(host: str) -> bool:
    return any(host == s or host.endswith("." + s) for s in ALLOWED_HOST_SUFFIXES)


def _check_url(url: str) -> str:
    parts = urllib.parse.urlsplit(url)
    host = parts.hostname or ""
    if not _host_allowed(host):
        raise CurationError(f"refusing to fetch from host {host!r}")
    return urllib.parse.urlunsplit(("https",) + tuple(parts)[1:])


def require_safe_media_url(url: str) -> str:
    """Return ``url`` if it is HTTPS on an allowlisted host (checked on the final URL)."""
    parts = urllib.parse.urlsplit(url)
    if parts.scheme != "https":
        raise CurationError(f"refusing non-HTTPS media URL (scheme {parts.scheme!r})")
    if not _host_allowed(parts.hostname or ""):
        raise CurationError(f"refusing media URL on host {parts.hostname!r}")
    return url


def parse_duration_sec(value: object) -> float | None:
    """Parse seconds from a number, ``"12.5"``, ``"mm:ss"``, ``"hh:mm:ss"`` or ``"12.5 s"``."""
    if isinstance(value, bool):
        return None
    try:
        if isinstance(value, int | float):
            seconds = float(value)
        elif isinstance(value, str):
            text = value.strip().removesuffix("s").strip()
            parts = text.split(":")
            if not 1 <= len(parts) <= 3:
                return None
            seconds = 0.0
            for part in parts:
                number = float(part)
                if number < 0:
                    return None
                seconds = seconds * 60 + number
        else:
            return None
    except ValueError:
        return None
    return seconds if math.isfinite(seconds) and seconds > 0 else None


def parse_size_bytes(value: object) -> int | None:
    """Parse a byte count given as an int or a digit string (Internet Archive uses strings)."""
    if isinstance(value, bool):
        return None
    if isinstance(value, int):
        return value if value >= 0 else None
    if isinstance(value, str) and value.strip().isdigit():
        return int(value.strip())
    return None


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
        try:
            if source == "nasa-images":
                found = nasa_metadata_from_search(
                    self._get_json(f"{NASA_API_BASE}/search?nasa_id={quoted}"), item_id
                )
                location = self._get_json(f"{NASA_API_BASE}/metadata/{quoted}")
                exif = self._get_json(nasa_metadata_location(location))
                return {**nasa_metadata_from_exif(exif), **found}
            return archive_metadata_from_item(self._get_json(f"{ARCHIVE_BASE}/metadata/{quoted}"))
        except (OSError, ValueError) as exc:  # URLError is an OSError, bad JSON a ValueError
            raise CurationError(f"could not read metadata for {item_id}: {exc}") from exc

    def _media_url(self, source: Source, item_id: str, *, smallest: bool) -> str:
        quoted = urllib.parse.quote(item_id, safe="")
        if source == "nasa-images":
            return pick_nasa_asset(
                self._get_json(f"{NASA_API_BASE}/asset/{quoted}"), smallest=smallest
            )
        item = self._get_json(f"{ARCHIVE_BASE}/metadata/{quoted}")
        name = pick_archive_file(item)
        return f"{ARCHIVE_BASE}/download/{quoted}/{urllib.parse.quote(name)}"

    def download(self, source: Source, item_id: str, dest_dir: Path) -> Path:
        url = self._media_url(source, item_id, smallest=False)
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

    def resolve_final_url(self, url: str) -> str:
        """Follow redirects (each hop is host-checked) and require an HTTPS allowlisted result."""
        with self._open(url) as resp:
            final = str(resp.geturl())
        return require_safe_media_url(final)

    def download_segment(
        self,
        source: Source,
        item_id: str,
        dest_dir: Path,
        start_sec: float,
        duration_sec: float,
        *,
        ffmpeg: str,
    ) -> Path:
        """Cut ``duration_sec`` from ``start_sec`` of the smallest rendition, via ranged reads."""
        final = self.resolve_final_url(self._media_url(source, item_id, smallest=True))
        return cut_segment(
            ffmpeg,
            final,
            dest_dir / "segment.mkv",
            start_sec,
            duration_sec,
            protocol_whitelist=SEGMENT_PROTOCOL_WHITELIST,
            network=True,
        )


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


def nasa_metadata_location(payload: Mapping[str, Any]) -> str:
    """The ``/metadata/{id}`` response is ``{"location": url}``; the URL holds the metadata JSON."""
    location = payload.get("location")
    if not isinstance(location, str) or not location.strip():
        raise CurationError("NASA /metadata response has no location URL")
    return location


def nasa_metadata_from_exif(exif: Mapping[str, Any]) -> dict[str, object]:
    """Map the exiftool-style metadata JSON of a NASA item to SampleMeta fields.

    Reads the date (``AVAIL:DateCreated`` or ``XMP:DateCreated``, ``1970:04:17 00:00Z``), the
    duration (``QuickTime:MediaDuration``, ``TrackDuration`` or ``Duration``, ``1:01:44``), and
    builds an attribution text from the credit, center, and title. A license is never inferred
    from ``QuickTime:Copyright`` or ``XMP:Rights``: both only point at the NASA guidelines.
    """
    out: dict[str, object] = {}
    for key in ("AVAIL:DateCreated", "XMP:DateCreated"):
        year = re.match(r"(\d{4})", str(exif.get(key) or ""))
        if year:
            out["capture_year"] = int(year.group(1))
            break
    for key in ("QuickTime:MediaDuration", "QuickTime:TrackDuration", "QuickTime:Duration"):
        seconds = parse_duration_sec(exif.get(key))
        if seconds is not None:
            out["duration_sec"] = seconds
            break
    title = str(exif.get("AVAIL:Title") or exif.get("XMP:Title") or "").strip()
    if title:
        credit = str(exif.get("XMP:Credit") or "NASA").strip() or "NASA"
        center = str(exif.get("AVAIL:Center") or "").strip()
        who = f"{credit} ({center})" if center else credit
        out["attribution_text"] = f"Courtesy of {who}. {title}."
    return out


def nasa_copyright_note(exif: Mapping[str, Any]) -> str:
    """The copyright text of the record, for the operator to read. Never used as a license."""
    return str(exif.get("QuickTime:Copyright") or exif.get("XMP:Rights") or "").strip()


_NASA_SMALLEST_FIRST = ("~small.mp4", "~mobile.mp4", "~medium.mp4")
_NASA_DEFAULT_ORDER = ("~medium.mp4", "~mobile.mp4")


def pick_nasa_asset(payload: Mapping[str, Any], *, smallest: bool = False) -> str:
    """Choose a media file URL from a ``/asset/{nasa_id}`` response.

    ``smallest`` prefers ``~small.mp4``, then ``~mobile.mp4``, for segment clipping.
    """
    hrefs = [str(i["href"]) for i in payload.get("collection", {}).get("items", []) if "href" in i]
    order = _NASA_SMALLEST_FIRST if smallest else _NASA_DEFAULT_ORDER
    for wanted in (*order, ".mp4", ".mp3", ".m4a"):
        for href in hrefs:
            if href.lower().endswith(wanted):
                return href
    raise CurationError("no downloadable media file in NASA asset list")


def archive_metadata_from_item(payload: Mapping[str, Any]) -> dict[str, object]:
    """Map an Internet Archive ``/metadata/{id}`` response to SampleMeta fields.

    The license comes from ``metadata.licenseurl`` (http or https, optional trailing slash)
    when it is a known URL. Any other ``licenseurl`` is passed through verbatim so that
    validation rejects it. Only when ``licenseurl`` is absent, ``metadata.rights`` equal to
    "Public Domain" (case-insensitive) maps to ``public-domain``. Other rights text leaves the
    item unlicensed.
    """
    meta = payload.get("metadata")
    if not meta:
        raise CurationError("Internet Archive item not found")
    out: dict[str, object] = {}
    ident = meta.get("identifier")
    if ident:
        out["source_url"] = f"{ARCHIVE_BASE}/details/{urllib.parse.quote(str(ident))}"
    licenseurl = meta.get("licenseurl")
    rights = meta.get("rights")
    if isinstance(licenseurl, str) and licenseurl.strip():
        out["license"] = _LICENSE_BY_NORMALIZED_URL.get(
            _normalize_license_url(licenseurl), licenseurl.strip()
        )
    elif isinstance(rights, str) and rights.strip().casefold() == RIGHTS_PUBLIC_DOMAIN:
        out["license"] = "public-domain"
    year = re.match(r"(\d{4})", str(meta.get("date") or meta.get("year") or ""))
    if year:
        out["capture_year"] = int(year.group(1))
    mediatype = meta.get("mediatype")
    if mediatype == "movies":
        out["media_type"] = "Video"
    elif mediatype == "audio":
        out["media_type"] = "Audio"
    try:
        seconds = parse_duration_sec(_archive_candidates(payload)[0].get("length"))
    except (CurationError, IndexError):
        seconds = None
    if seconds is not None:
        out["duration_sec"] = seconds
    return out


def _archive_candidates(payload: Mapping[str, Any]) -> list[Mapping[str, Any]]:
    """Media files of an item, best first: mp4/m4v/mp3 before ogg, then smallest ``size``."""
    found = [
        f
        for f in payload.get("files", [])
        if str(f.get("name", "")).lower().endswith((".mp4", ".m4v", ".ogv", ".mp3", ".ogg"))
        and f.get("source") != "metadata"
    ]
    if not found:
        raise CurationError("no suitable media file in Internet Archive item")

    def rank(f: Mapping[str, Any]) -> tuple[int, float]:
        size = parse_size_bytes(f.get("size"))
        ogg = str(f["name"]).lower().endswith((".ogv", ".ogg"))
        return (int(ogg), float("inf") if size is None else size)

    return sorted(found, key=rank)


def pick_archive_file(payload: Mapping[str, Any], key: str = "name") -> str:
    """The ``key`` of the preferred (smallest suitable) media file of an Internet Archive item."""
    best = _archive_candidates(payload)[0]
    if key not in best:
        raise CurationError("no suitable media file in Internet Archive item")
    return str(best[key])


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


def cut_segment(
    ffmpeg: str,
    source: str,
    dest: Path,
    start_sec: float,
    duration_sec: float,
    *,
    protocol_whitelist: str,
    network: bool = False,
    timeout: float = FFMPEG_SEGMENT_TIMEOUT_SEC,
) -> Path:
    """Copy ``duration_sec`` seconds starting at ``start_sec`` of ``source`` into ``dest``.

    With ``network=True`` the source is a remote URL that must already be HTTPS on an allowlisted
    host (checked again here), and ffmpeg reads only the byte ranges it needs. Local sources use
    ``protocol_whitelist="file"``. Streams are copied without re-encoding into Matroska, which
    accepts any codec the sources carry.
    """
    if start_sec < 0 or not 0 < duration_sec <= MAX_CLIP_SEC:
        raise CurationError(
            f"clip window must satisfy start >= 0 and 0 < duration <= {MAX_CLIP_SEC:g}"
        )
    if network:
        require_safe_media_url(source)
    dest.parent.mkdir(parents=True, exist_ok=True)
    dest.unlink(missing_ok=True)
    cmd = [ffmpeg, "-nostdin", "-v", "error", "-y", "-protocol_whitelist", protocol_whitelist]
    if network:
        cmd += ["-rw_timeout", str(int(min(timeout, 60) * 1_000_000))]
    cmd += ["-ss", f"{start_sec:g}", "-i", source, "-t", f"{duration_sec:g}", "-c", "copy"]
    cmd += ["-fs", str(MAX_SEGMENT_BYTES), str(dest)]
    label = urllib.parse.urlsplit(source).path.rsplit("/", 1)[-1] or "source"
    try:
        subprocess.run(cmd, shell=False, check=True, capture_output=True, timeout=timeout)
    except subprocess.CalledProcessError as exc:
        detail = exc.stderr.decode("utf-8", "replace").strip()[-300:]
        raise CurationError(f"ffmpeg could not cut a segment of {label}: {detail}") from exc
    except subprocess.TimeoutExpired as exc:
        raise CurationError(f"ffmpeg timed out cutting a segment of {label}") from exc
    if not dest.is_file() or dest.stat().st_size == 0:
        raise CurationError(f"ffmpeg produced no segment for {label}")
    if dest.stat().st_size >= MAX_SEGMENT_BYTES:
        raise CurationError(f"segment of {label} reached the size limit")
    return dest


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


def _parse_window(raw: Mapping[str, Any]) -> tuple[float, float] | None | ClipRejection:
    """Read and validate ``clip_start_sec`` and ``clip_duration_sec`` (both or neither)."""
    clip_id = str(raw.get("id", ""))
    start, duration = raw.get("clip_start_sec"), raw.get("clip_duration_sec")
    if start is None and duration is None:
        return None
    for name, value in (("clip_start_sec", start), ("clip_duration_sec", duration)):
        if value is None:
            return ClipRejection(clip_id, "MISSING_FIELD", name)
        if (
            isinstance(value, bool)
            or not isinstance(value, int | float)
            or not math.isfinite(value)
        ):
            return ClipRejection(clip_id, "INVALID_FIELD", name)
    assert isinstance(start, int | float) and isinstance(duration, int | float)
    if start < 0:
        return ClipRejection(clip_id, "INVALID_FIELD", "clip_start_sec")
    if not 0 < duration <= MAX_CLIP_SEC:
        return ClipRejection(clip_id, "INVALID_FIELD", "clip_duration_sec")
    return float(start), float(duration)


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

    window = _parse_window(raw)
    if isinstance(window, ClipRejection):
        return window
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
    if window is not None:
        # The sample is the clip: its duration is the window, which must fit in a known source.
        source_len = parse_duration_sec(metadata.get("duration_sec"))
        if source_len is not None and window[0] + window[1] > source_len:
            return ClipRejection(clip_id, "INVALID_FIELD", "clip_start_sec")
        metadata["duration_sec"] = window[1]
    checked = validate_sample(metadata)
    if isinstance(checked, SampleRejection):
        return ClipRejection(clip_id, checked.reason, checked.field)
    try:
        media = _obtain_media(
            media, window, source, str(item_id), clip_id, work_dir, ffmpeg, fetcher, checked
        )
    except (CurationError, OSError) as exc:  # URLError is an OSError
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


def _obtain_media(
    media: Path | None,
    window: tuple[float, float] | None,
    source: Source,
    item_id: str,
    clip_id: str,
    work_dir: Path,
    ffmpeg: str,
    fetcher: ClipFetcher | None,
    checked: SampleMeta,
) -> Path | None:
    """Download the item (whole file or one segment), or cut a segment out of local media."""
    if checked.media_type == "Audio":
        return media
    if media is not None:
        if window is not None and media.is_file():
            return cut_segment(
                ffmpeg,
                str(media),
                work_dir / "segments" / clip_id / "segment.mkv",
                *window,
                protocol_whitelist="file",
            )
        return media
    if fetcher is None:
        return None
    if window is None:
        return fetcher.download(source, item_id, work_dir / "downloads" / clip_id)
    download_segment = getattr(fetcher, "download_segment", None)
    if download_segment is None:
        raise CurationError("this fetcher cannot cut clip segments")
    segment: Path = download_segment(
        source, item_id, work_dir / "downloads" / clip_id, *window, ffmpeg=ffmpeg
    )
    return segment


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
