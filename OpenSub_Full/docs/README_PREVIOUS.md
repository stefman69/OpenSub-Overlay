# OpenSub-Overlay

For translating video subtitles to multiple languages across most video and streaming services, with the intention of being used for language learning. This is my first Google Chrome extension so any feedback on websites that did not work for you or any other issues encountered while using it would be greatly appreciated. 

If you use and like the extension, consider buying me a coffee!

https://buymeacoffee.com/stefman69

# Installation Instructions

The extension detects Chrome's UI language and localizes the popup, subtitle library, backup
manager, practice interface, and What's New page. Primary controls have offline translations
for several languages; Chrome's private on-device Translator API translates additional interface
text when its language model is ready. If Chrome needs to download the model, use the one-time
"Translate OpenSub UI" control shown on extension pages. Unsupported models fall back to English;
subtitle tracks, study words, original reading material, and filenames are never translated
by the interface localizer. The subtitle source/target language dropdowns use localized language
names without changing their saved language codes.

Browser-console preload warnings on third-party sites can mention OpenSub's network observer
in their stack trace. A warning that a site's preload request has a different credentials mode
from its later fetch is emitted by Chrome/the site, not by OpenSub's subtitle capture. OpenSub
returns the site's original fetch Promise and does not change its credentials or request options.

## Shared bidirectional vocabulary

### More directly sourced language entries (V20)

V20 fills remaining offline dictionary gaps in **15 Chrome-supported languages**:
Arabic, Czech, Dutch, French, Greek, Hungarian, Italian, Japanese, Polish,
Portuguese, Russian, Spanish, Swedish, Turkish, and Chinese. Each gets
additional lexical entries in both English directions from the openly
licensed English Wiktionary extraction. The original FreeDict and WikDict
entries and their ordering are unchanged; reverse-derived English glosses
remain explicitly provisional. No new bridge languages or runtime network
requests are introduced.

The 437 installed directed packs now contain **7,344,315 directional headword
entries**, a net gain of **583,672** over V19; all 39 Chrome subtitle
languages remain covered. The **ZIP targets under 125 MB** and has a strict
**150 MB maximum**; decompressed disk size is not capped. Dictionary shards
are still loaded on demand with a bounded cache. See
`dictionary-packs/V20_COVERAGE_AND_PROVENANCE.md` for per-language counts,
licenses, and validation.

### More offline direct-language dictionary coverage (V19)

V19 uses a **125 MB compressed ZIP target and a 150 MB hard maximum**. The
installed extension may occupy more disk space; this is not a Chrome RAM limit.
Dictionary files are fetched one shard at a time during lookup, not loaded in
bulk at extension startup. Parsed shards are kept in a bounded 40-entry cache.

New Kaikki / English Wiktionary lexical data expands Slovak, Slovenian and
Tamil coverage, and adds previously missing English→Slovak and
English→Slovenian packs. For widely used existing language pairs, licensed
WikDict lexical senses supplement rather than overwrite FreeDict headwords;
the original provider is always tried first. All additions have per-source
license and checksum provenance in `dictionary-packs/index.json`.
V19 contains 437 directed packs and approximately 6.76 million directional
headwords across 39 supported languages; source details and before/after
counts are in `dictionary-packs/V19_COVERAGE_AND_PROVENANCE.md`.

### Streamlined popup and alphabet-aware word games (V18)

The three subtitle modes no longer show repeated detection/status prose or basic
instruction paragraphs. Their source badges, selectors, actual controls and error
reporting remain intact. Wordle, Crossword and Scrabble support Latin, Cyrillic and
Greek alphabets, with accent-sensitive letter tiles. Mixed language pairs use only
their compatible alphabet for answers and tiles, with the other language kept for
clues/translations. Unsupported script pairs disable the word-board games while
other vocabulary exercises remain available. Crossword can now run in either
language; an empty Scrabble corpus never produces an English fallback rack.

### Adaptive learning and local subtitle sentence mining (V17)

Context Practice keeps Real Subtitle Examples and public-domain Reading accessible for
every supported study language. Chrome on-device AI Story/Conversation options are
disabled when language/model availability fails. In Exercises, the generated-sentence
option is disabled when the current pair cannot run it; Fill in the Blank and Build the
Sentence then use matching captured examples, and disable themselves until suitable
examples exist. Match/Listen and the standalone word games do not require language-model
generation.

When a translated subtitle track is saved, or a Live subtitle translation succeeds,
the extension can collect more sentence contexts containing previously saved words.
These are stored locally, deduplicated per word, and capped at five examples per word
and 3,200 indexed examples overall. A saved study word can accumulate examples from
later episodes without being clicked again. Sentences that do not have a trustworthy
translation in the selected native language are saved as original-only, never relabeled
as a translation for the wrong language. The full dictionary collection is unchanged.


### Expanded offline dictionaries for Chrome subtitle languages (V16)

This release uses Chrome Translator’s **39 subtitle-language codes** as its authoritative
capability list and bundles lexicons for **all 39** of those codes. It includes
**435 directed dictionary packs**. Catalan and Kurdish remain as *internal
bridges only*: neither appears as a subtitle language choice. Irish, Latin and Malagasy
were omitted because their mostly one-way or sparse paths contributed little to the
supported-language graph. FreeDict, WikDict, Apertium, Kaikki/Wiktionary and
CC-CEDICT sources are all available offline during playback. Kaikki short-gloss
dictionaries add Hebrew, Kannada, Korean, Marathi, Telugu, Thai, Vietnamese,
and stronger links for Bengali, Romanian and Ukrainian. CC-CEDICT adds authentic
**Traditional Chinese→English**, with English→Traditional reverse entries explicitly
provisional. Apertium adds direct Bengali–Hindi, French–Romanian, Romanian–Catalan,
Russian–Ukrainian and Tamil–English links; FreeDict adds Slovak and Slovenian.
The new languages vary greatly
in word coverage, and a graph route is not a guarantee of word-level correctness.
Chrome still handles sentence-level subtitle translation, including languages without
offline dictionary packs. All sources and license notes are recorded in the index.

The system prefers a real source→target dictionary. When that dictionary has no
entry, the offline graph considers intermediate languages other than English
(such as French→Italian→Russian). It compares independent *routes* but does not
misrepresent multiple Wiktionary-derived paths as independent publishers.
English-only routes keep their existing label; other paths display the languages
used and are marked provisional. Reverse-derived definitions also display
their source direction and provisional status. Only single-word, bounded senses
may become intermediate links, and no multi-hop guess replaces a direct
dictionary sense. An available literal subtitle match helps choose among
WikDict's often unranked senses while leaving FreeDict's German/English core
ranking intact. Every pair still supports personal TSV dictionary import.

These are **offline word dictionaries for language learning**, not a replacement
for Chrome's sentence-level Translator. Translated *whole subtitle sentences*
still depend on the browser's supported languages and installed model. The
two extra languages, Catalan and Kurdish, are hidden internal graph nodes only.

Language Learning → Context Practice uses captured subtitle examples when
story/conversation generation is unsupported for the learning language or
Chrome's local model cannot be created. It uses real full subtitle tracks,
saved clicked-word contexts, and source-language captions even if their saved
translation is in a different language; it never labels that third-language
translation as the selected native language. Matching/listening games and
Wordle-style vocabulary games still use saved words without AI. Sentence
building/fill-in-the-blank use saved caption sentences without AI where
available. If neither a model nor saved sentence exists, those sentence-based
games explain that more caption contexts need to be collected.

FreeDict data is redistributed under its original dictionary licenses. WikDict
StarDict data and Kaikki/Wiktionary extracts are from Wiktionary under **CC BY-SA 4.0**;
CC-CEDICT is also **CC BY-SA 4.0**. Included Apertium bilingual pairs are **GPL**.
Attribution, license, source URLs and the original FreeDict notices are in
`dictionary-packs/licenses/` and `dictionary-packs/index.json`.
No subtitle, selected word or playback URL is sent to any dictionary provider when
a bundled dictionary or language bridge is used. Pack downloads happen only
once during the separate build process, not while someone watches a video.

Other audited open offline sources for a future *separately sized* optional
pack include PanLex (CC0; broad language coverage but sparse or polysemous
word senses) and JMdict's Japanese-centered sense-aligned translations.
Kaikki is the same underlying Wiktionary source family as WikDict: overlapping
senses are never counted as independent confirming publishers. Raw Kaikki
extracts can exceed hundreds of MB each, so only compact, filtered word entries
are shipped; the raw data remain available at the recorded source URLs.

### Fast vocabulary lookup and custom meanings

On a paused subtitle, click a word to see its core offline dictionary meaning first.
When a subtitle uses a different sense (e.g. German `von` = `from` in the dictionary,
but `by` in a passive sentence), the popup shows **In this subtitle: by** separately
and retains both meanings in the alternatives dropdown. The chosen dictionary sense
can be saved without waiting for the longer contextual analysis. More carefully
verified meanings are added when the contextual check completes, without replacing
a translation you selected or typed. The dropdown always ends with **Enter your own
translation…**. If no automatic meaning is available, the popup shows that input
directly, so a manually supplied translation can still be saved to the shared bank.

The quick response also loads dictionary alternatives alongside the cached cue answer,
so most available senses can populate at once rather than waiting for a separate
language-model verification request. Their presence does not imply context validation.

Vocabulary pretranslation now starts when a video is paused on a translated subtitle.
Only that single visible source/translated cue (up to 32 segmented words) is analyzed,
and a repeated animation frame cannot resend the same paused cue. Saving or loading
an entire subtitle track no longer starts a broad vocabulary pretranslation job.
The optional Chrome contextual model can populate word-specific cue suggestions in
the background; offline dictionaries remain the fast alternative for other languages.
When additional verified meanings arrive, an already-open choices menu stays open,
and the learner's selected or manually typed meaning remains unchanged.

Contextual options from a completed lookup are now reused for the same word and
subtitle pair, including after reopening the popup, rather than repeating the
expensive verification. Concurrent requests for the same word/cue also share a
single job. A small German article grammar supplement fills incomplete FreeDict
inflections (e.g. `den` includes `the`, rather than only `who`/`whom`); subtitle
context is shown independently of the word's common dictionary meaning. The
offline dictionary supplies the core sense, with a small high-confidence ordering
supplement for ambiguous common German words.

Saved vocabulary now carries `standardMeaning`, `contextMeaning`, and up to eight
deduplicated bilingual subtitle examples, alongside the existing translations and
review history. In Language Practice, open a word's **View subtitle example** section
to see the exact original and translated captions and its meaning in that instance.
Previously saved words still display their single stored subtitle example.

The reviewed German-English core entries now prefer `Gabe` → `gift` (while
retaining the rarer medical `dose` alternative) and `wirklich` → `really`
(while retaining `very`). FreeDict omitted `really` entirely, so it is added
as a reviewed offline sense. Earlier cached deep results with outdated core
priorities are recalculated on demand; the saved word bank is not cleared.
If a subtitle paraphrases a valid dictionary word rather than literally
aligning it, the dictionary meaning remains saveable without a misleading
failure warning.

### Independent dictionary consensus (V8)

The immediate meaning remains local and does not wait for network requests.
For deeper results, OpenSub now compares the offline FreeDict entry **in its
original sense order**, a bounded English Wiktionary entry where supported,
and the already translated subtitle. The second offline sense is deliberately
close to the first in weight; an independent dictionary putting it first can
promote it, whereas a matching word somewhere in the subtitle alone cannot.
Lower-ranked senses need additional agreement. Wiktionary's own first sense
also receives more weight than its less common alternatives. The selected
dictionary meaning and **In this subtitle** meaning remain separately visible.
Only the clicked word is requested from Wiktionary, with a 1.8-second result
budget; no cue text or video URL is sent. There is no extra whole-track
prefetch, and non-English target pairs continue to use the offline dictionary
and existing local context checks without a Wiktionary cross-check. Earlier
cached deep results are rechecked on demand under the revised ranking.

### Local translator recovery (V9)

The first clicked-word lookup now runs directly in the extension background
worker using the same bundled dictionary shards. It does not need the offscreen
translation document to start or return a dictionary meaning. If offscreen
refinement fails, the alternatives dropdown receives the local dictionary
choices and marks context as unverified; learners can still save a standard or
custom meaning. Temporary errors loading a dictionary index or shard get one
immediate retry, and a failed read is no longer cached as an empty dictionary
for the remainder of the browser session. This prevents an intermittent
extension-reload failure from turning every clicked word into a manual-only
translation box. Independent-source consensus still runs when available.

An offline dictionary meaning that has not yet been validated against the subtitle
is explicitly provisional. The extra background check is optional for manual entries.

Language Practice treats opposite subtitle directions (for example German → English and
English → German) as **one vocabulary pair**. It projects saved words into your chosen
learning → native orientation without changing or migrating the stored records. Existing
review history and backups remain intact. New users are asked once to confirm their native
language, which can be changed in the learning center later.

Flashcards let you select learning → native, native → learning, or random questions.
Exercises can build and match words in either language independently. Wordle can accept
guesses in either language and offers translated guesses to save as vocabulary. Crossword
and Context Practice stay in the learning language. Scrabble starts in the learning language;
you can optionally play in your native language, see translations after valid moves, and
save those words to the same bank. Reverse-direction subtitle tracks with both saved timed
texts are also eligible for foreign-language Context Practice examples.

## Contextual vocabulary accuracy

After a translated subtitle track is saved, OpenSub prepares per-word meanings in the
background from **aligned original/translated subtitle cues**, when Chrome's local
language model is available. A word's meaning is cached against both sentences and
its word position, not treated as a universal translation of that spelling. The old
cache of decontextualized word translations is intentionally invalidated. This applies
across websites, rather than relying on individual video-player implementations.

When you click a word, the vocabulary panel checks the subtitle context, common English
inflections/contractions, the available local language model, reverse translation, and
Wiktionary senses where available. It prioritizes a supported **in-context** meaning,
retains alternate senses in the dropdown, and labels isolated suggestions. If no
contextual meaning is supported, you must deliberately choose or edit one before saving.

The background cue pass needs Chrome's on-device Prompt API and aligned timed subtitles.
With other languages, or unsaved live-only captions, dictionary/translator lookup still
works but the contextual model may be unavailable. A **95% accuracy rate has not been
measured or certified**; ambiguous vocabulary should still be reviewed.

I am hopeful Google Chrome will approve my extension on their store soon, but until then this extension will need to be manually installed. 

1. Download the latest release zip file. It can be found here: https://github.com/stefman69/OpenSub-Overlay/releases/tag/v1.0
2. Extract the folder from the zipped archive.
3. In the Google Chrome desktop application click on the puzzle piece icon at the top and select manage extensions at the bottom

   *if no puzzle piece icon is present you will need to click the three dots in the top right, select extensions then manage extensions

   *OpenSub may work on Android alternative Chromium-based browsers that allow extemsions like Kiwi Browser or Yandex Browser.
   
5. On the manage extensions page turn on the developer toggle in the top right corner.
6. At the top left under where it says extensions an option should appear that says "Load unpacked" select this option and then navigate to the extracted, most likely in your computer downloads. Click on thr OpenSub_Overlay folder and then click the select folder option.

# SRT FILE DOWNLOAD WORKFLOW

1. Open the video and turn the site's original captions on.
2. Play several seconds.
3. Open OpenSub Overlay and click Refresh detection if needed.
4. If a subtitle track is detected select it from the detected subtitle tracks dropdown. Alternatively, upload your own original subtitle file.  
5. Choose source/target languages.
6. Choose **Translate with Chrome** for local machine translation, or **Use translated subtitle file** to pair the website/uploaded original with your own translated SRT/VTT/TTML/JSON file. OpenSub checks the two timelines and can correct a consistent translated-file offset before saving.
7. Translate & overlay (or use the supplied translated file).
8. Once the OpenSub translation is displaying, **turn off the website/player's own captions if they are still visible.** OpenSub already redraws the original subtitle beneath the translation, so leaving the player's captions enabled can create a third duplicate subtitle on some sites. OpenSub suppresses identifiable caption renderers across sites. For saved overlays on players that appear to use a burned-in subtitle rendition, OpenSub may switch native subtitles off only when the nearby player control explicitly reports ON and no removable caption renderer exists. Live translation keeps the website's captions enabled so it can receive new text.
9. The completed translation is stored and auto-loads anytime the video is played.

# SUBTITLE DISPLAY

While OpenSub is active it manages subtitle placement itself for consistent positioning across players. By default it displays the translated subtitle above a locally redrawn copy of the original subtitle. Enable **Show translation only** to display only the translation.

# LIVE SUBTITLE WORKFLOW

Use this when the original captions are visibly playing but OpenSub cannot download a subtitle file.

1. Turn the site's captions on and let a caption appear.
2. Open OpenSub Overlay extension and click Refresh detection.
3. If “Custom/DOM caption text detected” appears, choose source/target languages.
4. Click Start live translation.
5. If you want only the translated subtitle check the box to disable original subtitles.

Live translation is a fallback. Because it translates captions as they appear, there can be a small delay compared with translating a complete subtitle file up front. On any website, if a visible cue matches a captured TTML, WebVTT, or SRT subtitle track at the current video time, OpenSub follows that cue's exact start/end boundaries; otherwise it follows the visible caption renderer with a short removal grace period. A known streaming-player caption renderer is suppressed from first paint on all sites using that renderer, and line breaks between rendered words are preserved for translation. For saved subtitle overlays on players offering a subtitle-burned video rendition, OpenSub can turn native subtitles off only if a nearby player control explicitly reports ON and no removable cue/DOM renderer is available. Live translation never toggles that control.

The Live source badge checks for real visible captions even before Live translation has started. On Amazon Prime Video, OpenSub now first tries a captured TTML/DFXP source and selects Find on page when that source passes the complete-timeline coverage check. Incomplete/unusable captures still fall back to Live. Hulu keeps its Live default; a running Live translation is never automatically switched to another source.

# SUPPORTED IMPORT / CAPTURE FORMATS

Best support:
- SRT
- WebVTT
- TTML / DFXP
- EBU-TT-D / EBU-TT-D-Basic-DE (namespaced TTML used by ARD/KiKA and other broadcasters)
- SAMI
- Common JSON timed-text structures (including tStartMs/dDurationMs style events)

OpenSub also performs local subtitle-resource discovery for players that hide their captions behind JSON/XML playback metadata or HLS/DASH manifests. When those resources expose a normal VTT/TTML/EBU-TT-D/SRT sidecar, OpenSub follows the player-provided URL and offers the resolved timed-text file in the same detected-subtitle dropdown. Fragmented binary subtitle tracks inside media containers are not decoded.

# OPENSUBTITLES.COM SEARCH

When a page has no usable subtitle track, **Upload Subs → Single** now includes an integrated **Search OpenSubtitles.com** panel. Search results can be downloaded directly into OpenSub Overlay and then use the same Translate & overlay, supplied-translation pairing, timing adjustment, saved playback, and dual-export pipeline as an uploaded subtitle file.

OpenSubtitles retired its legacy OpenSubtitles.org third-party API in 2026, so this integration uses the supported OpenSubtitles.com REST API. OpenSubtitles currently requires an installed application to carry its **own API consumer key**; ordinary users should not create a separate app key for an installed extension.

This build already contains OpenSub Overlay's OpenSubtitles API consumer key, so ordinary users do not need to create or enter an API key. Search is available immediately.

OpenSubtitles currently permits a limited anonymous download allowance for apps using their packaged consumer key. If OpenSubtitles requires authentication after that allowance is used, the user can open **OpenSubtitles sign in**, enter their OpenSubtitles.com username/password, and click **Sign in**, then load the result again. The optional username is stored in `chrome.storage.local`; the password is never stored by OpenSub Overlay. It is sent directly to OpenSubtitles.com only when requesting a temporary login token, and that token is kept in `chrome.storage.session`.

Searching sends the entered title/release query, selected subtitle language, the extension's API key, and normal API request metadata to OpenSubtitles.com. Signing in additionally sends the user's OpenSubtitles username/password directly to OpenSubtitles.com, and selecting a result requests the subtitle from OpenSubtitles.com. Translation of the loaded subtitle still uses Chrome's local Translator API and is not sent to an OpenSub Overlay server.

# TRANSLATION

Chrome desktop 138+ is required. OpenSub uses Chrome's built-in Language Detector and Translator APIs. Translation models may download the first time a language pair is used.

# NETWORK CAPTURE PRIVACY

The page/runtime probes inspect caption-like responses plus limited player metadata/manifests in order to discover subtitle sidecar URLs. Discovery and any follow-up resource fetches happen locally in the browser using only URLs already requested or referenced by the page/player. Timed-text payloads discovered from the current webpage are kept only in extension memory unless you choose to translate/save them. OpenSub Overlay itself has no server, analytics, or account system. The optional OpenSubtitles.com search feature is the exception: searches, sign-in, and selected subtitle downloads communicate directly with OpenSubtitles.com as described above.


# COMPLETE-SUBTITLE QUALITY AND TIMING

For uploaded or captured/downloaded complete subtitle files, OpenSub translates across sentence boundaries when punctuation makes them clear instead of translating arbitrary line breaks independently. The resulting translated sentence is then distributed back across the original cue timing. Live captions and rolling/replaced live TextTracks keep their low-latency cue-by-cue behavior.

Saved subtitle timing can be adjusted by ±0.1, ±0.25, ±1, or ±5 seconds. OpenSub privately remembers manual timing corrections per website in `chrome.storage.local`. After at least two similar corrections on different saved pages from the same site, it uses their local average as the starting offset for future complete-subtitle tracks on that site. Outlying corrections are not included in the learned value, and **Forget learned timing for this site** deletes the local timing profile. No timing observations are transmitted anywhere.

When using your own translated subtitle file, any offset used to align that translated file to the original is stored with the subtitle pair and is deliberately kept separate from the learned website timing profile.
## Dual-language subtitle export

After OpenSub has a saved translation + original subtitle pair, **Saved playback** offers one dual-subtitle download control. It defaults to a standard **SRT** for maximum compatibility, placing the translation above the original and baking in the current timing offset. If you check **Keep formatting, save as .ass**, OpenSub instead exports the same synchronized pair as an **ASS** file and writes OpenSub's selected **Subtitle text size** into the subtitle style. Extra small, Small, Medium, Large, and Extra large map to progressively larger ASS font sizes. Leave the checkbox off unless you specifically want the media player to honor OpenSub's exported sizing.

Dual exports also preserve useful source naming. If the original subtitles were uploaded from your computer **or downloaded from OpenSubtitles**, OpenSub keeps that original base filename and appends **`(dual)`** (for example, `Movie German.srt` becomes `Movie German (dual).srt`). If the original subtitles came from website/track discovery, the export is named after that website instead (for example, `youtube.com (dual).srt`). The same naming rule applies when the optional ASS format is selected.

## Upload Subs and batch translation

The popup keeps local subtitle workflows in **Upload Subs**, with a simple **Single / Batch** toggle so only the controls for the current job are shown.

**Single** supports both complete-file workflows:

- Upload one original subtitle file and translate it locally with Chrome.
- Pair an uploaded original with your own translated subtitle file.
- Use a subtitle selected in **Find on page** as the original and pair it with your own translated file.
- Search **OpenSubtitles.com** for an original subtitle, load it directly into the extension, then translate/overlay it or pair it with your own translated file.

**Batch** supports the same two ideas for an entire season or other set:

- Select many original subtitle files and choose the batch output **before translation starts**. **Dual subtitles** is the default and produces one SRT per episode with the Chrome translation above the original; **Translation only** produces only the translated SRTs. OpenSub translates the batch once and directly builds the selected ZIP when translation finishes, so there is no second export decision after a long translation run.
- Select one complete original-language set and one complete translated-language set. OpenSub pairs the files in natural filename order, timing-checks each episode, automatically corrects consistent per-file offsets, and creates a ZIP containing one dual-language SRT per episode. If a pair has genuinely questionable timing, OpenSub warns before allowing the batch to continue.

Batch translation uses the popup's **From / To** language selectors. With **Auto-detect**, each input file is detected independently. When two already-translated sets are paired, no machine translation is performed. Batch parsing, timing checks, translation, and ZIP creation stay local; files are not uploaded to an OpenSub service. Keep the popup open until the ZIP download begins.

