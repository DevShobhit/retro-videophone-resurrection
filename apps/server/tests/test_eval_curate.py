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
    extract_frames,
    main,
    nasa_metadata_from_search,
    pick_nasa_asset,
)
from rvr_eval.dataset import DatasetManifest, check_split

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
