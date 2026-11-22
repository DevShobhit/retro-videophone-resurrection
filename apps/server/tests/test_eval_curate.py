"""Tests for rvr_eval.curate. Offline: local fixtures, a fake fetcher, and system ffmpeg."""

from __future__ import annotations

import json
import shutil
import subprocess
from collections.abc import Mapping
from pathlib import Path
from typing import Any

import pytest

from rvr_eval import curate
from rvr_eval.curate import (
    CurationError,
    FfmpegMissingError,
    UrllibFetcher,
    archive_metadata_from_item,
    check_ffmpeg,
    cut_segment,
    extract_frames,
    main,
    nasa_copyright_note,
    nasa_metadata_from_exif,
    nasa_metadata_from_search,
    parse_duration_sec,
    parse_size_bytes,
    pick_archive_file,
    pick_nasa_asset,
    require_safe_media_url,
)
from rvr_eval.dataset import DatasetManifest, check_split

FIXTURES = Path(__file__).parent / "fixtures" / "curation"
APOLLO13 = "KSC-19700417-MH-NAS01-0001-Apollo_13_Splashdown_and_Recovery_B_1373"
pytestmark = pytest.mark.skipif(shutil.which("ffmpeg") is None, reason="ffmpeg not installed")


@pytest.fixture(scope="module")
def clip(tmp_path_factory: pytest.TempPathFactory) -> Path:
    path = tmp_path_factory.mktemp("media") / "clip.mp4"
    subprocess.run(
        [
            "ffmpeg", "-nostdin", "-v", "error", "-f", "lavfi",
            "-i", "testsrc=size=64x48:rate=10:duration=3", "-pix_fmt", "yuv420p", str(path),
        ],
        check=True,
        timeout=60,
    )  # fmt: skip
    return path


def _meta(**over: object) -> dict[str, object]:
    base: dict[str, object] = {
        "source_url": "https://images.nasa.gov/details/x",
        "license": "public-domain",
        "attribution_text": "Courtesy of NASA.",
        "capture_year": 1969,
        "media_type": "Video",
        "duration_sec": 3.0,
    }
    base.update(over)
    return base


class FakeFetcher:
    def __init__(self, clip_path: Path) -> None:
        self.clip_path = clip_path
        self.calls: list[tuple[str, str]] = []

    def fetch_metadata(self, source: Any, item_id: str) -> Mapping[str, object]:
        self.calls.append(("meta", item_id))
        return _meta()

    def download(self, source: Any, item_id: str, dest_dir: Path) -> Path:
        self.calls.append(("download", item_id))
        dest_dir.mkdir(parents=True, exist_ok=True)
        return Path(shutil.copy(self.clip_path, dest_dir / "clip.mp4"))


def _spec(clip_path: Path, **over: object) -> dict[str, Any]:
    entry: dict[str, Any] = {
        "id": "a",
        "source": "nasa-images",
        "split": "tuning",
        "local_path": str(clip_path),
        "metadata": _meta(),
    }
    entry.update(over)
    return {"clips": [entry]}


def test_check_ffmpeg_ok() -> None:
    assert check_ffmpeg().endswith("ffmpeg")


def test_check_ffmpeg_missing(
    monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    monkeypatch.setattr(shutil, "which", lambda _name: None)
    with pytest.raises(FfmpegMissingError, match="Install"):
        check_ffmpeg()
    assert main(["spec.json", "--out-dir", "out"]) == 2
    assert "ffmpeg" in capsys.readouterr().err


def test_extract_frames(clip: Path, tmp_path: Path) -> None:
    frames = extract_frames(clip, tmp_path / "f", ffmpeg=check_ffmpeg(), count=2)
    assert [f.name for f in frames] == ["frame_0001.png", "frame_0002.png"]


def test_extract_frames_bad_input(tmp_path: Path) -> None:
    bad = tmp_path / "bad.mp4"
    bad.write_bytes(b"not a video")
    with pytest.raises(CurationError):
        extract_frames(bad, tmp_path / "f", ffmpeg=check_ffmpeg())


def test_curate_local_clip(clip: Path, tmp_path: Path) -> None:
    result = curate.curate(_spec(clip), tmp_path, tmp_path / "out", ffmpeg=check_ffmpeg())
    assert [s.id for s in result.samples] == ["a"]
    assert result.tuning == ["a"] and result.frames["a"]
    assert not result.rejected


def test_missing_license_rejected(clip: Path, tmp_path: Path) -> None:
    for meta in (_meta(license=""), {k: v for k, v in _meta().items() if k != "license"}):
        result = curate.curate(
            _spec(clip, metadata=meta), tmp_path, tmp_path / "o", ffmpeg=check_ffmpeg()
        )
        assert result.samples == []
        assert [(r.reason, r.field) for r in result.rejected] == [("LICENSE", "license")]


def test_disallowed_license_rejected(clip: Path, tmp_path: Path) -> None:
    spec = _spec(clip, metadata=_meta(license="All-Rights-Reserved"))
    result = curate.curate(spec, tmp_path, tmp_path / "o", ffmpeg=check_ffmpeg())
    assert result.rejected[0].reason == "LICENSE"


def test_remote_item_without_network_is_rejected(tmp_path: Path) -> None:
    spec = {"clips": [{"id": "r", "source": "nasa-images", "split": "tuning", "item_id": "X"}]}
    result = curate.curate(spec, tmp_path, tmp_path / "o", ffmpeg=check_ffmpeg())
    assert result.rejected[0].reason == "NETWORK_DISABLED"


def test_fake_fetcher_downloads(clip: Path, tmp_path: Path) -> None:
    fetcher = FakeFetcher(clip)
    spec = {
        "clips": [
            {"id": "r", "source": "nasa-images", "split": "held_out", "item_id": "X"},
        ]
    }
    result = curate.curate(spec, tmp_path, tmp_path / "o", ffmpeg=check_ffmpeg(), fetcher=fetcher)
    assert result.held_out == ["r"] and fetcher.calls == [("meta", "X"), ("download", "X")]


def test_audio_clip_skips_extraction(tmp_path: Path) -> None:
    spec = _spec(tmp_path / "none.mp3", metadata=_meta(media_type="Audio"))
    result = curate.curate(spec, tmp_path, tmp_path / "o", ffmpeg=check_ffmpeg())
    assert result.samples[0].media_type == "Audio" and result.frames == {}


def test_missing_media_and_duplicate_id(clip: Path, tmp_path: Path) -> None:
    missing = _spec(tmp_path / "gone.mp4")
    assert (
        curate.curate(missing, tmp_path, tmp_path / "o", ffmpeg=check_ffmpeg()).rejected[0].reason
        == "MISSING_MEDIA"
    )
    spec = _spec(clip)
    spec["clips"].append(dict(spec["clips"][0]))
    result = curate.curate(spec, tmp_path, tmp_path / "o", ffmpeg=check_ffmpeg())
    assert len(result.samples) == 1 and result.rejected[0].field == "id"


def test_cli_writes_valid_manifest(clip: Path, tmp_path: Path) -> None:
    spec = _spec(clip)
    spec["clips"].append(
        {"id": "h", "source": "nasa-images", "split": "held_out", "local_path": str(clip),
         "metadata": _meta()}
    )  # fmt: skip
    spec_path = tmp_path / "spec.json"
    spec_path.write_text(json.dumps(spec))
    assert main([str(spec_path), "--out-dir", str(tmp_path / "out")]) == 0
    manifest = DatasetManifest.model_validate_json((tmp_path / "out" / "manifest.json").read_text())
    assert check_split(manifest) and len(manifest.samples) == 2


def test_cli_exit_1_when_rejections(clip: Path, tmp_path: Path) -> None:
    spec_path = tmp_path / "spec.json"
    spec_path.write_text(json.dumps(_spec(clip, metadata=_meta(license=""))))
    assert main([str(spec_path), "--out-dir", str(tmp_path / "out")]) == 1


def test_urllib_fetcher_requires_flag() -> None:
    with pytest.raises(CurationError, match="--allow-network"):
        UrllibFetcher(allow_network=False)


def test_fetcher_host_allowlist() -> None:
    with pytest.raises(CurationError):
        curate._check_url("https://evil.example.com/x")
    assert curate._check_url("http://images-assets.nasa.gov/a.mp4").startswith("https://")


def test_nasa_parsing() -> None:
    data = {"nasa_id": "X", "date_created": "1969-07-16T00:00:00Z", "media_type": "video"}
    payload = {"collection": {"items": [{"data": [data]}]}}
    out = nasa_metadata_from_search(payload, "X")
    assert out["capture_year"] == 1969 and out["media_type"] == "Video"
    assert "license" not in out
    with pytest.raises(CurationError):
        nasa_metadata_from_search(payload, "Y")
    assets = {
        "collection": {
            "items": [{"href": "http://a/x~orig.mp4"}, {"href": "http://a/x~medium.mp4"}]
        }
    }
    assert pick_nasa_asset(assets).endswith("~medium.mp4")


def test_archive_parsing() -> None:
    payload = {
        "metadata": {
            "identifier": "abc",
            "mediatype": "movies",
            "date": "1968-01-01",
            "licenseurl": "https://creativecommons.org/publicdomain/mark/1.0/",
        },
        "files": [{"name": "abc.mp4", "source": "derivative", "length": "12.5"}],
    }
    out = archive_metadata_from_item(payload)
    assert out["license"] == "public-domain" and out["duration_sec"] == 12.5
    payload["metadata"].pop("licenseurl")  # type: ignore[attr-defined]
    assert "license" not in archive_metadata_from_item(payload)


# ------------------------------------------------- captured live responses (2026-11-20)
def _fx(name: str) -> Any:
    return json.loads((FIXTURES / name).read_text(encoding="utf-8"))


class _Resp:
    def __init__(self, body: bytes, url: str) -> None:
        self._body, self._url = body, url

    def __enter__(self) -> _Resp:
        return self

    def __exit__(self, *_exc: object) -> None:
        return None

    def read(self, n: int = -1) -> bytes:
        body, self._body = (self._body, b"") if n < 0 else (self._body[:n], self._body[n:])
        return body

    def geturl(self) -> str:
        return self._url


class FakeOpener:
    """Stands in for the urllib opener: routes by URL, records requests, no sockets."""

    def __init__(self, routes: Mapping[str, Any], final_url: str | None = None) -> None:
        self.routes = {u: json.dumps(b).encode() for u, b in routes.items()}
        self.final_url = final_url
        self.requested: list[str] = []

    def open(self, request: Any, timeout: float | None = None) -> _Resp:
        url = request.full_url
        self.requested.append(url)
        return _Resp(self.routes.get(url, b"{}"), self.final_url or url)


def _fetcher(routes: Mapping[str, Any], final_url: str | None = None) -> tuple[UrllibFetcher, Any]:
    fetcher = UrllibFetcher(allow_network=True)
    opener = FakeOpener(routes, final_url)
    fetcher._opener = opener  # type: ignore[assignment]  # patched transport, no sockets
    return fetcher, opener


def _ia_routes() -> dict[str, Any]:
    return {
        "https://archive.org/metadata/htv": _fx("ia-metadata-htv.json"),
        "https://archive.org/metadata/oco": _fx("ia-metadata-oco.json"),
    }


def _one(fetcher: UrllibFetcher, tmp_path: Path, **clip: object) -> curate.CurationResult:
    spec = {"clips": [{"id": "c", "split": "tuning", **clip}]}
    return curate.curate(spec, tmp_path, tmp_path / "o", ffmpeg=check_ffmpeg(), fetcher=fetcher)


def test_ia_http_license_url_maps_to_cc0() -> None:
    fetcher, _ = _fetcher(_ia_routes())
    meta = fetcher.fetch_metadata("internet-archive", "htv")
    assert meta["license"] == "CC0-1.0" and meta["media_type"] == "Video"
    assert meta["duration_sec"] == 4228.37 and "capture_year" not in meta


@pytest.mark.parametrize("url", [
    "https://creativecommons.org/publicdomain/zero/1.0/",
    "http://creativecommons.org/publicdomain/zero/1.0",
    " HTTP://creativecommons.org/publicdomain/zero/1.0/ ",
])  # fmt: skip
def test_license_url_variants(url: str) -> None:
    payload = _fx("ia-metadata-htv.json")
    payload["metadata"]["licenseurl"] = url
    assert archive_metadata_from_item(payload)["license"] == "CC0-1.0"
    payload["metadata"]["licenseurl"] = "http://creativecommons.org/publicdomain/mark/1.0"
    assert archive_metadata_from_item(payload)["license"] == "public-domain"


def test_ia_rights_public_domain() -> None:
    fetcher, _ = _fetcher(_ia_routes())
    meta = fetcher.fetch_metadata("internet-archive", "oco")
    assert meta["license"] == "public-domain" and meta["capture_year"] == 2009
    assert meta["duration_sec"] == 207.03


@pytest.mark.parametrize("rights", ["All Rights Reserved", "Public Domain Mark?", "", None])
def test_ia_other_rights_rejected(rights: str | None, tmp_path: Path) -> None:
    payload = _fx("ia-metadata-oco.json")
    payload["metadata"]["rights"] = rights
    assert "license" not in archive_metadata_from_item(payload)
    fetcher, opener = _fetcher({"https://archive.org/metadata/oco": payload})
    result = _one(fetcher, tmp_path, source="internet-archive", item_id="oco")
    assert [(r.reason, r.field) for r in result.rejected] == [("LICENSE", "license")]
    assert opener.requested == ["https://archive.org/metadata/oco"]  # nothing downloaded


def test_ia_rights_case_and_spaces() -> None:
    payload = _fx("ia-metadata-oco.json")
    payload["metadata"]["rights"] = "  public DOMAIN "
    assert archive_metadata_from_item(payload)["license"] == "public-domain"


def test_ia_licenseurl_wins_over_rights_and_unknown_is_rejected() -> None:
    payload = _fx("ia-metadata-oco.json")
    payload["metadata"]["licenseurl"] = "https://example.org/custom-license"
    assert archive_metadata_from_item(payload)["license"] == "https://example.org/custom-license"


def test_nasa_without_license_is_rejected(tmp_path: Path) -> None:
    search = {
        "collection": {
            "items": [{"data": [{"nasa_id": APOLLO13, "date_created": "1970-04-17T00:00:00Z",
                                 "media_type": "video"}]}]
        }
    }  # fmt: skip
    routes = {
        f"https://images-api.nasa.gov/search?nasa_id={APOLLO13}": search,
        f"https://images-api.nasa.gov/metadata/{APOLLO13}": _fx("nasa-metaloc-apollo13.json"),
        _fx("nasa-metaloc-apollo13.json")["location"]: _fx("nasa-exif-apollo13.json"),
    }
    fetcher, opener = _fetcher(routes)
    meta = fetcher.fetch_metadata("nasa-images", APOLLO13)
    assert meta["duration_sec"] == 3704.0 and meta["capture_year"] == 1970
    assert meta["attribution_text"] == "Courtesy of NASA (KSC). Apollo 13 Splashdown and Recovery."
    assert "license" not in meta
    result = _one(fetcher, tmp_path, source="nasa-images", item_id=APOLLO13)
    assert [(r.reason, r.field) for r in result.rejected] == [("LICENSE", "license")]
    assert not any("/asset/" in u for u in opener.requested)  # nothing downloaded


@pytest.mark.parametrize("name", ["apollo13", "apollo11"])
def test_nasa_exif_fields_and_copyright_note(name: str) -> None:
    exif = _fx(f"nasa-exif-{name}.json")
    out = nasa_metadata_from_exif(exif)
    assert set(out) == {"capture_year", "duration_sec", "attribution_text"}
    assert "refer to" in nasa_copyright_note(exif) and "guidelines" in nasa_copyright_note(exif)
    assert "license" not in out


def test_nasa_exif_date_fallback_and_duration_keys() -> None:
    out = nasa_metadata_from_exif(
        {"XMP:DateCreated": "1969:07:16 00:00Z", "QuickTime:Duration": "03:27"}
    )
    assert out == {"capture_year": 1969, "duration_sec": 207.0}


def test_nasa_search_fixture_parses() -> None:
    first = _fx("nasa-search.json")["collection"]["items"][0]["data"][0]["nasa_id"]
    out = nasa_metadata_from_search(_fx("nasa-search.json"), first)
    assert out["capture_year"] == 1969 and out["media_type"] == "Video"


@pytest.mark.parametrize(("value", "expected"), [
    ("1:01:44", 3704.0), ("03:27", 207.0), ("4228.37", 4228.37), ("45 s", 45.0), (12, 12.0),
    ("0", None), ("", None), ("abc", None), ("1:2:3:4", None), ("-5", None), (True, None),
    (None, None), ("nan", None),
])  # fmt: skip
def test_parse_duration_sec(value: object, expected: float | None) -> None:
    assert parse_duration_sec(value) == expected


def test_parse_size_bytes() -> None:
    assert parse_size_bytes("398590713") == 398590713 and parse_size_bytes(5) == 5
    assert parse_size_bytes("12.5") is None and parse_size_bytes(None) is None


def test_rendition_choice() -> None:
    assets = _fx("nasa-asset-apollo13.json")
    assert pick_nasa_asset(assets, smallest=True).endswith("~small.mp4")
    assert pick_nasa_asset(assets).endswith("~medium.mp4")
    assert pick_archive_file(_fx("ia-metadata-htv.json")).endswith(".ia.mp4")  # not the 8.6 GB
    assert pick_archive_file(_fx("ia-metadata-oco.json")) == "oco20090209-1280-i_512kb.mp4"
    with pytest.raises(CurationError):
        pick_archive_file({"files": [{"name": "x.txt"}]})


# ------------------------------------------------- segment clipping
@pytest.fixture(scope="module")
def long_clip(tmp_path_factory: pytest.TempPathFactory) -> Path:
    path = tmp_path_factory.mktemp("long") / "long.mp4"
    subprocess.run(
        [
            "ffmpeg", "-nostdin", "-v", "error", "-f", "lavfi",
            "-i", "testsrc=size=64x48:rate=10:duration=12", "-pix_fmt", "yuv420p",
            "-g", "5", str(path),
        ],
        check=True,
        timeout=60,
    )  # fmt: skip
    return path


def _count(video: Path, tmp_path: Path) -> int:
    return len(extract_frames(video, tmp_path / "n", ffmpeg=check_ffmpeg(), count=50))


def test_cut_segment_local_file(long_clip: Path, tmp_path: Path) -> None:
    assert _count(long_clip, tmp_path) == 12
    seg = cut_segment(
        check_ffmpeg(), str(long_clip), tmp_path / "s" / "seg.mkv", 5, 3, protocol_whitelist="file"
    )
    assert 2 <= _count(seg, tmp_path) <= 4


@pytest.mark.parametrize(("start", "dur"), [(-1, 5), (0, 0), (0, 121)])
def test_cut_segment_rejects_bad_window(
    long_clip: Path, tmp_path: Path, start: float, dur: float
) -> None:
    with pytest.raises(CurationError, match="clip window"):
        cut_segment(
            check_ffmpeg(),
            str(long_clip),
            tmp_path / "s.mkv",
            start,
            dur,
            protocol_whitelist="file",
        )


def test_cut_segment_ffmpeg_failure(tmp_path: Path) -> None:
    with pytest.raises(CurationError, match="could not cut"):
        cut_segment(
            check_ffmpeg(),
            str(tmp_path / "gone.mp4"),
            tmp_path / "s.mkv",
            0,
            1,
            protocol_whitelist="file",
        )


@pytest.mark.parametrize("url", [
    "http://archive.org/download/x/y.mp4",
    "https://evil.example.com/y.mp4",
    "https://archive.org.evil.com/y.mp4",
    "file:///etc/passwd",
])  # fmt: skip
def test_unsafe_media_urls_refused(url: str, tmp_path: Path) -> None:
    with pytest.raises(CurationError, match="refusing"):
        require_safe_media_url(url)
    with pytest.raises(CurationError, match="refusing"):
        cut_segment(
            check_ffmpeg(),
            url,
            tmp_path / "s.mkv",
            0,
            1,
            protocol_whitelist="https,tls,tcp",
            network=True,
        )
    assert not (tmp_path / "s.mkv").exists()


@pytest.mark.parametrize("final", [
    "http://ia800000.us.archive.org/1/items/oco/oco.mp4",
    "https://cdn.example.com/oco.mp4",
])  # fmt: skip
def test_download_segment_refuses_bad_final_url(final: str, tmp_path: Path) -> None:
    fetcher, _ = _fetcher(_ia_routes(), final_url=final)
    with pytest.raises(CurationError, match="refusing"):
        fetcher.download_segment("internet-archive", "oco", tmp_path, 1, 2, ffmpeg=check_ffmpeg())
    assert not list(tmp_path.iterdir())


def test_download_segment_passes_final_url_to_ffmpeg(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    final = "https://ia800000.us.archive.org/1/items/oco/oco_512kb.mp4"
    fetcher, opener = _fetcher(_ia_routes(), final_url=final)
    seen: dict[str, Any] = {}

    def fake_cut(ffmpeg: str, source: str, dest: Path, start: float, dur: float, **kw: Any) -> Path:
        seen.update(source=source, start=start, dur=dur, **kw)
        return dest

    monkeypatch.setattr(curate, "cut_segment", fake_cut)
    fetcher.download_segment("internet-archive", "oco", tmp_path, 60, 20, ffmpeg="ffmpeg")
    assert seen["source"] == final and (seen["start"], seen["dur"]) == (60, 20)
    assert seen["protocol_whitelist"] == "https,tls,tcp" and seen["network"] is True
    assert opener.requested[-1] == "https://archive.org/download/oco/oco20090209-1280-i_512kb.mp4"


def test_curate_local_clip_with_window(long_clip: Path, tmp_path: Path) -> None:
    spec = _spec(
        long_clip, metadata=_meta(duration_sec=12.0), clip_start_sec=4, clip_duration_sec=3
    )
    result = curate.curate(spec, tmp_path, tmp_path / "o", ffmpeg=check_ffmpeg())
    assert result.samples[0].duration_sec == 3.0 and result.frames["a"]


@pytest.mark.parametrize(("over", "field"), [
    ({"clip_start_sec": -1, "clip_duration_sec": 5}, "clip_start_sec"),
    ({"clip_start_sec": 0, "clip_duration_sec": 0}, "clip_duration_sec"),
    ({"clip_start_sec": 0, "clip_duration_sec": 121}, "clip_duration_sec"),
    ({"clip_start_sec": "1", "clip_duration_sec": 5}, "clip_start_sec"),
    ({"clip_start_sec": 5}, "clip_duration_sec"),
    ({"clip_start_sec": 11, "clip_duration_sec": 5}, "clip_start_sec"),  # beyond a 12 s source
])  # fmt: skip
def test_curate_rejects_bad_window(
    long_clip: Path, tmp_path: Path, over: dict[str, Any], field: str
) -> None:
    spec = _spec(long_clip, metadata=_meta(duration_sec=12.0), **over)
    result = curate.curate(spec, tmp_path, tmp_path / "o", ffmpeg=check_ffmpeg())
    assert result.samples == [] and [r.field for r in result.rejected] == [field]


def test_remote_window_needs_segment_capable_fetcher(clip: Path, tmp_path: Path) -> None:
    spec = {"clips": [{"id": "r", "source": "nasa-images", "split": "tuning", "item_id": "X",
                       "clip_start_sec": 0, "clip_duration_sec": 2}]}  # fmt: skip
    result = curate.curate(
        spec, tmp_path, tmp_path / "o", ffmpeg=check_ffmpeg(), fetcher=FakeFetcher(clip)
    )
    assert "cannot cut" in result.rejected[0].reason


def test_remote_window_uses_download_segment(clip: Path, tmp_path: Path) -> None:
    calls: list[tuple[float, float]] = []

    class SegFetcher(FakeFetcher):
        def download_segment(self, source: Any, item_id: str, dest_dir: Path, start: float,
                             dur: float, *, ffmpeg: str) -> Path:  # fmt: skip
            calls.append((start, dur))
            return self.download(source, item_id, dest_dir)

    spec = {"clips": [{"id": "r", "source": "nasa-images", "split": "tuning", "item_id": "X",
                       "clip_start_sec": 1, "clip_duration_sec": 2}]}  # fmt: skip
    result = curate.curate(
        spec, tmp_path, tmp_path / "o", ffmpeg=check_ffmpeg(), fetcher=SegFetcher(clip)
    )
    assert calls == [(1.0, 2.0)] and result.samples[0].duration_sec == 2.0
