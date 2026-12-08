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

