# OpenSub Overlay 1.0.28

- Autorun must verify website-owned cached subtitles against a current playback capture. Manual file imports, provided pairs, explicit current-session choices and dynamic/live sources are protected.
- Select exact episode resources on KiKA and YouTube where the URL exposes the episode ID; prefer normal rendition, WebVTT over TTML for equally current complete files. Fallback to usable current candidates, never the previous page's cached track.
- Use document/request/media identity, request-time network capture epochs, full-payload signatures including language pair, and reject superseded translations. Guard suppression until the selected saved track is verified.
- Align by cue-local translation hints and word segmentation, preserve each cue timestamp, isolate music/short lists, fall back to cue-local text when context cannot be confidently partitioned. Applies to automatic and popup complete-file translation.
- Do not change Cloudflare, spreadsheet, word games, dictionary assets, Chrome accessibility settings or live-first Prime/Hulu automatic cache policy.

Validation: 20 mocked regression cases and syntax checks passed for this edition. Actual browser playback, Chrome Translator outputs, and generic sites without episode IDs require testing.

---

# Source candidate changelog

## 1.0.27 — 2026-12-08 candidate

- Set `manifest.json` `version` from `1.0.25` to `1.0.27`.
- Incorporate R11 replacement `popup.js` and `offscreen.js` for cue-aware subtitle alignment.
- Incorporate R11 replacement `vocab.js` for multilingual Wordle validation.
- Preserve remaining application scripts, packaged language dictionaries and resources as supplied.
- Add repository documentation and Git hygiene files.
