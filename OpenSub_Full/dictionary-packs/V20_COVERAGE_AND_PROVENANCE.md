# V20 — Direct dictionary gap-fill and provenance

V20 is a non-destructive successor to V19. It adds **583,672 directional
headword records** to the original **6,760,643**, for **7,344,315** across
**437 directed dictionary packs**. All **39/39 Chrome Translator subtitle
languages** remain covered. No additional bridge language was installed.

## Source→English coverage

| Language | V19 | V20 |
| --- | ---: | ---: |
| Arabic | 24,057 | 36,683 |
| Chinese | 9,574 | 109,557 |
| Czech | 19,560 | 37,700 |
| Dutch | 43,215 | 61,442 |
| French | 61,644 | 81,663 |
| Greek | 39,613 | 47,341 |
| Hungarian | 59,696 | 67,359 |
| Italian | 26,907 | 96,496 |
| Japanese | 161,035 | 174,511 |
| Polish | 36,653 | 64,588 |
| Portuguese | 16,594 | 44,078 |
| Russian | 43,133 | 66,113 |
| Spanish | 19,910 | 73,976 |
| Swedish | 29,949 | 54,349 |
| Turkish | 9,528 | 18,286 |

These are directional headword totals, not unique word types across languages.
Both `X-en` and `en-X` directions received additional source-backed entries
for each of these 15 languages.

## Origin and licensing

Source: Kaikki / Wiktextract extraction of English Wiktionary,
`https://kaikki.org/dictionary/`. Upstream Wiktionary contributors' text is
licensed CC BY-SA 4.0; see
`dictionary-packs/licenses/Kaikki_Wiktionary_CC_BY_SA_4.0.txt`.

Every one of the 30 modified pair records in `dictionary-packs/index.json`
contains the source URL, SHA-256 digest, source family, license, and measured
headword/sense additions in its `supplements` array. Previous V19 sources,
licenses, senses and ordering were not changed. WikDict and Kaikki both
derive from Wiktionary and must not be presented as independent evidence.
`en-X` reverse lexical glosses are provisional; they are not machine-verified
translations or context-aware equivalents.

## Conversion policy

- Extract only short lexical senses, filtering grammatical-only entries,
  inflections, examples and longer definitions.
- Preserve original `lower`, `upper`, `wikdictLower`, `wikdictUpper`, and
  earlier `kaikkiLower` and `kaikkiUpper` arrays exactly.
- Store supplemental meanings separately in `kaikkiLower`/`kaikkiUpper`.
- Require only Chrome-supported direct-language additions; no new bridges.
- Keep the existing 40-parsed-shard lazy cache and fully offline lookups.
- Enforce compressed ZIP goal **125,000,000 bytes**, maximum **150,000,000
  bytes**. Expanded installation disk size may be larger.

Reproducibility: `dictionary-packs/build-source/V20_EXPANDED_KAIKKI.py`.
Regression checks: `V20_COVERAGE_REGRESSION.py` and
`V20_RUNTIME_REGRESSION.js`. Those tests verified all shard counts and hash
placements, preservation of every V19 word/field in modified packs, runtime
lookups for new directions, and all 39 Chrome study-language nodes.
