# OpenSub Overlay — source candidate

**Chrome manifest version:** `1.0.27`

This branch is a complete, unpacked Chrome Manifest V3 extension source tree.
The `manifest.json` file is at the repository root: do not upload this archive as if it were
a Chrome extension updater or assume a GitHub branch is created by extracting a ZIP.

## Scope

- Browser extension source, scripts, interface and required packaged assets are included.
- No Cloudflare Worker deployment or Google Sheets Apps Script is performed by this candidate.
- This is a source candidate, not a verified Chrome Web Store release. Verify in Chrome first.

## Test locally

1. Extract to a dedicated folder.
2. Chrome: `chrome://extensions` → Developer mode → Load unpacked → choose the folder with `manifest.json`.
3. Test subtitle detection, dual-language playback, popup and saved settings.
4. For updates to an existing installation, use Chrome's extension update flow as appropriate;
   loading as a *new* unpacked extension may use a different extension ID and storage.

## GitHub branch layout

Place the contents of this folder at the *root* of a dedicated Git branch.
Use `overlay-v1.0.27` and `lite-v2.0.24` as distinct branch names in the same repository,
or put these candidates into separate repositories. Do not combine the files into one branch.

## Provenance

Base: OpenSub_Overlay.V1.zip (manifest 1.0.25). Merged: R11 popup.js, offscreen.js, and vocab.js (alignment + Wordle). Manifest advanced to 1.0.27. Other source and bundled assets retained.

See `SOURCE_CHANGELOG.md` for exact changes.
