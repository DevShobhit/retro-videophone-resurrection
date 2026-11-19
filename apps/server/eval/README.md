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

Source URLs, years, and durations were taken from the NASA Image and Video Library and Internet
Archive metadata APIs. Licenses are recorded as `public-domain` on the basis of the NASA media
guidelines. The Internet Archive items carry no license field, so confirm before redistributing
the media. Whether `ia-goddard-micro-biography` has an audio track was not checked.

## Regenerating the manifest

`rvr_eval.curate` builds a manifest from a curation spec, extracts frames with the system
`ffmpeg`, and rejects clips with a missing or disallowed license. It is offline by default and
only downloads with `--allow-network`. See `src/rvr_eval/README.md`.
