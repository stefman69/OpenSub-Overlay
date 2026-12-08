# Independent offline bilingual dictionaries in OpenSub

This release includes **multiple** independent open lexicons: FreeDict,
WikDict/DBnary, Apertium, Kaikki/English Wiktionary, and CC-CEDICT.
FreeDict's TEI dictionaries remain the longstanding German↔English and other
baseline entries. See **`V16_SOURCES_AND_LICENSING.md`** alongside this file
for the additional sources, exact scope, quality limits and licenses.

- Project: https://freedict.org/
- Releases and complete sources: https://freedict.org/downloads/
- TEI sources and license notes: https://freedict.org/documentation/
- Per-pair source archive: `dictionary-packs/index.json` → `pairs[PAIR].sourceArchive`

**Licensing:** Different FreeDict dictionaries have **different open-source
licenses**; consult each source archive's TEI header, accompanying COPYING
files, and any `letters/*.xml` file headers. In particular, the German–English
and English–German Ding/FreeDict releases identify GPLv3 and AGPLv3 provisions
for different portions of their combined work. The English–Polish dictionary
also identifies GFDL 1.2+ terms for textual content. Copyright, attribution,
source availability and share-alike obligations continue to apply to the
dictionary data even when converted to JSON. Do not remove those notices.

This data is supplied **without any warranty of correctness**. Multiple
dictionary senses exist for each word; context selection can still be wrong,
and a dictionary alone cannot establish a 95% accuracy rate. No dictionary
word-lookup query is sent to FreeDict or to another server: these packs are
stored within the extension and accessed through local extension URLs.

The original source archives are available at the per-pair download URLs in
the index; Apertium's GPL `.dix` files are also bundled under `sources/`.
The compact JSON format and conversion scripts are included to make the
transformations reproducible. Before republishing or distributing derived
dictionary data, comply with every original source/license obligation.

For custom dictionaries, the Language Practice page supports UTF-8 tab-separated
files. Each line should contain a source-language word, a tab, and one or more
target-language translations separated by semicolons. They are imported to
the browser's private IndexedDB storage; OpenSub does not upload them.
