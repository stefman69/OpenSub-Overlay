# OpenSub Lite 2.0.25

- Autorun must verify website-owned cached subtitles against a current playback capture. Manual file imports, provided pairs, explicit current-session choices and dynamic/live sources are protected.
- Select exact episode resources on KiKA and YouTube where the URL exposes the episode ID; prefer normal rendition, WebVTT over TTML for equally current complete files. Fallback to usable current candidates, never the previous page's cached track.
- Use document/request/media identity, request-time network capture epochs, full-payload signatures including language pair, and reject superseded translations. Guard suppression until the selected saved track is verified.
- Align by cue-local translation hints and word segmentation, preserve each cue timestamp, isolate music/short lists, fall back to cue-local text when context cannot be confidently partitioned. Applies to automatic and popup complete-file translation.
- Do not change Cloudflare, spreadsheet, word games, dictionary assets, Chrome accessibility settings or live-first Prime/Hulu automatic cache policy.

Validation: 20 mocked regression cases and syntax checks passed for this edition. Actual browser playback, Chrome Translator outputs, and generic sites without episode IDs require testing.

---

# Source candidate changelog

## 2.0.24 — 2026-12-08 candidate

- Preserve Lite manifest at `2.0.24` (separate Lite version stream).
- Preserve all Lite application code and assets as supplied.
- Add repository documentation and Git hygiene files.
