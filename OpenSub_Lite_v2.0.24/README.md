# OpenSub Lite — source candidate

**Chrome manifest version:** `2.0.24`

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

Base: OpenSub_Lite_V2.0.zip (manifest 2.0.24). No application code altered. Manifest retained at 2.0.24 because Lite has an independent 2.x release line.

See `SOURCE_CHANGELOG.md` for exact changes.
