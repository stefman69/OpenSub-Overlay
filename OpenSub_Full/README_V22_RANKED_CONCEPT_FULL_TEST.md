# OpenSub Full 1.0.25 — V22 offline ranked-concept test build

## What is included

This is a complete unpacked Chrome Full extension: original 437 directed
bilingual dictionary packs, V20 certified reciprocal/inferred standalone
super-dictionary, V21 multilingual construction catalog, V22 ranked English
concept index, and updated extension code. All large dictionaries remain
offline. Source code, tests, and the upgrade installer are in `setup/`.

**There is no Cloudflare or community-correction change in this revision.**
Existing opt-in, explicit submission, correction precedence, native subtitles,
settings, saved vocabulary, and user preferences remain controlled by the
installed extension and Chrome local storage. This is a *test build*, not a
claim of production-site validation.

## Installation

To test as a **new separate Chrome extension**, unzip this package, open
`chrome://extensions`, enable Developer mode, choose **Load unpacked**, and
select the unpacked folder containing `manifest.json`. A separate extension
identity will not automatically share the prior extension's `chrome.storage.local`.

To **update your existing unpacked Full extension** while preserving its
extension identity and local storage, unzip the package and, in Ubuntu, run:

```bash
python3 -u setup/install_v22.py --extension-dir /path/to/YOUR_EXISTING_OpenSub --preflight
python3 -u setup/install_v22.py --extension-dir /path/to/YOUR_EXISTING_OpenSub
```

The installer is offline, refuses a mismatched original dictionary index,
stages files before replacement, and keeps code and old super-dictionary
backups next to the installed directory. It never deletes your original
language packs or Chrome profile storage. Reload the extension on
`chrome://extensions` after updating.

## V22 changes

- 40 source-language gloss indexes built from actual language→English entries,
  1,723,808 indexed normalized headwords total.
- Source terms store up to six early attested English glosses; every target
  language has its own ranked inverse lookup. No separate 40×40 pair files.
- Reverse English→language dictionaries contribute corroborating ranks only.
  English-pivot links remain *derived*, never another independent publisher.
- `su` (Turkish) → `물` (Korean) and `물` → `su` prefer the actual water sense;
  the polysemous `수` is not promoted for water merely because English→Korean
  lists it first.
- Direct dictionaries, reviewed grammar, certified reciprocal links,
  human corrections, and context checks retain their preceding priorities.
- Each concept index shard is plain JSON in the extension; no network access
  or runtime unpacking of unrelated intermediary language dictionaries.

## Honest readiness tiers

These tiers reflect *offline lexical headword availability and provenance*,
not measured translation accuracy. Common short words and morphology may
work better than idioms, slang, or compound forms.

1. **Best starting point** — language pairs with substantial *direct* bilingual
   dictionaries (especially many common English↔German/Spanish/French pairs).
   Original direct senses are preferred; these are still not guaranteed accurate.
2. **Useful but provisional** — strong gloss coverage on *both* sides without
   a direct pair, for example some Western European pairs. The ranked concept
   bridge can help, but a shared English polysemy may still be ambiguous.
3. **Experimental sparse pairs** — Turkish↔Korean is here: Turkish has 17,956
   indexed source headwords, Korean 25,216. The water example is verified in
   both directions; this does **not** establish general conversational accuracy.
4. **Limited** — a pair involving languages with sparse source dictionaries,
   particularly Kannada (2,020 heads), Marathi (4,159), Vietnamese (4,501),
   Slovenian (5,252), Bengali (6,664), or Tamil (7,919). Expect missing senses
   and fallback translation; do not infer quality from a nonempty path alone.

The 40 V22 concept languages and counts are in
`dictionary-packs/superdictionary/concept/index.json`. The 437 original
directed packs are still described by `dictionary-packs/index.json`.

## Offline checks

```bash
node --check dictionary_packs.js
node --check offscreen.js
node --test test_*.mjs
python3 -m py_compile setup/install_v22.py setup/build_concept_index_v22.py
```

The last command may create Python bytecode in the unpacked directory;
it does not affect the installed extension. Browser tests on KiKA, Prime,
Hulu, source-cue lifecycle, and local-storage upgrade still require Chrome.
