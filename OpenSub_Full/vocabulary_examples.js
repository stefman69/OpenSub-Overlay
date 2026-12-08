/* Offline sentence examples harvested from translated subtitle tracks.
 * Shared by the service worker and the learning center; no AI/network calls. */
(function (root) {
  'use strict';

  const KEY = 'openSubVocabularyExamplesV1';
  const PER_WORD = 5;
  const TOTAL_LIMIT = 3200;

  function lang(value) {
    return String(value || '').toLowerCase().replace('_', '-').split('-')[0];
  }

  function normalized(value) {
    return String(value || '').normalize('NFKC').toLocaleLowerCase().replace(/\s+/g, ' ').trim();
  }

  function cueLines(raw) {
    const lines = [];
    for (const block of String(raw || '').replace(/^\uFEFF/, '').split(/\r?\n\s*\r?\n/)) {
      const parts = block.split(/\r?\n/).map(part => part.trim()).filter(Boolean);
      const timing = parts.findIndex(part => part.includes('-->'));
      if (timing < 0) continue;
      const body = parts.slice(timing + 1).join(' ')
        .replace(/<[^>]+>/g, ' ').replace(/\{\\[^}]+\}/g, ' ')
        .replace(/\s+/g, ' ').trim();
      if (body) lines.push(body);
    }
    return lines;
  }

  function tokenKey(value) {
    return normalized(value).replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, '');
  }

  function wordTokens(value, language) {
    try {
      const segmenter = new Intl.Segmenter(language || 'en', { granularity: 'word' });
      return [...segmenter.segment(value)].filter(x => x.isWordLike).map(x => tokenKey(x.segment)).filter(Boolean);
    } catch (_) {
      return (String(value).match(/[\p{L}\p{N}]+/gu) || []).map(tokenKey).filter(Boolean);
    }
  }

  function hasExactPhrase(text, phrase, language) {
    if (!phrase) return false;
    if (language === 'ja' || language === 'zh') return normalized(text).includes(normalized(phrase));
    const escaped = String(phrase).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    try { return new RegExp(`(^|[^\\p{L}\\p{N}])${escaped}(?=$|[^\\p{L}\\p{N}])`, 'iu').test(text); }
    catch (_) { return normalized(text).includes(normalized(phrase)); }
  }

  function sentenceWindow(lines, index) {
    const center = String(lines[index] || '').trim();
    if (!center) return '';
    let from = index, to = index;
    const count = text => wordTokens(text, 'en').length;
    const stitch = parts => {
      let accumulated = [];
      for (const fragment of parts) {
        const next = String(fragment || '').split(/\s+/).filter(Boolean);
        let overlap = 0;
        for (let size = Math.min(16, accumulated.length, next.length); size > 0; size--) {
          if (accumulated.slice(-size).every((word, j) => tokenKey(word) === tokenKey(next[j]))) {
            overlap = size;
            break;
          }
        }
        accumulated.push(...next.slice(overlap));
      }
      return accumulated.join(' ').replace(/\s+([,.;!?])/g, '$1');
    };
    let full = center;
    while (count(full) < 6 && (from > 0 || to + 1 < lines.length)) {
      if (from > 0) { from--; full = stitch(lines.slice(from,to + 1)); }
      if (count(full) >= 6) break;
      if (to + 1 < lines.length) { to++; full = stitch(lines.slice(from,to + 1)); }
      if (to - from >= 4) break;
    }
    full = full.replace(/\s+/g, ' ').trim();
    const portions = full.split(/(?<=[.!?…。！？])\s+/);
    if (portions.length > 1) {
      const matching = portions.find(part => part.includes(center) || center.includes(part));
      if (matching && count(matching) >= 4) full = matching;
    }
    return full.slice(0, 350).trim();
  }

  // For a stored vocabulary record, examples must stay in its ORIGINAL -> TRANSLATION
  // orientation. The learning UI can safely reverse them without changing storage.
  function indexWords(vocabulary, source, target) {
    const result = new Map();
    const add = (side, word, entry, orientation) => {
      const key = tokenKey(word);
      if (!key || key.length > 90 || key.split(' ').length > 5) return;
      const indexKey = `${side}|${key.split(' ')[0]}`;
      if (!result.has(indexKey)) result.set(indexKey, []);
      result.get(indexKey).push({ entry, word, orientation });
    };
    for (const entry of Object.values(vocabulary || {})) {
      if (!entry?.id || !entry.original) continue;
      const originalLang = lang(entry.sourceLanguage), meaningLang = lang(entry.targetLanguage);
      if (originalLang === source) add('source', entry.original, entry, 'direct');
      if (originalLang === target) add('target', entry.original, entry, 'direct');
      // Reverse-direction subtitle matches are valid only for a true paired
      // translation; unrelated native-language subtitles must not be relabeled.
      if (originalLang === target && meaningLang === source) {
        for (const translation of (entry.translations || []).slice(0, 8)) add('source', translation, entry, 'reverse');
      }
      if (originalLang === source && meaningLang === target) {
        for (const translation of (entry.translations || []).slice(0, 8)) add('target', translation, entry, 'reverse');
      }
    }
    return result;
  }

  function mineTrack(vocabulary, track, previous = {}, { maxCues = 3500 } = {}) {
    const sourceLang = lang(track?.sourceLanguage), targetLang = lang(track?.targetLanguage);
    if (!sourceLang || !targetLang || !track?.sourceText) return { examples: previous, added: 0 };
    const sides = [cueLines(track.sourceText), cueLines(track.translatedText || '')];
    const index = indexWords(vocabulary, sourceLang, targetLang);
    if (!index.size) return { examples: previous, added: 0 };
    const examples = { ...previous };
    let total = Object.values(examples).reduce((n, values) => n + (Array.isArray(values) ? values.length : 0), 0);
    let added = 0;
    const seenInTrack = new Set();
    for (let side = 0; side < 2; side++) {
      const lines = sides[side];
      if (!lines.length) continue;
      const language = side === 0 ? sourceLang : targetLang;
      const opposite = sides[1 - side];
      for (let i = 0; i < lines.length && i < maxCues && total < TOTAL_LIMIT; i++) {
        const line = lines[i];
        if (!line || line.length > 750) continue;
        const tokens = new Set(wordTokens(line, language));
        // Japanese/Chinese lexemes are not guaranteed to match word segmentation.
        if (language === 'ja' || language === 'zh') {
          for (const key of index.keys()) if (key.startsWith(`${side ? 'target' : 'source'}|`)) {
            const needle = key.split('|')[1];
            if (normalized(line).includes(needle)) tokens.add(needle);
          }
        }
        for (const token of tokens) {
          for (const match of index.get(`${side ? 'target' : 'source'}|${token}`) || []) {
            const saved = match.entry;
            if (!hasExactPhrase(line, match.word, language)) continue;
            const current = examples[saved.id] || [];
            if (current.length >= PER_WORD) continue;
            const raw = sentenceWindow(lines, i);
            if (raw.length < 12 || raw.length > 350) continue;
            const paired = opposite.length === lines.length && lang(saved.sourceLanguage) === (match.orientation === 'direct' ? language : (side ? sourceLang : targetLang))
              && lang(saved.targetLanguage) === (match.orientation === 'direct' ? (side ? sourceLang : targetLang) : language);
            const translated = paired ? sentenceWindow(opposite, i) : '';
            let original = raw, meaning = translated;
            if (match.orientation === 'reverse') { original = translated; meaning = raw; }
            if (!original || !hasExactPhrase(original, saved.original, lang(saved.sourceLanguage))) continue;
            const fingerprint = `${saved.id}|${normalized(original)}`;
            if (seenInTrack.has(fingerprint) || current.some(ex => normalized(ex.original) === normalized(original))) continue;
            seenInTrack.add(fingerprint);
            const example = {
              original,
              translated: meaning,
              title: String(track.title || track.sourceFileName || 'Captured subtitles').slice(0, 110),
              pageUrl: String(track.pageUrl || '').slice(0, 700),
              addedAt: new Date().toISOString()
            };
            examples[saved.id] = [...current, example].slice(-PER_WORD);
            added++; total++;
            if (total >= TOTAL_LIMIT) break;
          }
          if (total >= TOTAL_LIMIT) break;
        }
      }
    }
    return { examples, added };
  }

  root.OpenSubLearningExamples = { KEY, mineTrack, cueLines, hasExactPhrase, sentenceWindow, PER_WORD, TOTAL_LIMIT };
})(globalThis);
