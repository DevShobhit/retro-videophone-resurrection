# Evaluation dataset manifest

`manifest.json` lists the curated samples (Requirement 24). Each sample has an Attribution_Record
(`source`, `source_url`, `license`, `attribution_text`) plus `capture_year`, `media_type`, and
`duration_sec`. Sources are the NASA Image and Video Library (`nasa-images`) and the Internet
Archive (`internet-archive`). Validate with `rvr_eval.dataset.validate_sample`.

## Split

- `tuning`: used to choose prompts and settings.
- `held_out`: used only for reported results.

The two lists must share no sample id (`rvr_eval.dataset.check_split`). Every sample is in exactly
one list so the held-out set stays untouched during tuning.

## Provenance notes

The entries currently in `manifest.json` were taken from the NASA Image and Video Library and
Internet Archive metadata APIs before the live verification below. They record `public-domain`
on the basis of the NASA media guidelines. That is a judgement about NASA material in general,
not a license field in the record (see the next section). Whether `ia-goddard-micro-biography`
has an audio track was not checked. `manifest.json` is replaced from a real curation run, not
edited by hand.

## Live API verification (task 16.13)

Verified on 2026-11-20 with real requests. The raw responses are kept outside git. Trimmed
copies are in `tests/fixtures/curation/` and drive the offline tests.

NASA Image and Video Library (`https://images-api.nasa.gov`):

- `/search?q=apollo&media_type=video&year_end=1975` and `/search?nasa_id=ID`:
  `collection.items[].data[]` with `nasa_id`, `title`, `center`, `date_created`, `media_type`.
- `/asset/ID`: `collection.items[].href` lists `~orig`, `~large`, `~medium`, `~mobile`,
  `~preview`, `~small` mp4 files, a `.vtt`, `metadata.json` and jpgs. Sizes are not listed.
  Clips prefer `~small.mp4`, then `~mobile.mp4`.
- `/metadata/ID`: returns `{"location": URL}`. The URL holds an exiftool-style flat JSON. Fields
  read: `AVAIL:Title`, `AVAIL:Center`, `AVAIL:DateCreated` (or `XMP:DateCreated`, format
  `1970:04:17 00:00Z`), `XMP:Credit`, and `QuickTime:MediaDuration` (or `TrackDuration`,
  `Duration`, format `1:01:44`).
- No NASA record states a license. The fixtures of both clips carry `QuickTime:Copyright` and
  `XMP:Rights` with text of the form "For copyright and restrictions refer to
  http://www.nasa.gov/multimedia/guidelines/index.html". That text points at the guidelines.
  The script never turns it into a license. The Attribution_Record schema has no notes field, so
  the text is not stored per sample. `rvr_eval.curate.nasa_copyright_note` returns it.

Internet Archive (`https://archive.org/metadata/ID`). This corrects the earlier statement that
items carry no license field:

- `metadata.licenseurl` exists on some items, for example
  `http://creativecommons.org/publicdomain/zero/1.0/` (HTTP, not HTTPS). The script matches
  http or https and an optional trailing slash, and maps the CC0 and public-domain-mark URLs.
- Other items have no `licenseurl` and use `metadata.rights` instead, for example "Public
  Domain". Only the exact text "Public Domain" (trimmed, case-insensitive) maps to
  `public-domain`. Any other `rights` text leaves the item unlicensed and it is rejected.
- `files[]` entries have `name`, `format`, `source`, `size` (string of bytes) and `length`
  (string of seconds, for example `4228.37`). `mm:ss` and `hh:mm:ss` are also parsed. Some items
  have no `date` or `year` (the HTV item has none), so `capture_year` must be given in the spec.
- The smallest mp4 or m4v file by `size` is used, before any `.ogv`. For the two spec items that
  is `oco20090209-1280-i_512kb.mp4` (19.9 MB, 207 s) and the `.ia.mp4` file (398 MB, 70 min).

## Curation spec and the live run

`curation-spec.json` lists four clips. Two Internet Archive clips take their license from the
live record (CC0 for the HTV item, public domain for the OCO item). Two NASA clips have **no
license on purpose**, so they are rejected with `LICENSE` until a human attests one.

Each clip cuts 20 s with `clip_start_sec` and `clip_duration_sec` (at most 120 s). ffmpeg reads
the remote HTTPS file directly and fetches only the byte ranges it needs. Redirects are resolved
first, and the final URL must be HTTPS on `*.nasa.gov` or `*.archive.org`. The `duration_sec` of
a clipped sample is the 20 s clip. The OCO source is 207 s long, so its clip starts at 60 s. The
others start at 600 s. The HTV `capture_year` 2019 is given in the spec, taken from the
identifier (`2019_1101`).

Run from the repository root:

```
cd apps/server && uv run python -m rvr_eval.curate eval/curation-spec.json --out-dir build/curated --allow-network
```

Output: `build/curated/manifest.json`, extracted PNG frames in `build/curated/frames/`, and the cut
segments under `build/curated/downloads/`. Rejected clips are listed on stderr and the exit code
is 1. The two NASA clips are expected to be listed until attested.

### Attesting a NASA license (your decision)

NASA does not publish a license in the record. Whether a clip may be recorded as `public-domain`
is your call, not the script's. If you decide it is, read the NASA media usage guidance
(<https://www.nasa.gov/nasa-brand-center/images-and-media/>), then add to that clip in the spec:

```json
"metadata": {
  "license": "public-domain",
  "attribution_text": "... keep the existing text and cite the guidance page you relied on"
}
```

Nothing in the script or this repository sets a NASA license.

### Media files stay out of git

Do not commit anything from `build/` or any video. To re-fetch, rerun the command above. After
reviewing a run, copy the resulting manifest into `eval/manifest.json`, and optionally a few
small PNG frames.

## Regenerating the manifest

`rvr_eval.curate` builds a manifest from a curation spec, extracts frames with the system
`ffmpeg`, and rejects clips with a missing or disallowed license. It is offline by default and
only downloads with `--allow-network`. See `src/rvr_eval/README.md`.
