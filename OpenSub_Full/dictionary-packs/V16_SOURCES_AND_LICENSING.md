# OpenSub V16: offline dictionary sources, licensing, and accuracy limits

This release's 435 directed, sharded word dictionaries are *word lookups* for
language learning, not Chrome's subtitle sentence-translation models. Each
pair has a source URL, a license and an attribution record in `index.json`.

## FreeDict

- https://freedict.org/ ; https://freedict.org/downloads/
- License **varies by individual TEI pair**. See the `licenseFile` recorded in
  the index and original TEI headers; some contain GPL/AGPL/GFDL provisions.
- Existing German–English and other pairs are unchanged. V16 additionally
  includes Slovak→English and Slovenian→English.

## WikDict / DBnary / Wiktionary

- https://www.wikdict.com/page/download ; https://www.wiktionary.org/
- Derived from Wiktionary using DBnary, under CC BY-SA 4.0:
  https://creativecommons.org/licenses/by-sa/4.0/
- Catalan and Kurdish are internal bridge languages only, and not offered
  in the subtitle language selector; Irish, Latin and Malagasy were excluded.

## Apertium bilingual lexical dictionaries

- https://github.com/apertium/
- The bundled project's per-source `COPYING` and corresponding original
  `.dix` files are under `licenses/` and `sources/` respectively.
- Licensed under the original GPL terms. Included pairs: French↔Romanian,
  Romanian↔Catalan, Russian↔Ukrainian, Bengali↔Hindi, Tamil↔English.
- A Marathi↔Hindi candidate repository lacked a verifiable license notice;
  it **was not included**.

## Kaikki / Wiktextract, derived from English Wiktionary

- https://kaikki.org/ ; https://en.wiktionary.org/wiki/Wiktionary:Copyrights
- Underlying Wiktionary data is CC BY-SA 4.0.
- Languages: Bengali, Hebrew, Kannada, Korean, Marathi, Romanian, Telugu,
  Thai, Ukrainian and Vietnamese.
- Only lexical headwords and short, English-language glosses are bundled.
  The full raw extraction files can be hundreds of MB each; their original
  download URLs and SHA256 hashes are recorded per pair in the index.
- English→other-language gloss lookups are **reverse-derived and provisional**.
  A short gloss may omit sense distinctions or conversational usage.
- Kaikki and WikDict share Wiktionary as an upstream data source, and must
  **not** count as independent corroborating publishers.

## CC-CEDICT Traditional Chinese→English

- Official page: https://www.mdbg.net/chinese/dictionary?lang=en&page=cc-cedict
- Official source: https://www.mdbg.net/chinese/export/cedict/cedict_1_0_ts_utf-8_mdbg.txt.gz
- CC-CEDICT contributors, CC BY-SA 4.0. The included `zh-Hant-en` pack
  uses **authentic Traditional Chinese headwords**, not character aliases.
  English→Traditional entries come from one-word glosses and are provisional.
  Existing Simplified Chinese dictionaries remain unchanged.

## Privacy, redistribution and limits

All dictionary lookups are local `chrome.runtime.getURL()` reads. No subtitle
text, clicked words, video URLs or vocabulary history are sent to any of
the dictionary providers during playback. Data downloads occur only when
building the extension.

Original source notices, license terms, provenance and share-alike obligations
must be preserved in downstream distributions. Multiple dictionary senses
exist for most words: even direct entries need contextual disambiguation.
Multi-hop routes are provisional and agreement across correlated routes is
not independent proof of accuracy. The dictionaries are provided **without
any warranty** of accuracy.
