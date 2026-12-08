# V19: supported-language dictionaries and size policy

## Scope

- **39/39 Chrome Translator subtitle languages** have offline word dictionaries.
- **437 directed packs**, up from 435. The new directions are English→Slovak
  and English→Slovenian, based on explicitly labeled provisional reverse glosses.
- **6,760,643 directed headword records**, up from 6,302,591 in V18:
  **458,052 additional usable records**. A word appearing in multiple language
  directions counts separately; these are not globally unique words.
- **39 WikDict supplements** were merged into existing real Chrome-language
  dictionary pairs. **9 Kaikki languages** were newly supplemented:
  Bulgarian, Danish, Hindi, Indonesian, Lithuanian, Norwegian Bokmål, Slovak,
  Slovene, and Tamil. No new internal-only bridge languages were added.

Original `lower`/`upper` FreeDict, WikDict, Apertium and Kaikki entries were
preserved as-is. New senses live in `wikdictLower`/`wikdictUpper` and
`kaikkiLower`/`kaikkiUpper`, with direct original meanings looked up first.
Rows without usable lexical senses and non-English-script headwords in newly
reverse-derived English dictionaries were removed after conversion.

## Representative coverage (source→English)

| Source language | V18 headwords | V19 headwords |
| --- | ---: | ---: |
| German | 269,788 | 291,603 |
| French | 7,182 | 61,644 |
| Spanish | 3,955 | 19,910 |
| Dutch | 20,028 | 43,215 |
| Swedish | 5,097 | 29,949 |
| Bulgarian | 5,472 | 16,580 |
| Danish | 5,789 | 20,577 |
| Hindi | 10,402 | 21,355 |
| Indonesian | 11,198 | 21,006 |
| Norwegian | 7,638 | 20,264 |
| Portuguese | 9,015 | 16,594 |
| Slovak | 760 | 7,269 |
| Slovenian | 4,820 | 6,977 |
| Tamil | 409 | 8,120 |

## Licensing and source integrity

- **WikDict / DBnary**, Wiktionary contributors, CC BY-SA 4.0:
  https://download.wikdict.com/dictionaries/stardict/
- **Kaikki / Wiktextract**, English Wiktionary contributors, CC BY-SA 4.0:
  https://kaikki.org/dictionary/
- Original FreeDict/Apertium/CC-CEDICT notices stay intact. Per-pair
  `sourceArchive`, SHA-256, license link, added headword count and added sense
  count are recorded inside `index.json` under `supplements`.
- WikDict and Kaikki inherit Wiktionary data and must not be treated as
  independent corroboration simply because their conversion methods differ.
- Reverse-derived English headwords and meanings remain **provisional**.

## Package and runtime behavior

The downloadable **ZIP aims to stay below 125,000,000 bytes**, with an
enforced **150,000,000-byte maximum**. Chrome's expanded on-disk installation
is allowed to be larger. The dictionaries are fetched *locally on demand* via
`chrome.runtime.getURL()`, one indexed shard at a time, with a bounded
40-shard parsed cache. The extension never downloads dictionary archives or
sends user vocabulary to dictionary providers at playback time.

Build-time converter: `dictionary-packs/build-source/` and
`V19_DICTIONARY_AUGMENT.py` in the release workspace. New source archives
are not bundled with the installable extension.
