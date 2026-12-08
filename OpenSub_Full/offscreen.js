'use strict';

const translators = new Map();
const openSubBackupBlobUrls = new Set();

// Isolated translations are suggestions, never evidence for the meaning of a word
// in a sentence. The old V3 cache contains demonstrably wrong 'trusted' answers.
const WORD_TRANSLATION_CACHE_KEY = 'openSubWordTranslationCacheV4';
const WORD_TRANSLATION_CACHE_LIMIT = 24000;
const CONTEXT_WORD_CACHE_KEY = 'openSubContextWordCacheV2'; // V1 could cache neighboring-word AI alignments.
const CONTEXT_WORD_CACHE_LIMIT = 18000;
const CONTEXT_OPTIONS_CACHE_KEY = 'openSubContextOptionsCacheV1';
// A context result includes a dictionary default. An older cached result must
// not re-promote a stale default (e.g. Gabe=dose, wirklich=very) after a
// reviewed dictionary-core correction. Preserve the rest of the cache store.
// Invalidate previously cached context-first rankings after restoring lexical consensus.
const VOCAB_CORE_REVISION = 28; // Re-rank owned lexical context and scope punctuation/inflections.
const CONTEXT_OPTIONS_CACHE_LIMIT = 320;
let wordTranslationCache = null;
let wordTranslationCacheSaveTimer = 0;
let contextWordCache = null;
let contextWordCacheSaveTimer = 0;
let contextOptionsCache = null;
let contextOptionsCacheSaveTimer = 0;
const contextOptionsInFlight = new Map();
const reciprocalDictionaryCache = new Map();
const vocabularyBridgeCache = new Map();
const vocabPrimeJobs = new Map();
let vocabPrimeQueue = Promise.resolve();
const latestPausedPrimeBySession = new Map();
const vocabModelPromptQueues = new WeakMap();
const vocabModelLastTouch = new Map();

function promptVocabularyModel(model, prompt) {
  if (!model) return Promise.reject(new Error('Vocabulary language model unavailable'));
  // A shared Prompt API session must not receive simultaneous background and click-time
  // calls. Background preparation queues at most one cue at a time, so user lookups wait
  // for only the currently running cue, not the entire track.
  const previous = vocabModelPromptQueues.get(model) || Promise.resolve();
  const task = previous.catch(() => {}).then(() => model.prompt(prompt));
  vocabModelPromptQueues.set(model, task.catch(() => {}));
  return task;
}

function lexicalSingleWord(value) {
  return /^[\p{L}\p{M}]+(?:['’][\p{L}\p{M}]+)?$/u.test(String(value || '').trim());
}
function normalizedCacheWord(value) {
  return String(value || '').normalize('NFKC').toLocaleLowerCase().trim();
}
function vocabularyTranslationIsSourceEcho(sourceWord, translatedText, sourceLanguage, targetLanguage) {
  if (!baseLanguageCode(sourceLanguage) || !baseLanguageCode(targetLanguage)) return false;
  if (baseLanguageCode(sourceLanguage) === baseLanguageCode(targetLanguage)) return false;
  return normalizedCacheWord(sourceWord) === normalizedCacheWord(translatedText);
}
function wordTranslationCacheKey(sourceLanguage, targetLanguage, word) {
  return `${baseLanguageCode(sourceLanguage)}>${baseLanguageCode(targetLanguage)}>${normalizedCacheWord(word)}`;
}
async function ensureWordTranslationCache() {
  if (wordTranslationCache) return wordTranslationCache;
  try {
    const stored = await chrome.storage.local.get(WORD_TRANSLATION_CACHE_KEY);
    wordTranslationCache = stored?.[WORD_TRANSLATION_CACHE_KEY] && typeof stored[WORD_TRANSLATION_CACHE_KEY] === 'object'
      ? stored[WORD_TRANSLATION_CACHE_KEY] : {};
    // Never migrate context-free translations into the contextual bank.
    Promise.all([
      chrome.storage.local.remove('openSubWordTranslationCacheV1'),
      chrome.storage.local.remove('openSubWordTranslationCacheV2'),
      chrome.storage.local.remove('openSubWordTranslationCacheV3')
    ]).catch(() => {});
  } catch (_) { wordTranslationCache = {}; }
  return wordTranslationCache;
}
async function cachedWordTranslation(sourceLanguage, targetLanguage, word) {
  if (!lexicalSingleWord(word)) return '';
  const cache = await ensureWordTranslationCache();
  const entry = cache[wordTranslationCacheKey(sourceLanguage, targetLanguage, word)];
  // These are word-only guesses; callers MUST NOT give them priority over sentence evidence.
  if (!entry || !['chrome-translator','wiktionary+chrome-verified','wiktionary-entry-verified'].includes(entry.provenance)) return '';
  return String(entry.text || '');
}
function scheduleWordTranslationCacheSave() {
  if (wordTranslationCacheSaveTimer) return;
  wordTranslationCacheSaveTimer = setTimeout(async () => {
    wordTranslationCacheSaveTimer = 0;
    try {
      const cache = await ensureWordTranslationCache();
      const keys = Object.keys(cache);
      if (keys.length > WORD_TRANSLATION_CACHE_LIMIT) {
        keys.sort((a,b) => Number(cache[a]?.updatedAt || 0) - Number(cache[b]?.updatedAt || 0));
        for (const key of keys.slice(0, keys.length - WORD_TRANSLATION_CACHE_LIMIT)) delete cache[key];
      }
      await chrome.storage.local.set({ [WORD_TRANSLATION_CACHE_KEY]: cache });
    } catch (_) {}
  }, 900);
}
async function rememberWordTranslation(sourceLanguage, targetLanguage, word, translated, provenance = 'chrome-translator') {
  if (!lexicalSingleWord(word)) return;
  const text = String(translated || '').trim();
  if (!text) return;
  const cache = await ensureWordTranslationCache();
  cache[wordTranslationCacheKey(sourceLanguage, targetLanguage, word)] = {
    text,
    provenance,
    updatedAt: Date.now()
  };
  scheduleWordTranslationCacheSave();
}

function contextWordFingerprint(sourceContext, translatedContext) {
  const canonical = value => String(value || '').normalize('NFKC').replace(/[’‘]/g, "'")
    .replace(/\s+/g, ' ').trim();
  const source = canonical(sourceContext);
  const target = canonical(translatedContext);
  if (!source || !target) return '';
  const value = `${source}\u0000${target}`;
  let a = 2166136261, b = 0x811c9dc7;
  for (let i = 0; i < value.length; i++) {
    const ch = value.charCodeAt(i);
    a = Math.imul(a ^ ch, 16777619);
    b = Math.imul(b ^ (ch + i), 16777619);
  }
  return `${value.length}:${(a >>> 0).toString(36)}:${(b >>> 0).toString(36)}`;
}
function contextWordKey(sourceLanguage, targetLanguage, word, sourceContext, translatedContext, sourceWordIndex = null) {
  const fingerprint = contextWordFingerprint(sourceContext, translatedContext);
  if (!fingerprint || !lexicalSingleWord(word)) return '';
  const index = Number.isInteger(Number(sourceWordIndex)) && sourceWordIndex !== null ? Number(sourceWordIndex) : -1;
  return `${wordTranslationCacheKey(sourceLanguage, targetLanguage, word)}:${index}:${fingerprint}`;
}
async function ensureContextWordCache() {
  if (contextWordCache) return contextWordCache;
  try {
    const result = await chrome.storage.local.get(CONTEXT_WORD_CACHE_KEY);
    contextWordCache = result?.[CONTEXT_WORD_CACHE_KEY] && typeof result[CONTEXT_WORD_CACHE_KEY] === 'object'
      ? result[CONTEXT_WORD_CACHE_KEY] : {};
  } catch (_) { contextWordCache = {}; }
  return contextWordCache;
}
async function getContextWord(sourceLanguage, targetLanguage, word, sourceContext, translatedContext, sourceWordIndex = null) {
  const cache = await ensureContextWordCache();
  const key = contextWordKey(sourceLanguage, targetLanguage, word, sourceContext, translatedContext, sourceWordIndex);
  const value = key ? cache[key] : null;
  // Entries are tied to BOTH the original and translated subtitle, so edits or a new
  // translation automatically invalidate the old contextual suggestion.
  return value && typeof value.text === 'string' ? value : null;
}
function scheduleContextWordCacheSave() {
  if (contextWordCacheSaveTimer) return;
  contextWordCacheSaveTimer = setTimeout(async () => {
    contextWordCacheSaveTimer = 0;
    try {
      const cache = await ensureContextWordCache();
      const keys = Object.keys(cache);
      if (keys.length > CONTEXT_WORD_CACHE_LIMIT) {
        keys.sort((a,b) => Number(cache[a]?.updatedAt || 0) - Number(cache[b]?.updatedAt || 0));
        for (const key of keys.slice(0, keys.length - CONTEXT_WORD_CACHE_LIMIT)) delete cache[key];
      }
      await chrome.storage.local.set({ [CONTEXT_WORD_CACHE_KEY]: cache });
    } catch (_) {}
  }, 1500);
}
async function rememberContextWord(sourceLanguage, targetLanguage, word, sourceContext, translatedContext, index, text, alternatives = []) {
  const key = contextWordKey(sourceLanguage, targetLanguage, word, sourceContext, translatedContext, index);
  const clean = cleanVocabularyCandidateText(text);
  if (!key || !clean || vocabularyTranslationIsSourceEcho(word, clean, sourceLanguage, targetLanguage)) return;
  const cache = await ensureContextWordCache();
  cache[key] = {
    text: clean,
    alternatives: [...new Set(alternatives.map(cleanVocabularyCandidateText).filter(Boolean))].slice(0, 5),
    updatedAt: Date.now(),
    provenance: 'cue-aligned-suggestion'
  };
  scheduleContextWordCacheSave();
}

async function ensureContextOptionsCache() {
  if (contextOptionsCache) return contextOptionsCache;
  try {
    const stored = await chrome.storage.local.get(CONTEXT_OPTIONS_CACHE_KEY);
    contextOptionsCache = stored?.[CONTEXT_OPTIONS_CACHE_KEY] && typeof stored[CONTEXT_OPTIONS_CACHE_KEY] === 'object'
      ? stored[CONTEXT_OPTIONS_CACHE_KEY] : {};
  } catch (_) { contextOptionsCache = {}; }
  return contextOptionsCache;
}
async function cachedContextualOptions(key) {
  if (!key) return null;
  const entry = (await ensureContextOptionsCache())[key];
  if (!entry?.result?.ok) return null;
  if (entry.result.coreRevision !== VOCAB_CORE_REVISION) return null;
  // Recheck provisional suggestions more often; confidently matched results
  // can be reused after reload without another model/Translator round trip.
  const lifetime = entry.result.contextVerified ? 30 * 86400000 : 6 * 3600000;
  if (Date.now() - Number(entry.updatedAt || 0) > lifetime) return null;
  return { ...entry.result, cached:true, provenance:'cached-context-options' };
}
function scheduleContextOptionsCacheSave() {
  if (contextOptionsCacheSaveTimer) return;
  contextOptionsCacheSaveTimer = setTimeout(async () => {
    contextOptionsCacheSaveTimer = 0;
    try {
      const cache = await ensureContextOptionsCache();
      const keys = Object.keys(cache);
      if (keys.length > CONTEXT_OPTIONS_CACHE_LIMIT) {
        keys.sort((a,b) => Number(cache[a]?.updatedAt || 0) - Number(cache[b]?.updatedAt || 0));
        for (const key of keys.slice(0, keys.length - CONTEXT_OPTIONS_CACHE_LIMIT)) delete cache[key];
      }
      await chrome.storage.local.set({ [CONTEXT_OPTIONS_CACHE_KEY]: cache });
    } catch (_) {}
  }, 1200);
}
async function rememberContextualOptions(key, result) {
  if (!key || !result?.ok || !Array.isArray(result.options) || !result.options.length) return;
  const cache = await ensureContextOptionsCache();
  cache[key] = {updatedAt:Date.now(), result};
  scheduleContextOptionsCacheSave();
}

async function primeVocabularyWords(message) {
  let sourceLanguage = String(message.sourceLanguage || 'auto');
  const targetLanguage = String(message.targetLanguage || 'en');
  const sample = String(message.sample || '').trim();
  const pausedCue = Boolean(message.pausedCue);
  const pairs = (Array.isArray(message.cuePairs) ? message.cuePairs : [])
    .slice(0, pausedCue ? 1 : 1200).map(pair => ({
      source: String(pair?.source || '').trim().slice(0, 480),
      translated: String(pair?.translated || '').trim().slice(0, 480),
      words: Array.isArray(pair?.words)
        ? pair.words.slice(0, 32).map(word => String(word || '').trim().slice(0, 80)) : null
    })).filter(pair => pair.source && pair.translated);
  if (!pairs.length || !targetLanguage) return { ok:true, skipped:true, reason:'no-aligned-cue-pairs' };
  if (sourceLanguage === 'auto') {
    if (!sample) return { ok:true, skipped:true, reason:'source-undetected' };
    try { sourceLanguage = await detectLanguage(sample, String(message.sessionKey || 'vocab-prime')); }
    catch (_) { return { ok:true, skipped:true, reason:'source-undetected' }; }
  }
  if (!sourceLanguage || baseLanguageCode(sourceLanguage) === baseLanguageCode(targetLanguage)) return { ok:true, skipped:true, reason:'same-language' };
  // Include the entire bounded cue pair: a long cue can otherwise collide with
  // another cue sharing its first 240 characters and suppress its refinement.
  const jobKey = `${baseLanguageCode(sourceLanguage)}>${baseLanguageCode(targetLanguage)}:${String(message.trackKey || pairs.slice(0,2).map(p=>p.source).join('|'))}`;
  const pauseSession = pausedCue ? String(message.sessionKey || 'paused-vocab') : '';
  if (pauseSession) {
    latestPausedPrimeBySession.set(pauseSession, jobKey);
    while (latestPausedPrimeBySession.size > 128)
      latestPausedPrimeBySession.delete(latestPausedPrimeBySession.keys().next().value);
  }
  const stale = () => Boolean(pauseSession && latestPausedPrimeBySession.get(pauseSession) !== jobKey);
  if (vocabPrimeJobs.has(jobKey)) return { ok:true, started:false, alreadyRunning:true };
  // Pretranslate by aligned SENTENCE, not isolated word. The previous background pass
  // translated 5,000 disconnected words and persisted wrong guesses as authoritative.
  // One cue-level prompt supplies context to all its words, and candidates must be
  // attested in the translated cue (including ordinary inflections/contractions).
  const run = async () => {
    if (stale()) return;
    // Prime a small, bounded window of unambiguous offline word meanings first.
    // This works even if the optional Chrome language model is unavailable, and
    // doesn't send words to a third-party service or stall subtitle rendering.
    if (typeof OpenSubDictionary !== 'undefined') {
      let inspected = 0;
      for (const pair of pairs.slice(0, 12)) {
        if (stale()) return;
        const words = pair.words || (pair.source.match(/[\p{L}\p{M}]+(?:['’][\p{L}\p{M}]+)*/gu) || []).slice(0, 16);
        for (let index = 0; index < words.length && inspected < 80; index++) {
          if (stale()) return;
          inspected++;
          try {
            const senses = await OpenSubDictionary.lookup(words[index], sourceLanguage, targetLanguage, index);
            const contextMatches = [...new Map(senses.filter(item =>
              vocabularyLiteralPhraseInContext(item.text, pair.translated))
              .map(item => [normalizedCacheWord(item.text), item])).values()];
            if (contextMatches.length === 1 && !(
              normalizedVocabularyTokens(words[index])[0]?.length <= 3 &&
              await forwardCueNeighborOwnsSense(contextMatches[0].text, words[index],
                sourceLanguage, targetLanguage, pair.source, index)))
              await rememberContextWord(sourceLanguage, targetLanguage,
                words[index], pair.source, pair.translated, index, contextMatches[0].text);
          } catch (_) {}
          if (inspected % 8 === 0) await new Promise(resolve => setTimeout(resolve, 20));
        }
        if (inspected >= 80) break;
      }
    }
    let model = null;
    if (stale()) return;
    try { model = await getVocabularyLanguageModel(sourceLanguage, targetLanguage); } catch (_) {}
    if (!model) return;
    let preparedWords = 0;
    let processedCues = 0;
    for (const pair of pairs) {
      if (stale()) return;
      if (preparedWords >= 5000) break;
      const words = pair.words || (pair.source.match(/[\p{L}\p{M}]+(?:['’][\p{L}\p{M}]+)*/gu) || []).slice(0, 32);
      if (!words.length) continue;
      try {
        const prompt = [
          'Align individual words in these two matching subtitle sentences.',
          `Source language ${sourceLanguage}; target language ${targetLanguage}.`,
          `SOURCE: ${pair.source}`,
          `TRANSLATION: ${pair.translated}`,
          `Source words numbered from zero: ${words.map((word,index) => `${index}:${word}`).join(' | ')}`,
          'Return ONLY JSON: {"words":[{"index":0,"meaning":"...","alternatives":["..."]}]} for every word you can align.',
          'meaning is the translation OF THAT WORD in this sentence, NOT of any neighboring word.',
          'Prefer the matching target subtitle word (or its lemma): good for gut; that for das in that\'s; wait for warte in waiting.',
          'If its meaning is not identifiable from this subtitle, omit that source index. Give 0-3 genuine alternate senses, not guessed neighbors.'
        ].join('\n');
        const raw = String(await promptVocabularyModel(model, prompt) || '');
        const json = raw.replace(/```(?:json)?/gi, '').replace(/```/g, '').match(/\{[\s\S]*\}/)?.[0] || '';
        const response = JSON.parse(json);
        if (stale()) return;
        for (const item of (Array.isArray(response?.words) ? response.words : []).slice(0, words.length)) {
          const index = Number(item?.index);
          if (!Number.isInteger(index) || index < 0 || index >= words.length) continue;
          const meaning = cleanVocabularyCandidateText(item?.meaning);
          if (!meaning || !vocabularyPhraseOccursInContext(meaning, pair.translated)) continue;
          // A two/three-letter source word is often a preposition, article or
          // inflection. A model must not assign the neighboring noun's English
          // word to it just because that word occurs somewhere in the cue.
          if (normalizedVocabularyTokens(words[index])[0]?.length <= 3) {
            const senses = typeof OpenSubDictionary !== 'undefined'
              ? await OpenSubDictionary.lookup(words[index], sourceLanguage, targetLanguage, index).catch(() => []) : [];
            if (!senses.some(sense => vocabularyLiteralPhraseInContext(sense.text, meaning)) ||
                await forwardCueNeighborOwnsSense(meaning, words[index], sourceLanguage,
                  targetLanguage, pair.source, index)) continue;
          }
          await rememberContextWord(sourceLanguage, targetLanguage, words[index], pair.source,
            pair.translated, index, meaning, Array.isArray(item.alternatives) ? item.alternatives : []);
          preparedWords++;
        }
      } catch (error) {
        if (isGenericBuiltInAiFailure(error)) {
          try { vocabLanguageModels.delete(`${baseLanguageCode(sourceLanguage)}->${baseLanguageCode(targetLanguage)}`);
            model?.destroy?.(); model = await getVocabularyLanguageModel(sourceLanguage, targetLanguage); }
          catch (_) { break; }
          if (!model) break;
        }
      }
      processedCues++;
      // Low-priority, bounded background work: keep player updates responsive.
      if (processedCues % 2 === 0) await new Promise(resolve => setTimeout(resolve, 50));
    }
  };
  const job = vocabPrimeQueue.then(run).catch(() => {}).finally(() => vocabPrimeJobs.delete(jobKey));
  vocabPrimeQueue = job;
  vocabPrimeJobs.set(jobKey, job);
  return { ok:true, started:true, mode:'cue-context-aligned', cueCount:pairs.length, sourceLanguage, targetLanguage };
}

function createOpenSubBackupBlobUrl(text) {
  const blob = new Blob([String(text || '')], { type: 'application/json;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  openSubBackupBlobUrls.add(url);
  setTimeout(() => {
    if (!openSubBackupBlobUrls.has(url)) return;
    openSubBackupBlobUrls.delete(url);
    try { URL.revokeObjectURL(url); } catch (_) {}
  }, 120000);
  return url;
}

function revokeOpenSubBackupBlobUrl(url) {
  const value = String(url || '');
  if (!value) return;
  openSubBackupBlobUrls.delete(value);
  try { URL.revokeObjectURL(value); } catch (_) {}
}

const detectedLanguages = new Map();
let detectorPromise = null;

function errorText(error) {
  const name = String(error?.name || '').trim();
  const message = String(error?.message || error || '').trim();
  return name && message && !message.startsWith(`${name}:`) ? `${name}: ${message}` : (message || name || 'Unknown error');
}

function isGenericBuiltInAiFailure(error) {
  const text = errorText(error);
  return /Other generic failures occurred|UnknownError/i.test(text);
}

function stageError(stage, error, extra = {}) {
  const wrapped = new Error(errorText(error));
  wrapped.stage = stage;
  wrapped.causeName = String(error?.name || '');
  Object.assign(wrapped, extra);
  return wrapped;
}

async function getDetector() {
  if (!('LanguageDetector' in self)) throw new Error('Chrome Language Detector API is unavailable.');
  if (!detectorPromise) detectorPromise = LanguageDetector.create();
  return detectorPromise;
}

async function resetDetector(detector = null) {
  try { detector?.destroy?.(); } catch (_) {}
  detectorPromise = null;
}

async function detectLanguage(text, sessionKey) {
  if (detectedLanguages.has(sessionKey)) return detectedLanguages.get(sessionKey);
  const sample = String(text || '').slice(0, 4000);
  let lastError = null;

  // A Chrome built-in-AI service crash can poison an existing detector instance. Retry once
  // with a fresh detector so a transient service failure does not break the whole live session.
  for (let attempt = 0; attempt < 2; attempt++) {
    let detector = null;
    try {
      detector = await getDetector();
      const results = await detector.detect(sample);
      const language = results?.[0]?.detectedLanguage;
      if (!language) throw new Error('Could not detect the live caption language.');
      detectedLanguages.set(sessionKey, language);
      return language;
    } catch (error) {
      lastError = error;
      if (attempt === 0 && isGenericBuiltInAiFailure(error)) {
        await resetDetector(detector);
        continue;
      }
      throw stageError('language-detection', error);
    }
  }
  throw stageError('language-detection', lastError || new Error('Language detection failed.'));
}

function translatorKey(sourceLanguage, targetLanguage) {
  return `${sourceLanguage}->${targetLanguage}`;
}

function evictTranslator(key, translator = null) {
  const current = translators.get(key);
  if (!translator || current === translator) translators.delete(key);
  try { (translator || current)?.destroy?.(); } catch (_) {}
}

async function createTranslator(sourceLanguage, targetLanguage) {
  if (!('Translator' in self)) throw new Error('Chrome Translator API is unavailable in the background translation document.');
  const availability = await Translator.availability({ sourceLanguage, targetLanguage });
  if (availability === 'unavailable') throw new Error(`Chrome does not support ${sourceLanguage} → ${targetLanguage} on this computer.`);
  try {
    return await Translator.create({ sourceLanguage, targetLanguage });
  } catch (error) {
    // If a language pack still needs first-use preparation, an offscreen document may not have
    // user activation. The popup primes known language pairs when the user presses Start Live.
    if ((availability === 'downloadable' || availability === 'downloading') && /NotAllowedError|user activation|activation/i.test(errorText(error))) {
      const e = new Error(`Chrome needs to prepare the ${sourceLanguage} → ${targetLanguage} language pack. Stop Live, then press Start live translation again so OpenSub can prepare it from the popup.`);
      e.stage = 'translator-create';
      e.availability = availability;
      throw e;
    }
    throw stageError('translator-create', error, { availability });
  }
}

async function getTranslator(sourceLanguage, targetLanguage) {
  const key = translatorKey(sourceLanguage, targetLanguage);
  if (translators.has(key)) return translators.get(key);
  const translator = await createTranslator(sourceLanguage, targetLanguage);
  translators.set(key, translator);
  return translator;
}

async function translateWithRecovery(text, sourceLanguage, targetLanguage) {
  const key = translatorKey(sourceLanguage, targetLanguage);
  let translator = await getTranslator(sourceLanguage, targetLanguage);
  try {
    return await translator.translate(text);
  } catch (error) {
    if (!isGenericBuiltInAiFailure(error)) throw stageError('translate', error);

    // Chromium documents that a TranslateKit crash can leave the current Translator unusable
    // while a newly-created Translator works. Evict the poisoned instance and retry once.
    evictTranslator(key, translator);
    await new Promise(resolve => setTimeout(resolve, 80));

    translator = await getTranslator(sourceLanguage, targetLanguage);
    try {
      return await translator.translate(text);
    } catch (retryError) {
      if (isGenericBuiltInAiFailure(retryError)) evictTranslator(key, translator);
      throw stageError('translate-retry', retryError);
    }
  }
}


const vocabLanguageModels = new Map();
const vocabPrewarmPromises = new Map();
const vocabWarmedModels = new Set();
const VOCAB_AI_LANGUAGES = new Set(['en','de','es','fr','ja']);

function baseLanguageCode(code) {
  const value = String(code || '').trim().replace(/_/g, '-').toLowerCase();
  // The dictionary index has *separate* zh-en and zh-Hant-en packs. Losing
  // the script subtag silently routes Traditional Chinese to Simplified shards.
  if (/^zh-(?:hant|tw|hk|mo)(?:-|$)/.test(value)) return 'zh-Hant';
  return value ? value.split('-')[0] : '';
}

function cleanVocabularyCandidateText(value) {
  let text = String(value || '')
    .replace(/\*\*/g, '')
    .replace(/^\s*(?:translation|english|german|spanish|french|japanese)\s*[:=-]\s*/i, '')
    .replace(/^[-–—•\s"'“”‘’`]+|[-–—•\s"'“”‘’`]+$/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!text) return '';
  // Parentheses that only wrap a dictionary equivalent are annotation syntax,
  // not part of its lexical meaning: (have) and have are identical evidence.
  // Preserve internal hyphens and apostrophes; don't strip meaningful words.
  while (/^\((?:[^()]|\([^()]*\))*\)$/u.test(text)) text = text.slice(1, -1).trim();
  // Raw wiki templates and explanatory prose are not standalone translations.
  if (/[{}<>\[\]]/u.test(text) || /^(?:used with|alternative form of|inflection of|archaic form of|plural form of)\b/iu.test(text))
    return '';
  // Wiktionary often appends an optional object to infinitives:
  // "to help (someone)" and "help" are the same verb sense, not two votes.
  text = text.replace(/\s+\((?:someone|somebody|something|sb\.?|sth\.?|one)\)\s*$/iu, '').trim();
  if (!text) return '';

  // Reject a common small-model artifact where it emits an unfinished prefix and then
  // the real word, e.g. "bl blew". Only strip consonant-only prefixes so valid phrases
  // such as "an answer" are left alone.
  const bits = text.split(' ');
  if (bits.length >= 2) {
    const a = bits[0].toLocaleLowerCase();
    const b = bits[1].toLocaleLowerCase();
    if (a.length <= 3 && !/[aeiouyäöüàáâãåæèéêëìíîïòóôõøùúûü]/i.test(a) && b.startsWith(a)) {
      bits.shift();
      text = bits.join(' ');
    }
  }
  const collapsed = [];
  for (const bit of text.split(' ')) {
    if (collapsed.length && collapsed[collapsed.length - 1].toLocaleLowerCase() === bit.toLocaleLowerCase()) continue;
    collapsed.push(bit);
  }
  return collapsed.join(' ').trim();
}

function uniqueCandidateOptions(items, sourceWord = '', sourceLanguage = '', targetLanguage = '') {
  const seen = new Set();
  const out = [];
  const sourceKey = String(sourceWord || '').normalize('NFKC').toLocaleLowerCase();
  const differentLanguages = baseLanguageCode(sourceLanguage) && baseLanguageCode(targetLanguage)
    && baseLanguageCode(sourceLanguage) !== baseLanguageCode(targetLanguage);
  for (const item of items || []) {
    const text = cleanVocabularyCandidateText(item?.text);
    if (!text) continue;
    const key = text.normalize('NFKC').toLocaleLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    // Preserve provenance/verification metadata so real dictionary senses do not lose their
    // trusted-source status when they are merged with model/context candidates.
    out.push({ ...item, text, label: String(item?.label || 'Alternative') });
  }
  // If the model simply echoed the source word between different languages, prefer any
  // real translation that was also returned. Keep the echo only as a last resort.
  if (differentLanguages && out.length > 1) {
    const filtered = out.filter(item => item.text.normalize('NFKC').toLocaleLowerCase() !== sourceKey);
    if (filtered.length) return filtered.slice(0, 24);
  }
  return out.slice(0, 24);
}

function contextPositionHints(word, sourceContext, translatedContext) {
  const source = String(sourceContext || '').trim();
  const target = String(translatedContext || '').trim();
  if (!source || !target) return [];
  const tokens = value => String(value || '').match(/[\p{L}\p{N}]+(?:['’][\p{L}\p{N}]+)*/gu) || [];
  const src = tokens(source), dst = tokens(target);
  if (!src.length || !dst.length) return [];
  const needle = String(word || '').normalize('NFKD').replace(/\p{M}+/gu, '').toLocaleLowerCase();
  const idx = src.findIndex(t => t.normalize('NFKD').replace(/\p{M}+/gu, '').toLocaleLowerCase() === needle);
  if (idx < 0) return [];
  const center = src.length <= 1 ? 0 : Math.round((idx / (src.length - 1)) * (dst.length - 1));
  const hints = [];
  for (const off of [0, -1, 1]) {
    const t = dst[center + off];
    if (t && t.length <= 40) hints.push({ text: t, label: 'Context hint' });
  }
  return hints;
}

function parseVocabularyModelResponse(text) {
  const raw = String(text || '').replace(/```(?:json)?/gi, '').replace(/```/g, '').trim();
  let parsed = null;
  const block = raw.match(/\{[\s\S]*\}/);
  if (block) {
    try { parsed = JSON.parse(block[0]); } catch (_) {}
  }
  if (!parsed) {
    const lines = raw.split(/\n+/);
    parsed = {};
    for (const line of lines) {
      const m = line.match(/^\s*(context|standard|common|alternatives?|aligned|translated_span)\s*[:=-]\s*(.+)$/i);
      if (m) parsed[m[1].toLowerCase()] = m[2].trim();
    }
  }
  const out = [];
  const context = parsed?.context || parsed?.inContext || parsed?.contextual;
  const standard = parsed?.standard || parsed?.common || parsed?.base;
  if (context) out.push({ text: String(context), label: 'In context' });
  if (standard) out.push({ text: String(standard), label: 'Common / base' });
  const altRaw = parsed?.alternatives || parsed?.alternative || parsed?.alts || [];
  const alts = Array.isArray(altRaw) ? altRaw : String(altRaw || '').split(/[|,;]/);
  for (const alt of alts) if (String(alt || '').trim()) out.push({ text: String(alt).trim(), label: 'Alternative' });
  return {
    options: out,
    alignedText: String(parsed?.aligned || parsed?.translated_span || parsed?.translatedSpan || '').trim()
  };
}

function parseVocabularyValidationResponse(text, candidateCount) {
  const raw = String(text || '').replace(/```(?:json)?/gi, '').replace(/```/g, '').trim();
  const block = raw.match(/\{[\s\S]*\}/);
  if (!block) return null;
  let parsed;
  try { parsed = JSON.parse(block[0]); } catch (_) { return null; }
  const validRaw = Array.isArray(parsed.valid_indices) ? parsed.valid_indices : Array.isArray(parsed.valid) ? parsed.valid : [];
  const validIndices = [...new Set(validRaw.map(Number).filter(n => Number.isInteger(n) && n >= 0 && n < candidateCount))];
  const bestIndex = Number.isInteger(Number(parsed.best_index)) ? Number(parsed.best_index) : -1;
  return {
    validIndices,
    bestIndex: validIndices.includes(bestIndex) ? bestIndex : (validIndices[0] ?? -1),
    alignedText: String(parsed.aligned || parsed.translated_span || '').trim()
  };
}

async function verifyVocabularyCandidates(model, candidates, { word, sourceLanguage, targetLanguage, sourceContext, translatedContext }) {
  if (!model || !candidates.length) return null;
  const candidateLines = candidates.map((item, index) => `${index}: ${item.text}`).join('\n');
  const prompt = [
    'You are a strict bilingual vocabulary validator. Validate translations for ONE exact selected source-language word.',
    `Source language: ${sourceLanguage}. Target language: ${targetLanguage}.`,
    `Selected word exactly as written: ${word}`,
    sourceContext ? `Source sentence/context: ${sourceContext}` : '',
    translatedContext ? `Existing translated subtitle/context (may contain errors): ${translatedContext}` : '',
    'Candidate translations:', candidateLines,
    'Return ONLY JSON: {"valid_indices":[...],"best_index":N,"aligned":"..."}.',
    'A valid candidate MUST be a genuine translation of the selected word itself in at least one normal dictionary sense (including a normal sense of its lemma/inflected form). Reject translations of neighboring words, a larger clause, or unrelated words.',
    'Do NOT reject a legitimate dictionary meaning merely because a different sense is used in this sentence. Context controls best_index, not whether a genuine dictionary sense is allowed in valid_indices.',
    'best_index must be the best VALID candidate for this exact occurrence. If none are valid, use -1 and an empty valid_indices array.',
    'aligned is optional: copy the shortest exact target-language span from the existing translated subtitle that corresponds ONLY to the selected word. If you cannot isolate it confidently, return an empty string.',
    'Examples: German ich -> I is valid; "to say" is invalid. German offen -> open is the normal base translation and must be valid; open-minded must not displace it. German wird -> becomes may remain a legitimate direct meaning even when will is best in a future-tense sentence. Never remove the supplied direct/known counterpart merely because a contextual synonym is preferred.',
    'Do not rewrite candidate text. Select by index only.'
  ].filter(Boolean).join('\n');
  try {
    const result = await promptVocabularyModel(model, prompt);
    return parseVocabularyValidationResponse(result, candidates.length);
  } catch (_) {
    return null;
  }
}

async function getVocabularyLanguageModel(sourceLanguage, targetLanguage) {
  if (!('LanguageModel' in self)) return null;
  const source = baseLanguageCode(sourceLanguage);
  const target = baseLanguageCode(targetLanguage);
  if (!VOCAB_AI_LANGUAGES.has(source) || !VOCAB_AI_LANGUAGES.has(target)) return null;
  const key = `${source}->${target}`;
  if (vocabLanguageModels.has(key)) return vocabLanguageModels.get(key);
  const languages = [...new Set(['en', source, target])];
  const options = {
    expectedInputs: [{ type: 'text', languages }],
    expectedOutputs: [{ type: 'text', languages: [...new Set(['en', target])] }]
  };
  const availability = await LanguageModel.availability(options);
  if (availability === 'unavailable') return null;
  try {
    const model = await LanguageModel.create(options);
    vocabLanguageModels.set(key, model);
    return model;
  } catch (_) {
    return null;
  }
}


async function prewarmVocabularyEngines(message) {
  let sourceLanguage = String(message.sourceLanguage || 'auto');
  const targetLanguage = String(message.targetLanguage || 'en');
  const sample = String(message.sample || '').trim();
  if (!targetLanguage) return { ok: true, skipped: true, reason: 'no-target' };
  if (sourceLanguage === 'auto') {
    if (!sample) return { ok: true, skipped: true, reason: 'no-source-sample' };
    try { sourceLanguage = await detectLanguage(sample, String(message.sessionKey || 'vocab-prewarm')); }
    catch (_) { return { ok: true, skipped: true, reason: 'source-undetected' }; }
  }
  if (!sourceLanguage || sourceLanguage === targetLanguage) return { ok: true, skipped: true, sourceLanguage, targetLanguage };
  const key = `${baseLanguageCode(sourceLanguage)}->${baseLanguageCode(targetLanguage)}`;
  if (vocabPrewarmPromises.has(key)) return vocabPrewarmPromises.get(key);

  const promise = (async () => {
    const result = { ok: true, sourceLanguage, targetLanguage, translator: false, contextModel: false };
    try {
      const translator = await getTranslator(sourceLanguage, targetLanguage);
      result.translator = Boolean(translator);
      if (sample) {
        // A single lexical token is enough to keep Chromium's Translator service hot without
        // repeatedly translating a whole subtitle fragment in the background.
        const warmToken = sample.match(/[\p{L}\p{M}]+/u)?.[0] || sample.slice(0, 16);
        try { await translator.translate(warmToken); } catch (_) {}
      }
    } catch (_) {}
    try {
      const model = await getVocabularyLanguageModel(sourceLanguage, targetLanguage);
      result.contextModel = Boolean(model);
      if (model) {
        const lastTouch = Number(vocabModelLastTouch.get(key) || 0);
        // Touch the model periodically, not just once per object lifetime. Chromium can let
        // the underlying built-in-AI service cool down while the JS model object survives.
        if (!vocabWarmedModels.has(key) || Date.now() - lastTouch > 30000) {
          try {
            await promptVocabularyModel(model, 'Reply with exactly: OK');
            vocabWarmedModels.add(key);
            vocabModelLastTouch.set(key, Date.now());
          } catch (_) {}
        }
      }
    } catch (_) {}
    return result;
  })().finally(() => vocabPrewarmPromises.delete(key));

  vocabPrewarmPromises.set(key, promise);
  return promise;
}



// These are language-section headings on English Wiktionary, not UI names.
// All 39 selectable study languages are represented (English included).
// Wiktionary/DBnary/Kaikki share upstream authorship and count as ONE
// publisher even where this live reference provides additional lexical forms.
const WIKTIONARY_LANGUAGE_NAMES = {
  ar:'Arabic', bg:'Bulgarian', bn:'Bengali', cs:'Czech', da:'Danish',
  de:'German', el:'Greek', en:'English', es:'Spanish', fi:'Finnish',
  fr:'French', he:'Hebrew', hi:'Hindi', hr:'Croatian', hu:'Hungarian',
  id:'Indonesian', it:'Italian', ja:'Japanese', kn:'Kannada',
  ko:'Korean', lt:'Lithuanian', mr:'Marathi', nl:'Dutch',
  no:'Norwegian', pl:'Polish', pt:'Portuguese', ro:'Romanian',
  ru:'Russian', sk:'Slovak', sl:'Slovene', sv:'Swedish',
  ta:'Tamil', te:'Telugu', th:'Thai', tr:'Turkish',
  uk:'Ukrainian', vi:'Vietnamese', zh:'Chinese', 'zh-Hant':'Chinese'
};
const wiktionaryVocabularyCache = new Map();
// Only bounded, non-sensitive lookup status is retained for troubleshooting.
const wiktionaryVocabularyStatus = new Map();
function setWiktionaryVocabularyStatus(key, status) {
  if (wiktionaryVocabularyStatus.has(key)) wiktionaryVocabularyStatus.delete(key);
  wiktionaryVocabularyStatus.set(key, status);
  while (wiktionaryVocabularyStatus.size > 240)
    wiktionaryVocabularyStatus.delete(wiktionaryVocabularyStatus.keys().next().value);
}

function stripWiktionaryMarkup(raw) {
  let text = String(raw || '');
  text = text.replace(/<!--.*?-->/g, ' ')
    .replace(/<ref\b[^>]*>[\s\S]*?<\/ref>/gi, ' ')
    .replace(/<ref\b[^>]*\/\s*>/gi, ' ')
    .replace(/\{\{(?:lb|label|qualifier|q|sense|gloss)\|[^{}]*\}\}/gi, ' ')
    .replace(/\{\{[^{}]*\}\}/g, ' ')
    .replace(/\[\[([^\]|]+)\|([^\]]+)\]\]/g, '$2')
    .replace(/\[\[([^\]]+)\]\]/g, '$1')
    .replace(/'{2,}/g, '')
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return text.replace(/^[-–—:;,\.\s]+|[-–—:;,\.\s]+$/g, '').trim();
}

function wiktionaryGlossVariants(raw) {
  const text = stripWiktionaryMarkup(raw);
  if (!text) return [];
  // Non-lemma/form-of lines are handled separately so their lemma can be looked up. They are
  // not useful English meanings by themselves.
  if (/\b(?:inflection|form|plural|singular|participle|comparative|superlative|declension|conjugation)\s+of\b/i.test(text)) return [];

  // Drop explanatory tails, but preserve semicolon/comma-separated dictionary equivalents.
  const head = text.split(/\s+[—–]\s+|\s*:\s+(?=[A-Za-z])/)[0].trim();
  if (!head) return [];
  let pieces = head.split(/\s*;\s*|\s*,\s*/).map(v => v.trim()).filter(Boolean);
  if (!pieces.length) pieces = [head];

  const out = [];
  const seen = new Set();
  for (let piece of pieces) {
    piece = piece.replace(/^\(?\s*(?:literally|figuratively|especially|chiefly|usually|also)\s*\)?\s*/i, '').trim();
    piece = piece.replace(/^[-–—:;,\.\s]+|[-–—:;,\.\s]+$/g, '').trim();
    if (!piece || piece.length > 70 || piece.split(/\s+/).length > 8) continue;
    const key = normalizedCacheWord(piece);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(piece);
  }
  return out;
}

function stripWiktionaryGloss(raw) {
  return wiktionaryGlossVariants(raw)[0] || '';
}

function wiktionaryLanguageSection(wiki, languageName) {
  // Previous regex allowed its '$' alternative to match directly after the
  // language heading, returning an empty section for a perfectly valid page.
  // Parse only level-two headers, retaining every level-three part-of-speech
  // section until the NEXT language. Works with CRLF and spaced headings.
  const wanted = String(languageName || '').trim().toLocaleLowerCase();
  let active = false;
  const collected = [];
  for (const line of String(wiki || '').split(/\r?\n/)) {
    const heading = line.match(/^==\s*([^=\r\n]+?)\s*==\s*$/);
    if (heading) {
      if (active) break;
      active = heading[1].trim().toLocaleLowerCase() === wanted;
      continue;
    }
    if (active) collected.push(line);
  }
  return collected.join('\n').trim();
}

function wiktionaryFormLemmas(section, sourceCode) {
  const out = [];
  const seen = new Set();
  const add = value => {
    const lemma = String(value || '').replace(/\[\[|\]\]/g, '').split('|').pop().trim();
    if (!lexicalSingleWord(lemma)) return;
    const key = normalizedCacheWord(lemma);
    if (!key || seen.has(key)) return;
    seen.add(key);
    out.push(lemma);
  };
  const code = String(sourceCode || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const templateRx = new RegExp(`\\{\\{(?:inflection of|infl of|form of|verb form of|noun form of|adj form of|comparative of|superlative of|participle of|plural of)\\|${code}\\|([^|{}]+)`, 'gi');
  let m;
  while ((m = templateRx.exec(section))) add(m[1]);

  // Some entries render form information as ordinary linked text rather than a generic template.
  for (const line of String(section || '').split(/\r?\n/)) {
    if (!/^#(?![#*:])\s+/.test(line)) continue;
    const plain = stripWiktionaryMarkup(line.replace(/^#\s+/, ''));
    if (!/\b(?:of|form of)\b/i.test(plain)) continue;
    const linkMatches = [...line.matchAll(/\[\[([^\]|#]+)(?:#[^\]|]+)?(?:\|[^\]]+)?\]\]/g)];
    if (linkMatches.length) add(linkMatches[linkMatches.length - 1][1]);
  }
  return out.slice(0, 3);
}

async function wiktionaryVocabularyCandidates(word, sourceLanguage, targetLanguage) {
  // English Wiktionary writes its foreign-language definitions/glosses in English, so use it
  // when English is the requested target. Exact entry senses are trusted dictionary evidence;
  // inflected words can additionally inherit senses from a lemma explicitly linked by Wiktionary.
  if (baseLanguageCode(targetLanguage) !== 'en') return [];
  const source = baseLanguageCode(sourceLanguage);
  const languageName = WIKTIONARY_LANGUAGE_NAMES[source];
  if (!languageName || !lexicalSingleWord(word)) return [];
  const key = `${source}|${normalizedCacheWord(word)}`;
  if (wiktionaryVocabularyCache.has(key)) return wiktionaryVocabularyCache.get(key);
  setWiktionaryVocabularyStatus(key, 'checking');
  const promise = (async () => {
    const fetchSection = async term => {
      const url = new URL('https://en.wiktionary.org/w/api.php');
      url.searchParams.set('action', 'parse');
      url.searchParams.set('format', 'json');
      url.searchParams.set('formatversion', '2');
      url.searchParams.set('prop', 'wikitext');
      url.searchParams.set('page', term);
      url.searchParams.set('origin', '*');
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 3200);
      try {
        const response = await fetch(url.toString(), { signal: controller.signal, cache: 'force-cache' });
        if (!response.ok) {
          setWiktionaryVocabularyStatus(key, `http-${response.status}`);
          return '';
        }
        const data = await response.json();
        if (data?.error || !data?.parse?.wikitext) {
          setWiktionaryVocabularyStatus(key, data?.error ? 'missing-page' : 'missing-wikitext');
          return '';
        }
        const section = wiktionaryLanguageSection(String(data.parse.wikitext), languageName);
        if (!section) setWiktionaryVocabularyStatus(key, 'missing-language-section');
        return section;
      } catch (_) {
        setWiktionaryVocabularyStatus(key, 'network-error');
        return '';
      } finally {
        clearTimeout(timer);
      }
    };

    const out = [];
    const seen = new Set();
    const addDefinitionLines = (section, dictionaryEvidence, lemma = '') => {
      for (const line of String(section || '').split(/\r?\n/)) {
        // One # is a definition; ## is a nested sense/example and #: is an example.
        if (!/^#(?![#*:])\s+/.test(line)) continue;
        for (const gloss of wiktionaryGlossVariants(line.replace(/^#\s+/, ''))) {
          const norm = normalizedCacheWord(gloss);
          if (!norm || seen.has(norm)) continue;
          seen.add(norm);
          out.push({
            text: gloss,
            label: lemma ? `Dictionary · ${lemma}` : 'Dictionary',
            dictionaryEvidence,
            dictionaryLemma: lemma || ''
          });
          if (out.length >= 48) return;
        }
      }
    };

    const section = await fetchSection(word);
    if (!section) return [];
    addDefinitionLines(section, 'wiktionary-entry');

    // Inflected/non-lemma forms such as German "wird" explicitly point to their lemma. Pulling
    // that exact lemma's English definitions substantially increases legitimate alternatives
    // without asking the model to invent any new meanings.
    const lemmas = wiktionaryFormLemmas(section, source);
    for (const lemma of lemmas) {
      if (out.length >= 48) break;
      const lemmaSection = await fetchSection(lemma);
      if (lemmaSection) addDefinitionLines(lemmaSection, 'wiktionary-lemma', lemma);
    }
    setWiktionaryVocabularyStatus(key, out.length ? 'verified' : 'no-definitions');
    return out.slice(0, 48);
  })();
  // Network errors and missing pages must not become permanent "no second
  // dictionary" results for the rest of a viewing session. Retry negatives.
  wiktionaryVocabularyCache.set(key, promise);
  promise.then(entries => {
    if (!entries?.length) {
      const retryTimer = setTimeout(() => {
        if (wiktionaryVocabularyCache.get(key) === promise) wiktionaryVocabularyCache.delete(key);
      }, 15000);
      retryTimer?.unref?.(); // Node tests may exit; Chromium timers work unchanged.
    }
  }).catch(() => {
    if (wiktionaryVocabularyCache.get(key) === promise) wiktionaryVocabularyCache.delete(key);
  });
  return promise;
}

function normalizedVocabularyTokens(value) {
  return (String(value || '').normalize('NFKD').replace(/\p{M}+/gu).toLocaleLowerCase()
    .match(/[\p{L}\p{N}]+(?:['’][\p{L}\p{N}]+)*/gu) || []);
}
// The clickable words are constructed by Intl.Segmenter in content.js. The
// lookup side MUST use the same segmentation before interpreting the clicked
// index. Regex-only tokenization split "wir's" into two words and treated
// whole Japanese/Chinese sentences as one, silently shifting word ownership.
function vocabularySourceWordSegments(value,language='') {
  const text=String(value||'');
  try {
    return [...new Intl.Segmenter(language && language!=='auto' ? language : undefined,
      {granularity:'word'}).segment(text)].filter(item=>item.isWordLike)
      .map(item=>item.segment);
  } catch (_) {
    return text.match(/[\p{L}\p{N}][\p{L}\p{M}\p{N}'’\-]*/gu)||[];
  }
}
function vocabularySourceWordTokens(value,language='') {
  return vocabularySourceWordSegments(value,language).map(part=>
    normalizedVocabularyTokens(part).join(''));
}
// Expand only unambiguous English contractions in the TRANSLATED subtitle,
// leaving the source indices alone. "we're" contains "are", not "re".
// Deliberately leave "he's" alone: it can mean "he is" or "he has".
function vocabularyContextTokens(context) {
  const expanded=String(context || '')
    .replace(/\b(we|you|they)['’]re\b/giu, '$1 are')
    .replace(/\b(i)['’]m\b/giu, '$1 am')
    .replace(/\b(i|we|you|they)['’]ve\b/giu, '$1 have');
  // Target subtitles in Japanese/Chinese usually have no spaces. The old
  // fallback grouped the entire Han sentence into one token and declared
  // every legitimate dictionary word absent. Segment only scripts with a
  // reliable native word breaker; leave Korean josa matching unchanged.
  const cjkLanguage=/[\u3040-\u30ff]/u.test(expanded) ? 'ja' :
    /[\u3400-\u9fff]/u.test(expanded) ? 'zh' : '';
  if (cjkLanguage) return vocabularySourceWordTokens(expanded,cjkLanguage);
  return normalizedVocabularyTokens(expanded);
}
// Cellphone/cell phone and analogous split compounds are one *spelling* match,
// not two lexical sources. Limit this to a long whole word and exactly two
// component words of at least four letters, to avoid merging "at the", "in to",
// small function words or arbitrary overlapping substrings in any language.
function vocabularyCompoundSpellingMatch(needle, hay, at) {
  if (needle.length === 1 && needle[0].length >= 9 && at + 1 < hay.length) {
    return hay[at].length >= 4 && hay[at + 1].length >= 4 &&
      hay[at] + hay[at + 1] === needle[0];
  }
  if (needle.length === 2 && needle[0].length >= 4 && needle[1].length >= 4 &&
      needle[0].length + needle[1].length >= 9 && at < hay.length) {
    return hay[at] === needle[0] + needle[1];
  }
  return false;
}
function vocabularyKoreanParticleMatch(needle, hay) {
  // normalizedVocabularyTokens uses NFKD; recompose Hangul jamo so Unicode
  // Hangul syllable tests and particle boundaries remain meaningful.
  needle = String(needle || '').normalize('NFKC');
  hay = String(hay || '').normalize('NFKC');
  // A Korean headword can be followed by a subject/object/topic particle:
  // 물 + 을 => 물을. Require complete suffix equality at the word boundary;
  // arbitrary substrings must NOT be taken as a word alignment.
  if (!/^[가-힣]+$/u.test(needle) || !/^[가-힣]+$/u.test(hay) ||
      !hay.startsWith(needle) || hay === needle) return false;
  // Bare one-syllable grammatical particles are especially ambiguous.
  if (needle.length === 1 && /^(?:은|는|이|가|을|를|에|의|로|와|과|도|만)$/u.test(needle))
    return false;
  const rest=hay.slice(needle.length);
  return /^(?:은|는|이|가|을|를|에|의|로|와|과|도|만|에서|에게|으로|까지|부터|처럼|밖에|마다)$/u.test(rest);
}
function vocabularyLiteralPhraseInContext(phrase, context) {
  const needle = normalizedVocabularyTokens(phrase), hay = vocabularyContextTokens(context);
  if (!needle.length || !hay.length) return false;
  for (let i = 0; i < hay.length; i++) {
    if (i + needle.length <= hay.length && needle.every((term, index) =>
      hay[i + index] === term || vocabularyKoreanParticleMatch(term, hay[i + index]))) return true;
    if (vocabularyCompoundSpellingMatch(needle, hay, i)) return true;
  }
  return false;
}
function vocabularyTokenForms(token) {
  const value = String(token || '').toLocaleLowerCase();
  const forms = new Set([value]);
  // English has/have is an inflection, not a different dictionary sense.
  // Require complete token equality after inflection, never substring matches.
  if (value === 'has' || value === 'have') { forms.add('have'); forms.add('has'); }
  if (value.length >= 5) {
    if (value.endsWith('ing')) {
      const stem = value.slice(0,-3);
      forms.add(stem); forms.add(stem + 'e');
      if (stem.length > 2 && stem.at(-1) === stem.at(-2)) forms.add(stem.slice(0,-1));
    }
    if (value.endsWith('ied')) forms.add(value.slice(0,-3) + 'y');
    if (value.endsWith('ed')) { forms.add(value.slice(0,-2)); forms.add(value.slice(0,-1)); }
    if (value.endsWith('ies')) forms.add(value.slice(0,-3) + 'y');
    if (value.endsWith('er')) { forms.add(value.slice(0,-2)); forms.add(value.slice(0,-2) + 'e'); }
    if (value.endsWith('est')) forms.add(value.slice(0,-3));
    if (value.endsWith('es')) forms.add(value.slice(0,-2));
    if (value.endsWith('s')) forms.add(value.slice(0,-1));
  }
  return forms;
}
function vocabularyTargetTokensMatch(a, b) {
  const left = vocabularyTokenForms(a), right = vocabularyTokenForms(b);
  for (const form of left) if (right.has(form)) return true;
  return false;
}
function vocabularyPhraseOccurrences(phrase, context) {
  const needle = normalizedVocabularyTokens(phrase);
  const hay = vocabularyContextTokens(context);
  const out = [];
  if (!needle.length || !hay.length) return out;
  outer: for (let i = 0; i < hay.length; i++) {
    if (vocabularyCompoundSpellingMatch(needle, hay, i)) { out.push(i); continue; }
    if (i + needle.length > hay.length) continue;
    for (let j = 0; j < needle.length; j++) if (!vocabularyTargetTokensMatch(hay[i + j], needle[j]) &&
      !vocabularyKoreanParticleMatch(needle[j],hay[i + j])) continue outer;
    out.push(i);
  }
  return out;
}
// Extract the *actual* subtitle surface spelling for a lexically supported
// compound, instead of displaying "cellphone" as though those characters were
// present when the subtitle says "cell phone".
function vocabularySubtitleSurface(phrase, context) {
  if (!vocabularyLiteralPhraseInContext(phrase, context)) return '';
  const needle = normalizedVocabularyTokens(phrase), hay = normalizedVocabularyTokens(context);
  const locations = [...String(context || '').matchAll(/[\p{L}\p{N}]+/gu)];
  if (locations.length !== hay.length) return phrase;
  for (let i = 0; i < hay.length; i++) {
    let count = 0;
    if (i + needle.length <= hay.length && needle.every((part, j) =>
      hay[i + j] === part || vocabularyKoreanParticleMatch(part,hay[i + j]))) count = needle.length;
    else if (vocabularyCompoundSpellingMatch(needle, hay, i)) count = needle.length === 1 ? 2 : 1;
    if (count) {
      const first = locations[i], last = locations[i + count - 1];
      return String(context).slice(first.index, last.index + last[0].length);
    }
  }
  return phrase;
}

// The dictionary's lemma may be right while its displayed *form* is wrong:
// German "hat" -> English "has", even when a lexicon records "have". Only
// return an actual word from this subtitle, and only when the existing
// English inflection matcher recognizes it as the same lexical sense. Do not
// invent tense/person or translate unrelated words from the cue.
function vocabularySubtitleInflectedSurface(lemma, translatedContext, targetLanguage) {
  if (baseLanguageCode(targetLanguage) !== 'en') return '';
  const words = normalizedVocabularyTokens(lemma);
  if (words.length !== 1 || !words[0] || words[0].length < 3) return '';
  const hits = [...String(translatedContext || '').matchAll(/[\p{L}\p{M}]+/gu)];
  if (hits.some(hit => normalizedVocabularyTokens(hit[0])[0] === words[0])) return '';
  const forms = [...new Set(hits.map(hit => hit[0]).filter(hit => {
    const token = normalizedVocabularyTokens(hit)[0];
    return token && token !== words[0] && vocabularyTargetTokensMatch(token, words[0]);
  }))];
  return forms.length === 1 ? forms[0] : '';
}

function vocabularyPhraseOccursInContext(phrase, context) {
  return vocabularyPhraseOccurrences(phrase, context).length > 0;
}

// Keep the *word sense* stable across dictionary writing conventions. English
// Wiktionary often lists a bare verb as "to help" while FreeDict lists "help";
// those corroborate the same meaning, not two different translations.
function vocabularyConsensusSenseText(text, targetLanguage) {
  let clean = cleanVocabularyCandidateText(text);
  if (baseLanguageCode(targetLanguage) === 'en') {
    // English dictionary infinitive notation is not part of the translation.
    const match = clean.match(/^to\s+([\p{L}\p{M}]{3,})$/iu);
    if (match) clean = match[1];
  }
  return clean;
}
function vocabularyConsensusSenseKey(text, targetLanguage) {
  const clean = vocabularyConsensusSenseText(text, targetLanguage);
  let key = normalizedCacheWord(clean);
  // The display keeps the form chosen by the primary lexicon (contacts), but
  // Wiktionary's lemma (contact) can attest the same word. Require a single
  // sufficiently long English word; do not unify 'us', 'is', short function words
  // or unrelated multi-word phrases on a superficial suffix match.
  if (baseLanguageCode(targetLanguage) === 'en' && /^[a-z]{6,}s$/u.test(key) &&
      !/(?:ss|us|is|ous|ness)$/u.test(key)) key = key.slice(0, -1);
  return key;
}
function positivelyBoundSubtitleCandidates(verifiedGenerated,dictionaryCandidates,
  independentDictionaryCandidates,reverseCueCandidates,targetLanguage,neighborClaimed=new Set()) {
  const bound=new Set([...dictionaryCandidates,...independentDictionaryCandidates,
    ...reverseCueCandidates.filter(item=>item.exactSourceMatch)]
    .map(item=>vocabularyConsensusSenseKey(item.text,targetLanguage)));
  return verifiedGenerated.filter(item=>item.inSubtitle &&
    bound.has(vocabularyConsensusSenseKey(item.text,targetLanguage)) &&
    !neighborClaimed.has(normalizedCacheWord(item.text)));
}
function vocabularyPublisherFamily(item) {
  const evidence = String(item?.dictionaryEvidence || '').toLowerCase();
  const source = String(item?.dictionarySourceFamily || '').toLowerCase();
  // A two-hop route or reverse-derived English gloss is not an independent
  // direct dictionary, even if the underlying source happened to be FreeDict.
  if (['freedict-english-pivot','freedict-multibridge','reverse-derived-local','verified-mesh-bridge','superdictionary-reciprocal','ranked-concept-bridge'].includes(evidence)) return 'bridge';
  if (/wikdict|wiktionary|dbnary/.test(evidence + ' ' + source)) return 'wiktionary';
  if (/omw-synset|omw-wordnet/.test(evidence + ' ' + source)) return 'omw';
  if (/panlex/.test(evidence + ' ' + source)) return 'bridge';
  if (/apertium/.test(evidence + ' ' + source)) return 'apertium';
  if (/cc-cedict|cedict/.test(evidence + ' ' + source)) return 'cedict';
  if (evidence === 'offline-multibridge-check' || source === 'bridge-derived') return 'bridge';
  if (evidence === 'grammar-lexicon') return 'grammar';
  if (/freedict|dictionary|lexicon|bridge|pivot|reverse-derived/.test(evidence + ' ' + source)) return 'freedict';
  return 'offline';
}
// A second dictionary is useful only if it remains an INDEPENDENT vote. Do not
// count the cue translation, a model's alignment of that cue, and the same
// cue's pretranslation as three separate sources. FreeDict stays the baseline;
// a non-primary sense needs corroboration to displace it as the learning core.
function rankVocabularySenseConsensus({offline = [], reference = [], reciprocal = [], reverseCue = [], bridge = [],
  translatedContext = '', sourceContext = '', sourceWordIndex = null, sourceLanguage = '',
  targetLanguage = '', word = '', pretranslatedCue = null, modelStandard = '', isolated = ''} = {}) {
  const candidates = new Map();
  // Source dependence is tracked PER MEANING, never once for the whole
  // lookup. A WikDict gloss for an unrelated alternative cannot suppress
  // genuine FreeDict + Wiktionary consensus for the selected translation.
  const ensure = text => {
    const clean = vocabularyConsensusSenseText(text, targetLanguage);
    const key = vocabularyConsensusSenseKey(clean, targetLanguage);
    if (!key || clean.length > 120 || normalizedVocabularyTokens(clean).length > 8) return null;
    if (!candidates.has(key)) candidates.set(key, {
      text:clean, score:0, offline:false, wiktionary:false,
      offlineRank:-1, wiktionaryRank:-1, reciprocalRank:-1, reciprocal:false,
      subtitle:false, cueAlignment:false, isolated:false,
      offlineFamilies:new Set(), wiktionaryIndependent:false, reverseCueDirect:false,
      bridgePivots:new Set(), bridgeConfirmed:false,
      backboneSeen:false, backboneCertified:false, backboneDirect:false,
      backboneAgreement:0, backbonePhase:0, backboneSupporting:false
    });
    return candidates.get(key);
  };
  offline.slice(0, 64).forEach((item, index) => {
    const vote = ensure(item?.text);
    if (!vote) return;
    vote.lemmaRecovered ||= Boolean(item?.dictionaryLemma);
    const family = vocabularyPublisherFamily(item);
    if (vote.offline) {
      if (item.bridgeBackConfirmed && !vote.bridgeCycleConfirmed) {
        vote.bridgeCycleConfirmed = true;
        vote.score += 1.1;
      }
      // A precompiled graph agrees with an existing direct lexical sense,
      // but it is NOT an additional independent dictionary family.
      if (family === 'bridge' && ['superdictionary-reciprocal','verified-mesh-bridge']
          .includes(item.dictionaryEvidence)) {
        vote.backboneSeen = true;
        vote.backboneDirect ||= Boolean(item.meshDirect);
        vote.backbonePhase = Math.max(vote.backbonePhase, Number(item.meshPhase) || 0);
        vote.backboneAgreement = Math.max(vote.backboneAgreement, Number(item.meshAgreement) || 0);
        vote.backboneCertified ||= Boolean(item.meshPrecomputed &&
          Number(item.meshAgreement) >= 2 && Number(item.meshFamilyMask) > 0);
      }
      if (!vote.offlineFamilies.has(family)) {
        vote.offlineFamilies.add(family);
        if (['wiktionary','freedict','apertium','cedict','omw'].includes(family)) vote.score += 1.6;
      }
      return;
    }
    vote.offline = true;
    vote.bridgeCycleConfirmed = Boolean(item.bridgeBackConfirmed);
    vote.meshDerived = item.dictionaryEvidence === 'verified-mesh-bridge';
    if (['superdictionary-reciprocal','verified-mesh-bridge'].includes(item.dictionaryEvidence)) {
      vote.backboneSeen = true;
      vote.backboneDirect = Boolean(item.meshDirect);
      vote.backbonePhase = Number(item.meshPhase) || 0;
      vote.backboneAgreement = Number(item.meshAgreement) || 0;
      vote.backboneCertified = Boolean(item.meshPrecomputed &&
        vote.backboneAgreement >= 2 && Number(item.meshFamilyMask) > 0);
    }
    vote.offlineFamilies.add(family);
    vote.offlineRank = index + 1;
    vote.pivot = ['freedict-english-pivot','freedict-multibridge',
      'reverse-derived-local','omw-synset','panlex-aggregate','verified-mesh-bridge','superdictionary-reciprocal','ranked-concept-bridge'].includes(item.dictionaryEvidence);
    vote.pivotLabel = item.label || 'Offline dictionary · bridge';
    // The second sense is a credible alternative, not a distant long shot.
    // Subtitle context alone (+1.5) cannot unseat the first (+6), but an
    // independent reference putting that second sense first (+3.5) can.
    // Two FreeDict lookups composed through English are *one* correlated
    // source, not direct pair evidence. Give the pivot a smaller prior so an
    // actual cue match may pick another valid candidate without treating the
    // bridge as independently verified lexical truth.
    const baseScore = index === 0 ? 6 : (index === 1 ? 4
      : Math.max(1, 3.15 - (index - 2) * 0.22));
    vote.score += vote.pivot
      ? Math.min(item.dictionaryEvidence === 'omw-synset' ? 2.7 : 1.4,
          baseScore * (item.dictionaryEvidence === 'omw-synset' ? 0.48 : 0.25))
      : item.dictionarySourceFamily === 'wiktionary-english-gloss'
        ? baseScore * 0.85 : baseScore;
    if (vote.bridgeCycleConfirmed) vote.score += 1.1;
    // Do not boost a WikDict sense simply because it appears in the subtitle.
    // That made context a de facto override even with no second lexical source.
    if (index === 0 && (item.reviewedCore || item.dictionaryEvidence === 'reviewed-lexical-core'))
      vote.score += 3;
    else if (index === 0 && ['personal-dictionary','grammar-lexicon'].includes(item.dictionaryEvidence))
      vote.score += 1.5;
  });
  reference.slice(0, 48).forEach((item, index) => {
    const vote = ensure(item?.text);
    if (!vote || vote.wiktionary) return;
    vote.lemmaRecovered ||= Boolean(item?.dictionaryLemma);
    vote.wiktionary = true;
    vote.wiktionaryRank = index + 1;
    // Wiki/WikDict/DBnary are the SAME publisher. Distinct FreeDict meanings
    // can still be corroborated by Wiktionary even if unrelated candidates
    // elsewhere in the dropdown were imported from WikDict.
    vote.wiktionaryIndependent = !vote.offlineFamilies.has('wiktionary');
    // Preserve order in the independent lexicon too: its first sense is much
    // stronger evidence than a niche sense buried in its alternatives.
    vote.score += !vote.wiktionaryIndependent ? 0 :
      (index === 0 ? 3.5 : Math.max(0.8, 1.5 - (index - 1) * 0.08));
  });
  // Supplemental two-hop dictionaries run only when independent lexical
  // coverage is thin. Four paths are four validation ROUTES, not four new
  // independent publishers. Reward attested alternatives modestly, never
  // enough to manufacture a consensus veto by repeating the same datasets.
  bridge.slice(0, 24).forEach(item => {
    const vote = ensure(item?.text);
    if (!vote) return;
    const pivot = String(item.bridgeVia || 'unknown');
    if (vote.bridgePivots.has(pivot)) return;
    vote.bridgePivots.add(pivot);
    vote.bridgeConfirmed = Boolean(vote.bridgeConfirmed || item.confirmed);
    if (!vote.offline && !vote.wiktionary) {
      vote.offline = true;
      vote.offlineRank = 1000;
      vote.offlineFamilies.add('bridge');
      vote.score += 0.8;
    } else {
      vote.score += Math.min(0.65, 0.22 + 0.12 * Math.min(3, vote.bridgePivots.size));
    }
  });
  // The other direction of the locally bundled FreeDict pair is a separate
  // reciprocal lexical check. It is related material, not an independent
  // publisher: count it ONCE and less heavily than the Wiktionary reference.
  reciprocal.slice(0, 12).forEach(item => {
    const vote = ensure(item?.text);
    if (!vote || vote.reciprocal) return;
    vote.reciprocal = true;
    vote.reciprocalRank = Number(item.rank) || -1;
    vote.score += Math.max(0.25, 1.45 - Math.max(0, vote.reciprocalRank - 1) * 0.2);
  });
  // A cue word recovered through the opposite language direction is an actual
  // bilingual lexical link, not a machine-generated synonym. When the forward
  // list omitted that word altogether, this evidence can correct its unranked
  // first entry. Reviewed high-confidence dictionary cores still outrank it.
  reverseCue.slice(0, 4).forEach(item => {
    const vote = ensure(item?.text);
    if (!vote || vote.reverseCue) return;
    vote.reverseCue = true;
    // A reverse-cue lookup uses a word *suggested by the subtitle*. It is
    // useful corroboration, but it is not another context-independent vote.
    // A top-ranked exact reverse match is stronger than a loose stem match.
    vote.reverseCueDirect = Boolean(item.exactSourceMatch && Number(item.reverseRank) <= 2);
    vote.score += vote.reverseCueDirect ? 4.5 : 1.1;
  });
  const germanPossessive = baseLanguageCode(sourceLanguage) === 'de' &&
    baseLanguageCode(targetLanguage) === 'en' &&
    /^(?:dein|deine|deinen|deinem|deiner|deines|mein|meine|meinen|meinem|meiner|meines)$/i.test(word);
  const sourceWords = vocabularySourceWordSegments(sourceContext,sourceLanguage);
  const nextWord = sourceWords[Number(sourceWordIndex) + 1] || '';
  const beforeWord = sourceWords[Number(sourceWordIndex) - 1] || '';
  const attributivePossessive = germanPossessive && Number.isInteger(Number(sourceWordIndex)) &&
    sourceWordIndex !== null && /^[A-ZÄÖÜ]/u.test(nextWord);
  const modalBeforeInfinitive = baseLanguageCode(sourceLanguage) === 'de' &&
    /(?:en|ern)$/i.test(word) &&
    /^(?:muss|musst|müssen|müsst|kann|kannst|können|könnt|soll|sollst|sollen|will|willst|wollen|darf|darfst|dürfen)$/i.test(beforeWord);
  const cueTokenCount = normalizedVocabularyTokens(translatedContext).length;
  for (const vote of candidates.values()) {
    // Graph agreement reinforces a translation in weakly covered language
    // pairs but NEVER creates a new publisher vote. Award it once per meaning
    // (not once per pivot path), and preserve the higher authority of two
    // genuinely independent direct lexicons.
    const directFamilies = ['freedict','wiktionary','apertium','cedict','omw'].filter(f =>
      vote.offlineFamilies.has(f) || (f === 'wiktionary' && vote.wiktionary));
    vote.directPublisherCount = directFamilies.length;
    if (vote.backboneSeen && directFamilies.length < 2) {
      vote.backboneSupporting = true;
      vote.score += directFamilies.length ? (vote.backboneCertified ? 1.2 : 0.75) :
        (vote.backboneCertified ? 0.65 : 0.15);
      if (vote.backboneCertified && vote.bridgePivots.size >= 2)
        vote.score += 0.5;
    }
    // Direct subtitle text is evidence for this occurrence, not automatically
    // the most common dictionary meaning. Models analyzing that same text are
    // not counted again as independent lexical sources.
    if (vocabularyLiteralPhraseInContext(vote.text, translatedContext)) {
      vote.subtitle = true;
      vote.score += 1.5;
    } else if (vocabularyPhraseOccursInContext(vote.text, translatedContext)) {
      vote.subtitle = true;
      vote.score += 1.1;
    }
    const distance = vote.subtitle && sourceContext && sourceWordIndex !== null &&
      typeof subtitleContextAlignmentScore === 'function'
        ? subtitleContextAlignmentScore(word,vote.text,
          sourceContext,translatedContext,sourceWordIndex,sourceLanguage) : Number.POSITIVE_INFINITY;
    vote.anchoredSubtitle = vote.subtitle && distance <=
      Math.max(1.6,Math.min(3, cueTokenCount*0.22));
    // Context can disambiguate a real, near-position lexical sense without
    // pretending that a subtitle adds a new independent dictionary publisher.
    if (vote.anchoredSubtitle && (directFamilies.length >= 2 || vote.reciprocal ||
        vote.reverseCueDirect)) vote.score += 4.5;
    if (normalizedCacheWord(pretranslatedCue?.text) === normalizedCacheWord(vote.text)) {
      vote.cueAlignment = true;
      vote.score += vote.subtitle ? 0.4 : 0.8;
    }
    if (normalizedCacheWord(isolated) === normalizedCacheWord(vote.text)) {
      vote.isolated = true;
      vote.score += 0.5;
    }
    if (normalizedCacheWord(modelStandard) === normalizedCacheWord(vote.text)) vote.score += 0.6;
    // A non-primary sense supported by BOTH the reverse dictionary and an
    // exact word in the translated cue may overtake the first FreeDict row.
    // This generalizes beyond reviewed words like Teil/part and
    // verstehen/understand, without treating cue context alone as sufficient.
    if (vote.offlineRank > 1 && vote.reciprocal && vote.subtitle &&
        vocabularyLiteralPhraseInContext(vote.text, translatedContext)) vote.score += 2.5;
    if (attributivePossessive) {
      // "deine Gabe" is "your gift", not the standalone pronoun "yours".
      if (['your','my'].includes(normalizedCacheWord(vote.text))) vote.score += 2;
      if (['yours','mine'].includes(normalizedCacheWord(vote.text))) vote.score -= 2;
    }
    if (modalBeforeInfinitive && /ing$/i.test(vote.text)) vote.score -= 1.6;
    // Archaisms are valid alternatives but very rarely a sensible default
    // for modern subtitle vocabulary study.
    if (/^(?:thy|thine|thou|thee)$/i.test(vote.text)) vote.score -= 3;
  }
  for (const vote of candidates.values()) {
    // The subtitle, its pretranslation and its AI alignment are ONE signal.
    // FreeDict and Wiktionary are separate lexical publishers; a FreeDict
    // reverse lookup is an extra CHECK, not a third dictionary publisher.
    const families = vote.offlineFamilies;
    const labels = [];
    if (families.has('freedict')) labels.push('FreeDict dictionary');
    if (families.has('apertium')) labels.push('Apertium dictionary');
    if (families.has('cedict')) labels.push('CC-CEDICT dictionary');
    if (families.has('omw')) labels.push('Open Multilingual Wordnet');
    if (families.has('wiktionary') || vote.wiktionary) labels.push('Wiktionary/DBnary dictionary');
    if (!labels.length && families.has('grammar')) labels.push('Offline grammar lexicon');
    if (!labels.length && families.has('offline')) labels.push('Offline dictionary');
    if (!labels.length && families.has('bridge')) {
      // A certified graph alone has zero independent dictionary publishers.
      // Keep earlier provisional bridge labels for compatibility with the
      // existing vocabulary flow and tests; don't multiply them by path count.
      if (vote.meshDerived || vote.backboneSeen) vote.derivedBridgeOnly = true;
      else labels.push('Offline dictionary bridge (derived)');
    }
    if (!labels.length && (vote.reciprocal || vote.reverseCueDirect)) labels.push('Reverse dictionary');
    vote.lexicalSources = labels;
    vote.lexicalCorroborated = Boolean(vote.wiktionaryIndependent || vote.reciprocal ||
      vote.reverseCueDirect || ['freedict','wiktionary','apertium','cedict','omw'].filter(f =>
        families.has(f) || (f === 'wiktionary' && vote.wiktionary)).length >= 2);
    // When direct evidence is sparse, certified independently routed backbone
    // links can agree with *the subtitle* or a confirmed separate local
    // bridge. This is confidence support, NOT an extra lexical publisher.
    vote.backboneContextFallback = Boolean(vote.subtitle && vote.backboneSeen &&
      (vote.directPublisherCount >= 1 || vote.backboneCertified &&
        (vote.backboneAgreement >= 2 || vote.bridgeConfirmed)));
    vote.contextualCorroborated = Boolean(vote.subtitle &&
      (vote.lexicalCorroborated || vote.backboneContextFallback || vote.bridgeCycleConfirmed));
    vote.reverseCrossCheck = Boolean(vote.reciprocal || vote.reverseCueDirect);
    // Display counting can include a confirmed reverse check, but the actual
    // lexicalSources array still reports independent publishers only.
    vote.displaySourceCount = vote.lexicalSources.length +
      (vote.reverseCrossCheck && !vote.lexicalSources.includes('Reverse dictionary') ? 1 : 0);
    vote.sourceLabels = [...(vote.derivedBridgeOnly ? ['Corroborated offline graph routes (derived, not a publisher)'] : []),...vote.lexicalSources,
      ...(vote.reverseCrossCheck ? ['Bidirectional dictionary check (not an independent publisher)'] : []),
      ...(vote.subtitle ? ['Translated subtitle'] : []),
      ...(vote.isolated ? ['Isolated word translation (supporting)'] : [])];
  }
  // A first dictionary entry is a PRIOR, not proof. Older ranking made an
  // erroneous #1 entry practically impossible to displace: an independently
  // attested, exactly subtitle-matching translation still scored < 6. This is
  // especially damaging when a local pack has a loose or cross-sense gloss.
  // Strengthen ONLY a contextual alternative that has real lexical evidence;
  // never reward repeated translations or alignments of the same subtitle.
  const baselinePrimary = [...candidates.values()].find(item => item.offlineRank === 1);
  if (baselinePrimary && !baselinePrimary.subtitle) {
    for (const vote of candidates.values()) {
      if (vote === baselinePrimary || !vote.contextualCorroborated ||
          !vocabularyLiteralPhraseInContext(vote.text, translatedContext)) continue;
      if (vote.backboneContextFallback && !vote.lexicalCorroborated &&
          (vote.backboneCertified || vote.directPublisherCount >= 1))
        vote.score += 2.1;
      if (vote.bridgeCycleConfirmed && !vote.lexicalCorroborated) vote.score += 1.2;
      if (vote.wiktionaryIndependent && vote.wiktionaryRank > 0 && vote.wiktionaryRank <= 2)
        vote.score += 4.0;
      else if (vote.offlineFamilies.has('freedict') && vote.offlineFamilies.has('wiktionary'))
        vote.score += 3.5;
      else if (vote.reverseCueDirect) vote.score += 4.0;
      else if (vote.offline && vote.reciprocal) vote.score += 2.6;
    }
  }
  const ranked = [...candidates.values()].sort((a, b) => b.score - a.score ||
    Number(b.offline) - Number(a.offline) || a.text.length - b.text.length);
  const primary = ranked.find(item => item.offlineRank === 1) || null;
  // This is an EVIDENCE dominance rule, not another numeric score bonus.
  // A meaning with more verified lexical checks AND the selected sentence's
  // exact translation must outrank a weaker generic first gloss. Target-word
  // position cannot veto it: German "... der Kopf" -> English "My head ...".
  // Require at least TWO distinct direct publishers, so subtitle-only guesses
  // and repeated routes through one dictionary never qualify.
  const contextDominant = primary ? ranked.filter(item => item !== primary &&
    item.subtitle && item.contextualCorroborated && item.directPublisherCount >= 2 &&
    item.displaySourceCount > primary.displaySourceCount &&
    (!primary.subtitle || item.directPublisherCount > primary.directPublisherCount))
    .sort((a,b) => b.displaySourceCount-a.displaySourceCount ||
      b.directPublisherCount-a.directPublisherCount || b.score-a.score)[0] || null : null;
  const clickedIndex=Number(sourceWordIndex);
  const selectedToken=normalizedVocabularyTokens(word)[0];
  const hasSelectedSourceAnchor=sourceWordIndex!==null &&
    Number.isInteger(clickedIndex) && clickedIndex>=0 &&
    vocabularySourceWordTokens(sourceContext,sourceLanguage)[clickedIndex]===selectedToken;
  // A dictionary's FIRST gloss is not a frequency/POS ranking. If that
  // gloss is absent from the *paired clause* and another direct lexical
  // sense is literally present there, the latter is the better study
  // translation. One genuine dictionary plus an attested target phrase is
  // allowed here: forcing two publishers leaves all Wiktionary-only words
  // frozen on their arbitrary first definition (lassen -> "allow" vs "leave").
  // This test does NOT grant a vote to the subtitle, a model, or a bridge;
  // the candidate must itself be an attested direct lexical sense.
  const contextualLexicalChoice = primary && !primary.subtitle && hasSelectedSourceAnchor ? ranked.filter(item =>
    item !== primary && item.subtitle &&
    (item.directPublisherCount > 0 || item.offlineFamilies.has('grammar')) &&
    !item.derivedBridgeOnly && !item.pivot &&
    (item.directPublisherCount >= 2 || item.lemmaRecovered || item.reverseCueDirect ||
      item.offlineFamilies.has('grammar')) &&
    vocabularyPhraseOccursInContext(item.text,translatedContext))
    .sort((a,b) => Number(b.contextualCorroborated)-Number(a.contextualCorroborated) ||
      Number(b.anchoredSubtitle)-Number(a.anchoredSubtitle) ||
      b.directPublisherCount-a.directPublisherCount || b.score-a.score)[0] || null : null;
  // Never let a context-only match, unverified reverse cue, or isolated model
  // guess displace an existing dictionary core, even with a higher raw score.
  const contextualChoice = primary && ranked.find(item => item !== primary &&
    item.contextualCorroborated &&
    (item.anchoredSubtitle || !sourceContext || sourceWordIndex === null) &&
    item.score > primary.score + 0.25);
  // Wider independent lexical corroboration can correct a poor first gloss
  // even when the subtitle paraphrases it (e.g. "simply" -> "just").
  // A reverse dictionary check is partial support, NOT a separate publisher.
  const support = item => (item?.directPublisherCount || 0) +
    (item?.reverseCrossCheck ? 0.65 : 0);
  const lexicalChoice = primary && !primary.subtitle && !contextualChoice
    ? ranked.filter(item => item !== primary && item.directPublisherCount >= 2 &&
        // A two-source alternative is insufficient against a one-source
        // first gloss; three independently checkable signals can challenge it.
        (primary.directPublisherCount >= 2 || item.directPublisherCount >= 3 ||
          (item.displaySourceCount >= 3 && primary.displaySourceCount >= 2)) &&
        item.displaySourceCount > primary.displaySourceCount &&
        support(item) > support(primary) + 0.5 &&
        // An obscure tail synonym must not win merely because several bridge
        // paths recycle it. Require genuine direct pair dictionaries and a
        // reasonably early position in at least one direct lexicon.
        ((item.offlineRank > 0 && item.offlineRank <= 24) ||
          (item.wiktionaryRank > 0 && item.wiktionaryRank <= 16)))
      .sort((a,b) => support(b)-support(a) || b.score-a.score)[0] || null
    : null;
  const sparseLexicalContext = !primary && hasSelectedSourceAnchor ? ranked.filter(item=>item.subtitle &&
    item.directPublisherCount >= 1 && !item.derivedBridgeOnly &&
    vocabularyPhraseOccursInContext(item.text,translatedContext))
    .sort((a,b)=>Number(b.anchoredSubtitle)-Number(a.anchoredSubtitle) ||
      b.directPublisherCount-a.directPublisherCount || b.score-a.score)[0] || null : null;
  const best = primary
    ? (contextDominant || contextualLexicalChoice || contextualChoice || lexicalChoice || primary)
    : (sparseLexicalContext || ranked.find(item => item.contextualCorroborated && item.anchoredSubtitle) ||
        ranked.find(item => item.offline || item.wiktionary) || ranked[0] || null);
  return {
    standardText:best?.text || '',
    standardSources:best?.sourceLabels || [],
    standardLexicalSources:best?.lexicalSources || [],
    standardContextCorroborated:Boolean(best?.contextualCorroborated),
    independentLexicalPreferred:Boolean(best && best === lexicalChoice),
    verifiedContextDominant:Boolean(best && (best === contextDominant ||
      best === contextualLexicalChoice || best === sparseLexicalContext)),
    ranked:ranked.slice(0,16)
  };
}

async function reciprocalOfflineVocabularyEvidence(word, sourceLanguage, targetLanguage, candidates) {
  if (typeof OpenSubDictionary === 'undefined' || !OpenSubDictionary.lookup ||
      !lexicalSingleWord(word)) return [];
  // A -> bridge -> B and B -> bridge -> A may reuse the same dictionaries;
  // counting the second route as an independent vote both slows lookups and
  // creates false consensus on polysemous words.
  if ((candidates || []).some(item => ['freedict-english-pivot','freedict-multibridge']
    .includes(item.dictionaryEvidence))) return [];
  const reversePacks = await OpenSubDictionary.localIndex().catch(() => ({pairs:{}}));
  if (!reversePacks?.pairs?.[`${baseLanguageCode(targetLanguage)}-${baseLanguageCode(sourceLanguage)}`]) return [];
  // Cap local reverse probes, and share the results across cues. These are
  // packaged shards; no network or language-model work is performed here.
  const words = [...new Set((candidates || []).slice(0, 14)
    .map(item => cleanVocabularyCandidateText(item?.text))
    .filter(item => lexicalSingleWord(item) && item.length <= 35))].slice(0, 10);
  const checks = await Promise.all(words.map(async text => {
    const key = `${baseLanguageCode(targetLanguage)}>${baseLanguageCode(sourceLanguage)}>${normalizedCacheWord(text)}`;
    let job = reciprocalDictionaryCache.get(key);
    if (!job) {
      job = OpenSubDictionary.lookup(text, targetLanguage, sourceLanguage).catch(() => []);
      reciprocalDictionaryCache.set(key, job);
      while (reciprocalDictionaryCache.size > 300) {
        reciprocalDictionaryCache.delete(reciprocalDictionaryCache.keys().next().value);
      }
    }
    const reverseSenses = await job;
    const matchingRank = reverseSenses.findIndex(item =>
      !['superdictionary-reciprocal','verified-mesh-bridge','freedict-multibridge',
        'freedict-english-pivot','reverse-derived-local','panlex-aggregate']
        .includes(item.dictionaryEvidence) &&
      backTranslationSupportsSource(word, item.text));
    return matchingRank >= 0 ? {text, rank:matchingRank + 1} : null;
  }));
  return checks.filter(Boolean);
}

// Recover a conventional sense missing from the forward dictionary by reading
// the translated subtitle's actual words through the REVERSE dictionary. This
// deliberately works for every language pair with a bidirectional offline
// pack: no German word lists, English-only word meanings, or AI calls.
async function reverseSubtitleLexicalEvidence(word, sourceLanguage, targetLanguage,
  sourceContext, translatedContext, sourceWordIndex) {
  if (typeof OpenSubDictionary === 'undefined' || !OpenSubDictionary.lookup ||
      !lexicalSingleWord(word) || !sourceContext || !translatedContext ||
      baseLanguageCode(sourceLanguage) === baseLanguageCode(targetLanguage)) return [];
  // Only use an actual reverse *direct* dictionary as lexical corroboration.
  // Pivoting every nearby subtitle word twice would be slow and circular.
  const packs = await OpenSubDictionary.localIndex().catch(() => ({pairs:{}}));
  if (!packs?.pairs?.[`${baseLanguageCode(targetLanguage)}-${baseLanguageCode(sourceLanguage)}`]) return [];
  const sourceTokens = vocabularySourceWordTokens(sourceContext,sourceLanguage);
  const targetTokens = vocabularyContextTokens(translatedContext);
  if (!sourceTokens.length || !targetTokens.length) return [];
  const selectedTokens = normalizedVocabularyTokens(word);
  const sourceIndex = Number.isInteger(sourceWordIndex) && sourceWordIndex >= 0 &&
    sourceWordIndex < sourceTokens.length ? sourceWordIndex : sourceTokens.indexOf(selectedTokens[0]);
  if (sourceIndex < 0) return [];
  const expected = sourceTokens.length <= 1 ? 0 :
    (sourceIndex / (sourceTokens.length - 1)) * (targetTokens.length - 1);
  const nearby = [...new Set(targetTokens
    .map((token, index) => ({ token, index, distance:Math.abs(index - expected) }))
    .filter(item => item.token.length >= 2 && item.token.length <= 35 &&
      // Short function words (is/she/it) are essential for common inflected
      // verbs and pronouns, but only when VERY close to the selected token.
      item.distance <= (item.token.length < 4 ? 1.65 : Math.max(3, targetTokens.length * 0.32)))
    .sort((a,b) => a.distance - b.distance)
    .map(item => item.token))].slice(0, 10);
  const reverse = await Promise.all(nearby.map(async text => {
    const key = `${baseLanguageCode(targetLanguage)}>${baseLanguageCode(sourceLanguage)}>${normalizedCacheWord(text)}`;
    let job = reciprocalDictionaryCache.get(key);
    if (!job) {
      job = OpenSubDictionary.lookup(text, targetLanguage, sourceLanguage).catch(() => []);
      reciprocalDictionaryCache.set(key, job);
      while (reciprocalDictionaryCache.size > 300)
        reciprocalDictionaryCache.delete(reciprocalDictionaryCache.keys().next().value);
    }
    const meanings = await job;
    const matchingRank = meanings.slice(0, 12).findIndex(item =>
      ['freedict-local','wikdict-local','apertium-local','cc-cedict-local',
        'personal-dictionary','grammar-lexicon'].includes(item?.dictionaryEvidence) &&
      backTranslationSupportsSource(word, item?.text));
    if (matchingRank < 0) return null;
    const selected = normalizedVocabularyTokens(word)[0];
    const exactSourceMatch = normalizedVocabularyTokens(meanings[matchingRank]?.text).includes(selected);
    return {text, label:'Subtitle context · reverse dictionary',
      dictionaryEvidence:'reverse-cue-lexicon', reverseRank:matchingRank + 1,
      exactSourceMatch};
  }));
  return reverse.filter(Boolean).slice(0, 3);
}

// Sparse language pairs may have NO reverse bilingual dictionary but still
// have directly reciprocal phase-1 links in the offline superdictionary.
// Recover only actual target-cue tokens whose reciprocal mesh entry points
// back to the clicked word. This is ONE DERIVED route, never an additional
// human publisher and never an automatically verified default meaning.
async function reverseBackboneSubtitleSuggestions(word, sourceLanguage, targetLanguage,
  sourceContext, translatedContext, sourceWordIndex) {
  if (typeof OpenSubDictionary==='undefined' || !OpenSubDictionary.backboneDirectLookup ||
      !lexicalSingleWord(word) || !sourceContext || !translatedContext ||
      baseLanguageCode(sourceLanguage)===baseLanguageCode(targetLanguage)) return [];
  const direct=await OpenSubDictionary.localIndex().catch(()=>({pairs:{}}));
  if (direct?.pairs?.[`${baseLanguageCode(targetLanguage)}-${baseLanguageCode(sourceLanguage)}`])
    return []; // Direct reverse lexicon already checked separately.
  const src=vocabularySourceWordTokens(sourceContext,sourceLanguage),dst=vocabularyContextTokens(translatedContext);
  const selected=normalizedVocabularyTokens(word)[0];
  const at=Number.isInteger(sourceWordIndex) && sourceWordIndex>=0 &&
    src[sourceWordIndex]===selected ? sourceWordIndex : src.indexOf(selected);
  if (at<0 || !dst.length) return [];
  const expected=src.length<=1 ? 0 : (at/(src.length-1))*(dst.length-1);
  const nearby=[...new Set(dst.map((token,index)=>({token,distance:Math.abs(index-expected)}))
    .filter(item=>item.token.length>=2 && item.token.length<=32 &&
      item.distance<=Math.max(2.5,dst.length*0.3))
    .sort((a,b)=>a.distance-b.distance).map(item=>item.token))].slice(0,5);
  const results=await Promise.all(nearby.map(async text=>{
    const reverse=await OpenSubDictionary.backboneDirectLookup(text,targetLanguage,sourceLanguage)
      .catch(()=>[]);
    if (!reverse.slice(0,24).some(item=>item?.dictionaryEvidence==='superdictionary-reciprocal' &&
        item.meshDirect && backTranslationSupportsSource(word,item.text))) return null;
    return {text,label:'Backbone reciprocal + subtitle · provisional',
      dictionaryEvidence:'verified-mesh-bridge',bridgeVia:'superdictionary-reverse-cue',
      confirmed:false};
  }));
  return results.filter(Boolean).slice(0,3);
}

// Fast local check: if an adjacent source word (such as "Handy") lists
// "cell phone", the English cue's bare "phone" must not be attributed to a
// short neighboring function word ("am"). No context or remote requests are
// sent to any dictionary. Strong whole-token overlap only; tiny words never
// trigger ownership conflicts. For every supported language pair.
async function forwardCueNeighborOwnsSense(candidate, word, sourceLanguage, targetLanguage,
  sourceContext, sourceWordIndex) {
  if (typeof OpenSubDictionary === 'undefined' || !OpenSubDictionary.lookup) return false;
  const candidateTokens = normalizedVocabularyTokens(candidate);
  if (!candidateTokens.length || candidateTokens.some(token => token.length < 4)) return false;
  const originalWords=vocabularySourceWordSegments(sourceContext,sourceLanguage);
  const sourceWords=vocabularySourceWordTokens(sourceContext,sourceLanguage);
  const selected = normalizedVocabularyTokens(word)[0];
  const at = Number.isInteger(sourceWordIndex) && sourceWordIndex >= 0 && sourceWordIndex < sourceWords.length
    ? sourceWordIndex : sourceWords.indexOf(selected);
  if (at < 0) return false;
  const start = Math.max(0, at - 2), end = Math.min(sourceWords.length - 1, at + 2);
  const neighbors = [];
  for (let i = start; i <= end; i++) if (i !== at && sourceWords[i] !== selected && sourceWords[i].length >= 4)
    neighbors.push({ text:originalWords[i] || sourceWords[i], index:i });
  const verdicts = await Promise.all(neighbors.map(async other => {
    const entries = await OpenSubDictionary.lookup(other.text, sourceLanguage, targetLanguage, other.index)
      .catch(() => []);
    return entries.slice(0, 12).some(entry => {
      const lex = normalizedVocabularyTokens(entry.text);
      return lex.length && (lex.join(' ') === candidateTokens.join(' ') ||
        (candidateTokens.length === 1 && lex.includes(candidateTokens[0])) ||
        (candidateTokens.length === 1 && vocabularyCompoundSpellingMatch(lex, candidateTokens, 0)));
    });
  }));
  return verdicts.includes(true);
}

// A target-language word appearing in a translated subtitle is not proof that
// it translates the *clicked* source word. In "nicht, ohne ..." -> "won't ...
// without ...", "without" belongs to "ohne", not "nicht". Cross-check
// candidate ownership against the installed reverse dictionary; only reject
// when it positively identifies a DIFFERENT word in the same source cue.
// This is language-independent and requires no cloud request or new data.
async function subtitleSenseBelongsToNeighbor(candidate, word, sourceLanguage,
  targetLanguage, sourceContext, sourceWordIndex, forwardCandidates = []) {
  if (typeof OpenSubDictionary === 'undefined' || !OpenSubDictionary.lookup ||
      !lexicalSingleWord(candidate) || !sourceContext) return false;
  const sourceTokens = vocabularySourceWordTokens(sourceContext,sourceLanguage);
  const clicked = normalizedVocabularyTokens(word)[0];
  const index = Number.isInteger(sourceWordIndex) && sourceWordIndex >= 0 &&
    sourceWordIndex < sourceTokens.length ? sourceWordIndex : sourceTokens.indexOf(clicked);
  if (index < 0) return false;
  const selectedForms = new Set([clicked]);
  for (const item of forwardCandidates) {
    for (const token of normalizedVocabularyTokens(item?.dictionaryLemma || ''))
      selectedForms.add(token);
  }
  const reverseIndex = await OpenSubDictionary.localIndex().catch(() => ({ pairs:{} }));
  if (!reverseIndex?.pairs?.[`${baseLanguageCode(targetLanguage)}-${baseLanguageCode(sourceLanguage)}`])
    return false;
  const reverse = await OpenSubDictionary.lookup(candidate, targetLanguage, sourceLanguage,
    null, false).catch(() => []);
  let otherWordOwned = false;
  for (const item of reverse.slice(0, 24)) {
    const tokens = normalizedVocabularyTokens(item?.text || '');
    if (tokens.length !== 1) continue;
    if (selectedForms.has(tokens[0]) || backTranslationSupportsSource(word, item.text))
      return false;
    if (sourceTokens.some((token, position) => position !== index && token === tokens[0]))
      otherWordOwned = true;
  }
  return otherWordOwned;
}

// Translated subtitles often switch parts of speech: German "zur Krönung"
// (literally "for the coronation") can become English "to crown". A direct
// word-sense lookup cannot align those two words, but an independent reverse
// dictionary can establish that "crown" -> "Krone" shares the same German
// lexical family. This is evidence for this cue ONLY, never a replacement for
// the conventional dictionary meaning "coronation".
function germanNominalFamilyStem(value, nominal = false) {
  const word = normalizedVocabularyTokens(value).join('');
  if (!/^[a-z]+$/.test(word)) return '';
  if (nominal) {
    if (word.endsWith('ungen') && word.length > 9) return word.slice(0, -5);
    return word.endsWith('ung') && word.length > 6 ? word.slice(0, -3) : '';
  }
  // A reverse dictionary normally yields a base noun such as "Krone".
  for (const suffix of ['en', 'er', 'es', 'e', 'n']) {
    if (word.endsWith(suffix) && word.length - suffix.length >= 4)
      return word.slice(0, -suffix.length);
  }
  return word;
}

async function reverseCueGermanNominalParaphrase(word, sourceLanguage, targetLanguage,
  sourceContext, translatedContext, sourceWordIndex) {
  if (baseLanguageCode(sourceLanguage) !== 'de' || baseLanguageCode(targetLanguage) !== 'en' ||
      typeof OpenSubDictionary === 'undefined' || !OpenSubDictionary.lookup ||
      !sourceContext || !translatedContext) return [];
  const selectedStem = germanNominalFamilyStem(word, true);
  if (!selectedStem || selectedStem.length < 4) return [];
  const sourceTokens = vocabularySourceWordTokens(sourceContext,sourceLanguage);
  const targetTokens = normalizedVocabularyTokens(translatedContext);
  if (!sourceTokens.length || !targetTokens.length) return [];
  const normalizedWord = normalizedVocabularyTokens(word)[0];
  const sourceIndex = Number.isInteger(sourceWordIndex) && sourceWordIndex >= 0 &&
    sourceWordIndex < sourceTokens.length ? sourceWordIndex : sourceTokens.indexOf(normalizedWord);
  if (sourceIndex < 0) return [];
  const expected = sourceTokens.length < 2 ? 0 :
    (sourceIndex / (sourceTokens.length - 1)) * (targetTokens.length - 1);
  const skip = new Set(['that','this','there','their','these','those','with','from',
    'have','were','does','been','they','them','your','would','could','should',
    'might','about','into','after','before','which','because','while']);
  const near = [...new Set(targetTokens.filter((text, index) =>
    text.length >= 4 && text.length <= 28 && !skip.has(text) &&
    Math.abs(index - expected) <= Math.max(2, targetTokens.length * 0.22)))].slice(0, 10);
  const matches = await Promise.all(near.map(async text => {
    const key = `en>de>${text}`;
    let reverseJob = reciprocalDictionaryCache.get(key);
    if (!reverseJob) {
      reverseJob = OpenSubDictionary.lookup(text, 'en', 'de').catch(() => []);
      reciprocalDictionaryCache.set(key, reverseJob);
      while (reciprocalDictionaryCache.size > 300)
        reciprocalDictionaryCache.delete(reciprocalDictionaryCache.keys().next().value);
    }
    const reverse = await reverseJob;
    return reverse.some(entry => {
      const German = String(entry?.text || '');
      // The reverse entry must be one clean German lexical word, not a compound
      // or a translated phrase. Avoid unrelated words sharing tiny fragments.
      return lexicalSingleWord(German) && germanNominalFamilyStem(German) === selectedStem;
    }) ? text : '';
  }));
  return matches.filter(Boolean).slice(0, 2).map(text => ({
    text, label:'In this subtitle · related German word family',
    dictionaryEvidence:'contextual-related-form'
  }));
}

async function checkedWiktionaryVocabularyCandidates(word, sourceLanguage, targetLanguage,
  translatedContext = '') {
  // The English Wiktionary gloss parser currently supports only English
  // targets. Do not label other pairs as failures or fabricate verification.
  if (baseLanguageCode(targetLanguage) !== 'en' ||
      !WIKTIONARY_LANGUAGE_NAMES[baseLanguageCode(sourceLanguage)])
    return { entries:[], status:'unsupported-language-pair', elapsedMs:0 };
  // A 2.2s race was shorter than a legitimate 3.2s fetch (and a lemma could
  // require another fetch). It silently discarded real sources and made
  // back-to-back lookups appear less verified. Keep the immediate local result
  // fast, but allow the *deep* reference check its own bounded window.
  const started = Date.now();
  let timer;
  try {
    const result = await Promise.race([
      (async()=>{
        const direct=await wiktionaryVocabularyCandidates(word,sourceLanguage,targetLanguage);
        let entries=direct;
        // Query a reviewed surface-to-lemma relationship only when the
        // selected word's existing glosses fail to match this subtitle. This
        // rescues real verb/adjective forms such as weiß->wissen and
        // geheimnisvolle->geheimnisvoll without treating a lemma as a second
        // Wiktionary publisher or multiplying requests for everyday words.
        if (translatedContext && !direct.some(item=>
            vocabularyPhraseOccursInContext(item.text,translatedContext)) &&
            typeof OpenSubDictionary!=='undefined' &&
            typeof OpenSubDictionary.trustedLemmaVariants==='function') {
          const lemmas=OpenSubDictionary.trustedLemmaVariants(
            word,baseLanguageCode(sourceLanguage));
          const additional=await Promise.all(lemmas.slice(0,2).map(async lemma =>
            (await wiktionaryVocabularyCandidates(lemma,sourceLanguage,targetLanguage))
              .slice(0,16).map(item=>({...item,dictionaryLemma:lemma,
                dictionaryEvidence:'wiktionary-lemma'}))));
          const used=new Set(direct.map(item=>normalizedCacheWord(item.text)));
          entries=[...direct];
          for(const item of additional.flat()) {
            const key=normalizedCacheWord(item.text);
            if (!key || used.has(key)) continue;
            used.add(key);entries.push(item);
          }
        }
        return entries;
      })().then(entries => ({ entries, status:entries.length ? 'verified' :
          (wiktionaryVocabularyStatus.get(`${baseLanguageCode(sourceLanguage)}|${normalizedCacheWord(word)}`) || 'no-entry') }))
        .catch(() => ({ entries:[], status:'fetch-error' })),
      new Promise(resolve => { timer = setTimeout(() => resolve({ entries:[], status:'timeout' }), 6200); })
    ]);
    return { ...result, elapsedMs:Date.now() - started };
  } finally {
    clearTimeout(timer);
  }
}

function subtitleContextAlignmentScore(word, candidate, sourceContext, translatedContext,
  sourceWordIndex,sourceLanguage='') {
  const sourceTokens = vocabularySourceWordTokens(sourceContext,sourceLanguage);
  const targetTokens = vocabularyContextTokens(translatedContext);
  const candidateTokens = normalizedVocabularyTokens(candidate);
  if (!sourceTokens.length || !targetTokens.length || !candidateTokens.length) return Number.POSITIVE_INFINITY;

  let sourceIndex = Number(sourceWordIndex);
  if (!Number.isInteger(sourceIndex) || sourceIndex < 0 || sourceIndex >= sourceTokens.length) {
    const wordTokens = normalizedVocabularyTokens(word);
    sourceIndex = wordTokens.length ? sourceTokens.findIndex(token => token === wordTokens[0]) : -1;
  }
  if (sourceIndex < 0) return Number.POSITIVE_INFINITY;

  const occurrences = vocabularyPhraseOccurrences(candidate, translatedContext);
  if (!occurrences.length) return Number.POSITIVE_INFINITY;

  const sourceRatio = sourceTokens.length <= 1 ? 0 : sourceIndex / (sourceTokens.length - 1);
  const expectedTargetCenter = sourceRatio * Math.max(0, targetTokens.length - 1);
  let best = Number.POSITIVE_INFINITY;
  for (const start of occurrences) {
    const center = start + ((candidateTokens.length - 1) / 2);
    const distance = Math.abs(center - expectedTargetCenter);
    if (distance < best) best = distance;
  }
  // Prefer the shortest exact span when two candidates align equally well. This is the core
  // protection against swallowing a neighboring noun/adjective, e.g. German "großes" mapping
  // to "great happiness" instead of the exact contextual word "great".
  return best + Math.max(0, candidateTokens.length - 1) * 0.35;
}

function backTranslationSupportsSource(sourceWord, backTranslated) {
  const sourceTokens = normalizedVocabularyTokens(sourceWord);
  const backTokens = normalizedVocabularyTokens(backTranslated);
  if (!sourceTokens.length || !backTokens.length) return false;
  // The selected source is normally one lexical word. Requiring that exact normalized token
  // to survive the reverse translation rejects neighboring/context hallucinations while still
  // accepting phrases such as "or else" -> "oder sonst".
  if (sourceTokens.length === 1) {
    if (backTokens.includes(sourceTokens[0])) return true;
    // A reverse translator usually returns the lemma, not the clicked inflected form:
    // German 'warte' -> 'warten', 'genauer' -> 'genau'. Require a substantial shared
    // stem; this is supportive evidence, not a contextual alignment on its own.
    const source = sourceTokens[0];
    if (source.length < 5) return false;
    const stem = source.replace(/(?:en|ern|er|est|st|et|te|ten|em|es|e|n|s)$/i, '');
    return stem.length >= 4 && backTokens.some(token => token.startsWith(stem) && token.length >= 4);
  }
  const sourcePhrase = sourceTokens.join(' ');
  const backPhrase = backTokens.join(' ');
  return backPhrase.includes(sourcePhrase);
}

async function translatorValidateVocabularyCandidate(candidate, {
  word, sourceLanguage, targetLanguage, sourceContext = '', translatedContext = '', sourceWordIndex = null
}) {
  const text = cleanVocabularyCandidateText(candidate?.text || '');
  if (!text) return null;
  // Never let an AI-generated source-language echo masquerade as a translation when the
  // languages differ.
  const sourceKey = normalizedCacheWord(word);
  const targetKey = normalizedCacheWord(text);
  if (baseLanguageCode(sourceLanguage) !== baseLanguageCode(targetLanguage) && sourceKey === targetKey) return null;

  const dictionaryEvidence = String(candidate?.dictionaryEvidence || '');
  const isDictionary = Boolean(dictionaryEvidence) || /^Dictionary\b/i.test(String(candidate?.label || ''));
  const inSubtitle = vocabularyPhraseOccursInContext(text, translatedContext);
  const sourceTokenCount = normalizedVocabularyTokens(word).length;
  const targetTokenCount = normalizedVocabularyTokens(text).length;
  const contextAlignmentScore = inSubtitle
    ? subtitleContextAlignmentScore(word, text, sourceContext, translatedContext,
      sourceWordIndex,sourceLanguage)
    : Number.POSITIVE_INFINITY;
  let back = '';
  let backSupported = false;
  let backTokenCount = 0;

  // A real offline dictionary entry is evidence for the existence of a lexical meaning.
  // Running a reverse AI translation for every one of its senses was causing many serial
  // network/model calls and could reject legitimate senses. Keep reverse checks for guesses.
  if (!isDictionary) {
    try {
      back = String(await translateWithRecovery(text, targetLanguage, sourceLanguage) || '').trim();
      backSupported = backTranslationSupportsSource(word, back);
      backTokenCount = normalizedVocabularyTokens(back).length;
    } catch (_) {}
  }

  // There are now TWO independent validation paths, both strict:
  //  1) model/context candidates still MUST reverse-translate to the selected source word;
  //  2) dictionary candidates must come from the exact source-language Wiktionary entry, or
  //     from a lemma explicitly linked by that entry. The dictionary source itself is the
  //     evidence, so Chrome's one-best reverse translation is not allowed to erase valid senses
  //     such as frank/candid/honest/sincere for German offen.
  if (!isDictionary && !backSupported) return null;

  // Restore the broader pre-context-fix alternate pool, but keep the context fix strict.
  // A generated multi-word meaning must literally occur in the translated subtitle AND reverse
  // back to no more source-language words than were selected. This keeps legitimate phrasal
  // equivalents (e.g. "at all" -> "überhaupt") while rejecting swallowed-neighbor phrases such
  // as "great happiness" -> "großes Glück" for a click on only "großes".
  if (targetTokenCount > 1 && !isDictionary) {
    if (!inSubtitle) return null;
    if (sourceTokenCount > 0 && backTokenCount > sourceTokenCount) return null;
  }

  return {
    text,
    label: candidate?.label || (inSubtitle ? 'Subtitle context' : 'Verified alternative'),
    backTranslation: back,
    backSupported,
    backTokenCount,
    inSubtitle,
    contextAlignmentScore,
    isDictionary,
    dictionaryEvidence,
    dictionaryLemma: String(candidate?.dictionaryLemma || '')
  };
}

async function translatorValidatedVocabularyAlternatives(candidates, context) {
  const out = [];
  // Dictionary expansion can now provide several real senses. Keep model candidates under the
  // same reverse-Translator gate while allowing more dictionary-backed alternatives through.
  for (const candidate of (candidates || []).slice(0, 24)) {
    const verified = await translatorValidateVocabularyCandidate(candidate, context);
    if (verified) out.push(verified);
    if (out.length >= 12) break;
  }
  return out;
}

// Up to four *available* local pivot paths, only when real publishers give
// fewer than three attestations. These are supporting dictionary checks,
// not four new sources: paths can share the same original lexical data.
// Include every installed Chrome study language as a *candidate* pivot.
// The dictionary-index graph decides which edges really exist; no HTTP
// requests are made to fill missing local packs.
const VOCABULARY_BRIDGE_PIVOTS = [
  'en','fr','es','de','pt','it','nl','sv','pl','ru','ja','ko','zh',
  'cs','da','fi','tr','ar','bg','bn','el','he','hi','hr','hu',
  'id','kn','lt','mr','no','ro','sk','sl','ta','te','th','uk','vi', 'zh-Hant'
];
function rankedVocabularyBridgePivots(pairs, src, dst) {
  const candidates = VOCABULARY_BRIDGE_PIVOTS.filter(pivot => pivot !== src && pivot !== dst &&
    pairs[`${src}-${pivot}`] && pairs[`${pivot}-${dst}`]);
  const quality = pivot => {
    const first = pairs[`${src}-${pivot}`], second = pairs[`${pivot}-${dst}`];
    // Weakest-link vocabulary coverage matters more than total pack size.
    const least = Math.min(Number(first.words) || 0, Number(second.words) || 0);
    const combined = Math.min(Number(first.words) || 0, 200000) +
      Math.min(Number(second.words) || 0, 200000);
    // Provisional reverse-derived glosses are useful, but lower confidence
    // than a directly compiled bilingual dictionary.
    const provisional = Boolean(first.derivedFrom || second.derivedFrom ||
      /^Provisional reverse/i.test(first.provider || '') ||
      /^Provisional reverse/i.test(second.provider || ''));
    return Math.log1p(least) * (provisional ? 0.80 : 1) + Math.log1p(combined) * 0.10;
  };
  return candidates.sort((a,b) => quality(b)-quality(a) || a.localeCompare(b));
}
async function supplementalOfflineVocabularyBridges(word, sourceLanguage, targetLanguage,
  direct = [], reference = [], translatedContext = '', reverse = []) {
  const src = baseLanguageCode(sourceLanguage), dst = baseLanguageCode(targetLanguage);
  const empty = status => ({entries:[], status, attempted:0, routes:[]});
  if (!src || !dst || src === dst || !lexicalSingleWord(word) ||
      typeof OpenSubDictionary === 'undefined' || !OpenSubDictionary.lookup || !OpenSubDictionary.localIndex)
    return empty('unsupported');
  const directFamilies = new Set(direct.map(vocabularyPublisherFamily));
  const hasIndependent = ['freedict','apertium','cedict'].some(f => directFamilies.has(f)) &&
    (reference.length > 0 || directFamilies.has('wiktionary'));
  const directReverse = Boolean(reverse.length);
  const hasCueSupportedIndependent = hasIndependent &&
    direct.some(item => vocabularyPhraseOccursInContext(item.text, translatedContext) &&
      reference.some(ref => vocabularyConsensusSenseKey(ref.text, dst) ===
        vocabularyConsensusSenseKey(item.text, dst)));
  if (hasCueSupportedIndependent || (hasIndependent && directReverse)) return empty('covered');
  const key = `${src}>${dst}>${normalizedCacheWord(word)}>${normalizedCacheWord(translatedContext).slice(0, 180)}`;
  if (vocabularyBridgeCache.has(key)) return vocabularyBridgeCache.get(key);
  const job = (async () => {
    const index = await OpenSubDictionary.localIndex().catch(() => ({pairs:{}}));
    const pairs = index?.pairs || {};
    const pivots = rankedVocabularyBridgePivots(pairs, src, dst).slice(0, 4);
    const routes = [], entries = [];
    // Cap each pivot's expansion to three senses; broader local packs are
    // permitted, but deep lookups must not flood or freeze the extension.
    for (const pivot of pivots) {
      const first = await OpenSubDictionary.lookup(word, src, pivot, null, false).catch(() => []);
      const mids = [...new Set(first.map(e => cleanVocabularyCandidateText(e?.text))
        .filter(e => lexicalSingleWord(e) && e.length <= 45))].slice(0, 3);
      let added = 0;
      for (const mid of mids) {
        const second = await OpenSubDictionary.lookup(mid, pivot, dst, null, false).catch(() => []);
        for (const next of second.slice(0, 6)) {
          const meaning = vocabularyConsensusSenseText(next?.text, dst);
          if (!meaning || meaning.length > 100 || normalizedVocabularyTokens(meaning).length > 5) continue;
          // A composed path is not trusted unless the target subtitle agrees,
          // or the exact source word survives a genuinely available reverse pack.
          const inSubtitle = vocabularyPhraseOccursInContext(meaning, translatedContext);
          const reversed = reverse.some(entry => vocabularyConsensusSenseKey(entry?.text, dst) ===
            vocabularyConsensusSenseKey(meaning, dst));
          if (!inSubtitle && !reversed) continue;
          entries.push({ text:meaning, bridgeVia:pivot, confirmed:true,
            dictionaryEvidence:'offline-multibridge-check', dictionarySourceFamily:'bridge-derived',
            label:'Offline dictionary · verified bridge' });
          added++;
          if (added >= 6 || entries.length >= 24) break;
        }
        if (added >= 6 || entries.length >= 24) break;
      }
      routes.push({pivot, found:added});
      if (entries.length >= 24) break;
    }
    // For non-English target pairs, an English Wiktionary gloss can also be
    // cross-checked through the existing en->target offline dictionary. This
    // supplements *missing* local pivots only. It is one mixed-publisher
    // BRIDGE, not another independent direct dictionary for source->target.
    if (!entries.length && src !== 'en' && dst !== 'en' &&
        pairs[`en-${dst}`] && WIKTIONARY_LANGUAGE_NAMES[src]) {
      const englishGlosses = await wiktionaryVocabularyCandidates(word, src, 'en').catch(() => []);
      const mids = [...new Set(englishGlosses.map(e => vocabularyConsensusSenseText(e?.text, 'en'))
        .filter(e => lexicalSingleWord(e) && e.length <= 40))].slice(0, 3);
      let found = 0;
      for (const english of mids) {
        const targetWords = await OpenSubDictionary.lookup(english, 'en', dst, null, false).catch(() => []);
        for (const entry of targetWords.slice(0, 6)) {
          const meaning = vocabularyConsensusSenseText(entry?.text, dst);
          if (!meaning || !vocabularyPhraseOccursInContext(meaning, translatedContext)) continue;
          entries.push({text:meaning,bridgeVia:'wiktionary-en',confirmed:true,
            dictionaryEvidence:'offline-multibridge-check',dictionarySourceFamily:'bridge-derived',
            label:'Wiktionary → English → offline dictionary bridge'});
          if (++found >= 6) break;
        }
        if (found >= 6) break;
      }
      routes.push({pivot:'wiktionary-en',found});
    }
    return {entries, status:entries.length ? 'cross-checked' :
      (routes.length ? 'no-confirmed-match' : 'no-local-path'),
      attempted:routes.length, routes};
  })();
  vocabularyBridgeCache.set(key, job);
  while (vocabularyBridgeCache.size > 140)
    vocabularyBridgeCache.delete(vocabularyBridgeCache.keys().next().value);
  job.then(result => { if (!result.entries?.length && vocabularyBridgeCache.get(key) === job)
    vocabularyBridgeCache.delete(key); }).catch(() => { if (vocabularyBridgeCache.get(key) === job)
    vocabularyBridgeCache.delete(key); });
  return job;
}

// V21: construction-level matches belong to the independent, uncompressed
// super-dictionary; they are NOT another lexical publisher or community vote.
let phraseGrammarCatalogPromise = null;
async function loadPhraseGrammarCatalogV21() {
  if (!phraseGrammarCatalogPromise) {
    phraseGrammarCatalogPromise = (async () => {
      const url = chrome.runtime.getURL('dictionary-packs/superdictionary/grammar/patterns.json');
      const res = await fetch(url);
      if (!res.ok) throw Error('phrase grammar not installed: ' + res.status);
      const data = await res.json();
      if (data?.formatVersion !== 1 || !Array.isArray(data.rules)) throw Error('bad grammar catalog');
      return data.rules;
    })().catch(() => {
      phraseGrammarCatalogPromise = null; // retry after an extension update
      return [];
    });
  }
  return phraseGrammarCatalogPromise;
}
function phraseGrammarTokensV21(value) {
  return [...String(value || '').normalize('NFKC').matchAll(/[\p{L}\p{M}\p{N}]+(?:['’][\p{L}\p{M}\p{N}]+)*/gu)]
    .map(hit => ({text:hit[0].toLocaleLowerCase(), index:hit.index, end:hit.index+hit[0].length, raw:hit[0]}));
}
function phraseGrammarMatchV21(rules, message) {
  const language = baseLanguageCode(message.sourceLanguage);
  const to = baseLanguageCode(message.targetLanguage);
  const context = String(message.sourceContext || '');
  const translated = String(message.translatedContext || '');
  const previous = String(message.previousSourceContext || '') + ' ' + String(message.previousTranslatedContext || '');
  const selected = String(message.text || '').normalize('NFKC').toLocaleLowerCase();
  const tokens = phraseGrammarTokensV21(context);
  const selectedPositions = tokens.flatMap((t,i) => t.text === selected ? [i] : []);
  // If a word repeats in one cue, bind the construction to the clicked
  // occurrence, rather than stealing a construction from a different 'tut'.
  const anchored = Number.isInteger(message.sourceWordIndex) &&
    message.sourceWordIndex>=0 && tokens[message.sourceWordIndex]?.text===selected;
  if (anchored) selectedPositions.splice(0,selectedPositions.length,message.sourceWordIndex);
  // Indonesian/Malay hyphenated doubling is one clickable word in the UI,
  // but two morphology tokens in the expression catalog.
  const doubled = selected.split(/[-‐‑–]/u);
  if (doubled.length===2 && doubled[0] && doubled[0]===doubled[1]) {
    tokens.forEach((t,i) => {
      if (t.text !== doubled[0] || tokens[i+1]?.text !== doubled[0]) return;
      if (!/^[-‐‑–]$/u.test(context.slice(t.end,tokens[i+1].index))) return;
      selectedPositions.push(i,i+1);
    });
  }
  // Korean/Japanese writing can concatenate a doubled unit with no space.
  if (!selectedPositions.length && !language) return null;
  const hitSequence = (terms, i) => terms.every((w,j) => tokens[i+j]?.text === String(w).toLocaleLowerCase());
  const cue = translated.toLocaleLowerCase();
  const fitsEnglish = (r) => {
    if (to !== 'en') return '';
    const id = r.id || '';
    const hints = id === 'de-sep-wehtun'
      ? ['hurts','hurt','aches','ache','painful','pain']
      : (Array.isArray(r.glosses) ? r.glosses : String(r.englishHint || '').split(/\s+or\s+|\s*\/\s*/i)).filter(Boolean);
    const contextTokens = phraseGrammarTokensV21(translated).map(x => x.text);
    const present = hints.find(x => {
      const wanted = phraseGrammarTokensV21(x).map(v => v.text);
      return wanted.length && contextTokens.some((_,i)=> wanted.every((part,j)=>contextTokens[i+j]===part));
    });
    return present || '';
  };
  const candidates = [];
  for (const r of Array.isArray(rules) ? rules : []) {
    if (r.language !== language) continue;
    const declaredHead = Array.isArray(r.head) ? r.head : [];
    const tail = Array.isArray(r.tail) ? r.tail : [];
    if (!declaredHead.length) continue;
    for (let i=0;i<tokens.length;i++) {
      // Separable verbs list inflected ALTERNATIVES, not simultaneous words.
      const head = r.kind==='separable-verb' ? [tokens[i]?.text] : declaredHead;
      if (r.kind==='separable-verb' && !declaredHead.includes(tokens[i]?.text)) continue;
      const repeatedStem = String(head[0]||'').toLocaleLowerCase().repeat(2);
      const repeatedSuffix = tokens[i].text.startsWith(repeatedStem)
        ? tokens[i].text.slice(repeatedStem.length) : '';
      const repeatToken = tokens[i].text===repeatedStem ||
        (language==='ja' && ['だ','です','ね','よ'].includes(repeatedSuffix));
      if ((r.kind==='reduplication'||r.kind==='lexicalized-reduplication') && head.length===1 && tail.length===1 &&
          head[0]===tail[0] && repeatToken &&
          (selected===tokens[i].text || (language==='ja' && selected===repeatedStem) ||
           (['ja','ko'].includes(language) && selected===head[0]))) {
        const matchedEnglish=fitsEnglish(r);
        candidates.push({r,headAt:i,tailAt:i,indices:[i],display:tokens[i].raw,
          override:Boolean(matchedEnglish&&to==='en'),preferred:matchedEnglish,
          supported:Boolean(matchedEnglish)});
      }
      if (!hitSequence(head,i)) continue;
      if (!tail.length) {
        if (selectedPositions.includes(i)) candidates.push({r,headAt:i,tailAt:-1,indices:[i],display:tokens[i].raw,
          override:false,supported:false,preferred:''});
        continue;
      }
      const start = i+head.length;
      for (let j=start;j<=Math.min(tokens.length-tail.length,start+Math.min(Number(r.maxGap)||0,25));j++) {
        if (!hitSequence(tail,j)) continue;
        const indices = [...head.map((_,k)=>i+k),...tail.map((_,k)=>j+k)];
        if (!indices.some(n=>selectedPositions.includes(n))) continue;
        const between = context.slice(tokens[start-1].end, tokens[j].index);
        if (/[.!?;:。？！\n]/u.test(between)) continue; // never cross a sentence/clause boundary
        if (r.kind==='separable-verb' && /[,，]/u.test(between)) continue; // avoid bridging independent clauses
        // Two consecutive repeated conjunctions with no intervening content do
        // not prove there are two coordinated arguments.
        if (r.kind==='paired' && head.join(' ')===tail.join(' ') && j===start) continue;
        const match = fitsEnglish(r);
        const textbook = Boolean(r.verifiedTextbook);
        const negativeCue = /\b(nein|nicht|kein\w*|no|not|never|don't|doesn't|isn't|won't)\b/iu.test(previous + ' ' + context + ' ' + translated);
        const refuting = r.id==='de-repeat-doch-doch' && negativeCue;
        let preferred = '';
        let override = false;
        if (to==='en' && r.kind!=='discourse') {
          if (r.id==='de-sep-wehtun') {
            preferred = match || (/^(tat|taten)$/.test(tokens[i].text) ? 'hurt' : 'hurts');
            override = textbook;
          } else if (refuting) {
            preferred = 'yes, actually'; override=true;
          } else if (r.id==='de-repeat-doch-doch') {
            preferred = ''; override = false;
          } else if (r.kind==='paired' && (textbook || match)) {
            preferred = String(r.englishHint || '').trim(); override = Boolean(preferred && (textbook || match));
          } else if (match) {
            preferred = match; override = true;
          }
        }
        const literalJoin = /^[-‐‑–]$/u.test(between);
        if (r.kind==='lexicalized-reduplication' && !literalJoin) continue;
        const display = `${tokens.slice(i,start).map(t=>t.raw).join(' ')}${literalJoin ? between : ' … '}${tokens.slice(j,j+tail.length).map(t=>t.raw).join(' ')}`;
        candidates.push({r,headAt:i,tailAt:j,indices,display,override,preferred,supported:Boolean(match)||refuting});
      }
    }
  }
  candidates.sort((a,b)=>Number(b.override)-Number(a.override) ||
    Number(b.r.verifiedTextbook)-Number(a.r.verifiedTextbook) ||
    Number(b.supported)-Number(a.supported) ||
    b.indices.length-a.indices.length);
  const hit = candidates[0];
  if (!hit) return null;
  const note=String(hit.r.explanation||'').slice(0,260);
  return {id:hit.r.id, kind:hit.r.kind, display:hit.display,
    indices:hit.indices, selectedWord:selected, preferred:hit.preferred,
    override:hit.override, matchedTextbook:Boolean(hit.r.verifiedTextbook),
    contextSupported:hit.supported, englishHint:hit.r.englishHint || '',
    explanation:note, sourceUrl:hit.r.sourceUrl || '',
    provenance:hit.r.provenance || []};
}

// A long German noun can comprise two REAL dictionary lemmas even when there
// is no whole-compound headword: Dudelsack + Spieler(n) -> bagpipe players.
// Accept the translated subtitle's exact adjacent words only when BOTH parts
// have human dictionary headwords and their English glosses match in order.
// This is compositional evidence from one underlying dictionary family, not
// two publishers, and does not use fuzzy substring/positional guessing.
async function verifiedGermanCompoundSubtitle(word, sourceLanguage, targetLanguage,
  sourceContext, translatedContext, sourceWordIndex = null) {
  if (baseLanguageCode(sourceLanguage) !== 'de' || baseLanguageCode(targetLanguage) !== 'en' ||
      typeof OpenSubDictionary === 'undefined' || !OpenSubDictionary.lookup) return null;
  const full = String(word || '').normalize('NFKC').toLocaleLowerCase();
  if (!/^[a-zäöüß]{11,48}$/u.test(full) || !vocabularyLiteralPhraseInContext(word,sourceContext)) return null;
  const sourceTokens = vocabularySourceWordTokens(sourceContext,sourceLanguage);
  if (sourceWordIndex !== null && Number.isInteger(Number(sourceWordIndex)) &&
      sourceTokens[Number(sourceWordIndex)] !== normalizedVocabularyTokens(word)[0]) return null;
  const english = normalizedVocabularyTokens(translatedContext);
  const surface = [...String(translatedContext || '').matchAll(/[\p{L}\p{N}]+/gu)];
  if (english.length < 2 || english.length !== surface.length) return null;
  const cache = new Map();
  const directGlosses = async lemma => {
    if (cache.has(lemma)) return cache.get(lemma);
    const rows = await OpenSubDictionary.lookup(lemma,'de','en',null,false,false).catch(()=>[]);
    const glosses = [...new Set(rows.filter(item =>
      /^(?:freedict-local|wikdict-local|apertium-local|cc-cedict-local)$/.test(
        String(item?.dictionaryEvidence || '')))
      .map(item => cleanVocabularyCandidateText(item.text).toLocaleLowerCase())
      .filter(text => text.length >= 3 && text.length <= 35 &&
        normalizedVocabularyTokens(text).length === 1))].slice(0,24);
    cache.set(lemma,glosses);
    return glosses;
  };
  // Minimum five letters in the first lemma and four in the second avoids
  // treating function-word fragments as productive German compounds.
  for (let at=5; at<=full.length-4 && at<29; at++) {
    const left=full.slice(0,at),right=full.slice(at);
    const leftGlosses=await directGlosses(left);
    if (!leftGlosses.length) continue;
    const rightForms=[right];
    if (right.length>5 && right.endsWith('n')) rightForms.push(right.slice(0,-1));
    if (right.length>6 && right.endsWith('en')) rightForms.push(right.slice(0,-2));
    for (const rightLemma of [...new Set(rightForms)]) {
      if (rightLemma.length<4) continue;
      const rightGlosses=await directGlosses(rightLemma);
      if (!rightGlosses.length) continue;
      for (let i=0; i<english.length-1; i++) {
        const leftEnd=surface[i].index+surface[i][0].length;
        const between=String(translatedContext).slice(leftEnd,surface[i+1].index);
        if (!/^\s+$/u.test(between)) continue;
        const first=leftGlosses.find(gloss=>vocabularyTargetTokensMatch(gloss,english[i]));
        const second=rightGlosses.find(gloss=>vocabularyTargetTokensMatch(gloss,english[i+1]));
        if (!first || !second) continue;
        return {text:String(translatedContext).slice(surface[i].index,
          surface[i+1].index+surface[i+1][0].length),
          leftLemma:left,rightLemma,leftGloss:first,rightGloss:second,
          evidence:'two-attested-source-components-one-dictionary-family'};
      }
    }
  }
  return null;
}

// Never count a target word from a DIFFERENT sentence as context evidence for
// the selected source word. Subtitles often combine two sentences in one cue:
// "Was hältst du von ihr? Sie ..." / "What do you ...? She ...". Apply this
// to every language pair when the sentence counts pair unambiguously; otherwise
// keep the complete cue, rather than guessing a sentence correspondence.
function vocabularyPairedSentenceWindow(word, sourceContext, translatedContext, sourceWordIndex,
  sourceLanguage='') {
  const split = text => [...String(text || '').matchAll(/[^.!?。！？]+(?:[.!?。！？]+|$)/gu)]
    .map(match => String(match[0]).trim()).filter(part => normalizedVocabularyTokens(part).length);
  const sourceParts = split(sourceContext), targetParts = split(translatedContext);
  const sourceWords = vocabularySourceWordTokens(sourceContext,sourceLanguage);
  const selectedWords = normalizedVocabularyTokens(word);
  const explicitIndex = sourceWordIndex !== null && sourceWordIndex !== undefined &&
    Number.isInteger(Number(sourceWordIndex));
  if (explicitIndex && (sourceWordIndex < 0 || sourceWordIndex >= sourceWords.length)) return null;
  const at = explicitIndex ? Number(sourceWordIndex) : sourceWords.indexOf(selectedWords[0]);
  if (at < 0 || sourceWords[at] !== selectedWords[0]) return null;
  let scope = {sourceContext,translatedContext,sourceWordIndex:at};
  let changed = false;
  if (sourceParts.length >= 2 && sourceParts.length <= 8 &&
      sourceParts.length === targetParts.length) {
    let offset = 0;
    for (let index = 0; index < sourceParts.length; index++) {
      const count = vocabularySourceWordTokens(sourceParts[index],sourceLanguage).length;
      if (at >= offset && at < offset + count) {
        scope = {sourceContext:sourceParts[index],translatedContext:targetParts[index],
          sourceWordIndex:at-offset,sentenceIndex:index};
        changed = true;
        break;
      }
      offset += count;
    }
  }
  // Two matching comma/semicolon-separated clauses are stronger ownership
  // evidence than relative word position across the entire subtitle. This
  // prevents "ich" in clause 2 inheriting the "me" from "Excuse me" in
  // clause 1. Do not force a correspondence if the punctuation counts differ
  // (e.g. German "Ich weiß, wie..." -> English "I know how...").
  const clauses = text => String(text||'').split(/[,;，；]/u)
    .map(part=>part.trim()).filter(part=>normalizedVocabularyTokens(part).length);
  const left=clauses(scope.sourceContext), right=clauses(scope.translatedContext);
  if (left.length >= 2 && left.length <= 6 && left.length === right.length) {
    let offset=0;
    for (let index=0;index<left.length;index++) {
      const count=vocabularySourceWordTokens(left[index],sourceLanguage).length;
      if (scope.sourceWordIndex >= offset && scope.sourceWordIndex < offset+count) {
        return {...scope,sourceContext:left[index],translatedContext:right[index],
          sourceWordIndex:scope.sourceWordIndex-offset,clauseIndex:index};
      }
      offset+=count;
    }
  }
  return changed ? scope : null;
}

// A preposition's governed meaning can differ from its standalone gloss.
// These are bounded, auditable source + paired-target construction rules,
// NOT new dictionary publishers. A future rule for another language pair
// uses the same matcher and must carry both exact sequences. Never infer the
// translation from proximity alone (auf must not inherit stolz -> proud).
const VOCABULARY_GOVERNED_SENSES = [
  {from:'de',to:'en',source:['stolz','auf'],selected:1,
    target:['proud','of'],text:'of',explanation:'In “stolz auf” (proud of), “auf” supplies the preposition “of”.'},
  {from:'de',to:'en',source:['komm','schon'],selected:0,
    target:['come','on'],text:'come',explanation:'“Komm schon” is an encouragement; “komm” is the imperative “come”.'},
  {from:'de',to:'en',source:['lässt','mich','nicht','in','ruhe'],selected:0,
    target:['leave','me','alone'],text:'leave',explanation:'“Nicht in Ruhe lassen” means to not leave someone alone.'}
];
function verifiedGovernedVocabularySense(word, sourceLanguage, targetLanguage,
  sourceContext, translatedContext, sourceWordIndex, rules=VOCABULARY_GOVERNED_SENSES) {
  const original=vocabularySourceWordTokens(sourceContext,sourceLanguage);
  const translated=vocabularyContextTokens(translatedContext);
  const selected=normalizedVocabularyTokens(word)[0];
  const at=Number.isInteger(sourceWordIndex) && sourceWordIndex>=0 &&
    original[sourceWordIndex]===selected ? sourceWordIndex : original.indexOf(selected);
  if (at<0) return null;
  for (const rule of rules) {
    if (baseLanguageCode(sourceLanguage)!==rule.from || baseLanguageCode(targetLanguage)!==rule.to)
      continue;
    const start=at-rule.selected;
    if (start<0 || !rule.source.every((part,i)=>
      original[start+i]===normalizedVocabularyTokens(part)[0])) continue;
    const cue=rule.target;
    if (!translated.some((token,i)=>token===cue[0] && cue.every((part,j)=>translated[i+j]===part)))
      continue;
    return {text:rule.text,explanation:rule.explanation || 'Verified governed construction',
      evidence:'paired-sentence-governed-construction',sourceTokens:rule.source,
      targetTokens:cue,selectedIndex:at};
  }
  // German da(r)-preposition adverbs are compositional: davon, damit,
  // darüber, dafür... Their selected translation can be a short English
  // phrase. Match that *entire phrase* within the paired target clause;
  // never lift the nearest English adjective/noun as the adverb's meaning.
  if (baseLanguageCode(sourceLanguage)==='de' &&
      baseLanguageCode(targetLanguage)==='en' &&
      /^(?:da|dar)(?:von|mit|für|fuer|über|ueber|an|auf|aus|in)$/u.test(selected)) {
    const bases={von:'from',mit:'with',für:'for',fuer:'for',über:'about',
      ueber:'about',an:'at',auf:'on',aus:'out of',in:'in'};
    const prefix=selected.startsWith('dar') ? 3 : 2;
    const base=selected.slice(prefix),english=bases[base];
    const phrase=english ? [...normalizedVocabularyTokens(english),'it'] : [];
    if (phrase.length && translated.some((token,i)=> token===phrase[0] &&
        phrase.every((part,j)=>translated[i+j]===part)))
      return {text:phrase.join(' '),explanation:'Verified da(r)-preposition adverb in this subtitle',
        evidence:'paired-sentence-pronominal-adverb',sourceTokens:[selected],
        targetTokens:phrase,selectedIndex:at};
  }
  return null;
}

async function calculateContextualVocabularyOptions(message) {
  let sourceLanguage = String(message.sourceLanguage || 'auto');
  const targetLanguage = String(message.targetLanguage || 'en');
  const word = String(message.text || '').trim();
  let sourceContext = String(message.sourceContext || '').trim();
  let translatedContext = String(message.translatedContext || '').trim();
  let sourceWordIndex = message.sourceWordIndex !== null && message.sourceWordIndex !== undefined && Number.isInteger(Number(message.sourceWordIndex))
    ? Number(message.sourceWordIndex)
    : null;
  let quickTranslation = cleanVocabularyCandidateText(message.quickTranslation || '');
  if (!word) return { ok: true, options: [], sourceLanguage: sourceLanguage === 'auto' ? '' : sourceLanguage, quickValid: null, bestText: '' };
  if (sourceLanguage === 'auto') sourceLanguage = await detectLanguage(sourceContext || word, String(message.sessionKey || 'vocab-options'));
  const resultCacheKey = contextWordKey(sourceLanguage, targetLanguage, word,
    sourceContext, translatedContext, sourceWordIndex);
  const cachedResult = await cachedContextualOptions(resultCacheKey);
  if (cachedResult && cachedResult.coreRevision === VOCAB_CORE_REVISION) return cachedResult;
  const sentenceWindow = vocabularyPairedSentenceWindow(word,sourceContext,translatedContext,
    sourceWordIndex,sourceLanguage);
  if (sentenceWindow) {
    sourceContext = sentenceWindow.sourceContext;
    translatedContext = sentenceWindow.translatedContext;
    sourceWordIndex = sentenceWindow.sourceWordIndex;
  } else if (/[.!?]\s+\S|[。！？]/u.test(sourceContext) ||
             /[.!?]\s+\S|[。！？]/u.test(translatedContext)) {
    // Sentence boundaries do not pair: dictionary alternatives are still
    // available, but none may claim a target word from an unknown sentence.
    translatedContext = '';
  }
  const governedSense=verifiedGovernedVocabularySense(word,sourceLanguage,targetLanguage,
    sourceContext,translatedContext,sourceWordIndex);
  const phraseGrammar = baseLanguageCode(sourceLanguage) === baseLanguageCode(targetLanguage) ? null :
    phraseGrammarMatchV21(await loadPhraseGrammarCatalogV21(),
      {...message,sourceLanguage,targetLanguage,sourceContext,translatedContext,sourceWordIndex});
  if (vocabularyTranslationIsSourceEcho(word, quickTranslation, sourceLanguage, targetLanguage)) quickTranslation = '';

  // An isolated translation is only a possible dictionary sense, not the answer to a
  // contextual question. It may be a different part of speech (German 'warte' the noun
  // versus 'warte' the verb), or an unrelated common use of a polysemous word.
  // Independent, packaged FreeDict word senses are resolved locally from a small shard.
  // For an interactive deep lookup, Wiktionary can corroborate or challenge
  // the FreeDict ranking even when the offline pack has an entry.
  const dictionaryPromise = (async () => {
    const offline = typeof OpenSubDictionary !== 'undefined'
      ? await OpenSubDictionary.lookup(word, sourceLanguage, targetLanguage, sourceWordIndex, true, true).catch(() => [])
      : [];
    // With consensus enabled, Wiktionary is fetched once as the independent
    // reference below. Treating a missing pack's Wiktionary fallback as a
    // second offline vote would spuriously count the same source twice.
    return offline.length ? offline : (message.onlineConsensus === true ? []
      : await wiktionaryVocabularyCandidates(word, sourceLanguage, targetLanguage).catch(() => []));
  })();
  const secondaryDictionaryPromise = message.onlineConsensus === true
    ? checkedWiktionaryVocabularyCandidates(word, sourceLanguage, targetLanguage,translatedContext)
    : Promise.resolve({ entries:[], status:'not-requested', elapsedMs:0 });
  const [pretranslatedCue, rawDictionaryCandidates, referenceResult] = await Promise.all([
    getContextWord(sourceLanguage, targetLanguage, word,
      sourceContext, translatedContext, sourceWordIndex),
    dictionaryPromise, secondaryDictionaryPromise
  ]);
  const independentDictionaryCandidates = referenceResult.entries || [];
  // Only the actual selected word may own an exact dictionary entry. If a
  // suspiciously short source word has a sense that is also directly present
  // in an adjacent word's local lexicon, don't let that cue match become the
  // selected word's "dictionary core" without independent verification.
  const neighborClaimed = new Set();
  if (normalizedVocabularyTokens(word)[0]?.length <= 3 && sourceContext) {
    await Promise.all(rawDictionaryCandidates.slice(0, 5).filter(item =>
      vocabularyPhraseOccursInContext(item.text, translatedContext)).map(async item => {
      if (await forwardCueNeighborOwnsSense(item.text, word, sourceLanguage, targetLanguage,
        sourceContext, sourceWordIndex)) neighborClaimed.add(normalizedCacheWord(item.text));
    }));
  }
  const dictionaryCandidates = rawDictionaryCandidates.filter(item => !neighborClaimed.has(normalizedCacheWord(item.text)));
  const compoundEvidence = await verifiedGermanCompoundSubtitle(word,sourceLanguage,targetLanguage,
    sourceContext,translatedContext,sourceWordIndex);
  const dictionaryHasCueMeaning = [...dictionaryCandidates, ...independentDictionaryCandidates]
    .some(item => vocabularyPhraseOccursInContext(item.text, translatedContext));
  const reverseCueCandidates = dictionaryHasCueMeaning ? []
    : await reverseSubtitleLexicalEvidence(word, sourceLanguage, targetLanguage,
      sourceContext, translatedContext, sourceWordIndex);
  // LanguageModel.create/prompt and the second model validation pass were on
  // every click's critical path, even with a reliable dictionary AND an exact
  // translation visible in the subtitle. For these cases the two lexicons and
  // subtitle are sufficient; save the slow model for genuinely missing words.
  const bridgeResult = message.onlineConsensus === true
    ? await supplementalOfflineVocabularyBridges(word, sourceLanguage, targetLanguage,
      dictionaryCandidates, independentDictionaryCandidates, translatedContext, reverseCueCandidates)
    : {entries:[],status:'not-requested',attempted:0,routes:[]};
  const backboneReverseSuggestions = !governedSense && !dictionaryHasCueMeaning &&
    !reverseCueCandidates.length
    ? await reverseBackboneSubtitleSuggestions(word,sourceLanguage,targetLanguage,
      sourceContext,translatedContext,sourceWordIndex) : [];
  const bridgeCandidates = [...(bridgeResult.entries || []),...backboneReverseSuggestions];
  const needsModel = !dictionaryCandidates.length && !independentDictionaryCandidates.length &&
    !reverseCueCandidates.length && !bridgeCandidates.length;
  let isolatedRescue = '';
  if (neighborClaimed.size && !dictionaryCandidates.length) {
    try { isolatedRescue = cleanVocabularyCandidateText(
      await translateWithRecovery(word, sourceLanguage, targetLanguage)); } catch (_) {}
    if (vocabularyTranslationIsSourceEcho(word, isolatedRescue, sourceLanguage, targetLanguage)) isolatedRescue = '';
  }
  let model = null;
  if (needsModel) {
    try { model = await getVocabularyLanguageModel(sourceLanguage, targetLanguage); } catch (_) {}
  }

  let ai = { options: [], alignedText: '' };
  if (model) {
    try {
      const prompt = [
        'Suggest possible translations for ONE exact selected word. You are generating CANDIDATES only; another translator will verify every candidate.',
        `Source language: ${sourceLanguage}. Target language: ${targetLanguage}.`,
        `Selected word exactly as written: ${word}`,
        sourceContext ? `Source sentence/context: ${sourceContext}` : '',
        translatedContext ? `Existing translated subtitle/context: ${translatedContext}` : '',
        'Return ONLY compact JSON with keys context, standard, alternatives, aligned.',
        'context = the likely meaning of this EXACT inflected word in this occurrence, using both subtitle sentences. A one-word selection MUST NOT absorb neighboring words.',
        'standard = shortest common standalone dictionary translation.',
        'alternatives = up to 8 other concise dictionary senses of THIS WORD ONLY.',
        'aligned = shortest target span corresponding ONLY to the selected word, even inside an English contraction or inflection. Example: German das in "das ist gut" -> English "that" in "that\'s good"; German warte -> "wait" in "waiting". For großes Glück -> great happiness, selected großes => great, NEVER great happiness.',
        'Do not explain. Do not translate neighboring words or a clause.'
      ].filter(Boolean).join('\n');
      ai = parseVocabularyModelResponse(await promptVocabularyModel(model, prompt));
    } catch (_) {}
  }

  // Add word-sense evidence from the independent offline bilingual lexicon (or the
  // legacy Wiktionary fallback where no pack is available). Rank senses against the
  // original translated subtitle; being in a dictionary does not prove cue alignment.
  const reciprocalCandidates = await reciprocalOfflineVocabularyEvidence(
    word, sourceLanguage, targetLanguage, dictionaryCandidates);
  const consensus = rankVocabularySenseConsensus({
    offline:dictionaryCandidates,
    reference:independentDictionaryCandidates,
    reciprocal:reciprocalCandidates,
    reverseCue:reverseCueCandidates,
    bridge:bridgeCandidates,
    translatedContext,
    sourceContext,
    sourceWordIndex,
    sourceLanguage,
    targetLanguage,
    word,
    pretranslatedCue,
    modelStandard:ai.options.find(item => item.label === 'Common / base')?.text || '',
    isolated:quickTranslation
  });
  const rankedDictionaryCandidates = dictionaryCandidates.map((item, rank) => ({ ...item, rank }))
    .sort((a, b) => {
      const score = item => vocabularyLiteralPhraseInContext(item.text, translatedContext) ? 0
        : (vocabularyPhraseOccursInContext(item.text, translatedContext) ? 1 : 2);
      return score(a) - score(b) || a.rank - b.rank;
    });
  const nominalParaphraseCandidates = dictionaryHasCueMeaning || reverseCueCandidates.length ? []
    : await reverseCueGermanNominalParaphrase(word, sourceLanguage, targetLanguage,
      sourceContext, translatedContext, sourceWordIndex);
  const generatedCandidates = uniqueCandidateOptions([
    // Keep dictionary evidence when a pretranslated cue proposes the same
    // meaning; otherwise deduplication would turn a valid lexical sense into
    // an expensive reverse-translation guess.
    ...rankedDictionaryCandidates,
    ...independentDictionaryCandidates.slice(0, 8).map(item => ({
      ...item, label:'Wiktionary · independent dictionary'
    })),
    ...reverseCueCandidates,
    ...bridgeCandidates,
    ...nominalParaphraseCandidates,
    ...(pretranslatedCue ? [{ text:pretranslatedCue.text, label:'Pretranslated cue context' }] : []),
    ...(ai.options.filter(item => item.label === 'In context')),
    ...(ai?.alignedText ? [{ text: ai.alignedText, label: 'Subtitle context' }] : []),
    ...(ai.options.filter(item => item.label === 'Common / base')),
    ...(isolatedRescue ? [{text:isolatedRescue, label:'Isolated word translation · provisional'}] : []),
    ...(ai.options.filter(item => item.label === 'Alternative')),
    ...((pretranslatedCue?.alternatives || []).map(text => ({ text, label:'Suggested alternative' })))
  ], word, sourceLanguage, targetLanguage);

  const validationContext = {
    word, sourceLanguage, targetLanguage, sourceContext, translatedContext, sourceWordIndex
  };
  const lexicalCandidates = generatedCandidates.filter(item => item.dictionaryEvidence);
  const dictionaryMatchesSubtitle = lexicalCandidates.some(item =>
    vocabularyPhraseOccursInContext(item.text, translatedContext));
  // Senses from a real dictionary validate locally. Only if none match the
  // subtitle should a tiny number of cue/model guesses enter the potentially
  // slow reverse-Translator path. Never serially translate 24 candidates.
  const nonDictionaryContextCandidates = dictionaryMatchesSubtitle ? []
    : (needsModel
      ? generatedCandidates.filter(item => !item.dictionaryEvidence).slice(0, 8)
      : generatedCandidates.filter(item => !item.dictionaryEvidence &&
        vocabularyPhraseOccursInContext(item.text, translatedContext)).slice(0, 2));
  const verifiedGenerated = await translatorValidatedVocabularyAlternatives(
    [...lexicalCandidates, ...nonDictionaryContextCandidates], validationContext);
  const validationPool = uniqueCandidateOptions([
    ...generatedCandidates,
    ...(quickTranslation ? [{ text:quickTranslation, label:'Isolated translation' }] : [])
  ], word, sourceLanguage, targetLanguage);
  // A second, independent model pass can recognize context-only equivalences whose reverse
  // translation gives a lemma or synonym instead of the original inflected token.
  // These still need actual target-subtitle evidence to become default choices.
  const modelValidation = model
    ? await verifyVocabularyCandidates(model, validationPool, validationContext)
    : null;
  const approvedByModel = new Set((modelValidation?.validIndices || [])
    .map(index => normalizedCacheWord(validationPool[index]?.text)));
  for (const candidate of validationPool) {
    if (verifiedGenerated.some(item => normalizedCacheWord(item.text) === normalizedCacheWord(candidate.text))) continue;
    if (!approvedByModel.has(normalizedCacheWord(candidate.text))) continue;
    if (!vocabularyPhraseOccursInContext(candidate.text, translatedContext)) continue;
    // Standalone multiword candidates are too likely to swallow adjacent target words.
    if (normalizedVocabularyTokens(candidate.text).length > 1) continue;
    verifiedGenerated.push({
      text:candidate.text, label:candidate.label || 'Context-verified',
      inSubtitle:true, backSupported:false, modelValidated:true,
      contextAlignmentScore: subtitleContextAlignmentScore(word, candidate.text,
        sourceContext, translatedContext, sourceWordIndex,sourceLanguage)
    });
  }

  // "Subtitle context" is now a RANKING over already-verified meanings, not a free-form phrase
  // invented by the LanguageModel. Among genuine meanings that literally occur in the subtitle,
  // choose the shortest one closest to the clicked source word's relative position.
  // Position alone can misassign an English target word to an adjacent German
  // (or other-language) source word. Reject only proven reverse-lexicon conflicts;
  // an unavailable reverse entry is not negative evidence.
  // Source ownership is POSITIVE evidence, not simply the absence of a
  // counterexample. Previous versions promoted "proud" as the contextual
  // translation of "auf" because it appeared nearby and no reverse lookup
  // managed to prove the neighboring adjective owned it. The candidate must
  // actually translate the clicked source word in a dictionary/reverse cue.
  // Across sparse language pairs, do not present an unverified model guess
  // as a confidently aligned subtitle meaning.
  const subtitlePool=positivelyBoundSubtitleCandidates(verifiedGenerated,
    dictionaryCandidates,independentDictionaryCandidates,reverseCueCandidates,
    targetLanguage,neighborClaimed);
  const ownedByNeighbor = new Set();
  await Promise.all(subtitlePool.map(async item => {
    if (await subtitleSenseBelongsToNeighbor(item.text, word, sourceLanguage,
      targetLanguage, sourceContext, sourceWordIndex, dictionaryCandidates) ||
      (normalizedVocabularyTokens(word)[0]?.length <= 3 &&
        await forwardCueNeighborOwnsSense(item.text, word, sourceLanguage,
          targetLanguage, sourceContext, sourceWordIndex)))
      ownedByNeighbor.add(normalizedCacheWord(item.text));
  }));
  const eligibleSubtitle = subtitlePool.filter(item =>
    !ownedByNeighbor.has(normalizedCacheWord(item.text)));
  const subtitleOption = eligibleSubtitle
    .sort((a, b) => {
      const aLiteral = vocabularyLiteralPhraseInContext(a.text, translatedContext);
      const bLiteral = vocabularyLiteralPhraseInContext(b.text, translatedContext);
      if (aLiteral !== bLiteral) return aLiteral ? -1 : 1;
      const as = Number.isFinite(a.contextAlignmentScore) ? a.contextAlignmentScore : Number.POSITIVE_INFINITY;
      const bs = Number.isFinite(b.contextAlignmentScore) ? b.contextAlignmentScore : Number.POSITIVE_INFINITY;
      if (as !== bs) return as - bs;
      const at = normalizedVocabularyTokens(a.text).length;
      const bt = normalizedVocabularyTokens(b.text).length;
      return at - bt;
    })[0] || null;
  const modelPreferredText = modelValidation?.bestIndex >= 0
    ? String(validationPool[modelValidation.bestIndex]?.text || '') : '';
  const modelPreferred = eligibleSubtitle.find(item =>
    normalizedCacheWord(item.text) === normalizedCacheWord(modelPreferredText)) || null;
  const pretranslatedPreferred = eligibleSubtitle.find(item =>
    normalizedCacheWord(item.text) === normalizedCacheWord(pretranslatedCue?.text || '')) || null;
  const aiContextText = ai.options.find(option => option.label === 'In context')?.text || '';
  const aiContextPreferred = eligibleSubtitle.find(item =>
    normalizedCacheWord(item.text) === normalizedCacheWord(aiContextText)) || null;
  const contextualBest = modelPreferred || pretranslatedPreferred || aiContextPreferred || subtitleOption;

  // Dictionary senses remain useful alternatives, but do not beat an independently
  // supported sense that fits this particular subtitle.
  const dictionaryOption = verifiedGenerated.find(item => item.isDictionary);
  const singleWordVerified = verifiedGenerated.find(item => normalizedVocabularyTokens(item.text).length === 1);
  // The word's standalone/core meaning is distinct from its use in this cue.
  // The latter must not replace the former in saved vocabulary or quick study.
  const standardText = consensus.standardText || dictionaryCandidates.find(item => item?.text &&
    !vocabularyTranslationIsSourceEcho(word, item.text, sourceLanguage, targetLanguage))?.text || '';
  const standardEvidence = consensus.ranked.find(item =>
    vocabularyConsensusSenseKey(item.text,targetLanguage) === vocabularyConsensusSenseKey(standardText,targetLanguage));
  const inflectedContextPreferred = standardEvidence?.subtitle && standardEvidence?.lexicalSources?.length
    ? vocabularySubtitleInflectedSurface(standardText, translatedContext, targetLanguage) : '';
  const bestText = standardText || isolatedRescue || singleWordVerified?.text || dictionaryOption?.text ||
    contextualBest?.text || (!neighborClaimed.has(normalizedCacheWord(quickTranslation)) ? quickTranslation : '') || '';
  const contextSense = contextualBest?.inSubtitle ? contextualBest.text :
    (consensus.verifiedContextDominant && vocabularyPhraseOccursInContext(
      standardText,translatedContext) ? standardText : '');
  const contextText = contextSense
    ? (vocabularySubtitleInflectedSurface(contextSense,translatedContext,targetLanguage) ||
      vocabularySubtitleSurface(contextSense, translatedContext) || contextSense) : '';
  const alignedText = contextText;
  const bestKey = normalizedCacheWord(bestText);
  const consensusByText = new Map(consensus.ranked.map(item => [vocabularyConsensusSenseKey(item.text, targetLanguage), item]));
  const consensusLabel = (text, fallback = 'Verified alternative') => {
    const item = consensusByText.get(vocabularyConsensusSenseKey(text, targetLanguage));
    if (!item) {
      // Keep every dropdown label short. These are labels for the user, not
      // additional lexical votes; detailed providers stay in debug metadata.
      if (/wiktionary|offline|dictionary|lexicon|bridge/i.test(fallback))
        return `1 source${vocabularyPhraseOccursInContext(text, translatedContext) ? ' + context' : ''}`;
      return 'Unverified';
    }
    // Keep the full provider names in sourceLabels for diagnostics, not in the
    // user's compact choice menu. Reverse checks of the same dictionary family
    // are not counted as independent lexical sources.
    const count = item.displaySourceCount || 0;
    if (!count && item.backboneSeen)
      return `Backbone${item.subtitle ? ' + context' : ''}`;
    if (!count && item.offlineFamilies?.has('bridge'))
      return `Bridge-checked${item.subtitle ? ' + context' : ''}`;
    if (!count && item.subtitle) return 'Context · unverified';
    const label = count ? `${count} source${count === 1 ? '' : 's'}` : fallback;
    return label + (item.subtitle && count ? ' + context' : '');
  };
  const validOptions = uniqueCandidateOptions([
    ...(inflectedContextPreferred ? [{text:inflectedContextPreferred,
      label:'Dictionary meaning · actual subtitle inflection'}] : []),
    ...(standardText ? [{ text:standardText, label:consensusLabel(standardText, 'Dictionary · core meaning') }] : []),
    ...consensus.ranked.filter(item => item.offline || item.wiktionary || item.reverseCue)
      .map(item => ({ text:item.text, label:consensusLabel(item.text) })),
    ...(bestText ? [{ text:bestText, label:consensusLabel(bestText, 'Dictionary / provisional') }] : []),
    // Dictionary-backed senses remain alternatives. A sentence word that
    // merely passed model/back-translation checks cannot become an option
    // when real direct lexical evidence exists: this is how "auf" acquired
    // the unrelated suggestion "proud" from nearby "stolz".
    ...verifiedGenerated.filter(item=>
      positivelyBoundSubtitleCandidates([item],dictionaryCandidates,
        independentDictionaryCandidates,reverseCueCandidates,targetLanguage).length>0 ||
      (item.isDictionary && [...dictionaryCandidates,...independentDictionaryCandidates,
        ...bridgeCandidates].some(lex=>vocabularyConsensusSenseKey(lex.text,targetLanguage)===
          vocabularyConsensusSenseKey(item.text,targetLanguage))) ||
      (!dictionaryCandidates.length && !independentDictionaryCandidates.length &&
        item.backSupported && item.inSubtitle))
      .map(item => ({
      text: item.text,
      label:consensusLabel(item.text, item.inSubtitle
        ? 'Subtitle context · not independently corroborated'
        : (item.label || 'Verified alternative'))
    })),
    ...independentDictionaryCandidates.slice(0, 8).map(item => ({
      text:vocabularyConsensusSenseText(item.text, targetLanguage),
      label:consensusLabel(vocabularyConsensusSenseText(item.text, targetLanguage), '1 source')
    })),
    ...(isolatedRescue ? [{ text:isolatedRescue, label:'Unverified' }] : []),
    ...(quickTranslation && !dictionaryCandidates.length && !independentDictionaryCandidates.length &&
      !neighborClaimed.has(normalizedCacheWord(quickTranslation))
      ? [{ text:quickTranslation, label:'Unverified' }] : [])
  ], word, sourceLanguage, targetLanguage);

  const result = {
    ok: true,
    coreRevision: VOCAB_CORE_REVISION,
    referenceCheck: { status:referenceResult.status || 'unknown', elapsedMs:referenceResult.elapsedMs || 0,
      candidateCount:independentDictionaryCandidates.length },
    bridgeCheck:{status:bridgeResult.status,attempted:bridgeResult.attempted,
      confirmedCandidates:(bridgeResult.entries || []).length,
      provisionalBackboneReverseSuggestions:backboneReverseSuggestions.length,
      routes:bridgeResult.routes},
    excludedNeighborMeanings:[...neighborClaimed],
    isolatedRescue,
    sourceLanguage,
    targetLanguage,
    options: validOptions,
    alignedText,
    quickValid: quickTranslation ? verifiedGenerated.some(item => normalizedCacheWord(item.text) === normalizedCacheWord(quickTranslation)) : false,
    bestText,
    standardText,
    inflectedContextPreferred,
    inflectedContextLemma:inflectedContextPreferred ? standardText : '',
    standardSources:consensus.standardSources,
    standardLexicalSources:consensus.standardLexicalSources,
    standardContextCorroborated:consensus.standardContextCorroborated,
    independentLexicalPreferred:consensus.independentLexicalPreferred,
    verifiedContextDominant:consensus.verifiedContextDominant,
    sentenceScopedContext:Boolean(sentenceWindow),
    consensusCandidates:consensus.ranked.slice(0, 16).map(item => ({
      text:item.text, score:Math.round(item.score * 10) / 10,
      offline:item.offline, offlineRank:item.offlineRank,
      wiktionary:item.wiktionary, wiktionaryRank:item.wiktionaryRank,
      wiktionaryIndependent:item.wiktionaryIndependent,
      reciprocal:Boolean(item.reciprocal), reverseCue:Boolean(item.reverseCue),
      reverseCueDirect:Boolean(item.reverseCueDirect),
      lexicalSources:item.lexicalSources, sourceLabels:item.sourceLabels,
      reverseCrossCheck:Boolean(item.reverseCrossCheck),
      displaySourceCount:item.displaySourceCount || 0,
      bridgeCount:item.bridgePivots?.size || 0,
      backboneSeen:Boolean(item.backboneSeen),
      backboneCertified:Boolean(item.backboneCertified),
      backbonePhase:item.backbonePhase || 0,
      backboneAgreement:item.backboneAgreement || 0,
      directPublisherCount:item.directPublisherCount || 0,
      backboneContextFallback:Boolean(item.backboneContextFallback),
      bridgeCycleConfirmed:Boolean(item.bridgeCycleConfirmed),
      contextualCorroborated:Boolean(item.contextualCorroborated),
      subtitle:item.subtitle
    })),
    contextText,
    contextVerified: Boolean(contextualBest ||
      (consensus.verifiedContextDominant && contextSense)),
    bestConfidence: standardText
      ? (consensus.standardLexicalSources.length > 1 ? 'multi-source-consensus' : 'dictionary-primary')
      : (contextualBest ? 'context-provisional' : 'isolated-only'),
    validation: modelValidation ? 'context-model-plus-dictionary-and-reverse' : 'dictionary-and-reverse',
    dictionaryCandidates: dictionaryCandidates.slice(0, 16).map(item => ({ text:item.text, label:item.label, evidence:item.dictionaryEvidence, lemma:item.dictionaryLemma || '' })),
    verifiedCandidates: verifiedGenerated.slice(0, 12).map(item => ({
      text: item.text, label: item.label, backTranslation: item.backTranslation, backTokenCount: item.backTokenCount,
      inSubtitle: item.inSubtitle, contextAlignmentScore: Number.isFinite(item.contextAlignmentScore) ? item.contextAlignmentScore : null,
      isDictionary: item.isDictionary, dictionaryEvidence:item.dictionaryEvidence || '', dictionaryLemma:item.dictionaryLemma || ''
    }))
  };
  if (phraseGrammar) {
    result.phraseGrammar = phraseGrammar;
    // A construction's semantics supersede isolated dictionary definitions only
    // when it is a bounded, verified source-language pattern (or corroborated
    // by the paired subtitle). It counts as zero extra independent dictionaries.
    if (phraseGrammar.override && phraseGrammar.preferred && !result.communityPromoted) {
      result.phraseGrammar.preferred = phraseGrammar.preferred;
      result.standardText = phraseGrammar.preferred;
      result.bestText = phraseGrammar.preferred;
      result.bestConfidence = 'reviewed-construction';
      result.options = [{text:phraseGrammar.preferred, label:'Verified construction + context'},
        ...result.options.filter(o => vocabularyConsensusSenseKey(o.text,targetLanguage) !==
          vocabularyConsensusSenseKey(phraseGrammar.preferred,targetLanguage))];
      result.contextVerified = true;
    }
  }
  if (governedSense && !result.phraseGrammar?.override && !result.communityPromoted) {
    // The selected word is still "auf", not the full expression "stolz
    // auf". Keep its standalone dictionary core and promote only the
    // paired-subtitle meaning in this occurrence.
    result.governedSense=governedSense;
    result.bestText=governedSense.text;
    result.contextText=governedSense.text;
    result.alignedText=governedSense.text;
    result.contextVerified=true;
    result.bestConfidence='verified-governed-construction';
    result.options=[{text:governedSense.text,label:'Verified construction in paired subtitle'},
      ...result.options.filter(o=>vocabularyConsensusSenseKey(o.text,targetLanguage)!==
        vocabularyConsensusSenseKey(governedSense.text,targetLanguage))];
  }
  if (compoundEvidence && !result.phraseGrammar?.override && !result.communityPromoted) {
    // An automatic compound analysis is the actual clicked word's meaning,
    // never a user-submitted single-word dictionary correction. Keep partial
    // glosses (e.g. players) as alternatives, not the default for the whole.
    const preferred=compoundEvidence.text;
    const preferredKey=vocabularyConsensusSenseKey(preferred,targetLanguage);
    result.compoundEvidence=compoundEvidence;
    result.standardText=preferred;
    result.bestText=preferred;
    result.contextText=preferred;
    result.alignedText=preferred;
    result.contextVerified=true;
    result.bestConfidence='verified-compound-components-plus-subtitle';
    result.standardSources=['Two attested German component lemmas (one dictionary family)',
      'Exact translated subtitle phrase'];
    result.standardLexicalSources=[]; // No independent whole-compound publisher.
    result.options=[{text:preferred,label:'Verified compound components + subtitle'},
      ...result.options.filter(option =>
        vocabularyConsensusSenseKey(option.text,targetLanguage)!==preferredKey)];
  }
  await rememberContextualOptions(resultCacheKey, result);
  return result;
}

// Closing and reopening a word while its first deep pass is still running
// must subscribe to the same work, not create another Translator/model pass.
function contextualVocabularyOptions(message) {
  const key = contextWordKey(message.sourceLanguage || 'auto', message.targetLanguage || 'en',
    message.text || '', message.sourceContext || '', message.translatedContext || '',
    message.sourceWordIndex);
  if (key && contextOptionsInFlight.has(key)) return contextOptionsInFlight.get(key);
  const job = calculateContextualVocabularyOptions(message);
  if (key) {
    contextOptionsInFlight.set(key, job);
    job.finally(() => {
      if (contextOptionsInFlight.get(key) === job) contextOptionsInFlight.delete(key);
    }).catch(() => {});
  }
  return job;
}


async function directVocabularyTranslation(message) {
  let sourceLanguage = String(message.sourceLanguage || 'auto');
  const targetLanguage = String(message.targetLanguage || 'en');
  const word = String(message.text || '').trim();
  const sourceContext = String(message.sourceContext || '').trim();
  const translatedContext = String(message.translatedContext || '').trim();
  const sourceWordIndex = Number.isInteger(Number(message.sourceWordIndex)) && message.sourceWordIndex !== null && message.sourceWordIndex !== undefined
    ? Number(message.sourceWordIndex) : null;
  if (!word) return { ok:true, text:'', sourceLanguage: sourceLanguage === 'auto' ? '' : sourceLanguage };
  if (sourceLanguage === 'auto') sourceLanguage = await detectLanguage(sourceContext || word, String(message.sessionKey || 'vocab-direct'));
  if (baseLanguageCode(sourceLanguage) === baseLanguageCode(targetLanguage)) return { ok:true, text:word, sourceLanguage, provenance:'same-language' };
  const quickPhrase = phraseGrammarMatchV21(await loadPhraseGrammarCatalogV21(),
    {...message,sourceLanguage,targetLanguage});
  if (quickPhrase?.override && quickPhrase.preferred) return {ok:true,text:quickPhrase.preferred,
    standardText:quickPhrase.preferred,sourceLanguage,provenance:'verified-construction',
    phraseGrammar:quickPhrase,provisional:false,dictionaryCandidates:[]};

  // Start all local-only reads together. In particular, an already primed cue
  // previously returned just one translation and made the UI wait for the slow
  // context pass before it could display any dictionary alternatives.
  const offlinePromise = typeof OpenSubDictionary !== 'undefined'
    ? OpenSubDictionary.lookup(word, sourceLanguage, targetLanguage, sourceWordIndex).catch(() => [])
    : Promise.resolve([]);
  const [contextual, offlineCandidates, cached] = await Promise.all([
    getContextWord(sourceLanguage, targetLanguage, word,
      sourceContext, translatedContext, sourceWordIndex),
    offlinePromise,
    cachedWordTranslation(sourceLanguage, targetLanguage, word)
  ]);
  const contextOwned = new Set();
  if (normalizedVocabularyTokens(word)[0]?.length <= 3 && sourceContext) {
    await Promise.all(offlineCandidates.slice(0, 5).filter(item =>
      vocabularyPhraseOccursInContext(item.text, translatedContext)).map(async item => {
      if (await forwardCueNeighborOwnsSense(item.text, word, sourceLanguage, targetLanguage,
        sourceContext, sourceWordIndex)) contextOwned.add(normalizedCacheWord(item.text));
    }));
  }
  const safeOfflineCandidates = offlineCandidates.filter(item => !contextOwned.has(normalizedCacheWord(item.text)));
  const initialStandardCandidate = safeOfflineCandidates.find(item => item?.text &&
    !vocabularyTranslationIsSourceEcho(word, item.text, sourceLanguage, targetLanguage));
  const paired=vocabularyPairedSentenceWindow(word,sourceContext,translatedContext,
    sourceWordIndex,sourceLanguage);
  const governedQuick=verifiedGovernedVocabularySense(word,sourceLanguage,targetLanguage,
    paired?.sourceContext || sourceContext,paired?.translatedContext || translatedContext,
    paired?.sourceWordIndex ?? sourceWordIndex);
  if (governedQuick) return {ok:true,text:governedQuick.text,
    standardText:initialStandardCandidate?.text || '',contextText:governedQuick.text,
    sourceLanguage,provenance:'verified-governed-construction',provisional:false,
    governedSense:governedQuick,dictionaryCandidates:safeOfflineCandidates.slice(0,16)};
  const quickSource=paired?.sourceContext || sourceContext;
  const quickIndex=paired?.sourceWordIndex ?? sourceWordIndex;
  const quickTarget=paired?.translatedContext || translatedContext;
  const quickBound=quickIndex!==null &&
    vocabularySourceWordTokens(quickSource,sourceLanguage)[quickIndex]===
      normalizedVocabularyTokens(word)[0];
  const quickNeedsSentencePair=/[.!?。！？]\s+\S/u.test(sourceContext) && !paired;
  const inflectedLocal=quickBound && !quickNeedsSentencePair ?
    safeOfflineCandidates.find(item=>item.dictionaryLemma &&
      ['freedict-local','wikdict-local','apertium-local','cc-cedict-local',
        'grammar-lexicon'].includes(item.dictionaryEvidence) &&
      vocabularyPhraseOccursInContext(item.text,quickTarget)) : null;
  if (inflectedLocal) {
    const surface=vocabularySubtitleInflectedSurface(inflectedLocal.text,quickTarget,targetLanguage) ||
      vocabularySubtitleSurface(inflectedLocal.text,quickTarget) || inflectedLocal.text;
    return {ok:true,text:surface,standardText:initialStandardCandidate?.text || '',
      contextText:surface,contextLexicalPreferred:surface,sourceLanguage,
      provenance:'offline-inflected-lexical-subtitle',provisional:true,
      dictionaryCandidates:safeOfflineCandidates.slice(0,16)};
  }
  // The fast result is always the original dictionary core. A cue match is
  // displayed separately until the deeper, independent consensus has run.
  const standardCandidate = initialStandardCandidate;
  const standardText = standardCandidate?.text || '';
  const pivotMeaning = ['freedict-english-pivot','freedict-multibridge','reverse-derived-local']
    .includes(standardCandidate?.dictionaryEvidence);
  const pivotProvenance = standardCandidate?.dictionaryEvidence === 'freedict-english-pivot'
    ? 'offline-english-pivot' : standardCandidate?.dictionaryEvidence === 'reverse-derived-local'
    ? 'offline-reverse-dictionary' : 'offline-dictionary-bridge';
  if (contextual?.text && !contextOwned.has(normalizedCacheWord(contextual.text)) &&
      !(normalizedVocabularyTokens(word)[0]?.length <= 3 &&
        await forwardCueNeighborOwnsSense(contextual.text, word, sourceLanguage,
          targetLanguage, sourceContext, sourceWordIndex))) {
    return { ok:true, text:standardText || contextual.text,
      standardText:standardText || '', contextText:contextual.text,
      sourceLanguage, cached:true,
      provenance:'pretranslated-cue-suggestion', provisional:true,
      dictionaryCandidates:[
        ...safeOfflineCandidates,
        {text:contextual.text, label:'In this subtitle · provisional'},
        ...((contextual.alternatives || []).map(text => ({text, label:'Paused cue · provisional alternative'})))
      ].slice(0, 16) };
  }

  // A dictionary sense which actually occurs in the translated subtitle is stronger
  // evidence than an isolated one-best translation (e.g., das -> that, gut -> good).
  const offlineMatches = safeOfflineCandidates.filter(item => vocabularyPhraseOccursInContext(item.text, translatedContext));
  const offlineContext = offlineMatches.find(item => vocabularyLiteralPhraseInContext(item.text, translatedContext)) || offlineMatches[0];
  if (offlineContext) {
    return { ok:true, text:standardText || offlineContext.text,
      standardText:standardText || offlineContext.text, contextText:offlineContext.text, sourceLanguage,
      provenance:pivotMeaning ? `${pivotProvenance}-matches-subtitle` : 'offline-dictionary-matches-subtitle', provisional:true,
      dictionaryCandidates:safeOfflineCandidates.slice(0, 16) };
  }

  if (cached && !vocabularyTranslationIsSourceEcho(word, cached, sourceLanguage, targetLanguage)) {
    return { ok:true, text:standardText || cached, standardText:standardText || '',
      contextText:'', sourceLanguage, cached:true,
      provenance:'isolated-cache', provisional:true,
      dictionaryCandidates:safeOfflineCandidates.slice(0, 16) };
  }

  // The locally bundled dictionary is the fast first answer, even when none of its
  // senses can yet be aligned to the subtitle. Context validation still runs as a
  // separate request; do not make the user wait for Chrome Translator to initialize.
  if (safeOfflineCandidates.length) {
    const first = standardCandidate;
    if (first) return {
      ok:true, text:first.text, standardText:first.text, contextText:'', sourceLanguage, cached:true,
      provenance:pivotMeaning ? `${pivotProvenance}-provisional` : 'offline-dictionary-provisional', provisional:true,
      dictionaryCandidates:safeOfflineCandidates.slice(0, 16)
    };
  }

  let rawChromeTranslation = '';
  try { rawChromeTranslation = String(await translateWithRecovery(word, sourceLanguage, targetLanguage) || '').trim(); }
  catch (error) {
    rawChromeTranslation = '';
    // Continue to the dictionary fallback below; report the translator error only if that also fails.
    message._directTranslatorError = errorText(error);
  }

  if (rawChromeTranslation && !vocabularyTranslationIsSourceEcho(word, rawChromeTranslation, sourceLanguage, targetLanguage)) {
    await rememberWordTranslation(sourceLanguage, targetLanguage, word, rawChromeTranslation, 'chrome-translator');
    return { ok:true, text:rawChromeTranslation, sourceLanguage, cached:false, provenance:'isolated-chrome-translator', provisional:true, rawChromeTranslation };
  }

  // Chrome occasionally returns an unchanged/capitalized source word for isolated vocabulary
  // (observed with German oder -> Oder). For English targets, use English Wiktionary's source-
  // language entry. Exact-entry senses are independently dictionary-validated; Chrome reverse
  // translation is still recorded when available but no longer erases legitimate dictionary senses.
  const dictionary = safeOfflineCandidates.length ? safeOfflineCandidates
    : await wiktionaryVocabularyCandidates(word, sourceLanguage, targetLanguage).catch(() => []);
  const verified = await translatorValidatedVocabularyAlternatives(dictionary, {
    word, sourceLanguage, targetLanguage, translatedContext
  });
  const fallback = verified.find(item => item.dictionaryEvidence === 'wiktionary-entry' && normalizedVocabularyTokens(item.text).length === 1)
    || verified.find(item => item.dictionaryEvidence === 'wiktionary-entry')
    || verified.find(item => item.isDictionary && normalizedVocabularyTokens(item.text).length === 1)
    || verified.find(item => item.isDictionary)
    || null;
  if (fallback?.text) {
    await rememberWordTranslation(sourceLanguage, targetLanguage, word, fallback.text, 'wiktionary-entry-verified');
    return {
      ok:true, text:fallback.text, sourceLanguage, cached:false,
      provenance:'isolated-dictionary-meaning', provisional:true, rawChromeTranslation,
      dictionaryCandidates: dictionary.slice(0,16).map(item => ({ text:item.text, label:item.label, evidence:item.dictionaryEvidence, lemma:item.dictionaryLemma || '' })),
      backTranslation: fallback.backTranslation
    };
  }

  return {
    ok:false,
    error: message._directTranslatorError || (rawChromeTranslation
      ? `Chrome Translator echoed the source word instead of translating “${word}”.`
      : `No verified standalone translation was found for “${word}”.`),
    sourceLanguage,
    rawChromeTranslation,
    dictionaryCandidates: dictionary.slice(0,16).map(item => ({ text:item.text, label:item.label, evidence:item.dictionaryEvidence, lemma:item.dictionaryLemma || '' }))
  };
}


function autoRunParseFlexibleTime(value, keyHint = '') {
  if (value === null || value === undefined || value === '') return null;
  if (typeof value === 'number') {
    if (/ms/i.test(keyHint)) return value / 1000;
    return value > 10000 ? value / 1000 : value;
  }
  const text = String(value).trim();
  if (!text) return null;
  if (/^-?\d+(?:\.\d+)?ms$/i.test(text)) return parseFloat(text) / 1000;
  if (/^-?\d+(?:\.\d+)?s$/i.test(text)) return parseFloat(text);
  if (/^-?\d+(?:\.\d+)?m$/i.test(text)) return parseFloat(text) * 60;
  if (/^-?\d+(?:\.\d+)?h$/i.test(text)) return parseFloat(text) * 3600;
  const normalized = text.replace(',', '.');
  let m = normalized.match(/^(\d+):(\d{2}):(\d{2})(?:\.(\d+))?$/);
  if (m) return Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]) + (m[4] ? Number(`0.${m[4]}`) : 0);
  m = normalized.match(/^(\d{1,2}):(\d{2})(?:\.(\d+))?$/);
  if (m) return Number(m[1]) * 60 + Number(m[2]) + (m[3] ? Number(`0.${m[3]}`) : 0);
  if (/^-?\d+(?:\.\d+)?$/.test(normalized)) {
    const n = Number(normalized);
    if (/ms/i.test(keyHint)) return n / 1000;
    return n > 10000 ? n / 1000 : n;
  }
  return null;
}

function autoRunCleanSubtitleText(text) {
  const holder = document.createElement('textarea');
  holder.innerHTML = String(text || '').replace(/<br\s*\/?>/gi, '\n').replace(/<[^>]*>/g, '');
  return holder.value.replace(/\u200b/g, '').replace(/\s*\n+\s*/g, ' ').replace(/[ \t]{2,}/g, ' ').trim();
}

function autoRunNormalizeCueList(cues) {
  const normalized = [];
  for (const cue of cues || []) {
    const start = Number(cue?.start);
    const end = Number(cue?.end);
    const text = autoRunCleanSubtitleText(cue?.text || '');
    if (!Number.isFinite(start) || !Number.isFinite(end) || end < start || !text) continue;
    const previous = normalized[normalized.length - 1];
    if (previous && Math.abs(previous.start - start) <= 0.015 && Math.abs(previous.end - end) <= 0.015) {
      const prevKey = previous.text.normalize('NFKC').toLocaleLowerCase();
      const nextKey = text.normalize('NFKC').toLocaleLowerCase();
      if (prevKey !== nextKey) {
        if (!prevKey.includes(nextKey) && !nextKey.includes(prevKey)) previous.text = `${previous.text} ${text}`.replace(/\s{2,}/g, ' ').trim();
        else if (nextKey.length > prevKey.length) previous.text = text;
      }
      continue;
    }
    normalized.push({ start, end, text });
  }
  normalized.sort((a,b) => a.start - b.start || a.end - b.end);
  return normalized;
}

function autoRunParseTimestamp(value) {
  const text = String(value || '').trim().replace(',', '.');
  let m = text.match(/^(\d+):(\d{2}):(\d{2})\.(\d{1,3})$/);
  if (m) return Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]) + Number(`0.${m[4].padEnd(3,'0')}`);
  m = text.match(/^(\d{1,2}):(\d{2})\.(\d{1,3})$/);
  if (m) return Number(m[1]) * 60 + Number(m[2]) + Number(`0.${m[3].padEnd(3,'0')}`);
  return null;
}

function autoRunParseSrtVtt(input) {
  const normalized = String(input || '').replace(/^\uFEFF/, '').replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  const blocks = normalized.split(/\n{2,}/);
  const cues = [];
  for (const block of blocks) {
    const lines = block.split('\n').map(line => line.trimEnd());
    const timeIndex = lines.findIndex(line => line.includes('-->'));
    if (timeIndex < 0) continue;
    const m = lines[timeIndex].match(/\s*((?:\d+:)?\d{1,2}:\d{2}[,.]\d{1,3})\s*-->\s*((?:\d+:)?\d{1,2}:\d{2}[,.]\d{1,3})/);
    if (!m) continue;
    const start = autoRunParseTimestamp(m[1]);
    const end = autoRunParseTimestamp(m[2]);
    if (start === null || end === null || end < start) continue;
    const text = autoRunCleanSubtitleText(lines.slice(timeIndex + 1).join('\n'));
    if (text && !/^NOTE(?:\s|$)/i.test(text)) cues.push({ start, end, text });
  }
  return autoRunNormalizeCueList(cues);
}

function autoRunParseTtml(input) {
  const parser = new DOMParser();
  const doc = parser.parseFromString(String(input || ''), 'application/xml');
  if (doc.querySelector('parsererror')) return [];
  const root = doc.documentElement;
  const frameRate = Number(root?.getAttributeNS?.('http://www.w3.org/ns/ttml#parameter', 'frameRate') || root?.getAttribute?.('ttp:frameRate') || 30) || 30;
  const tickRate = Number(root?.getAttributeNS?.('http://www.w3.org/ns/ttml#parameter', 'tickRate') || root?.getAttribute?.('ttp:tickRate') || 0) || 0;
  const ttmlTime = value => {
    if (value === null || value === undefined || value === '') return null;
    const raw = String(value).trim();
    let m = raw.match(/^(\d+):(\d{2}):(\d{2}):(\d{1,3})(?:\.(\d+))?$/);
    if (m) return Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]) + (Number(m[4]) + (m[5] ? Number(`0.${m[5]}`) : 0)) / Math.max(1, frameRate);
    m = raw.match(/^(-?\d+(?:\.\d+)?)f$/i);
    if (m) return Number(m[1]) / Math.max(1, frameRate);
    m = raw.match(/^(-?\d+(?:\.\d+)?)t$/i);
    if (m && tickRate > 0) return Number(m[1]) / tickRate;
    return autoRunParseFlexibleTime(raw);
  };
  const nodeText = node => {
    const parts = [];
    const walk = current => {
      for (const child of current?.childNodes || []) {
        if (child.nodeType === Node.TEXT_NODE || child.nodeType === Node.CDATA_SECTION_NODE) parts.push(child.nodeValue || '');
        else if (child.nodeType === Node.ELEMENT_NODE) {
          const local = String(child.localName || child.nodeName || '').toLowerCase().replace(/^.*:/, '');
          if (local === 'br') parts.push('\n');
          else walk(child);
        }
      }
    };
    walk(node);
    return autoRunCleanSubtitleText(parts.join(''));
  };
  const cues = [];
  const nodes = [...doc.getElementsByTagName('*')].filter(node => String(node.localName || '').toLowerCase() === 'p');
  for (const node of nodes) {
    const start = ttmlTime(node.getAttribute('begin'));
    let end = ttmlTime(node.getAttribute('end'));
    const dur = ttmlTime(node.getAttribute('dur'));
    if (end === null && start !== null && dur !== null) end = start + dur;
    if (start === null || end === null || end < start) continue;
    const text = nodeText(node);
    if (text) cues.push({ start, end, text });
  }
  return autoRunNormalizeCueList(cues);
}

function autoRunJsonText(obj) {
  if (!obj || typeof obj !== 'object') return '';
  if (Array.isArray(obj.segs)) return autoRunCleanSubtitleText(obj.segs.map(s => s?.utf8 || s?.text || '').join(''));
  for (const key of ['text','caption','subtitle','content','payload','utf8','value']) {
    if (typeof obj[key] === 'string' && obj[key].trim()) return autoRunCleanSubtitleText(obj[key]);
  }
  return '';
}

function autoRunParseJsonCues(input) {
  let data;
  try { data = typeof input === 'string' ? JSON.parse(input) : input; } catch (_) { return []; }
  const cues = [];
  const seen = new Set();
  const add = (start,end,text) => {
    if (start === null || end === null || !text || end < start) return;
    const key = `${Number(start).toFixed(3)}|${Number(end).toFixed(3)}|${text}`;
    if (seen.has(key)) return;
    seen.add(key);
    cues.push({ start:Number(start), end:Number(end), text });
  };
  const visit = node => {
    if (!node || typeof node !== 'object') return;
    if (node.tStartMs !== undefined && (node.dDurationMs !== undefined || node.dDuration !== undefined)) {
      const start = autoRunParseFlexibleTime(node.tStartMs, 'tStartMs');
      const dur = autoRunParseFlexibleTime(node.dDurationMs ?? node.dDuration, node.dDurationMs !== undefined ? 'durationMs' : 'duration');
      add(start, start !== null && dur !== null ? start + dur : null, autoRunJsonText(node));
    } else {
      const startKeys = ['startTimeMs','startMs','start_time_ms','startTime','start_time','start','begin','from','offsetMs','offset'];
      const endKeys = ['endTimeMs','endMs','end_time_ms','endTime','end_time','end','to'];
      const durKeys = ['durationMs','duration_ms','dDurationMs','duration','dur'];
      const startKey = startKeys.find(k => node[k] !== undefined);
      const endKey = endKeys.find(k => node[k] !== undefined);
      const durKey = durKeys.find(k => node[k] !== undefined);
      if (startKey) {
        const start = autoRunParseFlexibleTime(node[startKey], startKey);
        let end = endKey ? autoRunParseFlexibleTime(node[endKey], endKey) : null;
        if (end === null && durKey && start !== null) {
          const dur = autoRunParseFlexibleTime(node[durKey], durKey);
          if (dur !== null) end = start + dur;
        }
        add(start,end,autoRunJsonText(node));
      }
    }
    if (Array.isArray(node)) for (const item of node) visit(item);
    else for (const value of Object.values(node)) if (value && typeof value === 'object') visit(value);
  };
  visit(data);
  return autoRunNormalizeCueList(cues);
}

function autoRunParseCandidate(message) {
  const candidate = message?.candidate || {};
  if (Array.isArray(candidate.cues) && candidate.cues.length) {
    return { cues: autoRunNormalizeCueList(candidate.cues), format: String(candidate.format || 'HTML5 TextTrack') };
  }
  const text = String(candidate.text || '');
  let cues = autoRunParseSrtVtt(text);
  if (cues.length) return { cues, format: /WEBVTT/i.test(text.slice(0,300)) ? 'WebVTT' : 'SRT' };
  const meta = `${candidate.url || ''} ${candidate.contentType || ''} ${candidate.format || ''}`;
  if (/<(?:[a-z0-9_.-]+:)?tt(?:\s|>)/i.test(text) || /ttml|dfxp|ebu-?tt|ebutt|application\/xml/i.test(meta)) {
    cues = autoRunParseTtml(text);
    if (cues.length) return { cues, format: /ebu-?tt|ebutt|EBU-TT-D/i.test(`${text.slice(0,1200)} ${meta}`) ? 'EBU-TT-D / TTML' : 'TTML/DFXP' };
  }
  if (/^[\s\r\n]*[\[{]/.test(text) || /json/i.test(meta)) {
    cues = autoRunParseJsonCues(text);
    if (cues.length) return { cues, format: 'JSON timed text' };
  }
  return { cues: [], format: String(candidate.format || 'Timed text') };
}

function autoRunLooksComplete(cues, duration, currentTime, candidateKind) {
  const list = autoRunNormalizeCueList(cues);
  if (!list.length) return false;
  const first = Math.min(...list.map(c => Number(c.start)));
  const last = Math.max(...list.map(c => Number(c.end)));
  const span = last - first;
  const dur = Number(duration);
  const now = Number(currentTime);

  if (candidateKind === 'html5' && list.length >= 4 && span >= 20 && Number.isFinite(dur) && dur > 0) {
    return last >= Math.max(15, dur * 0.65) || (Number.isFinite(now) && last >= now + Math.min(60, Math.max(12, dur * 0.03)));
  }

  if (list.length < 8 || span < 45) {
    if (Number.isFinite(dur) && dur > 0 && dur <= 90) {
      return list.length >= 4 && span >= Math.min(20, dur * 0.45) && last >= dur * 0.65;
    }
    return false;
  }
  if (Number.isFinite(dur) && dur > 0) {
    const nearEnd = Number.isFinite(now) && now >= dur - 45;
    const reachesMost = last >= Math.max(45, dur * 0.72);
    const future = Number.isFinite(now) && last >= now + Math.min(90, Math.max(20, dur * 0.03));
    return reachesMost || (!nearEnd && future);
  }
  return list.length >= 25 && span >= 180;
}

function autoRunSentenceText(text) {
  return String(text || '').replace(/\s+/g,' ').trim();
}
function autoRunEndsSentence(text) {
  const value = autoRunSentenceText(text);
  if (!value) return false;
  if (/^(?:\[[^\]]+\]|\([^\)]+\)|♪[^♪]*♪|♫[^♫]*♫)$/u.test(value)) return true;
  const stripped = value.replace(/["'”’»）)\]}]+$/u,'').trim();
  if (/\b(?:Mr|Mrs|Ms|Dr|Prof|Sr|Jr|St|vs|etc)\.$/i.test(stripped) || /\b[A-Z]\.$/.test(stripped)) return false;
  return /[.!?…。！？]["'”’»）)\]}]*$/u.test(value);
}
function autoRunStartsSpeaker(text) {
  return /^(?:[-–—]\s+|[A-ZÀ-ÖØ-Þ][A-ZÀ-ÖØ-Þ0-9 .'-]{1,28}:\s+)/u.test(autoRunSentenceText(text));
}
function autoRunJoinFragments(cues) {
  let out = '';
  for (const cue of cues || []) {
    const part = autoRunSentenceText(cue.text);
    if (!part) continue;
    if (!out) out = part;
    else if (/-$/u.test(out) && /^[\p{Ll}]/u.test(part)) out = `${out.slice(0,-1)}${part}`;
    else out += ` ${part}`;
  }
  return out.replace(/\s+([,.;:!?…])/gu,'$1').trim();
}
function autoRunBuildGroups(cues) {
  const groups = [];
  let group = [];
  let chars = 0;
  const flush = () => {
    if (!group.length) return;
    groups.push({ cues:group, text:autoRunJoinFragments(group) });
    group = [];
    chars = 0;
  };
  for (const cue of cues || []) {
    const text = autoRunSentenceText(cue.text);
    if (!text) continue;
    const previous = group[group.length - 1];
    const gap = previous ? Number(cue.start) - Number(previous.end) : 0;
    const span = group.length ? Number(cue.end) - Number(group[0].start) : 0;
    if (group.length && (gap > 1.75 || gap < -8 || chars + text.length > 420 || group.length >= 10 || span > 18 || autoRunStartsSpeaker(text))) flush();
    group.push(cue);
    chars += text.length + 1;
    if (autoRunEndsSentence(text)) flush();
  }
  flush();
  return groups.filter(group => group.text);
}
function autoRunDistribute(groupCues, translatedText) {
  const cues = (groupCues || []).filter(c => Number.isFinite(Number(c?.start)) && Number.isFinite(Number(c?.end)));
  const text = String(translatedText || '').replace(/\s+/g,' ').trim();
  if (!cues.length || !text) return [];
  if (cues.length === 1) return [{ start:cues[0].start, end:cues[0].end, text }];
  const words = text.split(/\s+/).filter(Boolean);
  if (words.length < cues.length) return [{ start:cues[0].start, end:cues[cues.length-1].end, text }];
  const weights = cues.map(c => Math.max(1, autoRunSentenceText(c.text).length));
  const total = weights.reduce((a,b)=>a+b,0);
  let wordStart = 0;
  let cumulative = 0;
  const out = [];
  for (let i=0;i<cues.length;i++) {
    cumulative += weights[i];
    let wordEnd = i === cues.length - 1 ? words.length : Math.round((cumulative / total) * words.length);
    const remaining = cues.length - i - 1;
    wordEnd = Math.max(wordStart + 1, Math.min(words.length - Math.min(remaining, words.length - 1), wordEnd));
    if (wordStart >= words.length) break;
    const part = words.slice(wordStart, wordEnd).join(' ').trim();
    if (part) out.push({ start:cues[i].start, end:cues[i].end, text:part });
    wordStart = wordEnd;
  }
  if (wordStart < words.length && out.length) out[out.length-1].text += ` ${words.slice(wordStart).join(' ')}`;
  return out;
}


// R10: Align the full-sentence translation against independently translated cue
// hints. This uses the translator for language-specific anchors, without assuming
// that German/English (or any other pair) shares word order.
function cueAlignedTranslation(cues, translation, hints) {
  const text = String(translation || '').replace(/\s+/g, ' ').trim();
  if (!cues.length || !text) return [];
  if (cues.length === 1) return [{start:cues[0].start,end:cues[0].end,text}];
  const words = text.split(/\s+/u);
  const tokens = value => (String(value || '').toLocaleLowerCase().normalize('NFKC')
    .match(/[\p{L}\p{N}]+(?:['’][\p{L}\p{N}]+)*/gu) || []);
  const count = arr => { const m = new Map(); for (const v of arr) m.set(v,(m.get(v)||0)+1); return m; };
  const coverage = (a,b) => {
    if (!a.length || !b.length) return 0;
    const ac=count(a), bc=count(b); let n=0;
    for (const [w,qty] of ac) n+=Math.min(qty,bc.get(w)||0);
    return n/Math.max(a.length,b.length);
  };
  const normalizedHints = hints.map(h=>String(h||'').replace(/\s+/g,' ').trim());
  const hintTokens = normalizedHints.map(tokens);
  const fullTokens=tokens(text);
  const combinedHintTokens=hintTokens.flat();
  const validHints=normalizedHints.length===cues.length && normalizedHints.every(Boolean);
  // When a translation drops or invents several words in a short, independently
  // meaningful list, per-cue translations are safer than slicing the sentence.
  const shortList = cues.length<=5 && cues.every(c=>tokens(c.text).length>=2 &&
      String(c.text||'').length<=72) && cues.slice(0,-1).some(c=>/[,;:…]\s*$/u.test(String(c.text||'')));
  if (validHints && shortList && coverage(combinedHintTokens,fullTokens)<0.56) {
    return cues.map((cue,i)=>({start:cue.start,end:cue.end,text:normalizedHints[i]}));
  }
  const weights=cues.map(c=>Math.max(1,tokens(c.text).length));
  const total=weights.reduce((a,b)=>a+b,0);
  const expected=[];let cumulative=0;
  for (const w of weights){cumulative+=w;expected.push(cumulative/total*words.length);}
  // A scored contiguous partition finds matching translated words near each cue's
  // own translation. A mild duration/length prior prevents arbitrary large moves.
  const n=cues.length,m=words.length;
  if (validHints && m<n) return cues.map((cue,i)=>({start:cue.start,end:cue.end,text:normalizedHints[i]}));
  if (!validHints || n>10 || m>150) return null;
  const dp=Array.from({length:n+1},()=>new Map());
  dp[0].set(0,{score:0,path:[]});
  for(let i=0;i<n;i++){
    for(const [begin,prev] of dp[i]){
      const endMin=begin+1, endMax=m-(n-i-1);
      for(let end=endMin;end<=endMax;end++){
        const segment=words.slice(begin,end);
        const sim=coverage(tokens(segment.join(' ')),hintTokens[i]);
        const desiredEnd=expected[i];
        const deviation=Math.abs(end-desiredEnd)/Math.max(1,m);
        const score=prev.score+sim*3-deviation*0.7;
        const existing=dp[i+1].get(end);
        if(!existing || score>existing.score)dp[i+1].set(end,{score,path:[...prev.path,end]});
      }
    }
  }
  const best=dp[n].get(m);
  if(!best)return null;
  let begin=0;const out=[];
  for(let i=0;i<n;i++){
    const end=best.path[i];out.push({start:cues[i].start,end:cues[i].end,text:words.slice(begin,end).join(' ')});begin=end;
  }
  return out;
}

async function autoRunPrepareTranslatedCandidate(message) {
  const parsed = autoRunParseCandidate(message);
  const cues = parsed.cues;
  if (!cues.length) return { ok:false, skipped:true, reason:'unrecognized-subtitles' };
  if (!autoRunLooksComplete(cues, message.videoDuration, message.videoCurrentTime, message?.candidate?.kind)) {
    return { ok:false, skipped:true, reason:'incomplete-subtitles', cueCount:cues.length };
  }

  const sample = cues.slice(0,120).map(c => c.text).join(' ').slice(0,12000);
  const sessionKey = String(message.sessionKey || `autorun:${Date.now()}`);
  let sourceLanguage = String(message.candidate?.languageHint || message.sourceLanguage || 'auto');
  if (!sourceLanguage || sourceLanguage === 'auto') sourceLanguage = await detectLanguage(sample, `${sessionKey}:detect`);
  const expected = baseLanguageCode(message.expectedSourceLanguage || '');
  const actual = baseLanguageCode(sourceLanguage);
  const targetLanguage = String(message.targetLanguage || 'en');
  if (!expected || !actual || expected !== actual) {
    return { ok:true, skipped:true, reason:'language-mismatch', sourceLanguage, expectedSourceLanguage:message.expectedSourceLanguage || '', cueCount:cues.length };
  }
  if (baseLanguageCode(sourceLanguage) === baseLanguageCode(targetLanguage)) {
    return { ok:true, skipped:true, reason:'same-language', sourceLanguage, cueCount:cues.length };
  }

  const groups = autoRunBuildGroups(cues);
  const translatedCues = [];
  for (const group of groups) {
    const translated = String(await translateWithRecovery(group.text, sourceLanguage, targetLanguage) || '').trim() || group.text;
    const hints = group.cues.length > 1 && group.cues.length <= 8
      ? await Promise.all(group.cues.map(async cue => {
          try { return String(await translateWithRecovery(cue.text, sourceLanguage, targetLanguage) || '').trim(); }
          catch (_) { return ''; }
        })) : [];
    translatedCues.push(...(cueAlignedTranslation(group.cues, translated, hints)
      || autoRunDistribute(group.cues, translated)));
  }
  return {
    ok:true,
    sourceLanguage,
    targetLanguage,
    format:parsed.format,
    sourceCues:cues,
    translatedCues:autoRunNormalizeCueList(translatedCues),
    cueCount:cues.length
  };
}

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (!message || message.target !== 'opensub-offscreen') return;

  if (message.type === 'opensub-offscreen-create-backup-url') {
    try {
      const url = createOpenSubBackupBlobUrl(message.text);
      sendResponse({ ok: true, url });
    } catch (error) {
      sendResponse({ ok: false, error: errorText(error) });
    }
    return;
  }

  if (message.type === 'opensub-offscreen-revoke-backup-url') {
    revokeOpenSubBackupBlobUrl(message.url);
    sendResponse({ ok: true });
    return;
  }


  if (message.type === 'opensub-offscreen-autorun-prepare') {
    (async () => {
      try { sendResponse(await autoRunPrepareTranslatedCandidate(message)); }
      catch (error) { sendResponse({ ok:false, error:errorText(error), stage:String(error?.stage || 'autorun-prepare') }); }
    })();
    return true;
  }

  if (message.type === 'opensub-offscreen-translate') {
    (async () => {
      let sourceLanguage = String(message.sourceLanguage || 'auto');
      try {
        const text = String(message.text || '').trim();
        if (!text) return sendResponse({ ok: true, text: '', sourceLanguage: sourceLanguage === 'auto' ? '' : sourceLanguage });
        const sessionKey = String(message.sessionKey || 'default');
        const targetLanguage = String(message.targetLanguage || 'en');
        if (sourceLanguage === 'auto') sourceLanguage = await detectLanguage(text, sessionKey);
        if (sourceLanguage === targetLanguage) return sendResponse({ ok: true, text, sourceLanguage });
        const cached = await cachedWordTranslation(sourceLanguage, targetLanguage, text);
        if (cached) return sendResponse({ ok: true, text: cached, sourceLanguage, cached: true });
        const translated = await translateWithRecovery(text, sourceLanguage, targetLanguage);
        const translatedText = String(translated || '').trim() || text;
        if (lexicalSingleWord(text)) rememberWordTranslation(sourceLanguage, targetLanguage, text, translatedText).catch(() => {});
        sendResponse({ ok: true, text: translatedText, sourceLanguage, cached: false });
      } catch (error) {
        sendResponse({
          ok: false,
          error: errorText(error),
          stage: String(error?.stage || 'unknown'),
          sourceLanguage: sourceLanguage === 'auto' ? '' : sourceLanguage,
          causeName: String(error?.causeName || error?.name || ''),
          availability: String(error?.availability || '')
        });
      }
    })();
    return true;
  }


  if (message.type === 'opensub-offscreen-vocab-direct') {
    (async () => {
      try { sendResponse(await directVocabularyTranslation(message)); }
      catch (error) { sendResponse({ ok:false, error:errorText(error), stage:'vocab-direct' }); }
    })();
    return true;
  }

  if (message.type === 'opensub-offscreen-vocab-prewarm') {
    (async () => {
      try { sendResponse(await prewarmVocabularyEngines(message)); }
      catch (error) { sendResponse({ ok: false, error: errorText(error), stage: 'vocab-prewarm' }); }
    })();
    return true;
  }

  if (message.type === 'opensub-offscreen-vocab-prime-words') {
    (async () => {
      try { sendResponse(await primeVocabularyWords(message)); }
      catch (error) { sendResponse({ ok:false, error:errorText(error), stage:'vocab-prime-words' }); }
    })();
    return true;
  }

  if (message.type === 'opensub-offscreen-vocab-options') {
    (async () => {
      try {
        const result = await contextualVocabularyOptions(message);
        sendResponse(result);
      } catch (error) {
        sendResponse({ ok: false, error: errorText(error), stage: String(error?.stage || 'vocab-options') });
      }
    })();
    return true;
  }

  if (message.type === 'opensub-offscreen-reset-session') {
    detectedLanguages.delete(String(message.sessionKey || 'default'));
    sendResponse({ ok: true });
  }
});
