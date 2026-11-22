# rvr_eval

Evaluation harness helpers. See `../../eval/README.md` for the dataset manifest.

## Prerequisite: ffmpeg

Dataset curation (`rvr_eval.curate`) extracts frames with the system `ffmpeg` binary, called
through `subprocess.run` with an argument list (no shell, `check=True`, timeout). It checks
`shutil.which("ffmpeg")` and `ffmpeg -version` first and exits with code 2 and an install message
if either fails. Install with `sudo apt install ffmpeg` or `brew install ffmpeg`.

## Curation script

```
uv run python -m rvr_eval.curate spec.json --out-dir build/curated
```

The script is offline by default. Clips with `local_path` use local media and inline `metadata`.
Clips with `item_id` need `--allow-network`, which enables `UrllibFetcher` (stdlib `urllib`, hosts
limited to `*.nasa.gov` and `*.archive.org`, HTTPS only). Implement the `ClipFetcher` protocol
(`fetch_metadata`, `download`, and `download_segment` for clipping) to supply another fetcher.
Each clip is checked with `validate_sample`. A clip with no license is rejected, never defaulted.
NASA records state no license, so NASA clips need an explicit `metadata.license` in the spec. The
Internet Archive license comes from `metadata.licenseurl` (http or https) or from
`metadata.rights` equal to "Public Domain". Exit codes: 0 ok, 1 some clips rejected, 2 ffmpeg
missing, 3 fatal error.

`clip_start_sec` (>= 0) and `clip_duration_sec` (> 0, at most 120) cut one segment instead of
downloading the whole file. For remote items ffmpeg reads the HTTPS URL directly with
`-protocol_whitelist https,tls,tcp`, after the redirect target passes the host and HTTPS check.
Local clips are cut with the `file` protocol only. See `../../eval/README.md` for the live
verification, the spec for the live run, and how to attest a NASA license.

API references: NASA Image and Video Library
(<https://images.nasa.gov/docs/images.nasa.gov_api_docs.pdf>: `/search`, `/asset/{nasa_id}`,
`/metadata/{nasa_id}`) and Internet Archive Item Metadata API
(<https://archive.org/developers/md-read.html>: `/metadata/{identifier}`, `licenseurl`).

## Running an evaluation
```
uv run python -m rvr_eval run --images DIR --baseline passthrough --out report.json
uv run python -m rvr_eval run --images DIR --replay RECORDINGS --provider-id P --model-id M --out report.json
uv run python -m rvr_eval compare report_a.json report_b.json --out comparison.json
```
`--images` holds PNG or JPEG files, evaluated in file name order (the id is the file stem). Replay
mode reads `JsonDirStore` recordings on a `ManualClock`, so reports are byte-identical across runs
and need no network (use it in CI). `--live replicate --allow-network` calls the provider (token
in `REPLICATE_API_TOKEN`) and `--record-dir` saves the responses for later replay. Reports use
sorted keys, 6-decimal floats, and PSNR capped at 100 dB.

## Fallback scenarios
```
uv run python -m rvr_eval.fallback            # writes packages/contracts/vectors/fallback-scenarios.json
uv run python -m rvr_eval.fallback --check    # exits 1 if the committed file is stale
```
Each scenario runs against the real proxy (`create_app`) with a faulty runnable and a
`ManualClock`, and records status, error code, retry-after and elapsed time per request, plus the
expected Requirement 16 controller result per step. The restoration controller test
(`apps/web/test/fallback-scenarios.test.ts`) replays the file. The schema is documented in
`rvr_eval/fallback.py` (`SCHEMA_DOC`).
