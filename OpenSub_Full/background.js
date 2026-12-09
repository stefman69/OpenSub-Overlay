'use strict';

// Register the local lexicon while the classic extension service worker starts.
// Worker imports made only inside a late message event can be rejected by
// service-worker script-loading rules in some Chromium versions.
try { importScripts('dictionary_packs.js'); } catch (_) {}
try { importScripts('vocabulary_examples.js'); } catch (_) {}
// Network reporting only after explicit local opt-in.
importScripts('opensub-community-corrections.js');

let creatingOffscreen = null;
const OFFSCREEN_URL = 'offscreen.html';

const OPENSUB_API_SETTINGS_KEY = 'openSubApiSettings';
const OPENSUB_API_SESSION_KEY = 'openSubApiSession';
const OPENSUB_API_BASE = 'https://api.opensubtitles.com/api/v1';
// Extension developer: OpenSubtitles currently expects installed apps to ship their own
// API consumer key. Paste that app key here before distributing the extension. Keeping
// this blank is supported for development: the popup exposes a local developer override.
const OPENSUB_PACKAGED_API_KEY = '9ilhR1FnnQpQrXFF0hPSRS2ndojKRGGX';
const OPENSUB_DNR_RULE_ID = 94731;
const BACKUP_SETTINGS_KEY = 'openSubBackupSettings';
const LAST_NOTICE_VERSION_KEY = 'openSubLastNotifiedVersion';
const BACKUP_STATE_KEYS = [
  'openSubLibrary',
  'openSubVocabulary',
  'openSubVocabularyExamplesV1',
  'openSubGlobal',
  'openSubSiteTiming',
  'openSubPlutoBindings',
  'openSubRollingBindings',
  'openSubLearningSettings',
  'openSubVoiceSettings'
];
const AUTO_BACKUP_FILENAME = 'OpenSub-Overlay-auto-backup.json';
const BACKUP_DB_NAME = 'opensub-device-backup';
const BACKUP_DB_STORE = 'handles';
const BACKUP_HANDLE_KEY = 'backup-directory';
const AUTO_BACKUP_MIN_INTERVAL_MS = 5 * 60 * 1000;
let autoBackupTimer = null;

const LIBRARY_KEY = 'openSubLibrary';
const GLOBAL_KEY = 'openSubGlobal';
const LEARNING_SETTINGS_KEY = 'openSubLearningSettings';
const VOCABULARY_KEY = 'openSubVocabulary';
const SITE_TIMING_KEY = 'openSubSiteTiming';
const VOCAB_PRIME_LIMIT = 5000;
const recentVocabularyPrimeSignatures = new Map();
const autoRunInFlight = new Map();
const subtitleExamplePending = new Set();
const liveLearningPending = [];
let subtitleExampleBackfill = false;
let subtitleExampleTimer = 0;
let subtitleExampleRunning = false;

function subtitleExampleHash(text, seed = 2166136261) {
  let value = seed >>> 0;
  for (let i = 0; i < text.length; i++) {
    value ^= text.charCodeAt(i);
    value = Math.imul(value, 16777619);
  }
  return (value >>> 0).toString(36);
}

function subtitleExampleVocabularySignature(vocabulary) {
  const parts = Object.values(vocabulary).filter(value => value?.id).map(value =>
    `${value.id}:${value.original}:${(value.translations || []).join(',')}`).sort();
  return subtitleExampleHash(parts.join('|'));
}

function subtitleExampleTrackSignature(entry) {
  const prefix = `${entry.sourceLanguage}|${entry.targetLanguage}|`;
  return subtitleExampleHash(`${prefix}${entry.sourceText || ''}\u001f${entry.translatedText || ''}`);
}

function queueSubtitleExamples(pageKeys = [], full = false) {
  if (!globalThis.OpenSubLearningExamples) return;
  for (const key of pageKeys) if (key) subtitleExamplePending.add(key);
  subtitleExampleBackfill ||= Boolean(full);
  if (subtitleExampleTimer || subtitleExampleRunning) return;
  subtitleExampleTimer = setTimeout(() => {
    subtitleExampleTimer = 0;
    updateSubtitleExamples().catch(error => console.warn('[OpenSub] Subtitle example index:', error?.message || error));
  }, 1400);
}

async function updateSubtitleExamples() {
  if (subtitleExampleRunning || !globalThis.OpenSubLearningExamples) return;
  subtitleExampleRunning = true;
  const keys = new Set(subtitleExamplePending);
  subtitleExamplePending.clear();
  const full = subtitleExampleBackfill;
  subtitleExampleBackfill = false;
  const liveBatches = liveLearningPending.splice(0);
  try {
    const helper = globalThis.OpenSubLearningExamples;
    const data = await chrome.storage.local.get([LIBRARY_KEY, VOCABULARY_KEY, helper.KEY]);
    const library = data[LIBRARY_KEY] || {};
    const vocabulary = data[VOCABULARY_KEY] || {};
    let indexed = data[helper.KEY]?.examples || {};
    const processed = { ...(data[helper.KEY]?.processed || {}) };
    const vocabularySignature = subtitleExampleVocabularySignature(vocabulary);
    const candidates = full
      ? Object.entries(library).sort((a,b) => Date.parse(b[1]?.updatedAt || 0) - Date.parse(a[1]?.updatedAt || 0)).slice(0, 28)
      : [...keys].map(key => [key, library[key]]);
    let added = 0;
    let processedChanged = false;
    for (const [pageKey, entry] of candidates) {
      if (!entry?.sourceText || !entry?.sourceLanguage || !entry?.targetLanguage) continue;
      const signature = `${vocabularySignature}|${subtitleExampleTrackSignature(entry)}`;
      if (processed[pageKey] === signature) continue;
      const result = helper.mineTrack(vocabulary, { ...entry, pageUrl:entry.pageUrl || pageKey }, indexed);
      indexed = result.examples;
      added += result.added;
      processed[pageKey] = signature;
      processedChanged = true;
    }
    // Live subtitle streams are not stored as full tracks. Only matched,
    // sentence-sized examples are kept, under the same per-word/total quota.
    for (const batch of liveBatches) {
      const cues = Array.isArray(batch.cues) ? batch.cues.slice(0, 45) : [];
      if (!cues.length) continue;
      const srt = key => cues.map((cue,i) => `${i + 1}\n00:00:${String(i % 60).padStart(2,'0')},000 --> 00:00:${String(i % 60).padStart(2,'0')},900\n${String(cue[key] || '').replace(/[\r\n]+/g,' ')}`).join('\n\n');
      const result = helper.mineTrack(vocabulary, {
        sourceLanguage:batch.sourceLanguage, targetLanguage:batch.targetLanguage,
        pageUrl:batch.pageUrl, title:batch.title,
        sourceText:srt('source'), translatedText:srt('translated')
      }, indexed, { maxCues:45 });
      indexed = result.examples;
      added += result.added;
    }
    // Examples are derived from saved tracks, so updates never rewrite a user's
    // vocabulary records or trigger automatic translation/model downloads.
    if (added || processedChanged) {
      const bounded = Object.fromEntries(Object.entries(processed).slice(-110));
      await chrome.storage.local.set({ [helper.KEY]: { version:1, examples:indexed, processed:bounded } });
    }
  } finally {
    subtitleExampleRunning = false;
    if (subtitleExamplePending.size || subtitleExampleBackfill || liveLearningPending.length) queueSubtitleExamples();
  }
}

function baseLanguageCode(value) {
  return String(value || '').trim().toLowerCase().split('-')[0];
}

function normalizePageKey(raw) {
  try {
    const u = new URL(String(raw || ''));
    u.hash = '';
    return u.href;
  } catch (_) {
    return String(raw || '').split('#')[0];
  }
}


function autoRunLanguageCode(value) {
  const v=String(value||'').trim().replace(/_/g,'-');
  if(/^zh-(?:hant|tw|hk|mo)(?:-|$)/i.test(v))return 'zh-Hant';
  return v.toLowerCase().split('-')[0];
}
function autoRunLanguageCounts(vocabulary, library) {
  const sources = new Map();
  const targets = new Map();
  const bump = (map, code, amount) => {
    const lang = autoRunLanguageCode(code);
    if (!lang || lang === 'auto') return;
    map.set(lang, (map.get(lang) || 0) + amount);
  };
  for (const entry of Object.values(vocabulary || {})) {
    if (!entry) continue;
    bump(sources, entry.sourceLanguage, 4);
    bump(targets, entry.targetLanguage, 4);
  }
  for (const entry of Object.values(library || {})) {
    if (!entry) continue;
    bump(sources, entry.sourceLanguage, 1);
    bump(targets, entry.targetLanguage, 1);
  }
  const best = map => [...map.entries()].sort((a,b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0]?.[0] || '';
  return { sources, targets, bestSource:best(sources), bestTarget:best(targets) };
}

async function resolveAutoRunLanguageProfile() {
  const data = await chrome.storage.local.get([GLOBAL_KEY, LEARNING_SETTINGS_KEY, VOCABULARY_KEY, LIBRARY_KEY]);
  const global = { enabled:true, autoRun:false, sourceLanguage:'auto', targetLanguage:'en', ...(data[GLOBAL_KEY] || {}) };
  if (global.enabled === false || global.autoRun !== true) return { enabled:false, global };
  const learning = data[LEARNING_SETTINGS_KEY] || {};
  const counts = autoRunLanguageCounts(data[VOCABULARY_KEY] || {}, data[LIBRARY_KEY] || {});
  const uiLanguage = autoRunLanguageCode(chrome.i18n?.getUILanguage?.() || 'en') || 'en';
  const studyLanguage = autoRunLanguageCode(learning.studyLanguage)
    || (global.sourceLanguage !== 'auto' ? autoRunLanguageCode(global.sourceLanguage) : '')
    || counts.bestSource;
  const nativeLanguage = autoRunLanguageCode(learning.nativeLanguage)
    || autoRunLanguageCode(global.targetLanguage)
    || counts.bestTarget
    || uiLanguage;
  if (!studyLanguage || !nativeLanguage || studyLanguage === nativeLanguage) {
    return { enabled:false, global, studyLanguage, nativeLanguage, reason:'missing-language-profile' };
  }
  return { enabled:true, global, studyLanguage, nativeLanguage };
}

function autoRunSrtTime(seconds) {
  const ms = Math.max(0, Math.round(Number(seconds || 0) * 1000));
  const h = Math.floor(ms / 3600000);
  const m = Math.floor((ms % 3600000) / 60000);
  const s = Math.floor((ms % 60000) / 1000);
  const r = ms % 1000;
  return `${String(h).padStart(2,'0')}:${String(m).padStart(2,'0')}:${String(s).padStart(2,'0')},${String(r).padStart(3,'0')}`;
}

function autoRunCuesToSrt(cues) {
  return (cues || []).map((cue,index) =>
    `${index + 1}\n${autoRunSrtTime(cue.start)} --> ${autoRunSrtTime(cue.end)}\n${String(cue.text || '').replace(/\s*\n+\s*/g,' ').trim()}`
  ).join('\n\n') + '\n';
}

function autoRunFormatPreference(candidate) {
  const value = `${candidate?.format || ''} ${candidate?.url || ''}`.toLowerCase();
  if (/webvtt|\.vtt(?:$|[?#])/.test(value)) return 5;
  if (/\bsrt\b|subrip|\.srt(?:$|[?#])/.test(value)) return 4;
  if (/ebu-?tt|ttml|dfxp|xml/.test(value)) return 3;
  if (/timedtext|json/.test(value)) return 2;
  if (candidate?.kind === 'html5') return 4;
  return 1;
}

function autoRunCandidateSignature(pageKey, candidate, profile) {
  let hash = 2166136261;
  const body = Array.isArray(candidate?.cues)
    ? JSON.stringify(candidate.cues.map(c => [c.start,c.end,c.text]))
    : String(candidate?.text || '');
  const raw = `alignment-v2|${pageKey}|${profile.studyLanguage}|${profile.nativeLanguage}|${candidate?.url || ''}|${candidate?.format || ''}|${candidate?.languageHint || ''}|${body}`;
  for (let i=0;i<raw.length;i++) { hash ^= raw.charCodeAt(i); hash = Math.imul(hash, 16777619); }
  return `autorun-v2-${raw.length}-${(hash >>> 0).toString(16)}`;
}
function episodeCandidateRank(pageUrl, resourceUrl) {
  try {
    const page = new URL(pageUrl), resource = new URL(resourceUrl, page);
    if (/(^|\.)kika\.de$/i.test(page.hostname)) {
      const episode = page.pathname.match(/\/videos\/([^/]+)\/?$/i)?.[1];
      const captured = resource.pathname.match(/\/videos\/([^/]+)\/(?:subtitle|webvtt)\/?$/i)?.[1];
      if (episode && captured) {
        if (episode === captured) return 10;
        // The current normal rendition wins over related audio-description/sign-language videos.
        return -1;
      }
    }
    if (/(^|\.)youtube\.com$/i.test(page.hostname) && page.pathname === '/watch') {
      const a=page.searchParams.get('v'), b=resource.searchParams.get('v');
      if (a && b && /\/api\/timedtext$/i.test(resource.pathname)) return a===b ? 10 : -1;
    }
  } catch (_) {}
  return 0;
}
function autoRunMayReplace(entry) {
  if (!entry) return true;
  if (entry.enabled === false || entry.dynamicSource || entry.translationMethod === 'provided' || entry.translatedFileName || entry.pairAlignment) return false;
  return entry.autoRunGenerated === true || ['network','html5'].includes(entry.sourceInputKind);
}

function autoRunCachedTrackBlockedHost(pageUrl) {
  try {
    const host = new URL(pageUrl).hostname.replace(/^www\./i,'').toLowerCase();
    const path = new URL(pageUrl).pathname || '';
    return host === 'hulu.com'
      || host.endsWith('.hulu.com')
      || host === 'primevideo.com'
      || host.endsWith('.primevideo.com')
      || ((host === 'amazon.com' || host.endsWith('.amazon.com')) && /^\/(?:gp\/video|Amazon-Video|detail)\b/i.test(path));
  } catch (_) {
    return false;
  }
}

function autoRunLearnedSiteOffset(pageUrl, siteTimingProfiles) {
  try {
    let host = new URL(pageUrl).hostname.toLowerCase();
    if (host.startsWith('www.')) host = host.slice(4);
    const profile = siteTimingProfiles?.[host];
    if (Number(profile?.scopeVersion || 0) !== 3) return null;
    const value = Number(profile?.learnedOffset);
    return Number.isFinite(value) ? Math.round(value * 100) / 100 : null;
  } catch (_) {
    return null;
  }
}

async function handleAutoRunCandidate(message, sender) {
  const tabId = sender.tab?.id;
  if (!Number.isInteger(tabId)) return { ok:false, skipped:true, reason:'no-tab' };
  const pageUrl = normalizePageKey(message.pageUrl || sender.tab?.url || '');
  if (!pageUrl || !/^https?:/i.test(pageUrl)) return { ok:false, skipped:true, reason:'unsupported-page' };
  if (autoRunCachedTrackBlockedHost(pageUrl)) {
    // Hulu/Prime intentionally default to Live because their cached-looking resources have
    // repeatedly been stale/wrong-episode. Do not let auto-run override that safety rule.
    return { ok:true, skipped:true, reason:'live-preferred-platform' };
  }

  const profile = await resolveAutoRunLanguageProfile();
  if (!profile.enabled) return { ok:true, skipped:true, reason:profile.reason || 'disabled' };
  const candidate = message.candidate || {};
  if (episodeCandidateRank(pageUrl, candidate.url) < 0) return {ok:true, skipped:true, reason:'wrong-episode-url'};
  const signature = autoRunCandidateSignature(pageUrl, candidate, profile);
  const flightKey = `${tabId}|${sender.frameId || 0}`;
  const ticket = {};
  const stillCurrent = async () => {
    try {
      const tab = await chrome.tabs.get(tabId);
      if (normalizePageKey(tab.url) !== pageUrl) return false;
      const options = sender.documentId ? {documentId:sender.documentId} : {frameId:sender.frameId || 0};
      const answer = await chrome.tabs.sendMessage(tabId,{type:'opensub-autorun-current',requestId:message.requestId},options);
      return answer?.current === true;
    } catch (_) { return false; }
  };
  if (!await stillCurrent()) return {ok:true, skipped:true, reason:'obsolete-navigation'};
  autoRunInFlight.set(flightKey,ticket);

  try {
    const state = await chrome.storage.local.get([LIBRARY_KEY, SITE_TIMING_KEY]);
    const existing = (state[LIBRARY_KEY] || {})[pageUrl];
    if (!autoRunMayReplace(existing)) return {ok:true, skipped:true, reason:'manual-entry-present'};
    const preference = autoRunFormatPreference(candidate);
    if (existing?.autoRunGenerated && existing.autoRunSignature === signature && existing.sourceText && existing.translatedText) {
      if (!await stillCurrent() || autoRunInFlight.get(flightKey)!==ticket) return {ok:true, skipped:true, reason:'obsolete-navigation'};
      return {ok:true, applied:true, reused:true, signature};
    }
    await ensureOffscreen();
    const prepared = await chrome.runtime.sendMessage({
      target:'opensub-offscreen',
      type:'opensub-offscreen-autorun-prepare',
      sessionKey:`autorun:${tabId}:${signature}`,
      candidate,
      expectedSourceLanguage:profile.studyLanguage,
      targetLanguage:profile.nativeLanguage,
      videoDuration:message.videoDuration,
      videoCurrentTime:message.videoCurrentTime
    });
    if (!prepared?.ok || prepared?.skipped) return prepared || { ok:false, skipped:true, reason:'prepare-failed' };

    // Recheck settings after translation: the user may have switched Auto-run off or manually
    // saved another track while the background translator was working.
    const latestProfile=await resolveAutoRunLanguageProfile();
    if (!latestProfile.enabled || latestProfile.studyLanguage!==profile.studyLanguage || latestProfile.nativeLanguage!==profile.nativeLanguage) return {ok:true,skipped:true,reason:'language-profile-changed'};
    if (!await stillCurrent() || autoRunInFlight.get(flightKey)!==ticket) return {ok:true, skipped:true, reason:'obsolete-navigation'};
    const latest = await chrome.storage.local.get([GLOBAL_KEY, LIBRARY_KEY, SITE_TIMING_KEY]);
    const latestGlobal = { enabled:true, autoRun:false, ...(latest[GLOBAL_KEY] || {}) };
    if (latestGlobal.enabled === false || latestGlobal.autoRun !== true) return { ok:true, skipped:true, reason:'disabled-during-translation' };
    const latestLibrary = latest[LIBRARY_KEY] || {};
    const current = latestLibrary[pageUrl];
    if (!autoRunMayReplace(current)) return {ok:true, skipped:true, reason:'manual-entry-won-race'};
    if (autoRunInFlight.get(flightKey)!==ticket) return {ok:true, skipped:true, reason:'obsolete-navigation'};

    const learnedOffset = current && Object.prototype.hasOwnProperty.call(current,'offset')
      ? Number(current.offset || 0)
      : autoRunLearnedSiteOffset(pageUrl, latest[SITE_TIMING_KEY] || {});
    latestLibrary[pageUrl] = {
      ...(current || {}),
      pageUrl,
      title:String(sender.tab?.title || current?.title || 'Video page').replace(/\s+-\s+Google Chrome$/i,'').trim(),
      enabled:true,
      offset:Number.isFinite(Number(learnedOffset)) ? Number(learnedOffset) : 0,
      fontScale:Number(current?.fontScale || 0.045),
      sourceLanguage:prepared.sourceLanguage,
      targetLanguage:prepared.targetLanguage,
      sourceFileName:candidate.label
        ? `${candidate.label}.srt`
        : `${String(prepared.format || candidate.format || 'site-subtitles').replace(/[^a-z0-9]+/gi,'_')}_subtitles.srt`,
      sourceInputKind:candidate.kind === 'html5' ? 'html5' : 'network',
      sourceTimingScope:'cached-page',
      sourceText:autoRunCuesToSrt(prepared.sourceCues),
      translatedText:autoRunCuesToSrt(prepared.translatedCues),
      cueCount:Number(prepared.sourceCues?.length || 0),
      translationMethod:'chrome',
      translatedFileName:'',
      pairAlignment:null,
      siteTimingApplied:!(current && Object.prototype.hasOwnProperty.call(current,'offset')) && Number.isFinite(Number(learnedOffset)),
      updatedAt:new Date().toISOString(),
      autoRunGenerated:true,
      autoRunSignature:signature,
      autoRunFormatPreference:preference,
      autoRunSourceUrl:String(candidate.url || ''),
      alignmentVersion:2
    };
    await chrome.storage.local.set({ [LIBRARY_KEY]:latestLibrary });
    try { await chrome.tabs.sendMessage(tabId, { type:'opensub-reload' }); } catch (_) {}
    return {
      ok:true,
      applied:true,
      signature,
      sourceLanguage:prepared.sourceLanguage,
      targetLanguage:prepared.targetLanguage,
      cueCount:Number(prepared.sourceCues?.length || 0)
    };
  } finally {
    if (autoRunInFlight.get(flightKey) === ticket) autoRunInFlight.delete(flightKey);
  }
}

function subtitlePlainTextForPrime(sourceText) {
  return String(sourceText || '')
    .replace(/^\uFEFF/, '')
    .split(/\r?\n/)
    .map(line => String(line || '').trim())
    .filter(line => line && !/^\d+$/.test(line) && !/-->/.test(line) && !/^WEBVTT\b/i.test(line) && !/^(NOTE|STYLE|REGION)\b/i.test(line))
    .join(' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/\{\\[^}]+\}/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function primeWordsFromSubtitleText(sourceText, language, limit = VOCAB_PRIME_LIMIT) {
  const text = subtitlePlainTextForPrime(sourceText);
  if (!text) return [];
  const out = [];
  const seen = new Set();
  const add = raw => {
    const word = String(raw || '').trim().replace(/^[^\p{L}\p{M}]+|[^\p{L}\p{M}]+$/gu, '');
    if (!word || word.length > 40 || !/[\p{L}\p{M}]/u.test(word)) return false;
    const key = word.normalize('NFKC').toLocaleLowerCase();
    if (seen.has(key)) return false;
    seen.add(key);
    out.push(word);
    return out.length >= limit;
  };
  try {
    const segmenter = new Intl.Segmenter(language && language !== 'auto' ? language : undefined, { granularity:'word' });
    for (const part of segmenter.segment(text)) {
      if (!part.isWordLike) continue;
      if (add(part.segment)) break;
    }
  } catch (_) {
    const rx = /[\p{L}\p{M}]+(?:['’\-][\p{L}\p{M}]+)*/gu;
    let match;
    while ((match = rx.exec(text))) {
      if (add(match[0])) break;
    }
  }
  return out;
}

function parseVocabularyPrimeCues(text) {
  // Saved library tracks are SRT (regardless of the originally captured subtitle format).
  // Match by cue position only when the source/translation have the same cue count:
  // guessing alignments across different cue boundaries would corrupt word meanings.
  return String(text || '').replace(/^\uFEFF/, '').trim().split(/\r?\n\s*\r?\n/)
    .map(block => {
      const lines = block.split(/\r?\n/).map(line => line.trim()).filter(Boolean);
      const timing = lines.findIndex(line => /-->/.test(line));
      if (timing < 0) return '';
      return lines.slice(timing + 1).join(' ')
        .replace(/<[^>]+>/g, ' ').replace(/\{\\[^}]+\}/g, ' ')
        .replace(/\s+/g, ' ').trim();
    });
}

function pairedCuesForVocabularyPrime(sourceText, translatedText) {
  const source = parseVocabularyPrimeCues(sourceText);
  const translated = parseVocabularyPrimeCues(translatedText);
  if (!source.length || source.length !== translated.length) return [];
  let count = 0;
  const result = [];
  for (let i = 0; i < source.length && result.length < 1200 && count < VOCAB_PRIME_LIMIT; i++) {
    if (!source[i] || !translated[i]) continue;
    const sourceWordCount = (source[i].match(/[\p{L}\p{M}]+(?:['’][\p{L}\p{M}]+)*/gu) || []).length;
    if (!sourceWordCount || source[i].length > 480 || translated[i].length > 480) continue;
    result.push({ source:source[i], translated:translated[i] });
    count += sourceWordCount;
  }
  return result;
}

function vocabularyPrimeSignature(pageKey, entry) {
  return [
    normalizePageKey(pageKey || entry?.pageUrl || ''),
    String(entry?.updatedAt || ''),
    String(entry?.sourceLanguage || ''),
    String(entry?.targetLanguage || ''),
    String(entry?.sourceText || '').length,
    String(entry?.translatedText || '').length,
    Number(entry?.cueCount || 0)
  ].join('|');
}

async function primeVocabularyFromLibraryEntry(pageKey, entry, { force = false } = {}) {
  if (!entry?.sourceText || !entry?.sourceLanguage || !entry?.targetLanguage) return { ok:true, skipped:true, reason:'incomplete-entry' };
  const sourceLanguage = String(entry.sourceLanguage || 'auto');
  const targetLanguage = String(entry.targetLanguage || 'en');
  if (!targetLanguage || (sourceLanguage !== 'auto' && baseLanguageCode(sourceLanguage) === baseLanguageCode(targetLanguage))) {
    return { ok:true, skipped:true, reason:'same-language' };
  }
  const signature = vocabularyPrimeSignature(pageKey, entry);
  const last = Number(recentVocabularyPrimeSignatures.get(signature) || 0);
  if (!force && last && Date.now() - last < 10 * 60 * 1000) return { ok:true, skipped:true, reason:'recently-primed' };

  const plain = subtitlePlainTextForPrime(entry.sourceText);
  const sample = plain.slice(0, 360);
  const cuePairs = pairedCuesForVocabularyPrime(entry.sourceText, entry.translatedText);
  if (!cuePairs.length) return { ok:true, skipped:true, reason:'no-aligned-translated-cues' };

  recentVocabularyPrimeSignatures.set(signature, Date.now());
  // Bound this in-memory de-dupe map so a long-running browser session cannot grow forever.
  if (recentVocabularyPrimeSignatures.size > 120) {
    const oldest = [...recentVocabularyPrimeSignatures.entries()].sort((a,b) => a[1] - b[1]).slice(0, 40);
    for (const [key] of oldest) recentVocabularyPrimeSignatures.delete(key);
  }

  await ensureOffscreen();
  const sessionBase = `library-prime:${baseLanguageCode(sourceLanguage) || 'auto'}>${baseLanguageCode(targetLanguage) || 'target'}`;
  // Keep the just-completed subtitle translation visible. Analyze individual words from
  // each ORIGINAL+TRANSLATED cue in the background after that, without blocking playback.
  const warmPromise = chrome.runtime.sendMessage({
    target: 'opensub-offscreen',
    type: 'opensub-offscreen-vocab-prewarm',
    sessionKey: `${sessionBase}:warm`,
    sourceLanguage,
    targetLanguage,
    sample
  }).catch(() => null);
  const primeResult = await chrome.runtime.sendMessage({
    target: 'opensub-offscreen',
    type: 'opensub-offscreen-vocab-prime-words',
    sessionKey: `${sessionBase}:words`,
    sourceLanguage,
    targetLanguage,
    sample,
    cuePairs,
    trackKey: signature
  }).catch(error => ({ ok:false, error:error?.message || String(error) }));
  warmPromise.catch(() => null);
  return primeResult || { ok:true, started:true, cueCount:cuePairs.length };
}

async function primeSavedEntryForPage(pageUrl, { force = false } = {}) {
  const pageKey = normalizePageKey(pageUrl);
  if (!pageKey) return { ok:true, skipped:true, reason:'no-page' };
  const data = await chrome.storage.local.get(LIBRARY_KEY);
  const library = data[LIBRARY_KEY] || {};
  const entry = library[pageKey];
  if (!entry) return { ok:true, skipped:true, reason:'no-entry' };
  return primeVocabularyFromLibraryEntry(pageKey, entry, { force });
}

let openSubUserAgentRuleReady = null;

// Chrome fetch does not reliably allow JavaScript to override User-Agent.
// Install a narrowly scoped session rule for OpenSubtitles API requests only.
async function ensureOpenSubtitlesUserAgentRule() {
  if (!chrome.declarativeNetRequest?.updateSessionRules) return;
  if (openSubUserAgentRuleReady) return openSubUserAgentRuleReady;

  openSubUserAgentRuleReady = (async () => {
    const manifest = chrome.runtime.getManifest();
    const userAgent = `${manifest.name || 'OpenSub Overlay'} v${manifest.version || '1.0.0'}`;
    await chrome.declarativeNetRequest.updateSessionRules({
      removeRuleIds: [OPENSUB_DNR_RULE_ID],
      addRules: [{
        id: OPENSUB_DNR_RULE_ID,
        priority: 100,
        action: {
          type: 'modifyHeaders',
          requestHeaders: [
            { header: 'User-Agent', operation: 'set', value: userAgent }
          ]
        },
        condition: {
          requestDomains: ['api.opensubtitles.com', 'vip-api.opensubtitles.com']
        }
      }]
    });
  })().catch((error) => {
    openSubUserAgentRuleReady = null;
    throw error;
  });

  return openSubUserAgentRuleReady;
}

async function getOpenSubtitlesSettings() {
  const data = await chrome.storage.local.get(OPENSUB_API_SETTINGS_KEY);
  const value = data[OPENSUB_API_SETTINGS_KEY] || {};
  const apiKeyOverride = String(value.apiKey || '').trim();
  const packagedApiKey = String(OPENSUB_PACKAGED_API_KEY || '').trim();
  return {
    apiKey: packagedApiKey || apiKeyOverride,
    apiKeyOverride,
    apiKeySource: packagedApiKey ? 'packaged' : (apiKeyOverride ? 'developer-override' : 'none'),
    username: String(value.username || '').trim()
  };
}

async function setOpenSubtitlesSettings(next = {}) {
  const previous = await getOpenSubtitlesSettings();
  const packagedApiKey = String(OPENSUB_PACKAGED_API_KEY || '').trim();
  const value = {
    // A distributed build always uses its packaged consumer key. This also clears any
    // developer override left behind by an earlier test build after the user upgrades.
    apiKey: packagedApiKey ? '' : String(next.apiKey !== undefined ? next.apiKey : previous.apiKeyOverride || '').trim(),
    username: String(next.username !== undefined ? next.username : previous.username || '').trim()
  };
  await chrome.storage.local.set({ [OPENSUB_API_SETTINGS_KEY]: value });
  const updated = await getOpenSubtitlesSettings();
  if (updated.apiKey !== previous.apiKey || updated.username !== previous.username) {
    await clearOpenSubtitlesSession();
  }
  return updated;
}

async function getOpenSubtitlesSession() {
  try {
    const data = await chrome.storage.session.get(OPENSUB_API_SESSION_KEY);
    return data[OPENSUB_API_SESSION_KEY] || null;
  } catch (_) {
    return null;
  }
}

async function setOpenSubtitlesSession(session) {
  if (!session) return clearOpenSubtitlesSession();
  await chrome.storage.session.set({ [OPENSUB_API_SESSION_KEY]: session });
}

async function clearOpenSubtitlesSession() {
  try { await chrome.storage.session.remove(OPENSUB_API_SESSION_KEY); } catch (_) {}
}

function openSubtitlesTokenExpiry(token) {
  try {
    const payloadText = String(token || '').split('.')[1] || '';
    const normalized = payloadText.replace(/-/g, '+').replace(/_/g, '/');
    const padded = normalized + '='.repeat((4 - normalized.length % 4) % 4);
    const payload = JSON.parse(atob(padded));
    const exp = Number(payload?.exp || 0);
    if (exp > 0) return exp * 1000;
  } catch (_) {}
  return Date.now() + 11 * 60 * 60 * 1000;
}

function normalizeOpenSubtitlesApiBase(raw) {
  let host = String(raw || '').trim();
  if (!host) return OPENSUB_API_BASE;
  if (!/^https?:\/\//i.test(host)) host = `https://${host}`;
  host = host.replace(/\/+$/, '');
  if (!/\/api\/v1$/i.test(host)) host += '/api/v1';
  return host;
}

function openSubtitlesSessionIsValid(session) {
  return Boolean(session?.token && Number(session.expiresAt || 0) > Date.now() + 60_000);
}

async function openSubtitlesApiRequest(path, {
  method = 'GET',
  body = null,
  requireAuth = false,
  useSessionBase = true
} = {}) {
  const settings = await getOpenSubtitlesSettings();
  if (!settings.apiKey) throw new Error('OpenSubtitles API key is not configured.');

  await ensureOpenSubtitlesUserAgentRule();

  const session = await getOpenSubtitlesSession();
  const loggedIn = openSubtitlesSessionIsValid(session);
  if (requireAuth && !loggedIn) {
    const error = new Error('OpenSubtitles sign-in is required to download subtitles.');
    error.code = 'OPENSUB_LOGIN_REQUIRED';
    throw error;
  }

  const base = useSessionBase && loggedIn
    ? normalizeOpenSubtitlesApiBase(session.baseUrl)
    : OPENSUB_API_BASE;
  const url = `${base}/${String(path || '').replace(/^\/+/, '')}`;
  const headers = {
    Accept: 'application/json',
    'Api-Key': settings.apiKey
  };
  if (body !== null) headers['Content-Type'] = 'application/json';
  if (loggedIn) headers.Authorization = `Bearer ${session.token}`;

  const response = await fetch(url, {
    method,
    headers,
    body: body === null ? undefined : JSON.stringify(body),
    cache: 'no-store',
    redirect: 'follow'
  });

  const raw = await response.text();
  let parsed = null;
  try { parsed = raw ? JSON.parse(raw) : {}; } catch (_) { parsed = null; }

  if (!response.ok) {
    if (response.status === 401 && loggedIn) await clearOpenSubtitlesSession();
    const message = parsed?.message || parsed?.error || raw || `HTTP ${response.status}`;
    const error = new Error(`OpenSubtitles API: ${String(message).slice(0, 400)}`);
    error.status = response.status;
    throw error;
  }
  return parsed ?? {};
}

function compactOpenSubtitlesSearchResult(item) {
  const attributes = item?.attributes || {};
  const feature = attributes.feature_details || {};
  const files = Array.isArray(attributes.files) ? attributes.files : [];
  const firstFile = files[0] || {};
  const title = feature.title || feature.movie_name || attributes.release || firstFile.file_name || `Subtitle ${item?.id || ''}`;
  return {
    id: String(item?.id || attributes.subtitle_id || ''),
    title: String(title || ''),
    language: String(attributes.language || ''),
    release: String(attributes.release || ''),
    year: feature.year ?? null,
    seasonNumber: feature.season_number ?? null,
    episodeNumber: feature.episode_number ?? null,
    featureType: String(feature.feature_type || ''),
    downloadCount: Number(attributes.download_count || attributes.new_download_count || 0),
    hearingImpaired: Boolean(attributes.hearing_impaired),
    hd: Boolean(attributes.hd),
    fps: Number(attributes.fps || 0) || null,
    trusted: Boolean(attributes.from_trusted),
    machineTranslated: Boolean(attributes.machine_translated),
    aiTranslated: Boolean(attributes.ai_translated),
    fileCount: files.length,
    fileId: firstFile.file_id ?? null,
    fileName: String(firstFile.file_name || '')
  };
}

async function openSubtitlesStatus() {
  const settings = await getOpenSubtitlesSettings();
  const session = await getOpenSubtitlesSession();
  const loggedIn = openSubtitlesSessionIsValid(session);
  if (session && !loggedIn) await clearOpenSubtitlesSession();
  return {
    ok: true,
    hasApiKey: Boolean(settings.apiKey),
    apiKey: settings.apiKeyOverride,
    apiKeySource: settings.apiKeySource,
    username: settings.username,
    loggedIn,
    expiresAt: loggedIn ? Number(session.expiresAt || 0) : 0,
    user: loggedIn ? (session.user || null) : null
  };
}

async function loginOpenSubtitles({ apiKey, username, password } = {}) {
  const saved = await setOpenSubtitlesSettings({ apiKey, username });
  if (!saved.apiKey) throw new Error('Enter an OpenSubtitles API key first.');
  if (!saved.username) throw new Error('Enter your OpenSubtitles.com username.');
  if (!String(password || '')) throw new Error('Enter your OpenSubtitles.com password.');

  const data = await openSubtitlesApiRequest('login', {
    method: 'POST',
    body: { username: saved.username, password: String(password) },
    useSessionBase: false
  });
  if (!data?.token) throw new Error('OpenSubtitles login did not return a session token.');

  const session = {
    token: data.token,
    baseUrl: normalizeOpenSubtitlesApiBase(data.base_url || OPENSUB_API_BASE),
    expiresAt: openSubtitlesTokenExpiry(data.token),
    user: data.user || null,
    username: saved.username
  };
  await setOpenSubtitlesSession(session);
  return openSubtitlesStatus();
}

async function logoutOpenSubtitles() {
  const session = await getOpenSubtitlesSession();
  if (openSubtitlesSessionIsValid(session)) {
    try {
      await openSubtitlesApiRequest('logout', { method: 'DELETE', requireAuth: true });
    } catch (_) {}
  }
  await clearOpenSubtitlesSession();
  return openSubtitlesStatus();
}

async function searchOpenSubtitles({ query, language } = {}) {
  const q = String(query || '').trim();
  if (q.length < 2) throw new Error('Enter at least two characters to search OpenSubtitles.');
  const params = new URLSearchParams();
  // OpenSubtitles recommends alphabetized GET parameters and lowercase text queries.
  if (String(language || '').trim()) params.set('languages', String(language).trim());
  params.set('order_by', 'download_count');
  params.set('order_direction', 'desc');
  params.set('page', '1');
  params.set('query', q.toLowerCase());

  const data = await openSubtitlesApiRequest(`subtitles?${params.toString()}`);
  const rows = Array.isArray(data?.data) ? data.data : [];
  return {
    ok: true,
    totalCount: Number(data?.total_count || rows.length),
    totalPages: Number(data?.total_pages || 1),
    results: rows.slice(0, 30).map(compactOpenSubtitlesSearchResult)
  };
}

async function decodeOpenSubtitlesDownload(response) {
  const maxBytes = 6 * 1024 * 1024;
  const declared = Number(response.headers.get('content-length') || 0);
  if (declared && declared > maxBytes) throw new Error('Downloaded subtitle is unexpectedly large.');

  let bytes = new Uint8Array(await response.arrayBuffer());
  if (bytes.byteLength > maxBytes) throw new Error('Downloaded subtitle is unexpectedly large.');

  if (bytes[0] === 0x1f && bytes[1] === 0x8b) {
    if (!globalThis.DecompressionStream) throw new Error('This subtitle was gzip-compressed and this Chrome build cannot unpack it.');
    const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'));
    bytes = new Uint8Array(await new Response(stream).arrayBuffer());
  }
  if (bytes[0] === 0x50 && bytes[1] === 0x4b) {
    throw new Error('OpenSubtitles returned a ZIP archive. Choose a single-file subtitle result instead.');
  }

  let text = new TextDecoder('utf-8', { fatal: false }).decode(bytes);
  text = text.replace(/^\uFEFF/, '');
  if (!text.trim()) throw new Error('The downloaded subtitle file was empty.');
  return text;
}

async function downloadOpenSubtitles({ fileId } = {}) {
  const id = Number(fileId);
  if (!Number.isFinite(id) || id <= 0) throw new Error('This OpenSubtitles result does not contain a downloadable file.');

  let info;
  try {
    // Consumers configured for anonymous downloads can succeed with only the API key.
    // If OpenSubtitles requires an account for this consumer/quota, convert the auth error
    // into a clean prompt so the popup can sign in and retry.
    info = await openSubtitlesApiRequest('download', {
      method: 'POST',
      body: { file_id: id, sub_format: 'srt' },
      requireAuth: false
    });
  } catch (error) {
    const session = await getOpenSubtitlesSession();
    if (!openSubtitlesSessionIsValid(session) && (error?.status === 401 || error?.status === 403)) {
      const loginError = new Error('OpenSubtitles requires sign-in for this download.');
      loginError.code = 'OPENSUB_LOGIN_REQUIRED';
      throw loginError;
    }
    throw error;
  }
  if (!info?.link) throw new Error('OpenSubtitles did not return a download link.');

  const response = await fetch(String(info.link), {
    method: 'GET',
    cache: 'no-store',
    redirect: 'follow'
  });
  if (!response.ok) throw new Error(`Subtitle download failed with HTTP ${response.status}.`);
  const text = await decodeOpenSubtitlesDownload(response);
  return {
    ok: true,
    text,
    fileName: String(info.file_name || `opensubtitles-${id}.srt`),
    remaining: info.remaining ?? null,
    requests: info.requests ?? null
  };
}



async function openBackupDb() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(BACKUP_DB_NAME, 1);
    req.onupgradeneeded = () => { if (!req.result.objectStoreNames.contains(BACKUP_DB_STORE)) req.result.createObjectStore(BACKUP_DB_STORE); };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function getBackupDirectoryHandle() {
  const db = await openBackupDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(BACKUP_DB_STORE, 'readonly');
    const req = tx.objectStore(BACKUP_DB_STORE).get(BACKUP_HANDLE_KEY);
    req.onsuccess = () => resolve(req.result || null);
    req.onerror = () => reject(req.error);
    tx.oncomplete = () => db.close();
  });
}

async function getBackupSettings() {
  const data = await chrome.storage.local.get(BACKUP_SETTINGS_KEY);
  return {
    autoBackupEnabled: Boolean(data?.[BACKUP_SETTINGS_KEY]?.autoBackupEnabled),
    lastBackupAt: String(data?.[BACKUP_SETTINGS_KEY]?.lastBackupAt || ''),
    lastBackupReason: String(data?.[BACKUP_SETTINGS_KEY]?.lastBackupReason || ''),
    lastBackupError: String(data?.[BACKUP_SETTINGS_KEY]?.lastBackupError || ''),
    folderName: String(data?.[BACKUP_SETTINGS_KEY]?.folderName || '')
  };
}

async function setBackupSettings(patch = {}) {
  const current = await getBackupSettings();
  const next = { ...current, ...patch };
  await chrome.storage.local.set({ [BACKUP_SETTINGS_KEY]: next });
  return next;
}

async function buildBackupPayload() {
  const state = await chrome.storage.local.get(BACKUP_STATE_KEYS);
  return {
    format: 'opensub-overlay-backup', backupVersion: 4,
    extensionVersion: chrome.runtime.getManifest().version,
    exportedAt: new Date().toISOString(), data: state,
    library: state.openSubLibrary || {}, vocabulary: state.openSubVocabulary || {}
  };
}

async function runDeviceBackup({ reason = 'manual', force = false } = {}) {
  const settings = await getBackupSettings();
  if (!force && !settings.autoBackupEnabled) return { ok:false, skipped:true, reason:'disabled' };
  if (!force && settings.lastBackupAt) {
    const last = Date.parse(settings.lastBackupAt);
    if (Number.isFinite(last) && Date.now() - last < AUTO_BACKUP_MIN_INTERVAL_MS) return { ok:false, skipped:true, reason:'recent' };
  }
  try {
    const directory = await getBackupDirectoryHandle();
    if (!directory) throw new Error('No device backup folder is selected. Open Manage Backups and enable backups.');
    let permission = 'prompt';
    try { permission = await directory.queryPermission({ mode:'readwrite' }); } catch (_) {}
    if (permission !== 'granted') throw new Error('OpenSub needs the backup folder re-authorized. Open Manage Backups and choose the backup location again.');
    const payload = await buildBackupPayload();
    const fileHandle = await directory.getFileHandle(AUTO_BACKUP_FILENAME, { create:true });
    const writable = await fileHandle.createWritable();
    await writable.write(JSON.stringify(payload, null, 2));
    await writable.close();
    await setBackupSettings({ lastBackupAt:payload.exportedAt, lastBackupReason:reason, lastBackupError:'', folderName:directory.name || settings.folderName || 'OpenSub Overlay' });
    return { ok:true, exportedAt:payload.exportedAt, folderName:directory.name || '' };
  } catch (error) {
    const message = error?.message || String(error);
    await setBackupSettings({ lastBackupError:message });
    return { ok:false, error:message };
  }
}

function scheduleDeviceBackup(reason = 'storage-change', delayMs = 30000) {
  if (autoBackupTimer) clearTimeout(autoBackupTimer);
  autoBackupTimer = setTimeout(() => { autoBackupTimer = null; runDeviceBackup({ reason }).catch(() => {}); }, Math.max(1000, Number(delayMs) || 30000));
}

async function maybeOpenVersionNotice(details) {
  if (!details || !['install', 'update'].includes(details.reason)) return;
  const version = chrome.runtime.getManifest().version;
  const state = await chrome.storage.local.get(LAST_NOTICE_VERSION_KEY);
  if (state[LAST_NOTICE_VERSION_KEY] === version) return;
  await chrome.storage.local.set({ [LAST_NOTICE_VERSION_KEY]: version });
  const params = new URLSearchParams({ reason: details.reason, version });
  if (details.previousVersion) params.set('from', details.previousVersion);
  await chrome.tabs.create({ url: chrome.runtime.getURL(`whats-new.html?${params.toString()}`) });
}

chrome.storage.onChanged.addListener((changes, areaName) => {
  if (areaName !== 'local') return;
  if (BACKUP_STATE_KEYS.some(key => Object.prototype.hasOwnProperty.call(changes, key))) {
    scheduleDeviceBackup('data-change', 30000);
  }
  // Full-track vocabulary priming is deliberately disabled. A paused, visible
  // subtitle cue is now the only automatic vocabulary pretranslation trigger.
  // Sentence mining is different: it only matches already-saved vocabulary
  // against local subtitle text. It performs no word translation and no AI work.
  if (changes[LIBRARY_KEY]) {
    const before = changes[LIBRARY_KEY].oldValue || {};
    const after = changes[LIBRARY_KEY].newValue || {};
    const fresh = Object.entries(after).filter(([key, value]) => value?.sourceText && (
      value.sourceText !== before[key]?.sourceText ||
      value.translatedText !== before[key]?.translatedText ||
      value.sourceLanguage !== before[key]?.sourceLanguage ||
      value.targetLanguage !== before[key]?.targetLanguage
    )).map(([key]) => key);
    if (fresh.length) queueSubtitleExamples(fresh.slice(-16));
  }
  if (changes[VOCABULARY_KEY]) {
    const before = changes[VOCABULARY_KEY].oldValue || {};
    const after = changes[VOCABULARY_KEY].newValue || {};
    const newWord = Object.entries(after).some(([key, value]) =>
      !before[key] || before[key]?.original !== value?.original ||
      (before[key]?.translations || []).join('|') !== (value?.translations || []).join('|'));
    if (newWord) queueSubtitleExamples([], true);
  }
});

chrome.runtime.onMessage.addListener(message => {
  if (message?.type === 'opensub-learning-index-request') queueSubtitleExamples([], true);
  else if (message?.type === 'opensub-learning-live-cues') {
    if (!Array.isArray(message.cues) || !message.cues.length || message.cues.length > 45) return false;
    const sourceLanguage = baseLanguageCode(message.sourceLanguage);
    const targetLanguage = baseLanguageCode(message.targetLanguage);
    if (!sourceLanguage || sourceLanguage === 'auto' || !targetLanguage || sourceLanguage === targetLanguage) return false;
    liveLearningPending.push({
      sourceLanguage, targetLanguage,
      pageUrl:String(message.pageUrl || '').slice(0, 700), title:String(message.title || 'Live subtitles').slice(0, 100),
      cues:message.cues.map(cue => ({ source:String(cue.source || '').slice(0, 550), translated:String(cue.translated || '').slice(0, 550) }))
    });
    if (liveLearningPending.length > 12) liveLearningPending.shift();
    queueSubtitleExamples();
  } else return false;
  return false;
});

chrome.runtime.onInstalled.addListener(details => {
  maybeOpenVersionNotice(details).catch(() => {});
  if (details?.reason === 'update') runDeviceBackup({ reason: 'extension-update', force: false }).catch(() => {});
});

chrome.runtime.onStartup.addListener(() => {
  (async () => {
    const settings = await getBackupSettings();
    if (!settings.autoBackupEnabled) return;
    const last = Date.parse(settings.lastBackupAt || '');
    if (!Number.isFinite(last) || Date.now() - last > 24 * 60 * 60 * 1000) {
      scheduleDeviceBackup('browser-startup', 10000);
    }
  })().catch(() => {});
});

async function ensureOffscreen() {
  const url = chrome.runtime.getURL(OFFSCREEN_URL);
  const contexts = await chrome.runtime.getContexts({
    contextTypes: ['OFFSCREEN_DOCUMENT'],
    documentUrls: [url]
  });
  if (contexts.length) return;
  if (creatingOffscreen) return creatingOffscreen;
  creatingOffscreen = chrome.offscreen.createDocument({
    url: OFFSCREEN_URL,
    reasons: ['DOM_PARSER', 'BLOBS'],
    justification: 'Run Chrome document-only translation and create temporary Blob URLs for local device backups.'
  }).finally(() => { creatingOffscreen = null; });
  return creatingOffscreen;
}

// Keep the first vocabulary meaning independent of the offscreen document.
// If Chrome has suspended/rejected that document (or its translator fails),
// packaged dictionary shards must still make a paused-word click usable.
function backgroundVocabularyDictionary() {
  if (globalThis.OpenSubDictionary?.lookup) return globalThis.OpenSubDictionary;
  try { importScripts('dictionary_packs.js'); } catch (_) {}
  return globalThis.OpenSubDictionary?.lookup ? globalThis.OpenSubDictionary : null;
}

async function backgroundOfflineVocabulary(message) {
  const dictionary = backgroundVocabularyDictionary();
  if (!dictionary) return null;
  const word = String(message.text || '').trim();
  const source = String(message.sourceLanguage || 'auto');
  const target = String(message.targetLanguage || 'en');
  if (!word || source === 'auto' || baseLanguageCode(source) === baseLanguageCode(target)) return null;
  let candidates;
  try { candidates = await dictionary.lookup(word, source, target, message.sourceWordIndex ?? null); }
  catch (_) { return null; }
  const accepted = (candidates || []).filter(item => item?.text &&
    String(item.text).normalize('NFKC').toLocaleLowerCase() !== word.normalize('NFKC').toLocaleLowerCase());
  if (!accepted.length) return null;
  const best = String(accepted[0].text);
  return {
    ok:true, text:best, standardText:best, contextText:'',
    sourceLanguage:source, targetLanguage:target, cached:true,
    provenance:'background-offline-dictionary', provisional:true,
    dictionaryCandidates:accepted.slice(0,16)
  };
}

async function backgroundOfflineContextFallback(message, error) {
  const quick = await backgroundOfflineVocabulary(message);
  if (!quick) return null;
  return {
    ok:true, sourceLanguage:quick.sourceLanguage, targetLanguage:quick.targetLanguage,
    options:quick.dictionaryCandidates.map(item => ({text:item.text,
      label:item.label || 'Offline dictionary · fallback'})),
    standardText:quick.standardText, standardSources:['Offline dictionary'],
    contextText:'', bestText:quick.standardText, contextVerified:false,
    bestConfidence:'offline-dictionary-only',
    dictionaryCandidates:quick.dictionaryCandidates,
    fallbackReason:String(error?.message || error || 'Offscreen verification unavailable'),
    provenance:'background-offline-dictionary-fallback'
  };
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (!message || typeof message !== 'object') return;
  if (message.target === 'opensub-offscreen') return;

  if (typeof message.type === 'string' && message.type.startsWith('opensub-community-')) {
    const service = globalThis.OpenSubCommunityCorrections;
    const dispatch = async () => {
      if (!service) throw Error('Community service unavailable');
      switch (message.type) {
        case 'opensub-community-status': return {state:await service.status()};
        case 'opensub-community-configure': return {state:await service.configure(message.endpoint)};
        case 'opensub-community-enable': return {state:await service.enable()};
        case 'opensub-community-disable': return await service.disable(message.deleteRemote === true);
        case 'opensub-community-contribute': return await service.contribute(message.correction);
        default: throw Error('Unknown community action');
      }
    };
    dispatch().then(data=>sendResponse({ok:true,...data}))
      .catch(error=>sendResponse({ok:false,error:error?.message||String(error)}));
    return true;
  }

  if (message.type === 'opensub-context') {
    sendResponse({
      tabUrl: sender.tab?.url || '',
      tabTitle: sender.tab?.title || '',
      frameUrl: sender.url || '',
      frameId: sender.frameId ?? 0
    });
    return;
  }


  if (message.type === 'opensub-backup-now') {
    runDeviceBackup({ reason: String(message.reason || 'manual'), force: true })
      .then(sendResponse)
      .catch(error => sendResponse({ ok: false, error: error?.message || String(error) }));
    return true;
  }

  if (message.type === 'opensub-backup-status') {
    getBackupSettings()
      .then(settings => sendResponse({ ok: true, settings }))
      .catch(error => sendResponse({ ok: false, error: error?.message || String(error) }));
    return true;
  }

  if (message.type === 'opensub-open-vocab') {
    chrome.tabs.create({ url: chrome.runtime.getURL('vocab.html') });
    sendResponse({ ok: true });
    return;
  }

  if (message.type === 'opensub-api-status') {
    openSubtitlesStatus()
      .then(sendResponse)
      .catch(error => sendResponse({ ok: false, error: error?.message || String(error) }));
    return true;
  }

  if (message.type === 'opensub-api-save-settings') {
    (async () => {
      try {
        await setOpenSubtitlesSettings({
          apiKey: message.apiKey,
          username: message.username
        });
        sendResponse(await openSubtitlesStatus());
      } catch (error) {
        sendResponse({ ok: false, error: error?.message || String(error) });
      }
    })();
    return true;
  }

  if (message.type === 'opensub-api-login') {
    loginOpenSubtitles({
      apiKey: message.apiKey,
      username: message.username,
      password: message.password
    })
      .then(sendResponse)
      .catch(error => sendResponse({ ok: false, error: error?.message || String(error) }));
    return true;
  }

  if (message.type === 'opensub-api-logout') {
    logoutOpenSubtitles()
      .then(sendResponse)
      .catch(error => sendResponse({ ok: false, error: error?.message || String(error) }));
    return true;
  }

  if (message.type === 'opensub-api-search') {
    searchOpenSubtitles({
      query: message.query,
      language: message.language
    })
      .then(sendResponse)
      .catch(error => sendResponse({ ok: false, error: error?.message || String(error), status: error?.status || 0 }));
    return true;
  }

  if (message.type === 'opensub-api-download') {
    downloadOpenSubtitles({ fileId: message.fileId })
      .then(sendResponse)
      .catch(error => sendResponse({
        ok: false,
        error: error?.message || String(error),
        status: error?.status || 0,
        requiresLogin: error?.code === 'OPENSUB_LOGIN_REQUIRED'
      }));
    return true;
  }

  if (message.type === 'opensub-fetch-resource') {
    (async () => {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 9000);
      try {
        const url = String(message.url || '');
        if (!/^https?:\/\//i.test(url)) throw new Error('Only HTTP(S) resources can be inspected.');
        const maxBytes = Math.max(65536, Math.min(4 * 1024 * 1024, Number(message.maxBytes || 3 * 1024 * 1024)));
        const response = await fetch(url, {
          credentials: 'include',
          cache: 'no-store',
          redirect: 'follow',
          signal: controller.signal,
          referrer: /^https?:\/\//i.test(String(message.pageUrl || '')) ? String(message.pageUrl) : undefined
        });
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        const length = Number(response.headers.get('content-length') || 0);
        if (length && length > maxBytes) throw new Error('Resource is too large to inspect safely.');
        const text = await response.text();
        if (text.length > maxBytes) throw new Error('Resource is too large to inspect safely.');
        sendResponse({
          ok: true,
          url: response.url || url,
          contentType: response.headers.get('content-type') || '',
          text
        });
      } catch (error) {
        sendResponse({ ok: false, error: error?.message || String(error) });
      } finally {
        clearTimeout(timeout);
      }
    })();
    return true;
  }


  if (message.type === 'opensub-autorun-candidate') {
    handleAutoRunCandidate(message, sender)
      .then(result => sendResponse(result || { ok:true }))
      .catch(error => sendResponse({ ok:false, error:error?.message || String(error), stage:'autorun' }));
    return true;
  }

  if (message.type === 'opensub-live-translate') {
    (async () => {
      try {
        await ensureOffscreen();
        const sessionKey = `${sender.tab?.id ?? 'tab'}:${sender.frameId ?? 0}`;
        const result = await chrome.runtime.sendMessage({
          target: 'opensub-offscreen',
          type: 'opensub-offscreen-translate',
          sessionKey,
          text: message.text,
          sourceLanguage: message.sourceLanguage || 'auto',
          targetLanguage: message.targetLanguage || 'en'
        });
        sendResponse(result || { ok: false, error: 'No response from live translator.' });
      } catch (error) {
        sendResponse({ ok: false, error: error?.message || String(error) });
      }
    })();
    return true;
  }


  if (message.type === 'opensub-vocab-prime-entry') {
    // A stale content script from a previous unpacked build may still send
    // this legacy request; never let it restart whole-track analysis.
    sendResponse({ok:true, skipped:true, reason:'pause-only-vocabulary-priming'});
    return;
  }

  if (message.type === 'opensub-vocab-prime-paused-cue') {
    (async () => {
      try {
        const source = String(message.sourceContext || '').trim().slice(0, 480);
        const translated = String(message.translatedContext || '').trim().slice(0, 480);
        const words = Array.isArray(message.words)
          ? message.words.slice(0, 32).map(word => String(word || '').slice(0, 80)) : [];
        if (!source || !translated || !words.length || !Number.isInteger(sender.tab?.id)) {
          sendResponse({ok:true, skipped:true, reason:'incomplete-paused-cue'});
          return;
        }
        await ensureOffscreen();
        const sessionKey = `paused-vocab:${sender.tab.id}:${sender.frameId ?? 0}`;
        const result = await chrome.runtime.sendMessage({
          target:'opensub-offscreen', type:'opensub-offscreen-vocab-prime-words',
          pausedCue:true, sessionKey,
          sourceLanguage:message.sourceLanguage || 'auto',
          targetLanguage:message.targetLanguage || 'en',
          sample:source,
          cuePairs:[{source, translated, words}],
          trackKey:`${source}\u0000${translated}`
        });
        sendResponse(result || {ok:true});
      } catch (error) { sendResponse({ok:false, error:error?.message || String(error)}); }
    })();
    return true;
  }


  if (message.type === 'opensub-vocab-prewarm') {
    (async () => {
      try {
        await ensureOffscreen();
        const sessionKey = `vocab-prewarm:${sender.tab?.id ?? 'tab'}:${sender.frameId ?? 0}:${String(message.targetLanguage || 'en')}`;
        const result = await chrome.runtime.sendMessage({
          target: 'opensub-offscreen',
          type: 'opensub-offscreen-vocab-prewarm',
          sessionKey,
          sourceLanguage: message.sourceLanguage || 'auto',
          targetLanguage: message.targetLanguage || 'en',
          sample: message.sample || ''
        });
        sendResponse(result || { ok: true });
      } catch (error) {
        sendResponse({ ok: false, error: error?.message || String(error) });
      }
    })();
    return true;
  }

  if (message.type === 'opensub-vocab-prime-track') {
    sendResponse({ok:true, skipped:true, reason:'pause-only-vocabulary-priming'});
    return;
  }

  if (message.type === 'opensub-vocab-translate') {
    (async () => {
      try {
        const local = await backgroundOfflineVocabulary(message);
        if (local) {
          sendResponse(local);
          return;
        }
        await ensureOffscreen();
        const sessionKey = `vocab:${sender.tab?.id ?? 'tab'}:${sender.frameId ?? 0}:${String(message.targetLanguage || 'en')}`;
        const result = await chrome.runtime.sendMessage({
          target: 'opensub-offscreen',
          type: 'opensub-offscreen-vocab-direct',
          sessionKey,
          text: message.text,
          sourceLanguage: message.sourceLanguage || 'auto',
          targetLanguage: message.targetLanguage || 'en',
          sourceContext: message.sourceContext || '',
          translatedContext: message.translatedContext || '',
          sourceWordIndex: message.sourceWordIndex ?? null
        });
        sendResponse(result || { ok: false, error: 'No response from vocabulary translator.' });
      } catch (error) {
        const local = await backgroundOfflineVocabulary(message);
        sendResponse(local || { ok: false, error: error?.message || String(error) });
      }
    })();
    return true;
  }


  if (message.type === 'opensub-vocab-context-options') {
    (async () => {
      try {
        await ensureOffscreen();
        const sessionKey = `vocab-options:${sender.tab?.id ?? 'tab'}:${sender.frameId ?? 0}:${String(message.targetLanguage || 'en')}`;
        const result = await chrome.runtime.sendMessage({
          target: 'opensub-offscreen',
          type: 'opensub-offscreen-vocab-options',
          sessionKey,
          text: message.text,
          sourceLanguage: message.sourceLanguage || 'auto',
          targetLanguage: message.targetLanguage || 'en',
          sourceContext: message.sourceContext || '',
          translatedContext: message.translatedContext || '',
          quickTranslation: message.quickTranslation || '',
          sourceWordIndex: message.sourceWordIndex ?? null,
          onlineConsensus: message.onlineConsensus === true
        });
        sendResponse(result?.ok ? result : (await backgroundOfflineContextFallback(message,
          result?.error || 'No response from contextual vocabulary translator.')) || result ||
          { ok:false, error:'No response from contextual vocabulary translator.' });
      } catch (error) {
        const local = await backgroundOfflineContextFallback(message, error);
        sendResponse(local || { ok: false, error: error?.message || String(error) });
      }
    })();
    return true;
  }

  if (message.type === 'opensub-reset-live-language') {
    (async () => {
      try {
        await ensureOffscreen();
        const sessionKey = `${sender.tab?.id ?? 'tab'}:${sender.frameId ?? 0}`;
        const result = await chrome.runtime.sendMessage({
          target: 'opensub-offscreen',
          type: 'opensub-offscreen-reset-session',
          sessionKey
        });
        sendResponse(result || { ok: true });
      } catch (error) {
        sendResponse({ ok: false, error: error?.message || String(error) });
      }
    })();
    return true;
  }
});
