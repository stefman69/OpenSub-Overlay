# OpenSub Lite — subtitle-first edition

OpenSub Lite is the compact, subtitle-only branch of OpenSub Overlay V20.
It retains Find on page, Live captions, Upload Subs, OpenSubtitles search,
Chrome on-device translation, original/dual overlay, batch translation,
timing controls, subtitle library/export, automatic translation, backups,
and read-only diagnostic reports.

Unlike **OpenSub Overlay — Full**, Lite does **not** install offline word
dictionaries, language practice, saved vocabulary, word-click translation,
flashcards, quizzes, word games, reading exercises, or speech exercises.
The Full edition is a *separate future Chrome Web Store listing*; see the
bold notice on the update page. No unpublished link is included.

Both editions use Chrome's built-in Translator API (desktop Chrome 138+
where a model for the selected pair is available). The 39 languages are
Chrome's published availability list, not a guarantee that every pair or
site works on every machine. The Lite ZIP contains no bundled lexicons.

An update of the same Chrome Web Store extension ID preserves
`chrome.storage.local` data. A separate Full extension has its own storage;
the two editions do not automatically share saved subtitles. Lite backups
store subtitles, bindings, timing and global settings only, under
`Documents/OpenSub Overlay` for continuity with current subscribers; it does
not delete any older learning data. Publish Full with a *different* backup
directory/filename so two installed editions cannot overwrite each other.

## Important distribution note

To update the existing Lite users, upload this release to the *existing*
Chrome Web Store listing (keeping the listing's extension ID). The separate
Full release should be published as a *new* listing with its own ID.
Never assume a local unpacked install has the same storage identity as the
Web Store installation. Test the update screen, caption modes and backups
in desktop Chrome before distributing.
