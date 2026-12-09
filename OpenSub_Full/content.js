(() => {
  'use strict';

  const LIBRARY_KEY = 'openSubLibrary';
  const GLOBAL_KEY = 'openSubGlobal';
  const VOCAB_KEY = 'openSubVocabulary';

  function isExtensionContextInvalid(error) {
    const message = String(error?.message || error || '');
    return /extension context invalidated|context invalidated/i.test(message);
  }

  let runtimeContextDead = false;
  let vocabularyPrewarmIntervalId = 0;
  let liveTranslationIntervalId = 0;
  let contextWatchIntervalId = 0;

  function markRuntimeContextDead() {
    if (runtimeContextDead) return;
    runtimeContextDead = true;
    for (const id of [vocabularyPrewarmIntervalId, liveTranslationIntervalId, contextWatchIntervalId]) {
      if (id) clearInterval(id);
    }
    vocabularyPrewarmIntervalId = 0;
    liveTranslationIntervalId = 0;
    contextWatchIntervalId = 0;
  }

  function runtimeContextUsable() {
    if (runtimeContextDead) return false;
    // Do not probe the extension runtime from polling/timer code. On an unpacked-extension
    // reload Chromium can report even a caught probe as an extension error. Instead, avoid
    // extension API traffic unless real work is requested and let the guarded API wrappers
    // mark this stale content script dead on the first genuine failure.
    try {
      return Boolean(globalThis.chrome?.runtime?.id);
    } catch (_) {
      return false;
    }
  }

  function safeRuntimeSendMessage(message) {
    if (!runtimeContextUsable()) return Promise.resolve(null);
    try {
      const result = chrome.runtime.sendMessage(message);
      return Promise.resolve(result).catch(error => {
        if (isExtensionContextInvalid(error)) {
          markRuntimeContextDead();
          return null;
        }
        throw error;
      });
    } catch (error) {
      if (isExtensionContextInvalid(error)) {
        markRuntimeContextDead();
        return Promise.resolve(null);
      }
      return Promise.reject(error);
    }
  }

  // Chromium can surface an invalidated extension call as an unhandled page-level error even
  // when the initiating path is already shutting down. Suppress only this one known stale-script
  // failure; unrelated errors keep their normal console behavior.
  window.addEventListener('unhandledrejection', event => {
    if (isExtensionContextInvalid(event.reason)) {
      markRuntimeContextDead();
      event.preventDefault();
    }
  });
  window.addEventListener('error', event => {
    if (isExtensionContextInvalid(event.error || event.message)) {
      markRuntimeContextDead();
      event.preventDefault();
    }
  });

  async function safeStorageGet(keys) {
    if (!runtimeContextUsable() || !chrome.storage?.local) return {};
    try {
      return await chrome.storage.local.get(keys);
    } catch (error) {
      if (isExtensionContextInvalid(error)) {
        markRuntimeContextDead();
        return {};
      }
      throw error;
    }
  }

  async function safeStorageSet(values) {
    if (!runtimeContextUsable() || !chrome.storage?.local) return false;
    try {
      await chrome.storage.local.set(values);
      return true;
    } catch (error) {
      if (isExtensionContextInvalid(error)) {
        markRuntimeContextDead();
        return false;
      }
      throw error;
    }
  }

  const DEFAULT_GLOBAL = { enabled: true, subtitleSize: 'medium', hideOriginalCaptions: false, hideTranslationCaptions: false, sourceMode: 'html5' , autoRun: false };
  const SUBTITLE_SIZE_FACTORS = { xsmall: 0.60, small: 0.72, medium: 0.84, large: 0.96, xlarge: 1.10 };
  // Use exact captured subtitle-track boundaries on any player whose visible caption
  // matches a timed cue. Otherwise fall back to renderer presence with a short grace.
  const LIVE_HOLD_MS = 900;
  const SDK_CUE_GAP_MS = 260;
  const PRIME_TIMED_TRACK_LIMIT = 4;
  function liveCueGapMs() {
    // Short replacement grace follows a verified renderer architecture, not a domain.
    return /^(?:sdk|prime):atvwebplayersdk-captions-text$/.test(liveTrustedCaptionSignature || '')
      ? SDK_CUE_GAP_MS : LIVE_HOLD_MS;
  }
  // This is retained as a separate lifecycle number to audit Prime's cue disappearances.
  let liveCaptionEndedAt = 0;
  let liveCaptionStarts = 0;
  let liveCaptionEnds = 0;
  let liveCaptionReplacements = 0;
  let liveCaptionLastEndReason = '';
  let livePrimeTimedCue = null;
  let primeTimedMatchCount = 0;
  const primeTimedTracks = [];
  const GENERIC_CAPTION_MUTATION_MS = 2600;
  const NETWORK_LIMIT = 12;
  const CAPTION_SELECTOR = [
    '[class*="caption" i]', '[id*="caption" i]', '[class*="subtitle" i]', '[id*="subtitle" i]',
    '[data-testid*="caption" i]', '[data-testid*="subtitle" i]', '[aria-label*="caption" i]',
    '[aria-label*="subtitle" i]', '[aria-live="polite"]', '[aria-live="assertive"]'
  ].join(',');
  const CAPTION_CONTROL_SELECTOR = [
    'button', 'a', 'input', 'select', 'textarea',
    '[role="button"]', '[role="dialog"]', '[role="menu"]', '[role="menuitem"]',
    '[role="menuitemradio"]', '[role="menuitemcheckbox"]', '[role="listbox"]',
    '[role="option"]', '[role="radio"]', '[role="switch"]', '[role="checkbox"]',
    '[role="slider"]', '[role="tab"]'
  ].join(',');


  let topPageUrl = '';
  let entry = null;
  let cues = [];
  let sourceCues = [];
  let translatedCues = [];
  let activeVideo = null;
  let lastCueIndex = -2;
  let lastContextCheck = 0;
  let lastGeometry = '';
  let rafId = 0;
  let nativeTrack = null;
  let nativeTrackVideo = null;
  let liveNativeTrack = null;
  let liveNativeTrackVideo = null;
  let liveConfig = null;
  let liveTranslatedText = '';
  let liveTranslatedSourceText = '';
  let liveOriginalText = '';
  let livePendingText = '';
  let liveLearningBatch = [];
  let liveLearningTimer = 0;
  let liveLastSeenAt = 0;
  let liveTranslationAttempts = 0;
  let liveTranslationSuccesses = 0;
  let liveLastTranslationError = '';
  let liveErrorNoticeShown = false;
  const runtimeErrorLog = [];
  const RUNTIME_ERROR_LOG_LIMIT = 40;
  let liveBaselineText = '';
  let liveBaselineSignature = '';
  let liveBaselineStrong = false;
  let liveTrustedCaptionSignature = '';
  let liveTrustedCaptionElement = null;
  let liveSawFreshCaption = false;
  let lastDomProbeAt = 0;
  let observedDomCaption = '';
  let observedDomCaptionAt = 0;
  let observedDomCaptionLineCount = 0;
  let observedDomCaptionBounds = null;
  const networkCandidates = [];
  let currentGlobal = { ...DEFAULT_GLOBAL };
  let lastStudyDisplay = { translated: '', source: '', rawTranslated: '', rawSource: '' };
  let pausedCuePrimeSignature = '';
  let pausedCuePrimeTimer = 0;
  let vocabularyPanelRequest = 0;
  let lastVocabularyLookupDebug = null;
  const vocabularyLookupHistory = [];
  function recordVocabularyLookupDebug(entry) {
    if (!entry) return;
    vocabularyLookupHistory.push(entry);
    if (vocabularyLookupHistory.length > 24) vocabularyLookupHistory.splice(0, vocabularyLookupHistory.length - 24);
  }
  let studyHoveredWord = null;
  const studyInteraction = {
    renderRebuilds: 0,
    renderReuses: 0,
    pointerMoves: 0,
    pointerDowns: 0,
    hits: 0,
    misses: 0,
    lookups: 0,
    lastWord: '',
    lastRow: '',
    lastHitAt: '',
    lastMissAt: '',
    lastPointer: null
  };
  const domMutationAt = new WeakMap();
  const captionSignatureState = new Map();
  const originalTrackModes = new WeakMap();
  const hiddenOriginalCaptionElements = new Set();

  function subtitleSizeFactor() {
    return SUBTITLE_SIZE_FACTORS[currentGlobal.subtitleSize] || SUBTITLE_SIZE_FACTORS.medium;
  }

  // Keep subtitle sizing proportional to the video's CSS-pixel geometry. Browser page zoom
  // scales both the video and these CSS pixels together, so a ratio-based font stays visually
  // consistent at 100%, 200%, etc. Do not add a fixed px minimum/maximum here: an absolute
  // clamp breaks that invariance (for example, a 13px floor becomes visually huge at 200%).
  function proportionalSubtitleFontPx(containerHeight, fontScale) {
    const height = Number(containerHeight);
    const scale = Number(fontScale);
    const raw = height * scale * subtitleSizeFactor();
    return Number.isFinite(raw) && raw > 0 ? raw : 13;
  }

  function markDomMutation(node, when = Date.now()) {
    let el = node instanceof Element ? node : node?.parentElement;
    let depth = 0;
    while (el && depth++ < 6) {
      domMutationAt.set(el, when);
      el = el.parentElement;
    }
  }

  try {
    const captionMutationObserver = new MutationObserver(records => {
      const when = Date.now();
      for (const record of records) {
        markDomMutation(record.target, when);
        const mutationNodes=[record.target,...(record.addedNodes||[])];
        for (const node of record.addedNodes || []) markDomMutation(node, when);
        // Streaming players often replace the subtitle span immediately before paint. Once a
        // Live renderer has been proven, conceal a replacement carrying the same structural
        // signature inside this MutationObserver turn so the site's subtitle cannot flash for
        // one frame before the normal 180 ms polling loop catches it.
        if (liveConfig?.enabled && liveTrustedCaptionSignature) {
          for (const rawNode of mutationNodes) {
            let node=rawNode instanceof Element?rawNode:rawNode?.parentElement;
            let depth=0;
            while(node instanceof Element && depth++<5){
              if(captionElementSignature(node)===liveTrustedCaptionSignature){concealOriginalCaptionElement(node);break;}
              node=node.parentElement;
            }
          }
        }
      }
    });
    captionMutationObserver.observe(document, { subtree: true, childList: true, characterData: true });
  } catch (_) {}

  function normalizeUrl(raw) {
    try {
      const u = new URL(raw);
      u.hash = '';
      return u.href;
    } catch (_) {
      return String(raw || '').split('#')[0];
    }
  }

  // Volatile caption discovery is scoped to the current navigation session. This is intentionally
  // much narrower than the abandoned media-identity experiment: it does not change rendering,
  // saved bindings, fullscreen behavior, or video selection. It only prevents in-memory capture
  // candidates from surviving a single-page-app navigation such as one YouTube video -> another.
  function navigationSessionKey(raw = location.href) {
    try {
      const u = new URL(raw, location.href);
      u.hash = '';
      const host = u.hostname.replace(/^www\./i, '').toLowerCase();
      if ((host === 'youtube.com' || host === 'm.youtube.com') && u.pathname === '/watch') {
        const videoId = u.searchParams.get('v');
        if (videoId) return `${u.origin}/watch?v=${videoId}`;
      }
      return `${u.origin}${u.pathname}${u.search}`;
    } catch (_) {
      return normalizeUrl(raw);
    }
  }

  const BUILTIN_TRANSLATOR_LANGUAGES = new Set([
    'ar', 'bg', 'bn', 'cs', 'da', 'de', 'el', 'en', 'es', 'fi', 'fr', 'he', 'hi', 'hr', 'hu', 'id', 'it',
    'ja', 'kn', 'ko', 'lt', 'mr', 'nl', 'no', 'pl', 'pt', 'ro', 'ru', 'sk', 'sl', 'sv', 'ta', 'te', 'th',
    'tr', 'uk', 'vi', 'zh', 'zh-Hant'
  ]);

  function normalizeLiveLanguageHint(raw) {
    const value = String(raw || '').trim().replace(/_/g, '-');
    if (!value) return '';
    if (/^zh-(?:hant|tw|hk|mo)(?:-|$)/i.test(value)) return 'zh-Hant';
    if (/^zh(?:-|$)/i.test(value)) return 'zh';
    if (BUILTIN_TRANSLATOR_LANGUAGES.has(value)) return value;
    const base = value.split('-')[0].toLowerCase();
    return BUILTIN_TRANSLATOR_LANGUAGES.has(base) ? base : '';
  }

  function networkLiveSourceLanguageHint() {
    const sessionKey = navigationSessionKey(location.href);
    for (const candidate of networkCandidates) {
      if (candidate.sessionKey !== sessionKey) continue;
      try {
        const u = new URL(candidate.url, location.href);
        const host = u.hostname.replace(/^www\./i, '').toLowerCase();
        if ((host === 'youtube.com' || host === 'm.youtube.com') && /\/api\/timedtext$/i.test(u.pathname)) {
          // tlang is the rendered translated-caption language when YouTube supplies one;
          // otherwise lang is the actual caption-track language.
          const hinted = normalizeLiveLanguageHint(u.searchParams.get('tlang') || u.searchParams.get('lang'));
          if (hinted) return hinted;
        }
      } catch (_) {}
    }
    return '';
  }

  function parseTimestamp(value) {
    const text = String(value || '').trim().replace(',', '.');
    let m = text.match(/^(\d+):(\d{2}):(\d{2})\.(\d{3})$/);
    if (m) return Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]) + Number(m[4]) / 1000;
    m = text.match(/^(\d{1,2}):(\d{2})\.(\d{3})$/);
    if (m) return Number(m[1]) * 60 + Number(m[2]) + Number(m[3]) / 1000;
    return null;
  }

  function cleanText(text) {
    const holder = document.createElement('textarea');
    holder.innerHTML = String(text || '').replace(/<br\s*\/?>/gi, '\n').replace(/<[^>]*>/g, '');
    return holder.value.trim();
  }

  function flattenOverlayCueText(text) {
    return cleanText(text)
      .replace(/\s*\n+\s*/g, ' ')
      .replace(/[ \t]{2,}/g, ' ')
      .trim();
  }

  // TextContent deliberately has no layout separators: <span>was</span><span>chosen</span>
  // can read as "waschosen" even when the player renders the spans on separate lines.
  // Read rendered line breaks first for every Live renderer, not only one video service.
  function renderedCaptionText(el) {
    if (!(el instanceof Element)) return '';
    try {
      const visibleText = String(el.innerText || '');
      if (visibleText.trim()) return cleanText(visibleText);
    } catch (_) {}
    const parts = [];
    const visit = node => {
      if (node?.nodeType === 3) { parts.push(node.nodeValue || ''); return; }
      if (!(node instanceof Element)) return;
      const tag = String(node.tagName || '').toUpperCase();
      if (tag === 'BR') { parts.push('\n'); return; }
      const block = /^(?:DIV|P|LI|SECTION|ARTICLE)$/.test(tag);
      if (block && parts.length) parts.push('\n');
      for (const child of node.childNodes || []) visit(child);
      if (block) parts.push('\n');
    };
    visit(el);
    return cleanText(parts.join(''));
  }

  function normalizeOverlayCueList(cues) {
    const normalized = [];
    for (const cue of cues || []) {
      const start = Number(cue?.start);
      const end = Number(cue?.end);
      const text = flattenOverlayCueText(cue?.text || '');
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
    return normalized;
  }

  function parseSubtitleText(input) {
    const normalized = String(input || '').replace(/^\uFEFF/, '').replace(/\r\n/g, '\n').replace(/\r/g, '\n');
    const blocks = normalized.split(/\n{2,}/);
    const out = [];
    for (const block of blocks) {
      const lines = block.split('\n').map(line => line.trimEnd());
      const timeIndex = lines.findIndex(line => line.includes('-->'));
      if (timeIndex < 0) continue;
      const timing = lines[timeIndex].match(/\s*((?:\d+:)?\d{1,2}:\d{2}[,.]\d{3})\s*-->\s*((?:\d+:)?\d{1,2}:\d{2}[,.]\d{3})/);
      if (!timing) continue;
      const start = parseTimestamp(timing[1]);
      const end = parseTimestamp(timing[2]);
      if (start === null || end === null || end < start) continue;
      const text = flattenOverlayCueText(lines.slice(timeIndex + 1).join('\n'));
      if (!text || /^NOTE(?:\s|$)/i.test(text)) continue;
      out.push({ start, end, text });
    }
    out.sort((a, b) => a.start - b.start);
    return normalizeOverlayCueList(out);
  }

  function visibleRect(element) {
    if (!(element instanceof Element)) return null;
    const style = getComputedStyle(element);
    if (style.display === 'none' || style.visibility === 'hidden' || Number(style.opacity || 1) < 0.05) return null;
    const r = element.getBoundingClientRect();
    if (r.width < 1 || r.height < 1) return null;
    return r;
  }

  function bestVideo() {
    let best = null;
    let bestScore = 0;
    for (const video of document.querySelectorAll('video')) {
      const r = visibleRect(video);
      if (!r || r.width < 120 || r.height < 70) continue;
      const visibleW = Math.max(0, Math.min(innerWidth, r.right) - Math.max(0, r.left));
      const visibleH = Math.max(0, Math.min(innerHeight, r.bottom) - Math.max(0, r.top));
      const area = visibleW * visibleH;
      const playingBonus = !video.paused && !video.ended ? 1.45 : 1;
      const score = area * playingBonus;
      if (score > bestScore) {
        bestScore = score;
        best = video;
      }
    }
    return best;
  }

  function getDocumentHost() {
    return document.documentElement || document.body || null;
  }

  function fullscreenWrapperFor(video) {
    const fs = document.fullscreenElement;
    if (!fs || !video) return null;
    if (fs === video) return video;
    if (fs.contains?.(video)) return fs;
    return null;
  }

  function ensureOverlay() {
    let root = document.getElementById('opensub-overlay-root');
    if (!root) {
      root = document.createElement('div');
      root.id = 'opensub-overlay-root';

      const stack = document.createElement('div');
      stack.id = 'opensub-overlay-stack';

      const translated = document.createElement('span');
      translated.id = 'opensub-overlay-text';
      translated.className = 'opensub-overlay-line opensub-translation-line';

      const source = document.createElement('span');
      source.id = 'opensub-overlay-source';
      source.className = 'opensub-overlay-line opensub-source-line';

      stack.append(translated, source);
      root.appendChild(stack);

      // v1.2.2 study input: do not depend on the browser's later `click` event.
      // A paused overlay is rendered every animation frame, and v1.2.1 rebuilt its word
      // spans every frame; pointerdown could therefore land on a span that no longer existed
      // by click time. Resolve the word from stable geometry on pointerdown and launch the
      // lookup immediately. Pointer movement continuously highlights the exact word OpenSub
      // would choose, including when a player retargets the event to the containing row.
      root.addEventListener('pointermove', event => {
        const video = activeVideo || bestVideo();
        if (!video?.paused || !root.classList.contains('opensub-study-paused')) return;
        studyInteraction.pointerMoves += 1;
        const word = studyWordAtPoint(root, event.clientX, event.clientY, event.target);
        setStudyHoveredWord(word);
      }, true);

      root.addEventListener('pointerleave', () => setStudyHoveredWord(null), true);

      root.addEventListener('pointerdown', event => {
        const video = activeVideo || bestVideo();
        if (!video?.paused || !root.classList.contains('opensub-study-paused')) return;
        if (event.button !== undefined && event.button !== 0) return;
        studyInteraction.pointerDowns += 1;
        studyInteraction.lastPointer = { x: Number(event.clientX || 0), y: Number(event.clientY || 0) };

        const word = studyWordAtPoint(root, event.clientX, event.clientY, event.target);
        if (!word) {
          studyInteraction.misses += 1;
          studyInteraction.lastMissAt = new Date().toISOString();
          return;
        }

        studyInteraction.hits += 1;
        studyInteraction.lastHitAt = new Date().toISOString();
        studyInteraction.lastWord = cleanStudyWord(word.textContent || '');
        studyInteraction.lastRow = word.dataset.opensubRow || '';
        setStudyHoveredWord(word);
        event.preventDefault();
        event.stopPropagation();
        event.stopImmediatePropagation();
        openVocabularyLookup(word).catch(error => {
          recordRuntimeError('vocabulary-lookup', error);
          showStatus(`Word lookup failed: ${error?.message || error}`);
        });
      }, true);

      // Swallow the synthetic click that follows a handled pointerdown so the underlying
      // player cannot toggle playback while the learner is choosing a subtitle word.
      root.addEventListener('click', event => {
        const video = activeVideo || bestVideo();
        if (!video?.paused || !root.classList.contains('opensub-study-paused')) return;
        const word = studyWordAtPoint(root, event.clientX, event.clientY, event.target);
        if (!word) return;
        event.preventDefault();
        event.stopPropagation();
        event.stopImmediatePropagation();
      }, true);
      getDocumentHost()?.appendChild(root);
    }
    return root;
  }

  function ensureStatus() {
    let el = document.getElementById('opensub-overlay-status');
    if (!el) {
      el = document.createElement('div');
      el.id = 'opensub-overlay-status';
      getDocumentHost()?.appendChild(el);
    }
    return el;
  }

  function moveUiToHost(host) {
    if (!host) return;
    const root = ensureOverlay();
    const status = ensureStatus();
    const vocab = document.getElementById('opensub-vocab-popover');
    try { if (root.parentNode !== host) host.appendChild(root); } catch (_) {}
    try { if (status.parentNode !== host) host.appendChild(status); } catch (_) {}
    try { if (vocab && vocab.parentNode !== host) host.appendChild(vocab); } catch (_) {}
  }

  function showStatus(text) {
    const el = ensureStatus();
    el.textContent = text;
    el.classList.add('opensub-show');
    clearTimeout(showStatus.timer);
    showStatus.timer = setTimeout(() => el.classList.remove('opensub-show'), 2600);
  }

  function recordRuntimeError(scope, error, extra = {}) {
    const message = String(error?.message || error || '').trim() || 'Unknown error';
    runtimeErrorLog.push({
      at: new Date().toISOString(),
      scope: String(scope || 'runtime'),
      message,
      ...extra
    });
    if (runtimeErrorLog.length > RUNTIME_ERROR_LOG_LIMIT) {
      runtimeErrorLog.splice(0, runtimeErrorLog.length - RUNTIME_ERROR_LOG_LIMIT);
    }
  }

  function showLiveErrorOnce(text) {
    if (liveErrorNoticeShown) return;
    liveErrorNoticeShown = true;
    showStatus(text);
  }

  function captureLiveLearningSentence(source, translated, sourceLanguage, targetLanguage) {
    const from = String(sourceLanguage || '').split('-')[0].toLowerCase();
    const to = String(targetLanguage || '').split('-')[0].toLowerCase();
    if (!source || !translated || !from || from === 'auto' || !to || from === to) return;
    if (liveLearningBatch.length && (liveLearningBatch[0].sourceLanguage !== from || liveLearningBatch[0].targetLanguage !== to || liveLearningBatch[0].pageUrl !== location.href)) {
      flushLiveLearningSentences();
    }
    const original = String(source).replace(/\s+/g,' ').trim().slice(0,550);
    const translation = String(translated).replace(/\s+/g,' ').trim().slice(0,550);
    if (liveLearningBatch.some(cue => cue.source === original)) return;
    liveLearningBatch.push({ source:original, translated:translation,
      sourceLanguage:from, targetLanguage:to, pageUrl:location.href,
      title:document.title || 'Live subtitles' });
    if (liveLearningBatch.length >= 20) flushLiveLearningSentences();
    else if (!liveLearningTimer) liveLearningTimer = setTimeout(flushLiveLearningSentences, 4500);
  }

  function flushLiveLearningSentences() {
    if (liveLearningTimer) { clearTimeout(liveLearningTimer); liveLearningTimer = 0; }
    if (!liveLearningBatch.length) return;
    const batch = liveLearningBatch.splice(0,20);
    const first = batch[0];
    safeRuntimeSendMessage({
      type:'opensub-learning-live-cues',
      sourceLanguage:first.sourceLanguage, targetLanguage:first.targetLanguage,
      pageUrl:first.pageUrl, title:first.title,
      cues:batch.map(({source,translated}) => ({ source,translated }))
    }).catch(() => {});
    if (liveLearningBatch.length) liveLearningTimer = setTimeout(flushLiveLearningSentences, 4500);
  }

  function stopLiveRuntimeState({ preserveLastError = false } = {}) {
    liveConfig = null;
    liveOriginalText = '';
    liveTranslatedText = '';
    liveTranslatedSourceText = '';
    livePendingText = '';
    liveLastSeenAt = 0;
    liveCaptionEndedAt = 0;
    livePrimeTimedCue = null;
    if (!preserveLastError) liveLastTranslationError = '';
    liveBaselineText = '';
    liveBaselineSignature = '';
    liveBaselineStrong = false;
    liveTrustedCaptionSignature = '';
    liveTrustedCaptionElement = null;
    liveSawFreshCaption = false;
    lastStudyDisplay = { translated: '', source: '', rawTranslated: '', rawSource: '' };
    closeVocabularyPanel();
    syncYouTubeLiveCaptionSuppression();
    syncLiveSdkCaptionSuppression();
    clearLiveNativeFallback();
    if (!entry || !cues.length) restoreOriginalCaptionVisibility();
  }

  function closeVocabularyPanel() {
    const panel = document.getElementById('opensub-vocab-popover');
    if (panel) {
      try { window.removeEventListener('resize', panel._opensubResizeHandler); } catch (_) {}
      try { window.visualViewport?.removeEventListener('resize', panel._opensubResizeHandler); } catch (_) {}
      try { window.visualViewport?.removeEventListener('scroll', panel._opensubResizeHandler); } catch (_) {}
      panel.remove();
    }
    vocabularyPanelRequest += 1;
  }

  function studyLanguageCodes(rowKind) {
    const savedSource = normalizeLiveLanguageHint(entry?.sourceLanguage || '');
    const savedTarget = normalizeLiveLanguageHint(entry?.targetLanguage || '');
    const liveSource = normalizeLiveLanguageHint(liveConfig?.detectedLanguage || liveConfig?.sourceLanguageHint || (liveConfig?.sourceLanguage !== 'auto' ? liveConfig?.sourceLanguage : ''));
    const liveTarget = normalizeLiveLanguageHint(liveConfig?.targetLanguage || '');
    const sourceLanguage = savedSource || liveSource || 'auto';
    const targetLanguage = savedTarget || liveTarget || normalizeLiveLanguageHint(currentGlobal.targetLanguage || '') || 'en';
    if (rowKind === 'translation') {
      return { from: targetLanguage, to: sourceLanguage === 'auto' ? '' : sourceLanguage, sourceLanguage, targetLanguage };
    }
    return { from: sourceLanguage, to: targetLanguage, sourceLanguage, targetLanguage };
  }

  function setStudyHoveredWord(word) {
    if (studyHoveredWord === word && word?.isConnected) return;
    try { studyHoveredWord?.classList?.remove('opensub-study-hover'); } catch (_) {}
    studyHoveredWord = word?.isConnected ? word : null;
    try { studyHoveredWord?.classList?.add('opensub-study-hover'); } catch (_) {}
  }

  function studyWordAtPoint(root, clientX, clientY, target = null) {
    const direct = target?.closest?.('.opensub-study-word');
    if (direct?.isConnected && root.contains(direct)) return direct;
    const x = Number(clientX);
    const y = Number(clientY);
    if (!Number.isFinite(x) || !Number.isFinite(y)) return null;

    let best = null;
    let bestDistance = Infinity;
    for (const line of root.querySelectorAll('.opensub-overlay-line')) {
      const lineRect = line.getBoundingClientRect();
      // Only consider a row when the pointer is plausibly within/next to the rendered text.
      if (x < lineRect.left - 10 || x > lineRect.right + 10 || y < lineRect.top - 8 || y > lineRect.bottom + 8) continue;
      for (const candidate of line.querySelectorAll('.opensub-study-word')) {
        const r = candidate.getBoundingClientRect();
        if (x >= r.left - 3 && x <= r.right + 3 && y >= r.top - 4 && y <= r.bottom + 4) return candidate;
        const dx = x < r.left ? r.left - x : (x > r.right ? x - r.right : 0);
        const dy = y < r.top ? r.top - y : (y > r.bottom ? y - r.bottom : 0);
        const distance = Math.hypot(dx, dy);
        if (distance < bestDistance) {
          best = candidate;
          bestDistance = distance;
        }
      }
    }
    // Small forgiveness zone for tiny words such as "an", "in", "zu", etc.
    return bestDistance <= 10 ? best : null;
  }

  function cleanStudyWord(value) {
    return String(value || '').trim().replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, '');
  }

  function cleanVocabularyTranslationText(value) {
    let text = String(value || '').replace(/\*\*/g, '').replace(/\s+/g, ' ').trim();
    while (/^\(\s*[^()]+\s*\)$/u.test(text)) text = text.slice(1, -1).trim();
    if (/[{}<>\[\]]/u.test(text) ||
      /^(?:used with|alternative form of|inflection of|archaic form of|plural form of)\b/iu.test(text)) return '';
    const bits = text.split(' ');
    if (bits.length >= 2) {
      const a = bits[0].toLocaleLowerCase();
      const b = bits[1].toLocaleLowerCase();
      if (a.length <= 3 && !/[aeiouyäöüàáâãåæèéêëìíîïòóôõøùúûü]/i.test(a) && b.startsWith(a)) {
        bits.shift();
        text = bits.join(' ');
      }
    }
    return text;
  }

  function studyWordSegments(text, language) {
    const value = String(text || '');
    if (!value) return [];
    try {
      const segmenter = new Intl.Segmenter(language && language !== 'auto' ? language : undefined, { granularity: 'word' });
      return [...segmenter.segment(value)].map(part => ({ text: part.segment, isWord: Boolean(part.isWordLike) }));
    } catch (_) {
      const out = [];
      let last = 0;
      const rx = /[\p{L}\p{N}][\p{L}\p{M}\p{N}'’\-]*/gu;
      let match;
      while ((match = rx.exec(value))) {
        if (match.index > last) out.push({ text: value.slice(last, match.index), isWord: false });
        out.push({ text: match[0], isWord: true });
        last = match.index + match[0].length;
      }
      if (last < value.length) out.push({ text: value.slice(last), isWord: false });
      return out;
    }
  }


  // A paused cue is the only pretranslation target. Its source/translation and
  // word positions are already known, so no background pass needs to scan an
  // entire subtitle track. The equality guard prevents the animation frame
  // renderer from resending work for an unchanged paused subtitle.
  function clearPausedCuePrime() {
    pausedCuePrimeSignature = '';
    if (pausedCuePrimeTimer) clearTimeout(pausedCuePrimeTimer);
    pausedCuePrimeTimer = 0;
  }

  function schedulePausedCuePrime(video, display) {
    if (runtimeContextDead || !video?.paused) return;
    const source = String(display?.rawSource || '').trim();
    const translated = String(display?.rawTranslated || '').trim();
    if (!source || !translated || source.length > 480 || translated.length > 480) return;
    const langs = studyLanguageCodes('source');
    if (!langs.to || (langs.from !== 'auto' && langs.from === langs.to)) return;
    const words = studyWordSegments(source, langs.from).filter(part => part.isWord).map(part => part.text).slice(0, 32);
    if (!words.length) return;
    const signature = `${langs.from}\u0000${langs.to}\u0000${source}\u0000${translated}`;
    if (signature === pausedCuePrimeSignature) return;
    pausedCuePrimeSignature = signature;
    if (pausedCuePrimeTimer) clearTimeout(pausedCuePrimeTimer);
    pausedCuePrimeTimer = setTimeout(() => {
      pausedCuePrimeTimer = 0;
      if (runtimeContextDead || activeVideo !== video || !video.paused || pausedCuePrimeSignature !== signature) return;
      safeRuntimeSendMessage({
        type: 'opensub-vocab-prime-paused-cue', sourceLanguage:langs.from,
        targetLanguage:langs.to, sourceContext:source, translatedContext:translated,
        words
      }).catch(() => null);
    }, 120);
  }


  function renderStudyLine(element, text, rowKind, language) {
    const value = String(text || '');
    const segments = studyWordSegments(value, language);
    const wordCount = segments.reduce((count, part) => count + (part.isWord ? 1 : 0), 0);
    const signature = `${rowKind}\u0000${language || ''}\u0000${value}`;
    const existingWords = element.querySelectorAll('.opensub-study-word');

    // Critical v1.2.2 fix: keep the exact same word DOM nodes alive while a paused cue
    // remains unchanged. This makes pointerdown/up/click sequences deterministic instead of
    // deleting the target node every requestAnimationFrame.
    if (element.dataset.opensubStudySignature === signature && existingWords.length === wordCount) {
      studyInteraction.renderReuses += 1;
      return;
    }

    if (studyHoveredWord && element.contains(studyHoveredWord)) setStudyHoveredWord(null);
    studyInteraction.renderRebuilds += 1;
    element.textContent = '';
    let wordIndex = 0;
    for (const part of segments) {
      if (!part.isWord) {
        element.appendChild(document.createTextNode(part.text));
        continue;
      }
      const span = document.createElement('span');
      span.className = 'opensub-study-word';
      span.dataset.opensubRow = rowKind;
      span.dataset.opensubWordIndex = String(wordIndex++);
      span.textContent = part.text;
      span.title = 'Look up this word';
      element.appendChild(span);
    }
    element.dataset.opensubStudySignature = signature;
    element.dataset.opensubStudyWordCount = String(wordCount);
  }

  function renderPlainSubtitleLine(element, text) {
    if (studyHoveredWord && element.contains(studyHoveredWord)) setStudyHoveredWord(null);
    delete element.dataset.opensubStudySignature;
    delete element.dataset.opensubStudyWordCount;
    const value = String(text || '');
    if (element.textContent !== value || element.querySelector('.opensub-study-word')) element.textContent = value;
  }

  function vocabularyId(sourceLanguage, targetLanguage, original) {
    const raw = `${sourceLanguage}|${targetLanguage}|${String(original || '').normalize('NFKC').toLocaleLowerCase()}`;
    let hash = 2166136261;
    for (let i = 0; i < raw.length; i++) {
      hash ^= raw.charCodeAt(i);
      hash = Math.imul(hash, 16777619);
    }
    return `word-${(hash >>> 0).toString(16)}`;
  }

  function splitVocabularyAnswers(text) {
    const seen = new Set();
    const out = [];
    for (const item of String(text || '').split(/[,;\/]+/)) {
      const value = item.trim();
      if (!value) continue;
      const key = value.normalize('NFKC').toLocaleLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(value);
    }
    return out;
  }

  async function saveVocabularyWord({ original, translations, sourceLanguage, targetLanguage, selectedWord, selectedSide,
    standardMeaning = '', dictionaryMeanings = [], contextMeaning = '', sourceContext = '', translatedContext = '', selectedMeaning = '' }) {
    const context = await getTopContext();
    const cleanOriginal = String(original || '').trim();
    const cleanTranslations = Array.isArray(translations) ? translations.map(v => String(v || '').trim()).filter(Boolean) : [];
    if (!cleanOriginal || !cleanTranslations.length) throw new Error('Add the original word and at least one accepted translation.');
    const id = vocabularyId(sourceLanguage, targetLanguage, cleanOriginal);
    const data = await safeStorageGet(VOCAB_KEY);
    const vocabulary = data[VOCAB_KEY] && typeof data[VOCAB_KEY] === 'object' ? data[VOCAB_KEY] : {};
    const existing = vocabulary[id] || {};
    const cleanDictionaryMeanings = [...new Set((Array.isArray(dictionaryMeanings) ? dictionaryMeanings : [])
      .map(value => cleanVocabularyTranslationText(value)).filter(Boolean))].slice(0, 3);
    const core = cleanDictionaryMeanings[0] || cleanVocabularyTranslationText(standardMeaning) || cleanTranslations[0];
    const cueMeaning = cleanVocabularyTranslationText(contextMeaning);
    const mergedTranslations = [];
    const seen = new Set();
    // Only dictionary-backed senses and deliberate user choices are accepted by
    // exercises. A subtitle paraphrase alone is informational, not a synonym.
    for (const value of [core, ...cleanDictionaryMeanings, ...(existing.translations || []), ...cleanTranslations]) {
      const key = String(value || '').normalize('NFKC').toLocaleLowerCase().trim();
      if (!key || seen.has(key)) continue;
      seen.add(key);
      mergedTranslations.push(String(value).trim());
    }
    const cueOriginal = sourceContext || lastStudyDisplay.rawSource || lastStudyDisplay.source || '';
    const cueTranslated = translatedContext || lastStudyDisplay.rawTranslated || lastStudyDisplay.translated || '';
    const pageTitle = context?.tabTitle || document.title || '';
    const pageUrl = normalizeUrl(context?.tabUrl || topPageUrl || location.href);
    const examples = Array.isArray(existing.examples) ? existing.examples.filter(item => item &&
      (item.original || item.translated)).slice(-7) : [];
    if (cueOriginal || cueTranslated) {
      const newExample = { original:cueOriginal, translated:cueTranslated,
        meaning:cueMeaning, pageTitle, pageUrl, seenAt:new Date().toISOString() };
      const index = examples.findIndex(item => item.original === cueOriginal && item.translated === cueTranslated);
      if (index >= 0) examples.splice(index, 1);
      examples.push(newExample);
    }
    vocabulary[id] = {
      id,
      original: cleanOriginal,
      translations: mergedTranslations,
      standardMeaning: core,
      dictionaryMeanings: cleanDictionaryMeanings.length ? cleanDictionaryMeanings : (existing.dictionaryMeanings || [core]),
      contextMeaning: cueMeaning || existing.contextMeaning || '',
      selectedMeaning: selectedMeaning || cleanTranslations[0],
      examples,
      sourceLanguage: sourceLanguage || 'auto',
      targetLanguage: targetLanguage || '',
      contextOriginal: cueOriginal,
      contextTranslated: cueTranslated,
      selectedWord: String(selectedWord || ''),
      selectedSide: String(selectedSide || 'source'),
      pageTitle,
      pageUrl,
      createdAt: existing.createdAt || new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      correctCount: Number(existing.correctCount || 0),
      incorrectCount: Number(existing.incorrectCount || 0),
      lastReviewedAt: existing.lastReviewedAt || ''
    };
    await safeStorageSet({ [VOCAB_KEY]: vocabulary });
    return vocabulary[id];
  }

  function studyLanguageName(code) {
    const value = String(code || '').trim();
    if (!value) return '?';
    try { return new Intl.DisplayNames([navigator.language || 'en'], { type: 'language' }).of(value) || value; }
    catch (_) { return value; }
  }

  function ensureVocabularyPanel(anchor) {
    closeVocabularyPanel();
    const panel = document.createElement('div');
    panel.id = 'opensub-vocab-popover';
    panel.innerHTML = `
      <div class="opensub-vocab-head"><strong>Save word</strong><button type="button" data-action="close" aria-label="Close">×</button></div>
      <div class="opensub-vocab-picked"></div>
      <div class="opensub-vocab-language-pair"><span data-role="source-language"></span><span>→</span><span data-role="target-language"></span></div>
      <div class="opensub-vocab-hint">If this translation seems wrong, choose another meaning or offer a correction.</div>
      <div class="opensub-vocab-hint" data-role="submission-explainer">Save word stores the vocabulary locally. If you opted in and changed the top dictionary meaning, Save word also submits that correction to Cloudflare. Unchanged words and opt-outs are never reported.</div>
      <div class="opensub-community-intro hidden" data-role="community-intro" role="group" aria-labelledby="opensub-community-intro-title">
        <strong id="opensub-community-intro-title">Help improve OpenSub translations?</strong>
        <p>Optional. Only the word, language pair, suggested meaning, correction type and random installation ID are sent when you explicitly save a corrected meaning. Cloudflare processes the report. No subtitles, video URLs or saved vocabulary are sent.</p>
        <label class="opensub-community-consent-label">
          <input type="checkbox" data-role="community-consent-check" aria-label="Opt in to optional community corrections">
          <span><strong>Opt in</strong> — allow corrected meanings to be reported when I press Save word.</span>
        </label>
        <label class="opensub-community-consent-label opensub-community-opt-out-label">
          <input type="checkbox" data-role="community-opt-out-check" aria-label="Opt out of community corrections and hide future prompts">
          <span><strong>Opt out</strong> — keep everything private. Don't ask me again.</span>
        </label>
        <div class="opensub-community-intro-buttons"><button type="button" data-action="community-not-now">Decide later</button></div>
        <small data-role="community-consent-status" role="status" aria-live="polite">Either choice is remembered. Without a choice, you'll be asked again on another correction. No data is sent before opting in and saving a corrected word.</small>
      </div>
      <div class="opensub-vocab-choice hidden" data-role="choice-wrap">
        <button type="button" class="opensub-vocab-choice-trigger" data-action="toggle-options" aria-expanded="false">
          <span class="opensub-vocab-choice-copy"><span class="opensub-vocab-choice-label">Selected meaning</span><strong data-role="current-option">Looking up…</strong></span>
          <span class="opensub-vocab-choice-arrow" aria-hidden="true">⌄</span>
        </button>
        <div class="opensub-vocab-options hidden" data-role="options">
          <div class="opensub-vocab-option-list" data-role="option-list"></div>
          <div class="opensub-vocab-manual" data-role="manual-wrap">
            <label>Enter your own correction<input data-field="manual-translation" type="text" autocomplete="off" placeholder="Type a better meaning…"></label>
          </div>
          <div class="opensub-community-actions hidden" data-role="community-actions">
            <select data-role="community-type" aria-label="Correction category"><option value="default">Common dictionary meaning</option><option value="context">Only in this subtitle (review only)</option></select>
            <small>Saving a changed meaning submits it automatically if community participation is enabled.</small>
          </div>
        </div>
      </div>
      <div class="opensub-vocab-cue-meaning hidden" data-role="cue-meaning"></div>
      <div class="opensub-vocab-grammar hidden" data-role="grammar" style="border-left:2px solid #ba3439;padding:4px 7px;margin:4px 0;font-size:12px;line-height:1.35"></div>
      <label>Original word<input data-field="original" type="text"></label>
      <input data-field="translations" type="hidden">
      <div class="opensub-vocab-context"></div>
      <div class="opensub-vocab-state" role="status" aria-live="polite">Looking up context-aware translations…</div>
      <div class="opensub-vocab-actions"><button type="button" data-action="save">Save word</button><button type="button" data-action="quiz">Language practice</button></div>`;
    const host = fullscreenWrapperFor(activeVideo || bestVideo()) || getDocumentHost();
    host?.appendChild(panel);
    const positionPanel = () => {
      if (!panel.isConnected) return;
      const viewport = window.visualViewport;
      const viewLeft = Number(viewport?.offsetLeft || 0);
      const viewTop = Number(viewport?.offsetTop || 0);
      const viewWidth = Math.max(1, Number(viewport?.width || innerWidth || document.documentElement.clientWidth || 1));
      const viewHeight = Math.max(1, Number(viewport?.height || innerHeight || document.documentElement.clientHeight || 1));
      const margin = 8;
      const width = Math.min(320, Math.max(180, viewWidth - margin * 2));
      const rect = anchor?.isConnected ? anchor.getBoundingClientRect?.() : null;
      const preferredLeft = rect ? rect.left + rect.width / 2 - width / 2 : viewLeft + (viewWidth - width) / 2;
      const minLeft = viewLeft + margin;
      const maxLeft = Math.max(minLeft, viewLeft + viewWidth - width - margin);
      panel.style.width = `${width}px`;
      panel.style.left = `${Math.max(minLeft, Math.min(maxLeft, preferredLeft))}px`;
      panel.style.top = `${viewTop + margin}px`;
      panel.style.height = 'auto';
      panel.style.maxHeight = 'none';
    };
    panel._opensubResizeHandler = positionPanel;
    window.addEventListener('resize', positionPanel, { passive: true });
    window.visualViewport?.addEventListener('resize', positionPanel, { passive: true });
    window.visualViewport?.addEventListener('scroll', positionPanel, { passive: true });
    positionPanel();
    panel.querySelector('[data-action="close"]').addEventListener('click', closeVocabularyPanel);
    panel.querySelector('[data-action="quiz"]').addEventListener('click', () => {
      safeRuntimeSendMessage({ type: 'opensub-open-vocab' }).catch(() => null)
    });
    panel._opensubManualMode = true;
    const intro = panel.querySelector('[data-role="community-intro"]');
    const communityActions = panel.querySelector('[data-role="community-actions"]');
    const optInCheckbox = panel.querySelector('[data-role="community-consent-check"]');
    const optOutCheckbox = panel.querySelector('[data-role="community-opt-out-check"]');
    const optInMessage = panel.querySelector('[data-role="community-consent-status"]');
    // Video-site CSS (and broad OpenSub input selectors) can stretch native
    // checkboxes across the whole vocabulary popup. Keep opt-in/out as small,
    // consistently aligned red-and-black cards without changing consent.
    for (const label of intro.querySelectorAll('.opensub-community-consent-label')) {
      for (const [name,value] of Object.entries({display:'flex',alignItems:'center',gap:'10px',
        width:'100%',boxSizing:'border-box',padding:'10px 11px',margin:'7px 0',
        border:'1px solid #6e3438',borderRadius:'9px',background:'#1f191b',
        color:'#f4e8e9',cursor:'pointer',lineHeight:'1.4'}))
        label.style.setProperty(name.replace(/[A-Z]/g,ch=>'-'+ch.toLowerCase()),value,'important');
      for (const checkbox of label.querySelectorAll('input[type="checkbox"]')) {
        for (const [name,value] of Object.entries({appearance:'auto',display:'inline-block',
          position:'static',width:'18px',height:'18px',minWidth:'18px',maxWidth:'18px',
          minHeight:'18px',maxHeight:'18px',margin:'0',padding:'0',flex:'0 0 18px',
          accentColor:'#e74752',verticalAlign:'middle',cursor:'pointer'}))
          checkbox.style.setProperty(name.replace(/[A-Z]/g,ch=>'-'+ch.toLowerCase()),value,'important');
      }
      const caption = label.querySelector('span');
      if (caption) {
        caption.style.setProperty('flex','1 1 auto','important');
        caption.style.setProperty('min-width','0','important');
      }
    }
    // Explicit opt-in only. Merely opening a word or selecting a correction
    // never sends the correction to Cloudflare.
    panel._opensubCommunityEnabled = false;
    panel._opensubCommunityDecision = 'undecided';
    panel._opensubCommunityStatusReady = false;
    panel._opensubCommunityOfferDismissed = false;
    panel._opensubCommunityConfigured = false;
    const showFirstCorrectionOffer = () => {
      if (!panel.isConnected || !panel._opensubCommunityStatusReady ||
          panel._opensubCommunityDecision !== 'undecided' ||
          panel._opensubCommunityOfferDismissed ||
          !(panel._opensubCorrectionEligible?.() || panel._opensubAlternateChoiceMade)) return;
      intro.classList.remove('hidden');
    };
    panel._opensubShowFirstCorrectionOffer = showFirstCorrectionOffer;
    // Keep the consent controls inside OpenSub, not the video's own click handlers.
    intro.addEventListener('pointerdown', event => event.stopPropagation());
    intro.addEventListener('click', event => event.stopPropagation());
    safeRuntimeSendMessage({type:'opensub-community-status'}).then(result => {
      if (!panel.isConnected) return;
      if (!result?.ok) throw Error(result?.error || 'Unable to check community settings');
      panel._opensubCommunityEnabled = Boolean(result.state?.enabled && result.state?.configured);
      panel._opensubCommunityConfigured = result.state?.configured === true;
      panel._opensubCommunityDecision = result.state?.decision === 'opted_out' ? 'opted_out' :
        (panel._opensubCommunityEnabled ? 'opted_in' : 'undecided');
      panel._opensubCommunityStatusReady = true;
      communityActions.classList.toggle('hidden', !panel._opensubCommunityEnabled);
      // Only undecided users are offered a choice, and only after editing a word.
      intro.classList.add('hidden');
      showFirstCorrectionOffer();
    }).catch(error => {
      if (!panel.isConnected) return;
      optInMessage.textContent = 'Community settings unavailable: ' + (error?.message || String(error));
      panel._opensubCommunityStatusReady = true;
      showFirstCorrectionOffer();
    });
    panel.querySelector('[data-action="community-not-now"]').addEventListener('click', event => {
      event.preventDefault();
      panel._opensubCommunityOfferDismissed = true; // only this popup; can ask again later
      intro.classList.add('hidden');
    });
    // Host video styles can hide the native checkbox tick even when .checked is
    // true. Show an independent, obvious badge and selected-card border so the
    // choice is visible during the confirmation pause on every supported site.
    const consentCards = [
      {decision:'opted_in', checkbox:optInCheckbox},
      {decision:'opted_out', checkbox:optOutCheckbox}
    ];
    for (const item of consentCards) {
      item.card = item.checkbox.closest('label');
      item.mark = document.createElement('span');
      item.mark.textContent = '✓ Selected';
      item.mark.setAttribute('aria-hidden','true');
      for (const [name,value] of Object.entries({display:'none',flex:'0 0 auto',
        marginLeft:'auto',padding:'4px 7px',borderRadius:'6px',
        background:'#dc424e',color:'#ffffff',fontSize:'12px',fontWeight:'800',
        whiteSpace:'nowrap'}))
        item.mark.style.setProperty(name.replace(/[A-Z]/g,ch=>'-'+ch.toLowerCase()),value,'important');
      item.card?.appendChild(item.mark);
    }
    const showConsentSelection = decision => {
      for (const item of consentCards) {
        const selected = item.decision === decision;
        item.checkbox.checked = selected;
        item.card?.style.setProperty('border-color',selected?'#ff5966':'#6e3438','important');
        item.card?.style.setProperty('background',selected?'#47232a':'#1f191b','important');
        item.card?.style.setProperty('box-shadow',selected?'inset 0 0 0 1px #ff5966':'none','important');
        item.mark.style.setProperty('display',selected?'inline-flex':'none','important');
      }
    };
    // Checkboxes are alternatives, not independent subscriptions. The selection
    // is acknowledged instantly, but participation changes only after the
    // corresponding background action reports success.
    let changingConsent = false;
    const chooseCommunityParticipation = async (decision) => {
      if (changingConsent || !panel.isConnected) return;
      changingConsent = true;
      const selectedAt = Date.now();
      optInCheckbox.disabled = true;
      optOutCheckbox.disabled = true;
      showConsentSelection(decision);
      optInMessage.textContent = decision === 'opted_in' ?
        'Saving your optional participation choice…' : 'Saving your opt-out choice…';
      const holdSelection = () => new Promise(resolve =>
        setTimeout(resolve,Math.max(0,850-(Date.now()-selectedAt))));
      try {
        if (decision === 'opted_in' && !panel._opensubCommunityConfigured) {
          // The real background service has separate configure() and enable()
          // actions. Opt-out works before configuration, but enable() can fail.
          // Only configure the established OpenSub endpoint on an explicit Yes.
          const configured = await safeRuntimeSendMessage({
            type:'opensub-community-configure',
            endpoint:'https://opensub-corrections.opensubfixes.workers.dev'
          });
          if (!configured?.ok || configured.state?.configured !== true)
            throw Error(configured?.error || 'Could not configure the community connection');
          panel._opensubCommunityConfigured = true;
        }
        const type = decision === 'opted_in' ? 'opensub-community-enable' : 'opensub-community-disable';
        const result = await safeRuntimeSendMessage({type});
        if (!result?.ok || (decision === 'opted_out' && result.disabled !== true) ||
            (decision === 'opted_in' && result.enabled !== true && result.state?.enabled !== true))
          throw Error(result?.error || 'The choice could not be saved');
        // The action itself acknowledges storage. Its reply is NOT the status
        // shape; a second status request here previously vetoed successful opt-ins.
        // Keep the selected card visible for a moment before dismissing either
        // option, without delaying the underlying preference write.
        await holdSelection();
        if (!panel.isConnected) return;
        panel._opensubCommunityDecision = decision;
        panel._opensubCommunityEnabled = decision === 'opted_in';
        panel._opensubCommunityOfferDismissed = true;
        communityActions.classList.toggle('hidden', !panel._opensubCommunityEnabled);
        intro.classList.add('hidden');
        if (panel._opensubCommunityEnabled) {
          const state = panel.querySelector('.opensub-vocab-state');
          state.classList.remove('hidden');
          state.textContent = 'Opted in. Save a changed meaning to report the correction automatically.';
        }
        panel._opensubUpdateContribute?.();
      } catch (error) {
        // Keep the checked choice visible even when the background service
        // rejects it; a one-frame flash made failures look like ignored clicks.
        await holdSelection();
        if (panel.isConnected) {
          showConsentSelection('undecided');
          optInMessage.textContent = 'Could not save choice: ' + (error?.message || String(error)) + '. Please try again.';
          intro.classList.remove('hidden');
        }
      } finally {
        changingConsent = false;
        if (panel.isConnected) {
          optInCheckbox.disabled = false;
          optOutCheckbox.disabled = false;
        }
      }
    };
    optInCheckbox.addEventListener('change', () => {
      if (optInCheckbox.checked) chooseCommunityParticipation('opted_in');
    });
    optOutCheckbox.addEventListener('change', () => {
      if (optOutCheckbox.checked) chooseCommunityParticipation('opted_out');
    });
    const eligibleCorrection = () => {
      const word = panel.querySelector('[data-field="original"]')?.value.trim() || '';
      const meaning = panel.querySelector('[data-field="translations"]')?.value.trim() || '';
      const lookup = panel._opensubLookupState || {};
      const standard = cleanVocabularyTranslationText(lookup.standardMeaning || '');
      // Only deliberate changes away from the TOP dictionary meaning count.
      // A context-derived default, without user editing, is not a vote.
      return Boolean(!lookup.phraseGrammar && panel._opensubLookupUserEdited && word && meaning && standard &&
        word.length <= 90 && meaning.length <= 140 &&
        standard.normalize('NFKC').toLocaleLowerCase() !== meaning.normalize('NFKC').toLocaleLowerCase() &&
        /^[a-z]{2,3}(?:-[a-z0-9]{2,8})?$/i.test(lookup.sourceLanguage || '') &&
        /^[a-z]{2,3}(?:-[a-z0-9]{2,8})?$/i.test(lookup.targetLanguage || '') &&
        lookup.sourceLanguage !== lookup.targetLanguage);
    };
    panel._opensubCorrectionEligible = eligibleCorrection;
    panel._opensubUpdateContribute = () => panel._opensubShowFirstCorrectionOffer?.();
    panel._opensubSubmitOnSave = async () => {
      if (!eligibleCorrection() || !panel._opensubCommunityEnabled) return { attempted: false };
      const lookup = panel._opensubLookupState || {};
      const correction = {
        sourceLanguage: lookup.sourceLanguage,
        targetLanguage: lookup.targetLanguage,
        word: panel.querySelector('[data-field="original"]').value.trim(),
        meaning: panel.querySelector('[data-field="translations"]').value.trim(),
        correctionType: panel.querySelector('[data-role="community-type"]')?.value === 'context' ? 'context' : 'default'
      };
      // Only word-level fields travel to Cloudflare; never subtitles or page URLs.
      const response = await safeRuntimeSendMessage({ type: 'opensub-community-contribute', correction });
      if (!response?.ok || !response.submitted) throw Error(response?.error || 'Cloudflare did not confirm submission');
      return {attempted:true,duplicate:Boolean(response.duplicate),
        authoritative:Boolean(response.authoritative),
        matchingVotes:Number.isFinite(response.matchingVotes)?response.matchingVotes:null};
    };
    const manual = panel.querySelector('[data-field="manual-translation"]');
    const translation = panel.querySelector('[data-field="translations"]');
    manual.addEventListener('keydown', event => {
      if (event.key !== 'Enter' || event.isComposing) return;
      // Confirm the already-present input rather than save vocabulary, submit
      // a community vote, or let the player seek/activate shortcuts.
      event.preventDefault();
      event.stopPropagation();
      const chosen = cleanVocabularyTranslationText(manual.value);
      if (!chosen) return;
      manual.value = chosen;
      translation.value = chosen;
      panel._opensubManualMode = true;
      panel._opensubLookupUserEdited = true;
      panel._opensubSelectedTranslation = chosen;
      panel.querySelector('[data-role="current-option"]').textContent = chosen;
      panel.querySelector('[data-action="save"]').disabled = !(
        panel.querySelector('[data-field="original"]').value.trim() && splitVocabularyAnswers(chosen).length);
      panel._opensubUpdateContribute?.();
      closeVocabularyOptions(panel);
      panel.querySelector('[data-action="toggle-options"]')?.focus();
    });
    manual.addEventListener('input', () => {
      panel._opensubLookupUserEdited = true;
      panel._opensubManualMode = true;
      translation.value = manual.value.trim();
      panel._opensubSelectedTranslation = translation.value;
      panel._opensubUpdateContribute?.();
      panel.querySelectorAll('.opensub-vocab-option.selected').forEach(el => el.classList.remove('selected'));
      const current = panel.querySelector('[data-role="current-option"]');
      if (current) current.textContent = translation.value || 'Custom translation';
      panel.querySelector('[data-action="save"]').disabled = !(
        panel.querySelector('[data-field="original"]').value.trim() &&
        splitVocabularyAnswers(translation.value).length);
    });
    return panel;
  }

  function showManualVocabularyInput(panel, visible, focus = false) {
    const wrap = panel?.querySelector('[data-role="manual-wrap"]');
    const input = panel?.querySelector('[data-field="manual-translation"]');
    if (!wrap || !input) return;
    panel._opensubManualMode = Boolean(visible);
    wrap.classList.remove('hidden');
    if (visible && focus) {
      const box=panel.querySelector('[data-role="options"]');
      const choice=panel.querySelector('[data-role="choice-wrap"]');
      const trigger=panel.querySelector('[data-action="toggle-options"]');
      box.classList.remove('hidden');
      choice.classList.remove('hidden');
      choice.classList.add('open');
      trigger.setAttribute('aria-expanded','true');
      input.focus();
    }
  }

  function displayCueVocabularyMeaning(panel, standardMeaning, contextMeaning, provisional = false) {
    const field = panel?.querySelector('[data-role="cue-meaning"]');
    if (!field) return;
    const standard = cleanVocabularyTranslationText(standardMeaning || '');
    const contextual = cleanVocabularyTranslationText(contextMeaning || '');
    field.classList.toggle('hidden', !contextual || contextual.toLocaleLowerCase() === standard.toLocaleLowerCase());
    field.textContent = contextual && contextual.toLocaleLowerCase() !== standard.toLocaleLowerCase()
      ? `In this subtitle: ${contextual}${provisional ? ' (provisional)' : ''}` : '';
  }

  function closeVocabularyOptions(panel) {
    const wrap = panel?.querySelector('[data-role="choice-wrap"]');
    const box = panel?.querySelector('[data-role="options"]');
    const trigger = panel?.querySelector('[data-action="toggle-options"]');
    if (!wrap || !box || !trigger) return;
    box.classList.add('hidden');
    wrap.classList.remove('open');
    trigger.setAttribute('aria-expanded', 'false');
  }

  function renderVocabularyOptions(panel, options, translationInput, selectedText = '') {
    const wrap = panel.querySelector('[data-role="choice-wrap"]');
    const box = panel.querySelector('[data-role="options"]');
    const optionList = panel.querySelector('[data-role="option-list"]');
    // Scroll only the potentially long translation list, not the popup or video.
    // Inline styles keep this code-only update compatible with existing CSS.
    optionList.style.overflowY = 'auto';
    optionList.style.overflowX = 'hidden';
    optionList.style.overscrollBehaviorY = 'contain';
    optionList.style.webkitOverflowScrolling = 'touch';
    optionList.style.maxHeight = `${Math.max(110, Math.min(340, Math.floor((window.visualViewport?.height || window.innerHeight || 600) * 0.42)))}px`;
    const trigger = panel.querySelector('[data-action="toggle-options"]');
    const current = panel.querySelector('[data-role="current-option"]');
    const wasOpen = !box.classList.contains('hidden');
    optionList.replaceChildren();
    const list = [];
    const seen = new Set();
    for (const option of Array.isArray(options) ? options : []) {
      const text = cleanVocabularyTranslationText(option?.text || '');
      if (!text) continue;
      const key = text.normalize('NFKC').toLocaleLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      list.push({ ...option, text });
    }
    const noSuggestions = list.length === 0;
    wrap.classList.remove('hidden');
    showManualVocabularyInput(panel, Boolean(panel._opensubManualMode));
    const wanted = cleanVocabularyTranslationText(selectedText || translationInput.value || list[0]?.text || '');
    const wantedKey = wanted.normalize('NFKC').toLocaleLowerCase();
    const manualSelected = Boolean(panel._opensubManualMode && panel._opensubLookupUserEdited);
    const selectedOption = list.find(option => option.text.normalize('NFKC').toLocaleLowerCase() === wantedKey) || list[0];
    const selectOption = (option, button) => {
      const previousMeaning = cleanVocabularyTranslationText(translationInput.value);
      showManualVocabularyInput(panel, false);
      translationInput.value = option.text;
      panel._opensubLookupUserEdited = true;
      if (previousMeaning.normalize('NFKC').toLocaleLowerCase() !==
          option.text.normalize('NFKC').toLocaleLowerCase())
        panel._opensubAlternateChoiceMade = true;
      current.textContent = option.text;
      current.dataset.selectedText = option.text;
      box.querySelectorAll('.opensub-vocab-option.selected').forEach(el => el.classList.remove('selected'));
      button?.classList.add('selected');
      panel._opensubSelectedTranslation = option.text;
      const sourceLabel = panel.querySelector('.opensub-vocab-choice-label');
      if (sourceLabel) sourceLabel.textContent = `Selected meaning · ${option.label || 'alternative'}`;
      // Avoid showing stale custom text after choosing an existing alternative.
      panel.querySelector('[data-field="manual-translation"]').value='';
      panel._opensubUpdateContribute?.();
      panel.querySelector('[data-action="save"]').disabled = !(panel.querySelector('[data-field="original"]').value.trim() && splitVocabularyAnswers(panel.querySelector('[data-field="translations"]').value).length);
      closeVocabularyOptions(panel);
    };

    for (const option of list) {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = `opensub-vocab-option${!manualSelected && option === selectedOption ? ' selected' : ''}`;
      const label = document.createElement('span');
      label.className = 'opensub-vocab-option-label';
      label.textContent = option.label || 'Alternative';
      const value = document.createElement('span');
      value.className = 'opensub-vocab-option-value';
      value.textContent = option.text;
      button.append(label, value);
      button.addEventListener('click', event => {
        event.preventDefault();
        event.stopPropagation();
        selectOption(option, button);
      });
      optionList.appendChild(button);
    }

    // The already-existing manual translation input stays at the end of this
    // same options dropdown; no extra correction field or manual-choice button.
    const shownSelection = manualSelected ? (translationInput.value.trim() || 'Custom translation') : (selectedOption?.text || 'Enter your own translation…');
    current.textContent = shownSelection;
    current.dataset.selectedText = shownSelection;
    panel._opensubSelectedTranslation = shownSelection;
    if (wasOpen) {
      box.classList.remove('hidden');
      wrap.classList.add('open');
      trigger.setAttribute('aria-expanded', 'true');
    } else {
      closeVocabularyOptions(panel);
    }

    if (!trigger.dataset.opensubBound) {
      trigger.dataset.opensubBound = '1';
      trigger.addEventListener('click', event => {
        event.preventDefault();
        event.stopPropagation();
        const willOpen = box.classList.contains('hidden');
        if (willOpen) {
          box.classList.remove('hidden');
          wrap.classList.add('open');
          trigger.setAttribute('aria-expanded', 'true');
          const selected = box.querySelector('.opensub-vocab-option.selected');
          if (selected) optionList.scrollTop = Math.max(0, selected.offsetTop - optionList.offsetTop - optionList.clientHeight / 2);
        } else {
          closeVocabularyOptions(panel);
        }
      });
    }

    if (!panel.dataset.opensubChoiceOutsideBound) {
      panel.dataset.opensubChoiceOutsideBound = '1';
      const closeOnOutside = event => {
        if (!panel.isConnected) {
          document.removeEventListener('pointerdown', closeOnOutside, true);
          document.removeEventListener('keydown', closeOnEscape, true);
          return;
        }
        if (!wrap.contains(event.target)) closeVocabularyOptions(panel);
      };
      const closeOnEscape = event => {
        if (event.key === 'Escape') closeVocabularyOptions(panel);
      };
      document.addEventListener('pointerdown', closeOnOutside, true);
      document.addEventListener('keydown', closeOnEscape, true);
    }

    if (!translationInput.dataset.opensubChoiceInputBound) {
      translationInput.dataset.opensubChoiceInputBound = '1';
      translationInput.addEventListener('input', () => {
        panel._opensubLookupUserEdited = true;
        const typed = splitVocabularyAnswers(translationInput.value)[0] || translationInput.value.trim();
        if (typed) current.textContent = typed;
        panel._opensubSelectedTranslation = typed;
        box.querySelectorAll('.opensub-vocab-option.selected').forEach(el => {
          el.classList.toggle('selected', el.querySelector('.opensub-vocab-option-value')?.textContent === typed);
        });
        panel.querySelector('[data-action="save"]').disabled = !(panel.querySelector('[data-field="original"]').value.trim() && splitVocabularyAnswers(panel.querySelector('[data-field="translations"]').value).length);
        panel._opensubUpdateContribute?.();
      });
    }
    if (noSuggestions) showManualVocabularyInput(panel, true, true);
    panel._opensubUpdateContribute?.();
  }

  function exactPanelContextSpan(value, translatedContext) {
    const clean = cleanVocabularyTranslationText(value || '');
    const hay = String(translatedContext || '').trim();
    if (!clean || !hay || clean.length > 60 || clean.split(/\s+/).length > 6) return '';
    const at = hay.toLocaleLowerCase().indexOf(clean.toLocaleLowerCase());
    if (at >= 0) return hay.slice(at, at + clean.length);
    // Allow spacing-only equivalence for long two-part compounds: cellphone ↔
    // cell phone. The source must actually contain the complete other spelling.
    // Small collocations such as "at the" never qualify.
    const normTokens = value => (String(value || '').toLocaleLowerCase().match(/[\p{L}\p{N}]+/gu) || []);
    const parts = normTokens(clean), hits = [...hay.matchAll(/[\p{L}\p{N}]+/gu)];
    const words = hits.map(hit => hit[0].toLocaleLowerCase());
    for (let i = 0; i < words.length; i++) {
      let span = 0;
      if (parts.length === 1 && parts[0].length >= 9 && i+1 < words.length &&
          words[i].length >= 4 && words[i+1].length >= 4 && words[i]+words[i+1] === parts[0]) span = 2;
      if (parts.length === 2 && parts.every(w => w.length >= 4) &&
          parts.join('').length >= 9 && words[i] === parts.join('')) span = 1;
      if (span) return hay.slice(hits[i].index, hits[i+span-1].index + hits[i+span-1][0].length);
    }
    return '';
  }

  // Context plus another lexical source is required to override the primary
  // dictionary sense, for every supported language pair.
  function dictionaryFirstVocabularyChoice(response, quick = null) {
    const normalize = value => cleanVocabularyTranslationText(value || '').replace(/^\(([^()]+)\)$/u, '$1').replace(/^to\s+(?=[\p{L}\p{M}]{3,}$)/iu, '').normalize('NFKC').toLocaleLowerCase();
    const candidates = Array.isArray(response?.dictionaryCandidates) && response.dictionaryCandidates.length
      ? response.dictionaryCandidates : (Array.isArray(quick?.dictionaryCandidates) ? quick.dictionaryCandidates : []);
    const main = cleanVocabularyTranslationText(candidates.find(x => x?.text &&
      !(response?.excludedNeighborMeanings || []).some(bad =>
        normalize(bad) === normalize(x.text)))?.text || response?.standardText ||
        (!(response?.excludedNeighborMeanings || []).some(bad => normalize(bad) === normalize(quick?.standardText))
          ? quick?.standardText : '') || '');
    const blocked = new Set((response?.excludedNeighborMeanings || []).map(normalize));
    const community = response?.communityPromoted ? cleanVocabularyTranslationText(response.standardText || '') : '';
    const ranked = cleanVocabularyTranslationText(response?.standardText || '');
    const inflected = normalize(response?.inflectedContextLemma) === normalize(ranked) && ranked
      ? cleanVocabularyTranslationText(response?.inflectedContextPreferred || '') : '';
    const consensus = Array.isArray(response?.consensusCandidates)
      ? response.consensusCandidates.find(x => normalize(x?.text) === normalize(ranked)) : null;
    const allVotes = Array.isArray(response?.consensusCandidates) ? response.consensusCandidates : [];
    const firstVote = allVotes.find(x => normalize(x?.text) === normalize(main));
    const dominantContext = firstVote ? allVotes.filter(x =>
      normalize(x?.text) !== normalize(main) && x.subtitle && x.contextualCorroborated &&
      Number(x.directPublisherCount || 0) >= 2 &&
      Number(x.displaySourceCount || 0) > Number(firstVote.displaySourceCount || 0) &&
      (!firstVote.subtitle || Number(x.directPublisherCount || 0) > Number(firstVote.directPublisherCount || 0)))
      .sort((a,b) => Number(b.displaySourceCount||0)-Number(a.displaySourceCount||0) ||
        Number(b.directPublisherCount||0)-Number(a.directPublisherCount||0) ||
        Number(b.score||0)-Number(a.score||0))[0] : null;
    const supportedOverride = Boolean(ranked && normalize(ranked) !== normalize(main) &&
      (response?.independentLexicalPreferred ||
        (consensus?.subtitle && consensus?.contextualCorroborated &&
        ((Array.isArray(consensus?.lexicalSources) && consensus.lexicalSources.length >= 1) ||
          // A certified backbone can support sparse pairs, but adds no publisher.
          (consensus?.backboneCertified && consensus?.backboneContextFallback)))));
    const construction = response?.phraseGrammar?.override && response?.phraseGrammar?.preferred
      ? cleanVocabularyTranslationText(response.phraseGrammar.preferred) : '';
    const governed = response?.governedSense?.text
      ? cleanVocabularyTranslationText(response.governedSense.text) : '';
    const compound = response?.compoundEvidence?.text && !response?.phraseGrammar?.override
      ? cleanVocabularyTranslationText(response.compoundEvidence.text) : '';
    const verifiedContext = response?.verifiedContextDominant && ranked
      ? ranked : cleanVocabularyTranslationText(dominantContext?.text || '');
    const top = community || construction || compound || governed || inflected || verifiedContext ||
      (supportedOverride ? ranked : (main || ranked)) ||
      cleanVocabularyTranslationText(response?.bestText || '');
    const meanings = [], seen = new Set();
    if (compound && !community && !construction) {
      meanings.push(compound);seen.add(normalize(compound));
    }
    // Only the first three genuine, packaged dictionary senses are added to
    // exercises. A generated/contextual guess never sneaks into this list.
    for (const candidate of candidates) {
      const word = cleanVocabularyTranslationText(candidate?.text || '');
      const key = normalize(word);
      if (!key || blocked.has(key) || seen.has(key)) continue;
      seen.add(key); meanings.push(word);
      if (meanings.length === 3) break;
    }
    if (!meanings.length && main) meanings.push(main);
    return {selected:top, dictionaryDefault:community || construction || compound || verifiedContext || main,
      dictionaryMeanings:meanings,
      contextualCorroborated:Boolean(supportedOverride || verifiedContext)};
  }

  function mergePanelTranslationOptions(responseOptions, quickText, alignedText, translatedContext, bestText = '', standardText = '', standardSources = []) {
    const out = [];
    const seen = new Set();
    const push = (text, label) => {
      const clean = cleanVocabularyTranslationText(text || '');
      const key = clean.normalize('NFKC').toLocaleLowerCase();
      if (!clean || seen.has(key)) return;
      seen.add(key);
      out.push({ text: clean, label });
    };
    const defaultOption = (Array.isArray(responseOptions) ? responseOptions : []).find(option =>
      cleanVocabularyTranslationText(option?.text || '').normalize('NFKC').toLocaleLowerCase() ===
        cleanVocabularyTranslationText(standardText).normalize('NFKC').toLocaleLowerCase());
    if (standardText) push(standardText, defaultOption?.label || 'Dictionary · core meaning');
    for (const option of Array.isArray(responseOptions) ? responseOptions : []) push(option?.text, option?.label || 'Validated alternative');
    if (bestText) push(bestText, 'Unverified');
    if (quickText && !standardText) push(quickText, 'Unverified');
    const aligned = exactPanelContextSpan(alignedText, translatedContext);
    if (aligned) {
      const key = aligned.normalize('NFKC').toLocaleLowerCase();
      const matched = out.find(item => item.text.normalize('NFKC').toLocaleLowerCase() === key);
      if (matched && !/\bcontext\b/i.test(matched.label)) matched.label += ' + context';
    }
    return { options: out, aligned };
  }

  async function openVocabularyLookup(wordElement) {
    const video = activeVideo || bestVideo();
    studyInteraction.lookups += 1;
    if (!video?.paused) return;
    const selectedWord = cleanStudyWord(wordElement.textContent || '');
    if (!selectedWord) return;
    const rowKind = wordElement.dataset.opensubRow === 'translation' ? 'translation' : 'source';
    const clickedWordIndex = Number(wordElement.dataset.opensubWordIndex);
    const sourceWordIndex = rowKind === 'source' && Number.isInteger(clickedWordIndex) && clickedWordIndex >= 0
      ? clickedWordIndex
      : null;
    const langs = studyLanguageCodes(rowKind);
    if (!langs.to) throw new Error('OpenSub does not yet know the opposite subtitle language for this word.');
    const panel = ensureVocabularyPanel(wordElement);
    const requestId = ++vocabularyPanelRequest;
    panel._opensubLookupUserEdited = false;
    panel._opensubAlternateChoiceMade = false;
    panel._opensubOriginalUserEdited = false;
    const originalInput = panel.querySelector('[data-field="original"]');
    const translationInput = panel.querySelector('[data-field="translations"]');
    const picked = panel.querySelector('.opensub-vocab-picked');
    const contextEl = panel.querySelector('.opensub-vocab-context');
    const state = panel.querySelector('.opensub-vocab-state');
    const saveButton = panel.querySelector('[data-action="save"]');
    const choiceCurrent = panel.querySelector('[data-role="current-option"]');
    const choiceSourceLabel = panel.querySelector('.opensub-vocab-choice-label');
    const manualInput = panel.querySelector('[data-field="manual-translation"]');
    manualInput.value = '';
    showManualVocabularyInput(panel, false);

    const canonicalSourceLanguage = langs.sourceLanguage || (rowKind === 'source' ? langs.from : langs.to) || 'auto';
    const canonicalTargetLanguage = langs.targetLanguage || (rowKind === 'source' ? langs.to : langs.from) || '';
    panel.querySelector('[data-role="source-language"]').textContent = studyLanguageName(canonicalSourceLanguage);
    panel.querySelector('[data-role="target-language"]').textContent = studyLanguageName(canonicalTargetLanguage);
    picked.textContent = `Selected: “${selectedWord}”`;
    const grammarNote = panel.querySelector('[data-role="grammar"]');
    grammarNote?.classList.add('hidden');
    if (grammarNote) grammarNote.textContent = '';
    contextEl.textContent = [lastStudyDisplay.rawSource, lastStudyDisplay.rawTranslated].filter(Boolean).join('  →  ');

    const canonicalSourceContext = lastStudyDisplay.rawSource || lastStudyDisplay.source || '';
    const canonicalTranslatedContext = lastStudyDisplay.rawTranslated || lastStudyDisplay.translated || '';
    const clickedSourceContext = rowKind === 'source' ? canonicalSourceContext : canonicalTranslatedContext;
    const clickedTranslatedContext = rowKind === 'source' ? canonicalTranslatedContext : canonicalSourceContext;
    const cueTime = Number(video.currentTime || 0) + Number(entry?.offset || 0);
    const sourceCueAt = rowKind === 'source' ? findCueIndexIn(sourceCues, cueTime) : -1;
    const priorCue = sourceCueAt > 0 ? sourceCues[sourceCueAt-1] : null;
    // Prior cue is used only for pragmatic response words (e.g. a response
    // that refutes a previous 'no'). Never attach a distant episode fragment.
    const priorCueRecent = Boolean(priorCue && sourceCues[sourceCueAt]?.start - priorCue.end <= 12 &&
      sourceCues[sourceCueAt]?.start - priorCue.end >= 0);
    const previousSourceContext = priorCueRecent ? String(priorCue.text || '') : '';
    const previousTranslatedContext = priorCueRecent ? String(translatedCues[sourceCueAt-1]?.text || '') : '';

    if (rowKind === 'source') originalInput.value = selectedWord;
    else translationInput.value = selectedWord;
    saveButton.disabled = true;
    state.classList.remove('hidden');
    state.classList.add('is-refining');
    state.setAttribute('aria-busy', 'true');

    panel._opensubLookupState = {
      rowKind, langs, selectedWord, sourceWordIndex,
      sourceContext: canonicalSourceContext,
      translatedContext: canonicalTranslatedContext,
      sourceLanguage: canonicalSourceLanguage,
      targetLanguage: canonicalTargetLanguage,
      response: null, standardMeaning:'', contextMeaning:'', dictionaryMeanings:[]
    };

    if (!saveButton.dataset.opensubBound) {
      saveButton.dataset.opensubBound = '1';
      saveButton.addEventListener('click', async () => {
        const lookupState = panel._opensubLookupState || {};
        try {
          const original = originalInput.value.trim();
          const translations = splitVocabularyAnswers(translationInput.value);
          if (!original || !translations.length) return;
          state.classList.remove('hidden');
          state.classList.remove('is-refining');
          state.removeAttribute('aria-busy');
          state.textContent = 'Saving…';
          await saveVocabularyWord({
            original,
            translations,
            sourceLanguage: lookupState.sourceLanguage || 'auto',
            targetLanguage: lookupState.targetLanguage || '',
            selectedWord: lookupState.selectedWord || original,
            selectedSide: lookupState.rowKind || 'source',
            standardMeaning: lookupState.standardMeaning || '',
            dictionaryMeanings: lookupState.dictionaryMeanings || [],
            contextMeaning: lookupState.contextMeaning || '',
            sourceContext:lookupState.sourceContext || '',
            translatedContext:lookupState.translatedContext || '',
            selectedMeaning: translationInput.value.trim()
          });
          // One Save word action: persist locally, then send an opted-in,
          // deliberately changed meaning. A failed network call remains visible
          // with a retry path; never silently claim the correction arrived.
          const needsSubmission = panel._opensubCommunityEnabled && panel._opensubCorrectionEligible?.();
          if (needsSubmission) {
            state.textContent = 'Word saved. Reporting correction to Cloudflare…';
            const result = await panel._opensubSubmitOnSave();
            showStatus(result.authoritative
              ? `Saved “${original}”; authoritative moderator correction applied to this language pair`
              : result.duplicate
                ? `Saved “${original}”; your earlier correction was already recorded`
                : `Saved “${original}”; correction recorded by Cloudflare`+
                  (result.matchingVotes === null ? '' : ` (${result.matchingVotes} matching vote${result.matchingVotes === 1 ? '' : 's'})`));
          } else {
            showStatus(`Saved word “${original}”${panel._opensubCorrectionEligible?.() && !panel._opensubCommunityEnabled ? ' (not shared; community reporting disabled)' : ''}`);
          }
          if (panel.isConnected) closeVocabularyPanel();
        } catch (error) {
          state.classList.remove('hidden');
          state.textContent = 'Word saved locally, but community reporting failed (click Save word to retry): ' + (error?.message || String(error));
        }
      });
    }
    if (!originalInput.dataset.opensubSaveEnableBound) {
      originalInput.dataset.opensubSaveEnableBound = '1';
      originalInput.addEventListener('input', () => {
        panel._opensubOriginalUserEdited = true;
        panel._opensubUpdateContribute?.();
        saveButton.disabled = !(originalInput.value.trim() && splitVocabularyAnswers(translationInput.value).length);
      });
    }
    if (!translationInput.dataset.opensubSaveEnableBound) {
      translationInput.dataset.opensubSaveEnableBound = '1';
      translationInput.addEventListener('input', () => {
        saveButton.disabled = !(originalInput.value.trim() && splitVocabularyAnswers(translationInput.value).length);
        panel._opensubUpdateContribute?.();
      });
    }

    state.textContent = 'Checking dictionary and subtitle context…';

    // Clicking the original subtitle row is straightforward: translate source -> target.
    // Clicking the translated row is different: first recover the canonical source word,
    // then run the deeper lookup source -> target. This prevents reverse-translation choices
    // such as "Bravoruf" from replacing the clicked English meaning "bravo" in the word bank.
    if (rowKind === 'translation') {
      let reverse = null;
      try {
        reverse = await safeRuntimeSendMessage({
          type: 'opensub-vocab-translate', text: selectedWord,
          sourceLanguage: langs.from || canonicalTargetLanguage || 'auto',
          targetLanguage: langs.to || canonicalSourceLanguage
        });
      } catch (error) { reverse = { ok:false, error:error?.message || String(error) }; }
      if (requestId !== vocabularyPanelRequest || !panel.isConnected) return;
      const originalCandidate = reverse?.ok ? cleanVocabularyTranslationText(reverse.text || '') : '';
      if (!originalCandidate) {
        state.classList.remove('is-refining');
        state.removeAttribute('aria-busy');
        state.textContent = 'No automatic word pair found. Enter the original word and its translation above.';
        return;
      }
      if (!panel._opensubOriginalUserEdited) originalInput.value = originalCandidate;
      if (!panel._opensubLookupUserEdited) translationInput.value = selectedWord;
      if (choiceCurrent) choiceCurrent.textContent = selectedWord;
      panel._opensubSelectedTranslation = selectedWord;
      panel._opensubLookupState.contextMeaning = selectedWord;
      if (!panel._opensubLookupUserEdited) showManualVocabularyInput(panel, false);
      renderVocabularyOptions(panel, [{text:selectedWord, label:'Clicked subtitle meaning'}], translationInput, selectedWord);
      saveButton.disabled = !(originalInput.value.trim() && splitVocabularyAnswers(translationInput.value).length);
      state.textContent = 'Quick word pair ready — you can save now. Loading verified translation alternatives…';

      let response = null;
      try {
        response = await safeRuntimeSendMessage({
          type: 'opensub-vocab-context-options', text: originalCandidate,
          sourceLanguage: canonicalSourceLanguage || 'auto', targetLanguage: canonicalTargetLanguage,
          sourceContext: canonicalSourceContext, translatedContext: canonicalTranslatedContext,
          quickTranslation: selectedWord, onlineConsensus:true
        });
      } catch (error) { response = { ok:false, error:error?.message || String(error) }; }
      if (requestId !== vocabularyPanelRequest || !panel.isConnected) return;
      state.classList.remove('is-refining');
      state.removeAttribute('aria-busy');
      if (!response?.ok || !Array.isArray(response.options) || !response.options.length) {
        state.textContent = 'Quick word pair ready. No additional verified meanings were returned.';
        return;
      }
      const merged = mergePanelTranslationOptions(response.options, selectedWord, response.alignedText, canonicalTranslatedContext);
      panel._opensubLookupState.response = response;
      panel._opensubLookupState.standardMeaning = response.standardText || originalCandidate;
      panel._opensubLookupState.contextMeaning = response.contextText || selectedWord;
      displayCueVocabularyMeaning(panel, response.standardText, selectedWord);
      const optionsHaveClicked = merged.options.some(o => cleanVocabularyTranslationText(o.text).normalize('NFKC').toLocaleLowerCase() === selectedWord.normalize('NFKC').toLocaleLowerCase());
      if (!optionsHaveClicked) merged.options.unshift({ text:selectedWord, label:'Clicked subtitle meaning' });
      if (!panel._opensubLookupUserEdited) translationInput.value = selectedWord;
      renderVocabularyOptions(panel, merged.options, translationInput,
        panel._opensubLookupUserEdited ? translationInput.value : selectedWord);
      saveButton.disabled = !(originalInput.value.trim() && splitVocabularyAnswers(translationInput.value).length);
      state.classList.add('hidden');
      return;
    }

    let quickValue = '';
    // The full dictionary/context result is normally fast enough to be the
    // FIRST meaning the learner sees. Do not launch (or display) the isolated
    // translator while a deeper result is still possible: it can briefly show
    // an unrelated but valid gloss (for example Komm -> "cum").
    const requestProvisionalFallback = () => safeRuntimeSendMessage({
      type: 'opensub-vocab-translate', text: selectedWord,
      sourceLanguage: langs.from || 'auto', targetLanguage: langs.to,
      sourceContext: clickedSourceContext, translatedContext: clickedTranslatedContext,
      previousSourceContext, previousTranslatedContext,
      sourceWordIndex
    }).catch(error => ({ ok: false, error: error?.message || String(error) }));
    // One awaited lookup for the normal path. The isolated translator above is
    // invoked only if this returns no usable choices.
    const fullPromise = safeRuntimeSendMessage({
      type: 'opensub-vocab-context-options', text: selectedWord,
      sourceLanguage: langs.from || 'auto', targetLanguage: langs.to,
      sourceContext: clickedSourceContext, translatedContext: clickedTranslatedContext,
      previousSourceContext, previousTranslatedContext,
      sourceWordIndex,
      quickTranslation: '', onlineConsensus:true
    }).catch(error => ({ ok: false, error: error?.message || String(error) }));

    const showProvisionalFallback = quick => {
      if (requestId !== vocabularyPanelRequest || !panel.isConnected || !quick?.ok || !quick.text) return;
      const quickText = cleanVocabularyTranslationText(quick.governedSense?.text ||
        quick.phraseGrammar?.preferred || quick.contextLexicalPreferred ||
        quick.standardText || quick.text);
      if (!quickText) return;
      if (choiceSourceLabel && panel._opensubDeepReady && !panel._opensubDeepHadOptions) {
        const evidence = quick.dictionaryCandidates?.[0]?.dictionaryEvidence ||
          quick.dictionaryCandidates?.[0]?.evidence || '';
        choiceSourceLabel.textContent = quick.phraseGrammar?.override
          ? 'Selected meaning · verified construction' : quick.governedSense
          ? 'Selected meaning · verified phrase context' : quick.contextLexicalPreferred
          ? 'Selected meaning · inflection + subtitle (provisional)'
          : 'Selected meaning · 1 source (provisional)';
      }
      quickValue = quickText;
      lastVocabularyLookupDebug = {
        word: selectedWord, rowKind, sourceLanguage: langs.from || 'auto', targetLanguage: langs.to,
        quickText, quickProvenance: quick.provenance || '', rawChromeTranslation: quick.rawChromeTranslation || '',
        sourceContext: clickedSourceContext, translatedContext: clickedTranslatedContext, sourceWordIndex, at: new Date().toISOString()
      };
      const displayQuick = !panel._opensubLookupUserEdited &&
        panel._opensubDeepReady && !panel._opensubDeepHadOptions;
      if (displayQuick) {
        translationInput.value = quickText;
        if (choiceCurrent) choiceCurrent.textContent = quickText;
        showManualVocabularyInput(panel, false);
        renderVocabularyOptions(panel, [
          { text:quickText, label:quick.governedSense?.text ? 'Phrase context · provisional' : quick.contextLexicalPreferred ? 'Inflection + subtitle · provisional' : quick.standardText ? 'Dictionary · core meaning' : 'Quick suggestion · provisional' },
          ...(quick.contextText ? [{text:quick.contextText, label:'In this subtitle · provisional'}] : []),
          ...(Array.isArray(quick.dictionaryCandidates) ? quick.dictionaryCandidates.slice(0, 12) : [])
        ], translationInput, quickText);
      }
      const st = panel._opensubLookupState;
      if (st && rowKind==='source' && quick.phraseGrammar) {
        st.phraseGrammar = quick.phraseGrammar;
        picked.textContent = `Selected expression: “${quick.phraseGrammar.display}”`;
        if (!panel._opensubOriginalUserEdited) originalInput.value = quick.phraseGrammar.display;
        if (grammarNote) {
          grammarNote.classList.remove('hidden');
          grammarNote.textContent = `(${String(quick.phraseGrammar.explanation || '').slice(0,170)})`;
        }
      }
      if (st) {
        st.sourceLanguage = quick.sourceLanguage || st.sourceLanguage;
        if (quick.standardText) st.standardMeaning = quick.standardText;
        if (quick.contextText) st.contextMeaning = quick.contextText;
        if (panel._opensubDeepReady && !panel._opensubDeepHadOptions)
          displayCueVocabularyMeaning(panel, st.standardMeaning, st.contextMeaning, true);
      }
      if (displayQuick) panel._opensubSelectedTranslation = quickText;
      // A last-resort provisional meaning is never silently saved as verified.
      // The no-context fallback below enables Save only for a dictionary core
      // meaning or after the learner explicitly chooses/edits a translation.
      if (displayQuick) state.textContent = 'Only a provisional meaning was found. Choose it or enter your own translation.';
    };

    let response = null;
    try { response = await fullPromise; }
    catch (error) { response = { ok: false, error: error?.message || String(error) }; }
    if (requestId !== vocabularyPanelRequest || !panel.isConnected) return;
    // Some providers return a usable core meaning without a separate options
    // list. That still counts as a deep answer; never replace it with a guess.
    if (response?.ok && (!Array.isArray(response.options) || !response.options.length)) {
      const recovered = cleanVocabularyTranslationText(response.standardText ||
        (response.contextVerified ? response.bestText : '') || '');
      if (recovered) response = {...response, options:[{text:recovered,label:'Dictionary · core meaning'}]};
    }
    state.classList.remove('is-refining');
    state.removeAttribute('aria-busy');
    panel._opensubDeepReady = true;
    panel._opensubDeepHadOptions = Boolean(response?.ok && Array.isArray(response.options) && response.options.length);
    let quick = null;
    let quickText = '';

    if (!response?.ok || !Array.isArray(response.options) || !response.options.length) {
      // A provisional answer is a LAST resort, never a temporary placeholder.
      state.textContent = 'No dictionary/context answer found. Checking fallback…';
      quick = await requestProvisionalFallback();
      if (requestId !== vocabularyPanelRequest || !panel.isConnected) return;
      showProvisionalFallback(quick);
      quickText = quickValue || (quick?.ok ? cleanVocabularyTranslationText(quick.text || '') : '');
      lastVocabularyLookupDebug = {
        word:selectedWord, rowKind, sourceLanguage: quick?.sourceLanguage || langs.from || 'auto', targetLanguage: langs.to,
        quickText, quickProvenance: quick?.provenance || '', rawChromeTranslation: quick?.rawChromeTranslation || '',
        quickError: quick?.error || '', responseError: response?.error || '',
        dictionaryCandidates: quick?.dictionaryCandidates || [],
        sourceContext: clickedSourceContext, translatedContext: clickedTranslatedContext, sourceWordIndex, at:new Date().toISOString()
      };
      recordVocabularyLookupDebug(lastVocabularyLookupDebug);
      if (panel._opensubLookupState?.standardMeaning) state.textContent = 'Dictionary meaning ready. Subtitle context could not be verified; you can still save the dictionary meaning.';
      else if (quickText) state.textContent = 'Only a provisional meaning was available. Choose it or enter your own translation.';
      else state.textContent = 'No automatic translation found. Type your own translation above.';
      saveButton.disabled = !(panel._opensubLookupUserEdited || panel._opensubLookupState?.standardMeaning)
        || !(originalInput.value.trim() && splitVocabularyAnswers(translationInput.value).length);
      return;
    }

    const neighborBlocked = new Set((response.excludedNeighborMeanings || [])
      .map(text => cleanVocabularyTranslationText(text).normalize('NFKC').toLocaleLowerCase()));
    const isNeighborOwned = text => neighborBlocked.has(
      cleanVocabularyTranslationText(text || '').normalize('NFKC').toLocaleLowerCase());
    const eligibleQuickText = isNeighborOwned(quickText) ? '' : quickText;
    const standardText = cleanVocabularyTranslationText(response.standardText ||
      (!isNeighborOwned(quick?.standardText) ? quick?.standardText : '') ||
      response.dictionaryCandidates?.find(candidate => !isNeighborOwned(candidate?.text))?.text || '');
    if (choiceSourceLabel)
      choiceSourceLabel.textContent = response.dictionaryCandidates?.[0]?.evidence === 'reverse-derived-local'
        ? 'Selected meaning · reverse dictionary (provisional)' :
        response.dictionaryCandidates?.[0]?.evidence === 'freedict-multibridge'
        ? 'Selected meaning · offline language bridge (provisional)' :
        (response.standardSources || []).some(x => /via English/i.test(x)) ||
          response.dictionaryCandidates?.[0]?.evidence === 'freedict-english-pivot'
        ? 'Selected meaning · via English (provisional)' :
        'Selected meaning · offline dictionary';
    const contextText = cleanVocabularyTranslationText(response.contextText ||
      (response.contextVerified ? response.bestText : '') || quick?.contextText || '');
    const merged = mergePanelTranslationOptions(response.options, eligibleQuickText, response.alignedText,
      canonicalTranslatedContext, contextText, standardText, response.standardSources || []);
    // A user can select a provisional dictionary sense before verification ends.
    // Keep that explicit choice in the refreshed list even if the validator does
    // not include it among its new suggestions.
    const chosenBeforeRefinement = translationInput.value.trim();
    if (panel._opensubLookupUserEdited && chosenBeforeRefinement &&
        !merged.options.some(option => option.text.normalize('NFKC').toLocaleLowerCase() ===
          chosenBeforeRefinement.normalize('NFKC').toLocaleLowerCase())) {
      merged.options.unshift({ text:chosenBeforeRefinement, label:'Your selected meaning' });
    }
    lastVocabularyLookupDebug = {
      ...(lastVocabularyLookupDebug || {}),
      word: selectedWord, rowKind,
      quickText, quickProvenance: quick?.provenance || lastVocabularyLookupDebug?.quickProvenance || '',
      rawChromeTranslation: quick?.rawChromeTranslation || lastVocabularyLookupDebug?.rawChromeTranslation || '',
      sourceLanguage: response.sourceLanguage || quick?.sourceLanguage || langs.from || 'auto',
      targetLanguage: response.targetLanguage || langs.to,
      bestText: response.bestText || '', alignedText: response.alignedText || '',
      bestConfidence: response.bestConfidence || '', contextVerified: Boolean(response.contextVerified),
      fallbackReason: response.fallbackReason || '',
      standardSources: response.standardSources || [],
      referenceCheck: response.referenceCheck || null,
      bridgeCheck: response.bridgeCheck || null,
      phraseGrammar: response.phraseGrammar || null,
      excludedNeighborMeanings: response.excludedNeighborMeanings || [],
      isolatedRescue: response.isolatedRescue || '',
      consensusCandidates: response.consensusCandidates || [],
      dictionaryCandidates: response.dictionaryCandidates || quick?.dictionaryCandidates || [],
      verifiedCandidates: response.verifiedCandidates || [],
      options: merged.options.map(item => ({ text:item.text, label:item.label })),
      sourceContext: clickedSourceContext, translatedContext: clickedTranslatedContext, sourceWordIndex,
      at: new Date().toISOString()
    };
    recordVocabularyLookupDebug(lastVocabularyLookupDebug);
    const st = panel._opensubLookupState;
    if (st) st.phraseGrammar = rowKind === 'source' ? response.phraseGrammar || null : null;
    if (rowKind === 'source' && response.phraseGrammar) {
      const grammar = response.phraseGrammar;
      picked.textContent = `Selected expression: “${grammar.display}”`;
      if (!panel._opensubOriginalUserEdited) originalInput.value = grammar.display;
      if (grammarNote) {
        grammarNote.classList.remove('hidden');
        grammarNote.textContent = `(${String(grammar.explanation || '').slice(0, 170)})`;
      }
      // Highlight both linked components without trusting raw subtitle text as HTML.
      const originalText = canonicalSourceContext;
      const matches = [...originalText.normalize('NFKC').matchAll(/[\p{L}\p{M}\p{N}]+(?:['’][\p{L}\p{M}\p{N}]+)*/gu)];
      const chosen = new Set(grammar.indices || []);
      const frag = document.createDocumentFragment();
      let cursor = 0;
      matches.forEach((match,i) => {
        if (!chosen.has(i)) return;
        frag.append(document.createTextNode(originalText.slice(cursor,match.index)));
        const item = document.createElement('span');
        item.textContent = match[0];
        item.style.cssText = 'color:#ee5353;font-weight:700;text-decoration:underline;text-decoration-style:dotted';
        frag.append(item);
        cursor = match.index + match[0].length;
      });
      frag.append(document.createTextNode(originalText.slice(cursor)));
      frag.append(document.createTextNode('  →  ' + canonicalTranslatedContext));
      contextEl.replaceChildren(frag);
    }
    if (st) {
      st.response = response;
      st.sourceLanguage = response.sourceLanguage || quick?.sourceLanguage || st.sourceLanguage;
      st.targetLanguage = canonicalTargetLanguage || st.targetLanguage;
      st.standardMeaning = standardText || st.standardMeaning;
      st.contextMeaning = contextText || st.contextMeaning;
      displayCueVocabularyMeaning(panel, st.standardMeaning, st.contextMeaning);
    }

    let selectedValue = translationInput.value.trim();
    // Dictionary stays first unless an independently ranked reference also
    // gives the subtitle's conflicting meaning its top spot.
    const defaultChoice = dictionaryFirstVocabularyChoice(response, quick);
    const bestCandidate = defaultChoice.selected || standardText || cleanVocabularyTranslationText(response.bestText || '');
    if (choiceSourceLabel) {
      const displayedInflection = Boolean(bestCandidate && bestCandidate === response.inflectedContextPreferred);
      const selectedEvidence = (response.consensusCandidates || []).find(candidate =>
        cleanVocabularyTranslationText(candidate?.text || '').normalize('NFKC').toLocaleLowerCase() ===
        (displayedInflection ? response.inflectedContextLemma : bestCandidate).normalize('NFKC').toLocaleLowerCase());
      const lexicons = selectedEvidence?.lexicalSources || [];
      // Single concise badge; detailed lexical providers remain in debug data.
      // A same-family reverse dictionary check is not a second source.
      const sourceCount = selectedEvidence?.displaySourceCount ??
        (lexicons.length + (selectedEvidence?.reverseCrossCheck ? 1 : 0));
      choiceSourceLabel.textContent = response.compoundEvidence?.text === bestCandidate
        ? 'Selected meaning · verified compound + context' : response.phraseGrammar?.override &&
        response.phraseGrammar?.preferred === bestCandidate
        ? 'Selected meaning · verified construction' : response.governedSense?.text === bestCandidate
        ? 'Selected meaning · verified phrase context' : sourceCount
        ? `Selected meaning · ${sourceCount} source${sourceCount === 1 ? '' : 's'}${displayedInflection ? ' + subtitle inflection' : selectedEvidence?.subtitle ? ' + context' : ''}`
        : (selectedEvidence?.backboneSeen
          ? `Selected meaning · Backbone${selectedEvidence.subtitle ? ' + context' : ''}`
        : (response.isolatedRescue && bestCandidate === response.isolatedRescue
          ? 'Selected meaning · isolated (provisional)' :
          (response.contextVerified ? 'Selected meaning · context (unverified)' : 'Selected meaning · provisional')));
    }
    if (st) {
      st.standardMeaning = defaultChoice.dictionaryDefault || standardText || st.standardMeaning;
      st.dictionaryMeanings = defaultChoice.dictionaryMeanings;
      displayCueVocabularyMeaning(panel, st.standardMeaning, st.contextMeaning);
    }
    const bestIsValidated = Boolean(bestCandidate && merged.options.some(option => cleanVocabularyTranslationText(option.text).normalize('NFKC').toLocaleLowerCase() === bestCandidate.normalize('NFKC').toLocaleLowerCase()));
    if (bestCandidate && !bestIsValidated) merged.options.unshift({text:bestCandidate,label:'Primary dictionary'});
    if (!panel._opensubLookupUserEdited && bestCandidate) selectedValue = bestCandidate;
    else if (!selectedValue) selectedValue = cleanVocabularyTranslationText(quickText || merged.options[0]?.text || '');
    if (!panel._opensubLookupUserEdited) translationInput.value = selectedValue;
    if (!panel._opensubLookupUserEdited) showManualVocabularyInput(panel, false);
    renderVocabularyOptions(panel, merged.options, translationInput, selectedValue);
    if (panel._opensubLookupUserEdited && choiceSourceLabel)
      choiceSourceLabel.textContent = 'Selected meaning · your manual choice';
    panel._opensubUpdateContribute?.();
    saveButton.disabled = (!response.contextVerified && !standardText && !panel._opensubLookupUserEdited)
      || !(originalInput.value.trim() && splitVocabularyAnswers(translationInput.value).length);
    if (response.contextVerified || panel._opensubLookupUserEdited) {
      state.classList.add('hidden');
    } else if (standardText) {
      state.classList.remove('hidden');
      state.textContent = 'Dictionary meaning ready. This subtitle may use a paraphrase; its exact word alignment could not be verified.';
    } else {
      state.classList.remove('hidden');
      state.textContent = 'Could not confidently match this word to the sentence. Choose an alternative or edit the meaning before saving.';
    }
  }

  function hideOverlay() {
    const root = document.getElementById('opensub-overlay-root');
    if (root) root.style.display = 'none';
  }

  function hideTranslatedLine() {
    // Original-only is intentionally an Upload/OpenSubtitles feature. Find-on-page and
    // Live modes continue to offer dual or translation-only display.
    return Boolean(currentGlobal.hideTranslationCaptions && currentGlobal.sourceMode === 'upload');
  }

  function findCueIndexIn(list, time) {
    let lo = 0;
    let hi = list.length - 1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      const cue = list[mid];
      if (time < cue.start) hi = mid - 1;
      else if (time > cue.end) lo = mid + 1;
      else return mid;
    }
    return -1;
  }

  function findCueIndex(time) {
    return findCueIndexIn(cues, time);
  }

  function clearNativeFallback() {
    if (nativeTrack) {
      try { nativeTrack.mode = 'disabled'; } catch (_) {}
    }
    if (nativeTrackVideo?.dataset) delete nativeTrackVideo.dataset.opensubSize;
    nativeTrack = null;
    nativeTrackVideo = null;
  }

  function combinedSavedCueText(time) {
    if (!entry) return '';
    const translatedIndex = findCueIndexIn(translatedCues, time);
    const sourceIndex = findCueIndexIn(sourceCues, time);
    const translated = hideTranslatedLine() ? '' : (translatedIndex >= 0 ? translatedCues[translatedIndex].text : '');
    const source = sourceIndex >= 0 ? sourceCues[sourceIndex].text : '';
    const showSource = !entry.translatedText || !currentGlobal.hideOriginalCaptions;
    if (translated && showSource && source) return `${translated}\n${source}`;
    return translated || (showSource ? source : '');
  }

  function installNativeFallback(video) {
    if (!video || !entry || (!translatedCues.length && !sourceCues.length) || typeof VTTCue === 'undefined') return;
    if (nativeTrack && nativeTrackVideo === video) {
      nativeTrack.mode = 'showing';
      return;
    }
    clearNativeFallback();
    try {
      video.dataset.opensubSize = currentGlobal.subtitleSize || 'medium';
      nativeTrack = video.addTextTrack('subtitles', 'OpenSub Overlay', entry.targetLanguage || entry.sourceLanguage || '');
      nativeTrack.mode = 'showing';
      const basis = hideTranslatedLine() ? sourceCues : (translatedCues.length ? translatedCues : sourceCues);
      for (const cue of basis) {
        const combined = combinedSavedCueText((cue.start + cue.end) / 2);
        if (!combined) continue;
        const c = new VTTCue(Math.max(0, cue.start - Number(entry.offset || 0)), Math.max(0.01, cue.end - Number(entry.offset || 0)), combined);
        nativeTrack.addCue(c);
      }
      nativeTrackVideo = video;
    } catch (_) {
      clearNativeFallback();
    }
  }

  function clearLiveNativeFallback() {
    if (liveNativeTrack) {
      try { liveNativeTrack.mode = 'disabled'; } catch (_) {}
    }
    if (liveNativeTrackVideo?.dataset) delete liveNativeTrackVideo.dataset.opensubSize;
    liveNativeTrack = null;
    liveNativeTrackVideo = null;
  }

  function showLiveNativeCue(video, translatedText, sourceText = '') {
    const showSource = !currentGlobal.hideOriginalCaptions;
    const visibleTranslation = hideTranslatedLine() ? '' : translatedText;
    const text = visibleTranslation && showSource && sourceText ? `${visibleTranslation}\n${sourceText}` : (visibleTranslation || (showSource ? sourceText : ''));
    if (!video || !text || typeof VTTCue === 'undefined') return;
    try {
      if (!liveNativeTrack || liveNativeTrackVideo !== video) {
        clearLiveNativeFallback();
        video.dataset.opensubSize = currentGlobal.subtitleSize || 'medium';
        liveNativeTrack = video.addTextTrack('subtitles', 'OpenSub Live Translation', liveConfig?.targetLanguage || '');
        liveNativeTrack.mode = 'showing';
        liveNativeTrackVideo = video;
      }
      for (const cue of [...(liveNativeTrack.cues || [])]) {
        try { liveNativeTrack.removeCue(cue); } catch (_) {}
      }
      const now = Number(video.currentTime || 0);
      liveNativeTrack.addCue(new VTTCue(Math.max(0, now - 0.25), now + 8, text));
      liveNativeTrack.mode = 'showing';
    } catch (_) {}
  }

  function geometryFor(video) {
    const r = video.getBoundingClientRect();
    return [Math.round(r.left), Math.round(r.top), Math.round(r.width), Math.round(r.height)].join(',');
  }

  function isYouTubeDocument() {
    try {
      const host = String(location.hostname || '').toLowerCase().replace(/^www\./, '');
      return host === 'youtube.com' || host === 'm.youtube.com';
    } catch (_) {
      return false;
    }
  }

  function syncLiveSdkCaptionSuppression() {
    // Players using the same SDK renderer replace inner nodes between cues. Arm a precise
    // renderer-class rule for the whole Live session, regardless of the website hostname.
    // This never hides the CC button, subtitle menus, or unrelated video UI.
    const shouldHide = Boolean(currentGlobal.enabled && liveConfig?.enabled);
    try { document.documentElement?.classList.toggle('opensub-live-sdk-suppress', shouldHide); } catch (_) {}
  }

  function syncYouTubeLiveCaptionSuppression() {
    // YouTube replaces caption spans immediately before paint. Waiting for a MutationObserver
    // to conceal each new span allows a one-frame flash. Keep the renderer-only CSS class armed
    // whenever OpenSub owns caption display: either a Live session or a saved/network subtitle
    // track. The selectors intentionally target only YouTube's timed-caption renderer, never the
    // CC button/menu/settings UI, so users can still disable captions manually if they want to.
    const hasManagedSavedCaptions = Boolean(entry && (sourceCues.length || translatedCues.length));
    const shouldSuppress = Boolean(isYouTubeDocument() && currentGlobal.enabled && (liveConfig?.enabled || hasManagedSavedCaptions));
    try { document.documentElement?.classList.toggle('opensub-youtube-live-suppress', shouldSuppress); } catch (_) {}
  }

  function restoreOriginalCaptionVisibility() {
    for (const video of document.querySelectorAll('video')) {
      for (const track of [...(video.textTracks || [])]) {
        if (!originalTrackModes.has(track)) continue;
        try { track.mode = originalTrackModes.get(track); } catch (_) {}
        originalTrackModes.delete(track);
      }
    }
    for (const el of [...hiddenOriginalCaptionElements]) {
      try { el.classList.remove('opensub-hide-original-caption'); } catch (_) {}
      hiddenOriginalCaptionElements.delete(el);
    }
  }

  function captionVisualContainer(el, video = activeVideo || bestVideo()) {
    if (!(el instanceof Element)) return el;
    const vr = video?.getBoundingClientRect?.();
    if (!vr) return el;

    // YouTube replaces individual ytp-caption-segment spans constantly. Hiding only one span
    // leaves sibling/next-line segments visible, which looks like a third subtitle track.
    // Walk upward to the largest still-caption-sized caption container and conceal that instead.
    let best = el;
    let node = el;
    let depth = 0;
    while (node?.parentElement && depth++ < 5) {
      const parent = node.parentElement;
      if (parent === document.body || parent === document.documentElement) break;
      if (looksLikeCaptionControlUiElement(parent)) break;
      const attrs = captionAttributeChain(parent, 1);
      if (!/(?:caption|subtitle|closed.?caption|captions-text|caption-visual|cue)/i.test(attrs)) break;
      if (looksLikePlayerUiMetadataElement(parent)) break;
      const rect = visibleRect(parent);
      if (!rect || !intersects(rect, vr)) break;
      if (rect.height > vr.height * 0.42 || rect.width > vr.width * 1.12) break;
      best = parent;
      node = parent;
    }
    return best;
  }

  function concealOriginalCaptionElement(el, video = activeVideo || bestVideo()) {
    if (!(el instanceof Element) || looksLikeCaptionControlUiElement(el)) return;
    const target = captionVisualContainer(el, video);
    if (!(target instanceof Element) || looksLikeCaptionControlUiElement(target)) return;
    try {
      target.classList.add('opensub-hide-original-caption');
      hiddenOriginalCaptionElements.add(target);
    } catch (_) {}
  }

  function syncNativeOriginalCaptionVisibility(video, active) {
    if (!video) return;
    // Complete-track playback is rendered as an OpenSub-managed source + translation stack.
    // Hide the site's native caption track while preserving cue availability in hidden mode.
    // Live-only DOM translation is concealed at the trusted DOM element instead, so we avoid
    // changing a site's TextTrack mode before the live detector has learned its source.
    const shouldHide = Boolean(active && entry && (sourceCues.length || translatedCues.length));
    for (const track of [...(video.textTracks || [])]) {
      if (track === nativeTrack || track === liveNativeTrack) continue;
      const isCaptionTrack = /captions|subtitles/i.test(String(track.kind || ''));
      if (!isCaptionTrack) continue;
      if (shouldHide) {
        if (!originalTrackModes.has(track)) originalTrackModes.set(track, track.mode);
        // hidden keeps cues populated/firing without drawing the site's native captions.
        try { if (track.mode === 'showing') track.mode = 'hidden'; } catch (_) {}
      } else if (originalTrackModes.has(track)) {
        try { track.mode = originalTrackModes.get(track); } catch (_) {}
        originalTrackModes.delete(track);
      }
    }
  }

  function syncDomOriginalCaptionVisibility(video, active) {
    for (const el of [...hiddenOriginalCaptionElements]) {
      if (!el?.isConnected) {
        hiddenOriginalCaptionElements.delete(el);
      } else if (looksLikeCaptionControlUiElement(el)) {
        // Never leave a caption/settings menu transparent just because an earlier detector pass
        // mistook its labels for subtitle dialogue.
        try { el.classList.remove('opensub-hide-original-caption'); } catch (_) {}
        hiddenOriginalCaptionElements.delete(el);
      }
    }
    // Once OpenSub can reproduce the source text itself, suppress the site's visual copy.
    // For Live mode wait until a trusted source node exists; for saved tracks a strongly
    // identified caption node can be concealed immediately.
    const shouldHide = Boolean(active && ((entry && (sourceCues.length || translatedCues.length)) || liveTrustedCaptionElement));
    if (!shouldHide) {
      for (const el of [...hiddenOriginalCaptionElements]) {
        try { el.classList.remove('opensub-hide-original-caption'); } catch (_) {}
        hiddenOriginalCaptionElements.delete(el);
      }
      return;
    }

    // A locked live source is the safest element to suppress because OpenSub has already
    // demonstrated that it behaves like the actual changing subtitle region.
    if (liveTrustedCaptionElement?.isConnected) concealOriginalCaptionElement(liveTrustedCaptionElement);

    // For complete-track playback, also suppress a strongly identified visible caption node.
    if (entry && cues.length && video) {
      const candidate = findVisibleCaptionCandidate(video);
      if (candidate?.strong && !looksLikeMediaMetadata(candidate.text)) concealOriginalCaptionElement(candidate.el);
    }
  }

  function textsForOverlay(video) {
    if (liveConfig?.enabled && isLiveCaptionWithinBoundary(video)) {
      const rawTranslated = liveTranslatedSourceText === liveOriginalText ? liveTranslatedText : '';
      return {
        // Show the trusted source immediately while translation is still in flight. A translated
        // row is only paired with the exact source text it was produced from.
        translated: hideTranslatedLine() ? '' : rawTranslated,
        source: currentGlobal.hideOriginalCaptions ? '' : liveOriginalText,
        rawTranslated,
        rawSource: liveOriginalText
      };
    }
    if (!entry || (!translatedCues.length && !sourceCues.length)) return { translated: '', source: '', rawTranslated: '', rawSource: '' };
    const effective = Number(video.currentTime || 0) + Number(entry.offset || 0);
    const translatedIndex = findCueIndexIn(translatedCues, effective);
    const sourceIndex = findCueIndexIn(sourceCues, effective);
    lastCueIndex = translatedIndex >= 0 ? translatedIndex : sourceIndex;
    const rawTranslated = translatedIndex >= 0 ? translatedCues[translatedIndex].text : '';
    const rawSource = sourceIndex >= 0 ? sourceCues[sourceIndex].text : '';
    const translated = hideTranslatedLine() ? '' : rawTranslated;
    return {
      translated,
      source: (!entry.translatedText || !currentGlobal.hideOriginalCaptions || hideTranslatedLine()) ? rawSource : '',
      rawTranslated,
      rawSource
    };
  }

  function render() {
    rafId = requestAnimationFrame(render);
    const autoRunBound=manualAutoRunProof?.media || autoRunRequest?.media;
    const nowAutoRun=Date.now();
    if (autoRunBound && nowAutoRun-autoRunMediaCheckAt>=250) {
      autoRunMediaCheckAt=nowAutoRun;
      const currentMedia=currentAutoRunMedia();
      if ((currentMedia.video || autoRunBound.page!==currentMedia.page || autoRunBound.top!==currentMedia.top) && !sameAutoRunMedia(autoRunBound,currentMedia)) {
      const samePage=autoRunBound.page===currentMedia.page;
      const keepExact=samePage ? networkCandidates.filter(x=>episodeCandidateRank(topPageUrl || location.href,x.url)>0) : [];
      invalidateAutoRun();
      if (autoRunNeedsProof(entry,currentGlobal,topPageUrl || location.href)) {
        entry=null; cues=[]; sourceCues=[]; translatedCues=[]; hideOverlay();
      }
      resetTransientCaptionSession({keepLiveRunning:true,replayNetwork:!samePage});
      if(samePage){try{window.postMessage({source:'opensub-network-probe-control',type:'opensub-new-media-session'},'*');}catch(_){}}
      for(const item of keepExact) networkCandidates.push(item);
      scheduleAutoRunNetworkScan(500);
      scheduleAutoRunHtml5Scan(650);
      }
    }
    syncYouTubeLiveCaptionSuppression();
    syncLiveSdkCaptionSuppression();
    const hasSaved = Boolean(entry && cues.length);
    const hasLiveSession = Boolean(liveConfig?.enabled);
    if (!hasSaved && !hasLiveSession) {
      clearPausedCuePrime();
      hideOverlay();
      clearNativeFallback();
      clearLiveNativeFallback();
      restoreOriginalCaptionVisibility();
      return;
    }

    const video = bestVideo();
    if (!video) {
      clearPausedCuePrime();
      hideOverlay();
      clearNativeFallback();
      clearLiveNativeFallback();
      return;
    }
    const hasLive = Boolean(hasLiveSession && isLiveCaptionWithinBoundary(video));
    if (video !== activeVideo) {
      activeVideo = video;
      clearPausedCuePrime();
      lastCueIndex = -2;
      lastGeometry = '';
      lastStudyDisplay = { translated: '', source: '', rawTranslated: '', rawSource: '' };
      closeVocabularyPanel();
      clearNativeFallback();
      clearLiveNativeFallback();
    }

    syncNativeOriginalCaptionVisibility(video, hasSaved || hasLiveSession);
    syncDomOriginalCaptionVisibility(video, hasSaved || hasLiveSession);

    const fsHost = fullscreenWrapperFor(video);
    if (fsHost === video) {
      clearPausedCuePrime();
      hideOverlay();
      if (hasLive) {
        clearNativeFallback();
        showLiveNativeCue(video, liveTranslatedText, liveOriginalText);
      } else {
        clearLiveNativeFallback();
        installNativeFallback(video);
      }
      return;
    }

    clearNativeFallback();
    clearLiveNativeFallback();
    const host = fsHost || getDocumentHost();
    moveUiToHost(host);
    const root = ensureOverlay();
    const translatedEl = root.querySelector('#opensub-overlay-text');
    const sourceEl = root.querySelector('#opensub-overlay-source');
    let display = textsForOverlay(video);
    if (display.translated || display.source || display.rawTranslated || display.rawSource) {
      lastStudyDisplay = { ...display };
    } else if (video.paused && (lastStudyDisplay.translated || lastStudyDisplay.source)) {
      // A paused learner should not lose the cue just because its nominal end time or Live hold
      // window elapsed. Keep the most recent managed subtitle visible for word lookup.
      display = { ...lastStudyDisplay };
    }

    // v1 managed layout: OpenSub owns both visible rows while active. The source caption is
    // redrawn below the translation, so wrapping naturally grows the stack upward and no
    // per-site/native-caption geometry guess is needed.
    root.classList.add('opensub-managed-stack');
    root.classList.toggle('opensub-translation-only', Boolean(currentGlobal.hideOriginalCaptions));
    root.classList.toggle('opensub-original-only', hideTranslatedLine());

    if (fsHost) {
      root.classList.add('opensub-in-fullscreen');
      root.style.left = '0px';
      root.style.top = '0px';
      root.style.width = '100%';
      root.style.height = '100%';
      root.style.setProperty('--opensub-font-size', `${proportionalSubtitleFontPx(innerHeight, Number(entry?.fontScale || 0.05))}px`);
      lastGeometry = 'fullscreen';
    } else {
      root.classList.remove('opensub-in-fullscreen');
      const g = geometryFor(video);
      const r = video.getBoundingClientRect();
      if (g !== lastGeometry) {
        lastGeometry = g;
        root.style.left = `${r.left}px`;
        root.style.top = `${r.top}px`;
        root.style.width = `${r.width}px`;
        root.style.height = `${r.height}px`;
      }
      const baseSize = proportionalSubtitleFontPx(r.height, Number(entry?.fontScale || 0.045));
      root.style.setProperty('--opensub-font-size', `${baseSize}px`);
    }

    // Managed dual-caption stack: the source line is the bottom block and the translation is
    // directly above it with a constant CSS gap. Any wrapping expands upward automatically.
    const pausedForStudy = Boolean(video.paused && (display.translated || display.source));
    root.classList.toggle('opensub-study-paused', pausedForStudy);
    if (!pausedForStudy) {
      closeVocabularyPanel();
      clearPausedCuePrime();
    } else {
      schedulePausedCuePrime(video, display);
    }
    if (pausedForStudy) {
      const sourceLang = studyLanguageCodes('source').sourceLanguage;
      const targetLang = studyLanguageCodes('translation').from;
      renderStudyLine(translatedEl, display.translated || '', 'translation', targetLang);
      renderStudyLine(sourceEl, display.source || '', 'source', sourceLang);
    } else {
      renderPlainSubtitleLine(translatedEl, display.translated || '');
      renderPlainSubtitleLine(sourceEl, display.source || '');
    }
    const hasDisplay = Boolean(display.translated || display.source);
    root.style.display = hasDisplay ? 'flex' : 'none';
  }

  function networkSourceKey(detail) {
    const rawUrl = String(detail?.url || '');
    try {
      const u = new URL(rawUrl, location.href);
      const host = u.hostname.replace(/^www\./i, '').toLowerCase();
      if ((host === 'youtube.com' || host === 'm.youtube.com') && /\/api\/timedtext$/i.test(u.pathname)) {
        return [
          'youtube-timedtext',
          u.searchParams.get('v') || '',
          u.searchParams.get('lang') || '',
          u.searchParams.get('tlang') || '',
          u.searchParams.get('kind') || '',
          u.searchParams.get('fmt') || detail?.format || ''
        ].join('|');
      }
    } catch (_) {}
    return `${rawUrl}|${detail?.format || ''}`;
  }

  function candidateId(detail) {
    const raw = `${detail.sessionKey || ''}|${detail.url || ''}|${detail.format || ''}|${String(detail.text || '').slice(0, 220)}`;
    let hash = 2166136261;
    for (let i = 0; i < raw.length; i++) {
      hash ^= raw.charCodeAt(i);
      hash = Math.imul(hash, 16777619);
    }
    return `cap-${(hash >>> 0).toString(16)}`;
  }

  function primeClockSeconds(value) {
    const clock = /^(?:(\d+):)?(\d{2}):(\d{2})(?:\.(\d+))?$/.exec(String(value || '').trim());
    if (clock) return Number(clock[1] || 0) * 3600 + Number(clock[2]) * 60 +
      Number(clock[3]) + Number(`0.${clock[4] || '0'}`);
    const seconds = /^(\d+(?:\.\d+)?)s$/.exec(String(value || '').trim());
    return seconds ? Number(seconds[1]) : NaN;
  }

  function primeCaptionKey(value) {
    return String(value || '').normalize('NFKC').toLowerCase()
      .replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
  }

  function rememberPrimeTimedTrack(candidate) {
    // A captured complete sidecar is a timing source on *any* site, but only after a
    // visible player caption matches its text at the current media time. This excludes
    // unrelated episodes/languages and segment-relative timelines automatically.
    if (!candidate.text || candidate.text.length > 2000000) return;
    const cues = [];
    if (/(?:ttml|dfxp|ebu.tt)/i.test(candidate.format || '') &&
        /<(?:[\w-]+:)?tt(?:\s|>)/i.test(candidate.text.slice(0, 2048))) {
      let documentXml;
      try { documentXml = new DOMParser().parseFromString(candidate.text, 'application/xml'); }
      catch (_) { return; }
      if (documentXml.getElementsByTagName('parsererror').length) return;
      for (const p of documentXml.getElementsByTagNameNS('*', 'p')) {
        if (cues.length >= 10000) break;
        const start = primeClockSeconds(p.getAttribute('begin'));
        const end = primeClockSeconds(p.getAttribute('end'));
        const key = primeCaptionKey(renderedCaptionText(p) || p.textContent || '');
        if (Number.isFinite(start) && Number.isFinite(end) && end > start && key) {
          cues.push({ start, end, key });
        }
      }
    } else if (/(?:webvtt|text\/vtt|\.vtt|\bsrt\b|subrip)/i.test(`${candidate.format || ''} ${candidate.contentType || ''} ${candidate.url || ''}`) &&
        /-->/.test(candidate.text)) {
      for (const cue of parseSubtitleText(candidate.text).slice(0, 10000)) {
        const key = primeCaptionKey(cue.text);
        if (key) cues.push({ start: cue.start, end: cue.end, key });
      }
    }
    if (!cues.length) return;
    cues.sort((a, b) => a.start - b.start);
    const oldIndex = primeTimedTracks.findIndex(track => track.sessionKey === candidate.sessionKey &&
      track.sourceKey === candidate.sourceKey);
    if (oldIndex >= 0) primeTimedTracks.splice(oldIndex, 1);
    primeTimedTracks.unshift({ sessionKey: candidate.sessionKey, sourceKey: candidate.sourceKey, cues });
    if (primeTimedTracks.length > PRIME_TIMED_TRACK_LIMIT) primeTimedTracks.length = PRIME_TIMED_TRACK_LIMIT;
  }

  function findPrimeTimedCue(text, video) {
    if (!video) return null;
    const key = primeCaptionKey(text);
    const time = Number(video.currentTime);
    if (key.length < 4 || !Number.isFinite(time)) return null;
    const sessionKey = navigationSessionKey(location.href);
    for (const track of primeTimedTracks) {
      if (track.sessionKey !== sessionKey) continue;
      const cues = track.cues;
      let low = 0, high = cues.length;
      while (low < high) {
        const mid = (low + high) >>> 1;
        if (cues[mid].start <= time + 0.4) low = mid + 1;
        else high = mid;
      }
      for (let index = Math.max(0, low - 12); index < Math.min(cues.length, low + 2); index++) {
        const cue = cues[index];
        if (time < cue.start - 0.4 || time > cue.end + 0.4) continue;
        const same = key === cue.key ||
          (key.length >= 12 && key.replace(/ /g, '') === cue.key.replace(/ /g, ''));
        const contained = Math.min(key.length, cue.key.length) >= 12 &&
          (key.includes(cue.key) || cue.key.includes(key));
        if (same || contained) {
          return { start: cue.start, end: cue.end, key,
            mediaSrc: video.currentSrc || video.src || '', sourceKey: track.sourceKey };
        }
      }
    }
    return null;
  }

  function isLiveCaptionWithinBoundary(video) {
    if (!liveOriginalText) return false;
    if (livePrimeTimedCue && video &&
        primeCaptionKey(liveOriginalText) === livePrimeTimedCue.key &&
        (video.currentSrc || video.src || '') === livePrimeTimedCue.mediaSrc) {
      const time = Number(video.currentTime);
      if (Number.isFinite(time)) return time >= livePrimeTimedCue.start - 0.1 &&
        time < livePrimeTimedCue.end;
    }
    return Date.now() - liveLastSeenAt < liveCueGapMs();
  }


  let autoRunNetworkTimer = 0;
  let autoRunHtml5Timer = 0;
  let lastAutoRunCandidateKey = '';
  let acceptedAutoRunCandidateKey='';
  let autoRunProof = '';
  let autoRunRequest = null;
  let autoRunSerial = 0;
  let manualAutoRunProof=null;
  let autoRunMediaCheckAt=0;
  let bindingSerial = 0;
  const autoRunDocument = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
  document.documentElement?.removeAttribute('data-opensub-autorun-proof');
  document.documentElement?.removeAttribute('data-opensub-manual-proof');
  function setAutoRunProof(value) {
    autoRunProof = value || '';
    if (autoRunProof) document.documentElement?.setAttribute('data-opensub-autorun-proof',autoRunProof);
    else document.documentElement?.removeAttribute('data-opensub-autorun-proof');
  }
  function invalidateAutoRun() {
    autoRunRequest=null; lastAutoRunCandidateKey=''; acceptedAutoRunCandidateKey=''; setAutoRunProof('');
    manualAutoRunProof=null; document.documentElement?.removeAttribute('data-opensub-manual-proof');
  }
  function currentAutoRunMedia() {
    const video=bestVideo();
    return {video, src:String(video?.currentSrc || video?.src || ''), page:navigationSessionKey(location.href), top:navigationSessionKey(topPageUrl || location.href)};
  }
  function sameAutoRunMedia(a,b) {
    return a && b && a.video===b.video && a.src===b.src && a.page===b.page && a.top===b.top;
  }
  function autoRunRequestCurrent(request) {
    return !!request && autoRunRequest===request && sameAutoRunMedia(request.media,currentAutoRunMedia()) && currentGlobal?.enabled && currentGlobal?.autoRun && !liveConfig?.enabled && !manualAutoRunProof;
  }
  async function submitAutoRun(message,key) {
    const media=currentAutoRunMedia();
    if (!media.video || liveConfig?.enabled || manualAutoRunProof) return null;
    const request={id:`${autoRunDocument}:${++autoRunSerial}`,media,key};
    autoRunRequest=request;
    // Don't display the previous episode while the new source is being prepared.
    setAutoRunProof('');
    if (autoRunNeedsProof(entry,currentGlobal,topPageUrl || location.href)) {
      entry=null; cues=[]; sourceCues=[]; translatedCues=[]; hideOverlay();
    }
    let result;
    try { result=await safeRuntimeSendMessage({...message,requestId:request.id}); } catch (_) { if(autoRunRequest===request)autoRunRequest=null; return null; }
    if (!autoRunRequestCurrent(request)) return null;
    if (result?.applied && result.signature) {
      acceptedAutoRunCandidateKey=autoRunCandidateKey(message.candidate);
      setAutoRunProof(result.signature);
      await loadBinding({announce:false});
    } else if(autoRunRequest===request) autoRunRequest=null;
    return result;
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
function autoRunNeedsProof(entry, global, pageUrl) {
  return !!(entry && global?.enabled && global?.autoRun && autoRunMayReplace(entry));
}

  function autoRunFormatPreference(item) {
    const value = `${item?.format || ''} ${item?.url || ''}`.toLowerCase();
    if (/webvtt|\.vtt(?:$|[?#])/.test(value)) return 5;
    if (/\bsrt\b|subrip|\.srt(?:$|[?#])/.test(value)) return 4;
    if (/ebu-?tt|ttml|dfxp|xml/.test(value)) return 3;
    if (/timedtext|json/.test(value)) return 2;
    return 1;
  }

  function autoRunCandidateKey(item) {
    const body=String(item?.text || JSON.stringify(item?.cues || []));
    let hash=2166136261;
    for(let i=0;i<body.length;i++){hash^=body.charCodeAt(i);hash=Math.imul(hash,16777619);}
    return [navigationSessionKey(topPageUrl || location.href), item?.url || item?.sourceKey || '',body.length,hash>>>0,autoRunFormatPreference(item)].join('|');
  }

  function scheduleAutoRunNetworkScan(delay = 850) {
    if (!currentGlobal?.enabled || !currentGlobal?.autoRun || runtimeContextDead || liveConfig?.enabled || manualAutoRunProof) return;
    if (autoRunNetworkTimer) clearTimeout(autoRunNetworkTimer);
    autoRunNetworkTimer = setTimeout(async () => {
      autoRunNetworkTimer = 0;
      const video=bestVideo();
      if (!video || liveConfig?.enabled) return;
      const sessionKey = navigationSessionKey(location.href);
      const page=topPageUrl || location.href;
      let candidates = networkCandidates.filter(item => item.sessionKey === sessionKey && item.text && episodeCandidateRank(page,item.url)>=0 && !/HLS playlist/i.test(item.format || ''));
      if (!candidates.length) return;
      const exact=candidates.filter(item=>episodeCandidateRank(page,item.url)>0);
      if (exact.length) candidates=exact;
      const newestCapture = Math.max(0, ...candidates.map(item => Number(item.capturedAt || 0)));
      if (newestCapture > 0) candidates = candidates.filter(item => newestCapture - Number(item.capturedAt || 0) <= 5000);
      const maxSize=Math.max(...candidates.map(item=>Number(item.size||0)));
      const full=candidates.filter(item=>Number(item.size||0)>=Math.max(1024,maxSize*.35));
      const pool=(exact.length?candidates:full.length?full:candidates).slice().sort((a,b)=>autoRunFormatPreference(b)-autoRunFormatPreference(a)||Number(b.size||0)-Number(a.size||0)||Number(b.capturedAt||0)-Number(a.capturedAt||0));
      const scanMedia=currentAutoRunMedia();
      const scanKey=pool.slice(0,6).map(autoRunCandidateKey).join(';');
      if (scanKey===lastAutoRunCandidateKey || manualAutoRunProof || (autoRunProof && acceptedAutoRunCandidateKey===autoRunCandidateKey(pool[0]))) return;
      lastAutoRunCandidateKey=scanKey;
      for (const best of pool.slice(0,6)) {
        if (scanKey!==lastAutoRunCandidateKey || !sameAutoRunMedia(scanMedia,currentAutoRunMedia())) return;
        const result=await submitAutoRun({type:'opensub-autorun-candidate',pageUrl:page,frameUrl:location.href,candidate:{kind:'network',url:best.url,contentType:best.contentType,format:best.format,text:best.text,size:best.size,capturedAt:best.capturedAt},videoDuration:Number.isFinite(video.duration)?video.duration:null,videoCurrentTime:video.currentTime},scanKey);
        if (!result || result.applied || ['manual-entry-present','disabled','live-preferred-platform','obsolete-navigation','manual-entry-won-race'].includes(result.reason)) return;
      }
      if(scanKey===lastAutoRunCandidateKey && !autoRunProof) { const message=await collectHtml5AutoRunCandidate(); if(message && scanKey===lastAutoRunCandidateKey) await submitAutoRun(message,autoRunCandidateKey(message.candidate)); }
    }, Math.max(0, Number(delay || 0)));
  }

  async function collectHtml5AutoRunCandidate() {
    if (!currentGlobal?.enabled || !currentGlobal?.autoRun || runtimeContextDead) return null;
    const video = bestVideo();
    const media=currentAutoRunMedia();
    if (!video?.textTracks?.length) return null;
    let best = null;
    for (let trackIndex = 0; trackIndex < video.textTracks.length; trackIndex++) {
      const track = video.textTracks[trackIndex];
      if (!track || track.kind && !/(?:subtitles|captions)/i.test(track.kind)) continue;
      const oldMode = track.mode;
      try { if (track.mode === 'disabled') track.mode = 'hidden'; } catch (_) {}
      if (!track.cues?.length) {
        await new Promise(resolve => setTimeout(resolve, 120));
      }
      const list = track.cues ? [...track.cues].map(cue => ({
        start: Number(cue.startTime),
        end: Number(cue.endTime),
        text: String(cue.text || '')
      })).filter(cue => Number.isFinite(cue.start) && Number.isFinite(cue.end) && cue.text.trim()) : [];
      try { if (oldMode === 'disabled') track.mode = oldMode; } catch (_) {}
      if (!list.length) continue;
      const score = list.length + (track.mode === 'showing' ? 100000 : 0);
      if (!best || score > best.score) {
        best = {
          score,
          cues: list,
          language: String(track.language || ''),
          label: String(track.label || ''),
          kind: String(track.kind || ''),
          trackIndex
        };
      }
    }
    if (!best || !sameAutoRunMedia(media,currentAutoRunMedia())) return null;
    return {
      type: 'opensub-autorun-candidate',
      pageUrl: topPageUrl || location.href,
      frameUrl: location.href,
      candidate: {
        kind: 'html5',
        format: 'HTML5 TextTrack',
        cues: best.cues,
        languageHint: best.language,
        label: best.label,
        size: best.cues.reduce((sum, cue) => sum + String(cue.text || '').length, 0)
      },
      videoDuration: Number.isFinite(Number(video.duration)) ? Number(video.duration) : null,
      videoCurrentTime: Number.isFinite(Number(video.currentTime)) ? Number(video.currentTime) : null
    };
  }

  function scheduleAutoRunHtml5Scan(delay = 900) {
    if (!currentGlobal?.enabled || !currentGlobal?.autoRun || runtimeContextDead) return;
    if (autoRunHtml5Timer) clearTimeout(autoRunHtml5Timer);
    autoRunHtml5Timer = setTimeout(async () => {
      autoRunHtml5Timer = 0;
      try {
        const message = await collectHtml5AutoRunCandidate();
        if (message && !autoRunRequest && !lastAutoRunCandidateKey) await submitAutoRun(message,autoRunCandidateKey(message.candidate));
      } catch (_) {}
    }, Math.max(0, Number(delay || 0)));
  }

  function rememberNetworkCandidate(detail) {
    if (!detail?.text) return;
    const sessionKey = navigationSessionKey(location.href);
    if (detail.sessionKey && detail.sessionKey!==sessionKey) return;
    const sourceKey = networkSourceKey(detail);
    const id = candidateId({ ...detail, sessionKey, url: sourceKey });
    const existing = networkCandidates.find(item => item.sessionKey === sessionKey && item.sourceKey === sourceKey);
    const candidate = {
      id,
      sessionKey,
      sourceKey,
      url: String(detail.url || ''),
      contentType: String(detail.contentType || ''),
      format: String(detail.format || 'Timed text'),
      via: String(detail.via || ''),
      text: String(detail.text || ''),
      size: String(detail.text || '').length,
      capturedAt: Number(detail.capturedAt || Date.now())
    };
    if (existing) Object.assign(existing, candidate);
    else networkCandidates.unshift(candidate);
    rememberPrimeTimedTrack(candidate);
    networkCandidates.sort((a, b) => b.capturedAt - a.capturedAt);
    if (networkCandidates.length > NETWORK_LIMIT) networkCandidates.length = NETWORK_LIMIT;
    scheduleAutoRunNetworkScan();
  }

  window.addEventListener('message', event => {
    if (event.source !== window || event.data?.source !== 'opensub-network-probe') return;
    rememberNetworkCandidate(event.data.payload);
  });

  function intersects(a, b) {
    return Math.max(a.left, b.left) < Math.min(a.right, b.right) && Math.max(a.top, b.top) < Math.min(a.bottom, b.bottom);
  }

  function captionAttributeChain(el, maxDepth = 4) {
    const parts = [];
    let node = el;
    let depth = 0;
    while (node instanceof Element && depth++ < maxDepth) {
      parts.push([
        node.id || '',
        typeof node.className === 'string' ? node.className : '',
        node.getAttribute?.('aria-label') || '',
        node.getAttribute?.('data-testid') || '',
        node.getAttribute?.('role') || ''
      ].join(' '));
      node = node.parentElement;
    }
    return parts.join(' ').toLowerCase();
  }

  function hasExplicitCaptionSemantics(el) {
    const attrs = captionAttributeChain(el, 4);
    return /(?:closed.?caption|captionbox|ytp-caption|caption-segment|captions-text|caption-visual|subtitle-display|subtitle-container|texttrack|timedtext|timed-text|\bcue\b)/i.test(attrs);
  }

  function looksLikeCaptionControlUiElement(el) {
    if (!(el instanceof Element)) return false;

    // Keep controls/settings separate from timed-caption renderers. Do NOT infer "control UI"
    // merely because a caption renderer lives somewhere under a player whose class names contain
    // words such as "control". That previously caused YouTube's real caption-window,
    // captions-text and ytp-caption-segment nodes to be exempted from suppression.
    const ownAttrs = [
      el.id || '',
      typeof el.className === 'string' ? el.className : '',
      el.getAttribute?.('aria-label') || '',
      el.getAttribute?.('data-testid') || '',
      el.getAttribute?.('role') || ''
    ].join(' ').toLowerCase();

    // A subtitle/caption badge or icon is a control/status affordance, never dialogue. Prime
    // Video exposes a data-testid="subtitles-badge" span whose visible text is "Subtitles Cc";
    // without this guard it can win the generic caption scorer when no dialogue cue is visible.
    if (/(?:caption|subtitle)/i.test(ownAttrs) && /(?:badge|icon|button|control|settings?)/i.test(ownAttrs)) return true;
    if (/\bimg\b/i.test(ownAttrs) && /(?:caption|subtitle)/i.test(ownAttrs)) return true;

    // Explicit timed-caption renderer semantics always win over incidental player/control words.
    // These are visual dialogue surfaces, not settings UI.
    if (/(?:^|[\s_-])(?:caption-window|ytp-caption-window|ytp-caption-segment|captions-text|caption-visual-line|closedcaption|captionbox|subtitle-display|subtitle-container)(?:$|[\s_-])/i.test(ownAttrs)) {
      return false;
    }

    // Interactive structures themselves, or descendants of an actual interactive/menu structure,
    // are UI. This preserves CC buttons, language choices, Off/None options and settings dialogs.
    try {
      if (el.matches(CAPTION_CONTROL_SELECTOR) || el.closest(CAPTION_CONTROL_SELECTOR)) return true;
    } catch (_) {}

    let ownText = '';
    try { ownText = cleanText(el.innerText || el.textContent || '').slice(0, 320); } catch (_) {}
    const ownCombined = `${ownAttrs} ${ownText}`.toLowerCase();

    // Headings such as "Closed Captions and Subtitles" describe a settings panel.
    if (/^H[1-6]$/.test(String(el.tagName || '')) && /(?:caption|subtitle)/i.test(ownCombined)) return true;

    // Restrict semantic menu checks to the element itself plus its immediate parent. Looking six
    // ancestors upward mixed YouTube's caption classes with unrelated player control classes and
    // incorrectly classified the timed captions as menu UI.
    const parent = el.parentElement;
    const parentAttrs = parent instanceof Element ? [
      parent.id || '',
      typeof parent.className === 'string' ? parent.className : '',
      parent.getAttribute?.('aria-label') || '',
      parent.getAttribute?.('data-testid') || '',
      parent.getAttribute?.('role') || ''
    ].join(' ').toLowerCase() : '';
    const nearCombined = `${ownCombined} ${parentAttrs}`;

    if (/(?:captions?-option-list|subtitles?-option-list|captionslist|subtitleslist|caption-settings|subtitle-settings|languagearea)/i.test(nearCombined)) return true;
    if (/(?:advanced settings|customize subtitle|customise subtitle|subtitle appearance|caption appearance)/i.test(nearCombined)) return true;
    if (/(?:caption|subtitle).{0,24}(?:menu|option|setting|preference|language|selector|list|dialog)|(?:menu|option|setting|preference|language|selector|list|dialog).{0,24}(?:caption|subtitle)/i.test(nearCombined)) return true;
    return false;
  }

  function looksLikePlayerUiMetadataElement(el) {
    const attrs = captionAttributeChain(el, 4);
    const looksLikeMetadata = /(?:player.?metadata|video.?metadata|episode.?title|program.?title|content.?title|tile.?subtitle|tile.?title|high-emphasis-tile|standard-emphasis-tile|carousel|scrubber|progress.?bar|time.?display|tooltip)/i.test(attrs);
    return looksLikeMetadata && !hasExplicitCaptionSemantics(el);
  }

  function plausibleCaptionGeometry(info, rect, videoRect) {
    if (!info || !rect || !videoRect) return false;
    if (!info.centered) return false;
    if (info.relativeY < 0.35 || info.relativeY > 1.08) return false;
    if (rect.height > videoRect.height * 0.40) return false;
    if (rect.width > videoRect.width * 1.05) return false;
    return true;
  }

  function captionCandidateScore(el, rect, videoRect, text, now) {
    const attrs = `${el.id || ''} ${el.className || ''} ${el.getAttribute?.('aria-label') || ''} ${el.getAttribute?.('data-testid') || ''}`.toLowerCase();
    const strong = /caption|subtitle|timedtext|timed-text|cue|closed.?caption/.test(attrs);
    const ariaLive = el.hasAttribute?.('aria-live');
    const centerY = (rect.top + rect.bottom) / 2;
    const centerX = (rect.left + rect.right) / 2;
    const videoCenterX = (videoRect.left + videoRect.right) / 2;
    const relativeY = (centerY - videoRect.top) / Math.max(1, videoRect.height);
    const centered = Math.abs(centerX - videoCenterX) <= videoRect.width * 0.38;
    const mutationAt = Number(domMutationAt.get(el) || 0);
    const recentMutation = now - mutationAt <= GENERIC_CAPTION_MUTATION_MS;

    let score = 0;
    if (strong) score += 10;
    if (ariaLive) score += 1;
    if (relativeY > 0.48 && relativeY < 1.06) score += 5;
    else if (relativeY < 0.30) score -= 5;
    if (centered) score += 3;
    if (rect.width >= videoRect.width * 0.08 && rect.width <= videoRect.width * 0.98) score += 2;
    if (rect.height <= videoRect.height * 0.30) score += 2;
    if (text.length < 260) score += 2;
    if (el.children.length <= 8) score += 1;
    if (el.querySelector?.('button,a,input,select,textarea')) score -= 7;

    return { score, strong, ariaLive, relativeY, centered, recentMutation, mutationAt };
  }

  function stableElementToken(el) {
    if (!(el instanceof Element)) return '';
    const tag = String(el.tagName || '').toLowerCase();
    const id = String(el.id || '').trim();
    const testId = String(el.getAttribute?.('data-testid') || '').trim();
    const role = String(el.getAttribute?.('role') || '').trim();
    const ariaLive = String(el.getAttribute?.('aria-live') || '').trim();
    const classes = [...(el.classList || [])]
      .filter(name => name && name.length < 100)
      .slice(0, 8)
      .sort()
      .join('.');
    return `${tag}${id ? `#${id}` : ''}${classes ? `.${classes}` : ''}${testId ? `[data-testid=${testId}]` : ''}${role ? `[role=${role}]` : ''}${ariaLive ? `[aria-live=${ariaLive}]` : ''}`;
  }

  function captionElementSignature(el) {
    if (!(el instanceof Element)) return '';
    const parts = [];
    let node = el;
    let depth = 0;
    while (node && node !== document.body && node !== document.documentElement && depth++ < 3) {
      parts.push(stableElementToken(node));
      node = node.parentElement;
    }
    return parts.filter(Boolean).join(' > ');
  }

  function noteCaptionSignature(signature, text, now) {
    if (!signature || !text) return { changes: 0, lastChangeAt: 0, firstSeenAt: now };
    let state = captionSignatureState.get(signature);
    if (!state) {
      state = { lastText: text, changes: 0, lastChangeAt: 0, firstSeenAt: now, lastSeenAt: now };
      captionSignatureState.set(signature, state);
    } else {
      state.lastSeenAt = now;
      if (state.lastText !== text) {
        state.lastText = text;
        state.changes += 1;
        state.lastChangeAt = now;
      }
    }
    if (captionSignatureState.size > 80) {
      for (const [key, value] of captionSignatureState) {
        if (now - Number(value.lastSeenAt || 0) > 120000) captionSignatureState.delete(key);
      }
    }
    return state;
  }

  function looksLikeMediaMetadata(text) {
    const compact = String(text || '').replace(/\s+/g, ' ').trim();
    if (!compact || compact.length > 140) return false;
    return /^(?:S(?:eason)?\s*\d{1,3}\s*E(?:pisode)?\s*\d{1,4}\b|Season\s*\d{1,3}\s*[,·:–—-]?\s*Episode\s*\d{1,4}\b)/i.test(compact);
  }

  // Measure the actual text boxes occupied by a custom player's rendered captions.
  // Range#getClientRects() gives us the line boxes rather than the potentially huge
  // caption container, which lets OpenSub position itself relative to the real source text.
  function renderedCaptionGeometry(el, text = '', video = null) {
    const hardLines = Math.max(1, String(text || '').split(/\n+/).filter(Boolean).length);
    if (!(el instanceof Element) || !el.isConnected) return { lineCount: hardLines, bounds: null };

    const videoRect = video?.getBoundingClientRect?.() || null;
    try {
      const range = document.createRange();
      range.selectNodeContents(el);
      let rects = [...range.getClientRects()].filter(r => r.width > 2 && r.height > 4);
      range.detach?.();

      // Ignore line boxes that sit completely outside the playing video. Some streaming
      // players keep hidden accessibility/status text in the same caption container.
      if (videoRect) rects = rects.filter(r => intersects(r, videoRect));

      if (rects.length) {
        const tops = [];
        for (const rect of rects) {
          const centerY = rect.top + rect.height / 2;
          if (!tops.some(y => Math.abs(y - centerY) <= Math.max(3, rect.height * 0.35))) tops.push(centerY);
        }
        const left = Math.min(...rects.map(r => r.left));
        const right = Math.max(...rects.map(r => r.right));
        const top = Math.min(...rects.map(r => r.top));
        const bottom = Math.max(...rects.map(r => r.bottom));
        return {
          lineCount: Math.max(hardLines, Math.min(6, tops.length || 1)),
          bounds: { left, right, top, bottom, width: right - left, height: bottom - top }
        };
      }
    } catch (_) {}

    // Fallback for players whose caption text does not expose individual Range rectangles.
    const rect = visibleRect(el);
    if (rect && (!videoRect || intersects(rect, videoRect))) {
      return {
        lineCount: hardLines,
        bounds: { left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom, width: rect.width, height: rect.height }
      };
    }
    return { lineCount: hardLines, bounds: null };
  }

  function renderedCaptionLineCount(el, text = '', video = null) {
    return renderedCaptionGeometry(el, text, video).lineCount;
  }

  function recentSourceCaptionBounds(video) {
    if (currentGlobal.hideOriginalCaptions || !video || !observedDomCaptionBounds) return null;
    if (!observedDomCaption || Date.now() - observedDomCaptionAt > 700) return null;
    const vr = video.getBoundingClientRect();
    const b = observedDomCaptionBounds;
    if (!intersects(b, vr)) return null;

    // Captions normally live in the lower portion of the picture. Reject broad/high UI text
    // even if a player gave it caption-like classes, while still allowing unusually high CC.
    const centerY = (b.top + b.bottom) / 2;
    const relativeY = (centerY - vr.top) / Math.max(1, vr.height);
    if (relativeY < 0.34 || relativeY > 1.08) return null;
    if (b.height > vr.height * 0.32 || b.width > vr.width * 1.08) return null;
    return b;
  }

  function applyMeasuredCaptionClearance(root, video, fsHost) {
    root.classList.remove('opensub-measured-source-position');
    root.style.removeProperty('--opensub-measured-bottom');
    if (currentGlobal.hideOriginalCaptions) return false;

    const bounds = recentSourceCaptionBounds(video);
    if (!bounds) return false;

    const vr = video.getBoundingClientRect();
    const hostRect = fsHost && fsHost !== video ? fsHost.getBoundingClientRect() : vr;
    const hostBottom = hostRect.bottom;
    const hostHeight = Math.max(1, hostRect.height);
    const fontPx = parseFloat(root.style.getPropertyValue('--opensub-font-size')) || Math.max(16, vr.height * 0.04);

    // Put the bottom edge of the translated subtitle just above the top edge of the site's
    // actual rendered caption box. The gap scales gently with OpenSub's own font size.
    const gap = Math.max(6, Math.min(14, fontPx * 0.24));
    let bottom = hostBottom - bounds.top + gap;

    // Safety limits prevent a bad player/accessibility rectangle from throwing the translation
    // into the middle/top of the video. If geometry is implausible, fall back to cue heuristics.
    if (!Number.isFinite(bottom) || bottom < 0 || bottom > hostHeight * 0.52) return false;
    bottom = Math.max(8, bottom);

    root.style.setProperty('--opensub-measured-bottom', `${bottom.toFixed(1)}px`);
    root.classList.add('opensub-measured-source-position');
    return true;
  }

  function nativeHtml5CaptionLineCount(video) {
    if (!video?.textTracks) return 0;
    const vr = video.getBoundingClientRect();
    const approxFontPx = Math.max(16, vr.height * 0.05);
    const maxTextWidth = Math.max(120, vr.width * 0.78);
    const now = Number(video.currentTime || 0);
    let measureContext = null;
    try {
      const canvas = document.createElement('canvas');
      measureContext = canvas.getContext('2d');
      if (measureContext) measureContext.font = `600 ${approxFontPx}px Arial, Helvetica, sans-serif`;
    } catch (_) {}

    let maxLines = 0;
    for (const track of [...video.textTracks]) {
      if (track === nativeTrack || track === liveNativeTrack) continue;

      // Some Shaka/DASH players keep the TextTrack hidden while rendering its cues through
      // their own subtitle layer. Treat caption-like hidden tracks as valid visual evidence,
      // but continue ignoring disabled and unrelated metadata/chapter tracks.
      const descriptor = `${track.kind || ''} ${track.label || ''}`;
      if (!/(?:captions?|subtitles?|shaka|text\s*track|texttrack)/i.test(descriptor)) continue;
      if (track.mode === 'disabled') continue;

      let active = track.activeCues ? [...track.activeCues] : [];
      // A few custom players do not populate activeCues consistently for hidden tracks.
      // Fall back to the cue timing around video.currentTime when the full cue list is exposed.
      if (!active.length && track.cues?.length) {
        try {
          active = [...track.cues].filter(cue => Number(cue.startTime) <= now + 0.08 && Number(cue.endTime) >= now - 0.08);
        } catch (_) {}
      }

      let trackLines = 0;
      for (const cue of active) {
        const raw = String(cue?.text || '').replace(/<br\s*\/?>/gi, '\n').replace(/<[^>]+>/g, '');
        if (!raw.trim()) continue;
        const logicalLines = raw.split(/\n+/).filter(line => line.trim());
        let lineCount = Math.max(1, logicalLines.length);
        if (measureContext) {
          let estimated = 0;
          for (const line of logicalLines.length ? logicalLines : [raw]) {
            const width = measureContext.measureText(line || ' ').width;
            estimated += Math.max(1, Math.ceil(width / maxTextWidth));
          }
          lineCount = Math.max(lineCount, estimated);
        }
        // Multiple simultaneous cues are commonly rendered as stacked rows. Summing here
        // catches players such as Shaka that represent a visual two-line caption as two cues.
        trackLines += lineCount;
      }
      maxLines = Math.max(maxLines, Math.min(6, trackLines));
    }
    return maxLines;
  }

  function sourceCaptionLineCount(video) {
    if (currentGlobal.hideOriginalCaptions) return 0;
    // Use both visual DOM geometry and active TextTrack cues. Some custom players expose only
    // one of these cleanly, and Shaka may render a hidden TextTrack in a separate subtitle DOM.
    const domLines = observedDomCaption && Date.now() - observedDomCaptionAt < 1200
      ? Math.max(1, observedDomCaptionLineCount || 1)
      : 0;
    const trackLines = nativeHtml5CaptionLineCount(video);
    return Math.max(domLines, trackLines);
  }

  function findVisibleCaptionCandidate(video, requiredSignature = '') {
    if (!video || !document.querySelectorAll) return null;
    const vr = video.getBoundingClientRect();
    const candidates = [];
    const now = Date.now();
    let nodes = [];
    try { nodes = [...document.querySelectorAll(CAPTION_SELECTOR)]; } catch (_) { return null; }

    for (const el of nodes) {
      if (!(el instanceof HTMLElement)) continue;
      if (el.id?.startsWith('opensub-') || el.closest?.('#opensub-overlay-root')) continue;
      const tag = el.tagName;
      if (['BUTTON','INPUT','SELECT','TEXTAREA','SCRIPT','STYLE','NOSCRIPT'].includes(tag)) continue;
      const rect = visibleRect(el);
      if (!rect || !intersects(rect, vr)) continue;
      if (rect.width > vr.width * 1.20 || rect.height > vr.height * 0.48) continue;
      const text = renderedCaptionText(el).replace(/\n{3,}/g, '\n\n');
      if (!text || text.length > 600) continue;
      if (looksLikeCaptionControlUiElement(el)) continue;
      // Reject obvious episode/title/player UI before scoring. Hulu, for example, calls its
      // episode title PlayerMetadata__subTitle, so the word "subtitle" in a CSS class is not
      // sufficient evidence that the node is a caption.
      if (looksLikeMediaMetadata(text) || looksLikePlayerUiMetadataElement(el)) continue;

      const info = captionCandidateScore(el, rect, vr, text, now);
      const signature = captionElementSignature(el);
      if (requiredSignature && signature !== requiredSignature && el !== liveTrustedCaptionElement) continue;

      const plausibleGeometry = plausibleCaptionGeometry(info, rect, vr);
      const explicitCaption = hasExplicitCaptionSemantics(el);

      // Generic accessibility live regions are common in streaming sites and often contain
      // unrelated announcements. They need fresh mutation evidence and caption-like geometry.
      if (!info.strong) {
        if (!info.ariaLive || !info.recentMutation || !plausibleGeometry) continue;
        if (rect.width < vr.width * 0.08 || rect.height < 10) continue;
      }
      if (info.score < (info.strong ? 7 : 10)) continue;

      const activity = noteCaptionSignature(signature, text, now);
      candidates.push({
        el,
        signature,
        text,
        score: info.score,
        strong: info.strong,
        explicitCaption,
        plausibleGeometry,
        ariaLive: info.ariaLive,
        recentMutation: info.recentMutation,
        mutationAt: info.mutationAt,
        changes: Number(activity.changes || 0),
        lastChangeAt: Number(activity.lastChangeAt || 0),
        area: rect.width * rect.height
      });
    }

    candidates.sort((a, b) =>
      Number(b.signature === requiredSignature) - Number(a.signature === requiredSignature) ||
      Number(b.recentMutation) - Number(a.recentMutation) ||
      Number(b.strong) - Number(a.strong) ||
      b.changes - a.changes ||
      b.score - a.score ||
      a.area - b.area ||
      a.text.length - b.text.length
    );
    if (!candidates.length) return null;
    const best = candidates[0];
    best.text = best.text.replace(/(?:^|\n)(CC|Subtitles?|Captions?)\s*(?:On|Off)?$/gim, '').trim();
    return best.text ? best : null;
  }

  function findVisibleCaptionText(video) {
    return findVisibleCaptionCandidate(video)?.text || '';
  }

  function liveCaptionDiscoveryForVideo(video) {
    // The popup must detect caption availability BEFORE Live has been started.
    // observedDomCaption is populated by the running Live loop, so using only that
    // state creates a false "Not detected" result even when the player is displaying
    // real captions. Use the same screened DOM detector that Live translation uses.
    const recentObserved = Boolean(observedDomCaption && Date.now() - observedDomCaptionAt < 1200);
    const candidate = video ? findVisibleCaptionCandidate(video) : null;
    const credible = Boolean(candidate?.plausibleGeometry &&
      (candidate.strong || candidate.explicitCaption || (candidate.ariaLive && candidate.recentMutation)));
    const sample = credible ? flattenOverlayCueText(candidate.text) :
      (recentObserved ? flattenOverlayCueText(observedDomCaption) : '');
    return { visible: Boolean(sample), sample: sample.slice(0, 180) };
  }

  async function maybeTranslateLiveCaption(video) {
    const now = Date.now();
    if (now - lastDomProbeAt < 220) return;
    lastDomProbeAt = now;

    // Once a genuine caption source has been identified, never jump to another DOM node
    // simply because the real caption temporarily disappeared. This is the key protection
    // against stale streaming-service UI/accessibility text appearing during silence.
    let candidate = findVisibleCaptionCandidate(video, liveConfig?.enabled && liveTrustedCaptionSignature ? liveTrustedCaptionSignature : '');
    const stableSdkRenderer = Boolean(liveConfig?.enabled && (
      document.querySelector('.atvwebplayersdk-captions-text') ||
      liveTrustedCaptionSignature === 'sdk:atvwebplayersdk-captions-text' ||
      liveTrustedCaptionSignature === 'prime:atvwebplayersdk-captions-text'));
    if (stableSdkRenderer) {
      // A stable SDK caption root is stronger evidence than changing descendant IDs/classes.
      // Never fall back to unrelated DOM text when this renderer temporarily has no cue.
      const sdkCue = [...document.querySelectorAll('.atvwebplayersdk-captions-text')]
        .filter(el => el instanceof Element && el.isConnected && !looksLikeCaptionControlUiElement(el))
        .map(el => ({ el, rect: visibleRect(el), text: flattenOverlayCueText(renderedCaptionText(el)) }))
        .filter(item => item.rect && item.text)
        .sort((a,b) => b.rect.width * b.rect.height - a.rect.width * a.rect.height)[0];
      if (sdkCue) {
        const stableRoot = sdkCue.el;
        candidate = {
          el: stableRoot, text: sdkCue.text, signature: 'sdk:atvwebplayersdk-captions-text',
          explicitCaption: true, plausibleGeometry: true, strong: true,
          recentMutation: true, changes: 1, lastChangeAt: now
        };
      } else candidate = null;
    }

    // While we are still learning the source, scan normally so the popup can report a sample.
    if (!candidate && !stableSdkRenderer && (!liveConfig?.enabled || !liveTrustedCaptionSignature)) {
      candidate = findVisibleCaptionCandidate(video);
    }

    let text = flattenOverlayCueText(candidate?.text || '');
    const primeTimedMatch = text && liveConfig?.enabled
      ? findPrimeTimedCue(text, video) : null;
    if (liveConfig?.enabled && text) {
      const currentTime = Number(video.currentTime);
      const oldCueExpired = livePrimeTimedCue &&
        primeCaptionKey(text) === livePrimeTimedCue.key &&
        (video.currentSrc || video.src || '') === livePrimeTimedCue.mediaSrc &&
        Number.isFinite(currentTime) && currentTime >= livePrimeTimedCue.end;
      // A player can leave the last span mounted beyond the TTML end. Do not re-accept
      // that stale text merely because its DOM node is still present.
      if (Number.isFinite(currentTime) &&
          ((primeTimedMatch && currentTime >= primeTimedMatch.end) ||
           (oldCueExpired && !(primeTimedMatch && currentTime < primeTimedMatch.end)))) {
        text = '';
      }
    }

    if (text) {
      observedDomCaption = text;
      observedDomCaptionAt = now;
      const geometry = renderedCaptionGeometry(candidate?.el, text, video);
      observedDomCaptionLineCount = geometry.lineCount;
      observedDomCaptionBounds = geometry.bounds;
    } else if (now - observedDomCaptionAt > liveCueGapMs()) {
      observedDomCaption = '';
      observedDomCaptionLineCount = 0;
      observedDomCaptionBounds = null;
    }

    if (!liveConfig?.enabled) return;

    if (!text) {
      if (!liveCaptionEndedAt) liveCaptionEndedAt = now;
      if (!isLiveCaptionWithinBoundary(video)) {
        // A matched TTML end is exact in media time, including while paused or after a seek.
        // Without a reliable track, only a brief DOM replacement grace applies.
        if (liveOriginalText) {
          liveCaptionEnds++;
          liveCaptionLastEndReason = livePrimeTimedCue ? 'timed-track-end' : 'renderer-empty';
        }
        liveTranslatedText = '';
        liveTranslatedSourceText = '';
        liveOriginalText = '';
        livePrimeTimedCue = null;
        clearLiveNativeFallback();
      }
      return;
    }
    liveCaptionEndedAt = 0;

    if (!liveTrustedCaptionSignature) {
      const changedFromBaseline = !liveBaselineText || text !== liveBaselineText;
      const sameAsBaselineNode = Boolean(liveBaselineSignature && candidate?.signature === liveBaselineSignature);
      const recentHistory = Number(candidate?.changes || 0) >= 1 && now - Number(candidate?.lastChangeAt || 0) < 15000;

      // Trust behavior, not naming. An explicit caption container can qualify on its first
      // fresh line; a generic caption-like node has to demonstrate an actual text change.
      const provenCaption = Boolean(
        candidate?.plausibleGeometry &&
        !looksLikeMediaMetadata(text) &&
        (
          (candidate?.explicitCaption && candidate?.recentMutation) ||
          (sameAsBaselineNode && candidate?.recentMutation) ||
          recentHistory
        )
      );

      if (!changedFromBaseline || !provenCaption) return;
      liveTrustedCaptionSignature = candidate.signature || '';
      liveTrustedCaptionElement = candidate.el || null;
      liveSawFreshCaption = true;
      if (liveTrustedCaptionElement) concealOriginalCaptionElement(liveTrustedCaptionElement, video);
    }

    // A trusted source is allowed to change its text, but not its DOM identity. If its cue
    // disappears, the overlay is cleared rather than falling through to an unrelated node.
    if (liveTrustedCaptionSignature && candidate?.signature !== liveTrustedCaptionSignature && candidate?.el !== liveTrustedCaptionElement) return;
    if (candidate?.el) concealOriginalCaptionElement(candidate.el, video);

    // Preserve the trusted source immediately. Previously OpenSub waited for translation to
    // finish before storing the source; a brief YouTube DOM gap could clear livePendingText and
    // cause every eventual translation result to be discarded.
    const sourceChanged = text !== liveOriginalText;
    if (primeTimedMatch) {
      if (sourceChanged || !livePrimeTimedCue || livePrimeTimedCue.sourceKey !== primeTimedMatch.sourceKey) {
        primeTimedMatchCount++;
      }
      livePrimeTimedCue = primeTimedMatch;
    } else if (sourceChanged) {
      livePrimeTimedCue = null;
    }
    if (sourceChanged) {
      if (liveOriginalText) liveCaptionReplacements++;
      else liveCaptionStarts++;
    }
    liveOriginalText = text;
    liveLastSeenAt = now;
    if (sourceChanged && liveTranslatedSourceText !== text) {
      liveTranslatedText = '';
      liveTranslatedSourceText = '';
    }

    if (liveTranslatedSourceText === text && liveTranslatedText) return;
    // Do not overlap Translator.translate() calls. YouTube ASR captions can mutate several
    // times while one translation is still in flight; overlapping calls against one native
    // Translator instance make service failures much more likely. The next poll will pick up
    // the newest visible line after this request finishes.
    if (livePendingText) return;

    const requestedSourceLanguage = liveConfig.sourceLanguage || 'auto';
    const sourceLanguageHint = requestedSourceLanguage === 'auto'
      ? (normalizeLiveLanguageHint(liveConfig.sourceLanguageHint) || networkLiveSourceLanguageHint())
      : normalizeLiveLanguageHint(requestedSourceLanguage);
    if (requestedSourceLanguage === 'auto' && sourceLanguageHint) liveConfig.sourceLanguageHint = sourceLanguageHint;

    livePendingText = text;
    liveTranslationAttempts += 1;
    liveLastTranslationError = '';
    try {
      const result = await safeRuntimeSendMessage({
        type: 'opensub-live-translate',
        text,
        sourceLanguage: sourceLanguageHint || requestedSourceLanguage || 'auto',
        targetLanguage: liveConfig.targetLanguage || 'en'
      });
      if (!liveConfig?.enabled || livePendingText !== text) return;

      // Never revive a stale cue. A result is accepted only if the exact source text that
      // launched it is still the current managed source row and was seen recently.
      if (liveOriginalText !== text || !isLiveCaptionWithinBoundary(bestVideo())) return;

      if (result?.ok) {
        liveTranslatedSourceText = text;
        liveTranslatedText = result.text || text;
        liveTranslationSuccesses += 1;
        if (result.sourceLanguage && liveConfig.sourceLanguage === 'auto') liveConfig.detectedLanguage = result.sourceLanguage;
        captureLiveLearningSentence(text, liveTranslatedText,
          result.sourceLanguage || sourceLanguageHint || liveConfig.detectedLanguage || requestedSourceLanguage,
          liveConfig.targetLanguage || 'en');
      } else if (result?.error) {
        const stage = String(result.stage || '').trim();
        const resolved = String(result.sourceLanguage || sourceLanguageHint || '').trim();
        liveLastTranslationError = `${stage ? `${stage}: ` : ''}${String(result.error || '')}${resolved ? ` [${resolved}→${liveConfig.targetLanguage}]` : ''}`;
        recordRuntimeError('live-translation', liveLastTranslationError, {
          stage,
          sourceLanguage: resolved,
          targetLanguage: liveConfig.targetLanguage || ''
        });
        showLiveErrorOnce(`Live translation error: ${stage ? `${stage}: ` : ''}${result.error}`);
      }
    } catch (error) {
      liveLastTranslationError = String(error?.message || error || '');
      recordRuntimeError('live-translation-runtime', liveLastTranslationError, {
        extensionContextInvalidated: isExtensionContextInvalid(error)
      });
      if (isExtensionContextInvalid(error)) {
        // An old content script can survive in the page after the extension is reloaded, but its
        // chrome.runtime connection is permanently dead. Stop this live loop immediately rather
        // than retrying every 180 ms and repainting the same error forever.
        showLiveErrorOnce('OpenSub live translation stopped because the extension was reloaded. Refresh the page once to reconnect it.');
        stopLiveRuntimeState({ preserveLastError: true });
        return;
      }
      showLiveErrorOnce(`Live translation error: ${liveLastTranslationError}`);
    } finally {
      if (livePendingText === text) livePendingText = '';
    }
  }

  liveTranslationIntervalId = setInterval(() => {
    if (!liveConfig || runtimeContextDead) return;
    const video = bestVideo();
    if (video) maybeTranslateLiveCaption(video);
  }, 180);

  async function getTopContext() {
    try {
      return await safeRuntimeSendMessage({ type: 'opensub-context' });
    } catch (_) {
      return { tabUrl: location.href, frameUrl: location.href, frameId: 0 };
    }
  }

  async function loadBinding({ announce = false } = {}) {
    const serial=++bindingSerial;
    const context = await getTopContext();
    if(serial!==bindingSerial) return;
    const url = normalizeUrl(context?.tabUrl || location.href);
    topPageUrl = url;
    const data = await safeStorageGet([LIBRARY_KEY, GLOBAL_KEY]);
    if(serial!==bindingSerial) return;
    const global = { ...DEFAULT_GLOBAL, ...(data[GLOBAL_KEY] || {}) };
    if (currentGlobal.autoRun!==global.autoRun || currentGlobal.enabled!==global.enabled || currentGlobal.sourceLanguage!==global.sourceLanguage || currentGlobal.targetLanguage!==global.targetLanguage) {
      invalidateAutoRun();
    }
    currentGlobal = global;
    const library = data[LIBRARY_KEY] || {};
    const found = global.enabled ? library[url] : null;

    const needsProof=autoRunNeedsProof(found,global,url);
    entry = found && found.enabled !== false && (!needsProof || (manualAutoRunProof && manualAutoRunProof.updatedAt===found.updatedAt && sameAutoRunMedia(manualAutoRunProof.media,currentAutoRunMedia())) || (autoRunProof && found.autoRunSignature===autoRunProof && sameAutoRunMedia(autoRunRequest?.media,currentAutoRunMedia()))) ? found : null;
    sourceCues = entry?.sourceText ? parseSubtitleText(entry.sourceText) : [];
    translatedCues = entry?.translatedText ? parseSubtitleText(entry.translatedText) : [];
    cues = translatedCues.length ? translatedCues : sourceCues;
    lastCueIndex = -2;
    lastGeometry = '';
    lastStudyDisplay = { translated: '', source: '', rawTranslated: '', rawSource: '' };
    clearPausedCuePrime();
    closeVocabularyPanel();
    clearNativeFallback();
    if (!entry) restoreOriginalCaptionVisibility();
    if (!entry || !cues.length) hideOverlay();
    if (global.enabled && global.autoRun) {
      scheduleAutoRunNetworkScan(250);
      scheduleAutoRunHtml5Scan(650);
    }
    if (announce && entry && cues.length) showStatus(`OpenSub: ${cues.length} subtitle cues loaded`);
  }

  function resetLiveDiscovery({ keepRunning = true } = {}) {
    liveOriginalText = '';
    liveTranslatedText = '';
    liveTranslatedSourceText = '';
    livePendingText = '';
    liveLastSeenAt = 0;
    livePrimeTimedCue = null;
    liveTranslationAttempts = 0;
    liveTranslationSuccesses = 0;
    liveLastTranslationError = '';
    liveBaselineText = '';
    liveBaselineSignature = '';
    liveBaselineStrong = false;
    liveTrustedCaptionSignature = '';
    liveTrustedCaptionElement = null;
    liveSawFreshCaption = false;
    observedDomCaption = '';
    observedDomCaptionAt = 0;
    observedDomCaptionLineCount = 0;
    observedDomCaptionBounds = null;
    captionSignatureState.clear();
    clearLiveNativeFallback();
    if (liveConfig) liveConfig.detectedLanguage = '';
    if (!keepRunning) liveConfig = null;
    syncYouTubeLiveCaptionSuppression();
    syncLiveSdkCaptionSuppression();
    if (!entry || !cues.length) restoreOriginalCaptionVisibility();
  }

  function resetTransientCaptionSession({ keepLiveRunning = true, replayNetwork = false } = {}) {
    networkCandidates.length = 0;
    primeTimedTracks.length = 0;
    resetLiveDiscovery({ keepRunning: keepLiveRunning });
    if (replayNetwork) {
      try {
        window.postMessage({ source: 'opensub-network-probe-control', type: 'opensub-replay-current-captions' }, '*');
      } catch (_) {}
    }
  }

  function debugCaptionCandidates(video) {
    if (!video) return [];
    const vr = video.getBoundingClientRect();
    const now = Date.now();
    let nodes = [];
    try { nodes = [...document.querySelectorAll(CAPTION_SELECTOR)]; } catch (_) { return []; }
    const out = [];
    for (const el of nodes) {
      if (!(el instanceof HTMLElement)) continue;
      if (el.id?.startsWith('opensub-') || el.closest?.('#opensub-overlay-root')) continue;
      const rect = visibleRect(el);
      if (!rect || !intersects(rect, vr)) continue;
      const text = renderedCaptionText(el).replace(/\n{3,}/g, '\n\n');
      if (!text || text.length > 1200) continue;
      const info = captionCandidateScore(el, rect, vr, text, now);
      const signature = captionElementSignature(el);
      const activity = signature ? captionSignatureState.get(signature) : null;
      out.push({
        text: text.slice(0, 600),
        signature,
        tag: el.tagName,
        id: el.id || '',
        className: typeof el.className === 'string' ? el.className.slice(0, 500) : '',
        ariaLive: el.getAttribute?.('aria-live') || '',
        ariaLabel: el.getAttribute?.('aria-label') || '',
        dataTestId: el.getAttribute?.('data-testid') || '',
        explicitCaptionSemantics: hasExplicitCaptionSemantics(el),
        rejectedAsPlayerMetadata: looksLikePlayerUiMetadataElement(el),
        rejectedAsCaptionControlUi: looksLikeCaptionControlUiElement(el),
        score: info.score,
        strong: info.strong,
        recentMutation: info.recentMutation,
        mutationAgeMs: Number.isFinite(info.mutationAt) && info.mutationAt ? now - info.mutationAt : null,
        centered: info.centered,
        relativeY: info.relativeY,
        plausibleGeometry: plausibleCaptionGeometry(info, rect, vr),
        looksLikeMediaMetadata: looksLikeMediaMetadata(text),
        observedChanges: Number(activity?.changes || 0),
        lastChangeAgeMs: activity?.lastChangeAt ? now - Number(activity.lastChangeAt) : null,
        rect: { left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom, width: rect.width, height: rect.height }
      });
    }
    out.sort((a, b) => Number(b.recentMutation) - Number(a.recentMutation) || Number(b.explicitCaptionSemantics) - Number(a.explicitCaptionSemantics) || b.score - a.score);
    return out.slice(0, 40);
  }

  function debugVideoState() {
    return [...document.querySelectorAll('video')].map((video, videoIndex) => {
      const tracks = [...(video.textTracks || [])].map((track, trackIndex) => {
        let activeCues = [];
        let cuePreview = [];
        try { activeCues = [...(track.activeCues || [])].slice(0, 12).map(c => ({ start: c.startTime, end: c.endTime, text: String(c.text || '').slice(0, 500) })); } catch (_) {}
        try { cuePreview = [...(track.cues || [])].slice(0, 12).map(c => ({ start: c.startTime, end: c.endTime, text: String(c.text || '').slice(0, 500) })); } catch (_) {}
        return {
          trackIndex,
          label: track.label || '',
          language: track.language || '',
          kind: track.kind || '',
          mode: track.mode || '',
          cueCount: track.cues ? track.cues.length : null,
          activeCues,
          cuePreview
        };
      });
      return {
        videoIndex,
        currentSrc: String(video.currentSrc || ''),
        src: String(video.src || ''),
        poster: String(video.poster || ''),
        currentTime: Number(video.currentTime || 0),
        duration: Number.isFinite(Number(video.duration)) ? Number(video.duration) : null,
        paused: Boolean(video.paused),
        ended: Boolean(video.ended),
        readyState: Number(video.readyState || 0),
        tracks
      };
    });
  }

  chrome.storage.onChanged.addListener((changes, areaName) => {
    if (areaName === 'local' && (changes[LIBRARY_KEY] || changes[GLOBAL_KEY])) loadBinding({ announce: false });
  });

  chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    if (!message || typeof message !== 'object') return;

    if (message.type === 'opensub-debug-dump') {
      const video = bestVideo();
      const overlayRoot = document.getElementById('opensub-overlay-root');
      sendResponse({
        ok: true,
        frameUrl: location.href,
        topPageUrl,
        navigationSessionKey: navigationSessionKey(topPageUrl || location.href),
        currentGlobal: { ...currentGlobal },
        youtubeSuppression: {
          isYouTube: isYouTubeDocument(),
          cssArmed: Boolean(document.documentElement?.classList.contains('opensub-youtube-live-suppress'))
        },
        runtime: {
          hasEntry: Boolean(entry),
          autoRunVerified: Boolean(autoRunProof || manualAutoRunProof),
          autoRunSourceUrl: entry?.autoRunSourceUrl || '',
          autoRunSignature: entry?.autoRunSignature || '',
          entryTitle: entry?.title || '',
          entryUpdatedAt: entry?.updatedAt || '',
          sourceCueCount: sourceCues.length,
          translatedCueCount: translatedCues.length,
          liveActive: Boolean(liveConfig?.enabled),
          liveConfig: liveConfig ? { ...liveConfig } : null,
          liveOriginalText,
          liveTranslatedText,
          liveTranslatedSourceText,
          livePendingText,
          liveTranslationAttempts,
          liveTranslationSuccesses,
          liveLastTranslationError,
          liveErrorNoticeShown,
          activeOverlayMode: liveConfig?.enabled ? 'live' : (entry && cues.length ? 'saved' : 'none'),
          runtimeErrorLog: runtimeErrorLog.slice(-20),
          liveBaselineText,
          liveBaselineSignature,
          liveBaselineStrong,
          liveTrustedCaptionSignature,
          liveTrustedCaptionConnected: Boolean(liveTrustedCaptionElement?.isConnected),
          liveCueGapMs: liveCueGapMs(),
          liveCaptionEndedAt,
          liveCaptionStarts,
          liveCaptionEnds,
          liveCaptionReplacements,
          liveCaptionLastEndReason,
          primeCssSuppressionArmed: Boolean(document.documentElement?.classList.contains('opensub-live-sdk-suppress')),
          liveSdkRendererSuppressionArmed: Boolean(document.documentElement?.classList.contains('opensub-live-sdk-suppress')),
          primeTimedTrackCueCounts: primeTimedTracks.map(track => track.cues.length),
          liveTimedTrackCueCounts: primeTimedTracks.map(track => track.cues.length),
          primeTimedMatchCount,
          liveTimedMatchCount: primeTimedMatchCount,
          primeTimedCueStart: livePrimeTimedCue?.start ?? null,
          primeTimedCueEnd: livePrimeTimedCue?.end ?? null,
          primeTimedCueActive: Boolean(video && isLiveCaptionWithinBoundary(video) && livePrimeTimedCue),
          observedDomCaption,
          observedDomCaptionAgeMs: observedDomCaptionAt ? Date.now() - observedDomCaptionAt : null,
          networkCandidateCount: networkCandidates.length,
          overlayDisplay: overlayRoot ? getComputedStyle(overlayRoot).display : '',
          overlayFontSizeCss: overlayRoot?.style.getPropertyValue('--opensub-font-size') || '',
          overlayTranslationComputedFontSize: (() => {
            const el = document.getElementById('opensub-overlay-text');
            return el ? getComputedStyle(el).fontSize : '';
          })(),
          overlayVideoCssSize: video ? {
            width: video.getBoundingClientRect().width,
            height: video.getBoundingClientRect().height
          } : null,
          overlaySubtitleSizeFactor: subtitleSizeFactor(),
          vocabularyLookupDebug: lastVocabularyLookupDebug,
          vocabularyLookupHistory: vocabularyLookupHistory.slice(-24),
          studyInteraction: {
            ...studyInteraction,
            paused: Boolean(video?.paused),
            wordSpanCount: overlayRoot?.querySelectorAll('.opensub-study-word').length || 0,
            hoveredWord: cleanStudyWord(studyHoveredWord?.textContent || ''),
            pausedClass: Boolean(overlayRoot?.classList.contains('opensub-study-paused'))
          },
          overlayTranslationText: document.getElementById('opensub-overlay-text')?.textContent || '',
          overlaySourceText: document.getElementById('opensub-overlay-source')?.textContent || ''
        },
        networkCandidates: networkCandidates.map(item => ({
          id: item.id,
          url: item.url,
          contentType: item.contentType,
          format: item.format,
          via: item.via,
          size: item.size,
          capturedAt: item.capturedAt,
          sessionKey: item.sessionKey || '',
          textPreview: String(item.text || '').slice(0, 1200)
        })),
        videos: debugVideoState(),
        captionDomCandidates: debugCaptionCandidates(video)
      });
      return;
    }

    if (message.type === 'opensub-manual-subtitle-applied') {
      if (normalizeUrl(message.pageUrl)===normalizeUrl(topPageUrl || location.href) && bestVideo() && message.updatedAt) {
        invalidateAutoRun(); manualAutoRunProof={updatedAt:message.updatedAt,media:currentAutoRunMedia()};
        document.documentElement?.setAttribute('data-opensub-manual-proof',message.updatedAt);
        sendResponse({ok:true});
      } else sendResponse({ok:false});
      return;
    }
    if (message.type === 'opensub-autorun-current') {
      sendResponse({current:autoRunRequest?.id===message.requestId && autoRunRequestCurrent(autoRunRequest)});
      return;
    }

    if (message.type === 'opensub-reload') {
      loadBinding({ announce: true }).then(() => sendResponse({ ok: true, url: topPageUrl, cues: cues.length }));
      return true;
    }

    if (message.type === 'opensub-frame-status' || message.type === 'opensub-frame-inspect') {
      const video = bestVideo();
      const rect = video?.getBoundingClientRect();
      const captionDiscovery = liveCaptionDiscoveryForVideo(video);
      sendResponse({
        frameUrl: location.href,
        hasVideo: Boolean(video),
        area: rect ? Math.round(rect.width * rect.height) : 0,
        playing: Boolean(video && !video.paused && !video.ended),
        cueCount: cues.length,
        networkCandidates: networkCandidates
          .filter(item => item.sessionKey === navigationSessionKey(location.href))
          .map(item => ({
            id: item.id,
            url: item.url,
            contentType: item.contentType,
            format: item.format,
            via: item.via,
            size: item.size,
            capturedAt: item.capturedAt
          })),
        domCaptionVisible: captionDiscovery.visible,
        domCaptionSample: captionDiscovery.sample,
        liveActive: Boolean(liveConfig?.enabled),
        liveSourceLanguage: liveConfig?.sourceLanguage || '',
        liveDetectedLanguage: liveConfig?.detectedLanguage || '',
        liveTargetLanguage: liveConfig?.targetLanguage || ''
      });
      return;
    }

    if (message.type === 'opensub-get-network-candidate') {
      const sessionKey = navigationSessionKey(location.href);
      const item = networkCandidates.find(candidate => candidate.id === message.id && candidate.sessionKey === sessionKey);
      sendResponse(item ? { ok: true, ...item } : { ok: false, error: 'That captured resource is no longer part of the current page session. Play the video with subtitles on and retry.' });
      return;
    }

    if (message.type === 'opensub-reset-caption-session') {
      // Opening the popup starts a fresh discovery pass without deleting saved subtitles.
      // Keep Live enabled if it was running, but force it to qualify the source again.
      resetTransientCaptionSession({ keepLiveRunning: true, replayNetwork: true });
      safeRuntimeSendMessage({ type: 'opensub-reset-live-language' }).catch(() => {});
      sendResponse({ ok: true });
      return;
    }

    if (message.type === 'opensub-start-live') {
      invalidateAutoRun();
      // Live owns the visible overlay exclusively. The popup also disables any persisted saved
      // entry before sending this message; clear the in-memory saved renderer here as a second
      // line of defense against races between storage propagation and the Start click.
      entry = null;
      cues = [];
      sourceCues = [];
      translatedCues = [];
      clearNativeFallback();
      liveErrorNoticeShown = false;
      liveConfig = {
        enabled: true,
        sourceLanguage: message.sourceLanguage || 'auto',
        sourceLanguageHint: normalizeLiveLanguageHint(message.sourceLanguageHint) || networkLiveSourceLanguageHint(),
        targetLanguage: message.targetLanguage || 'en',
        detectedLanguage: ''
      };
      liveOriginalText = '';
      liveTranslatedText = '';
      liveTranslatedSourceText = '';
      livePendingText = '';
      liveLastSeenAt = 0;
      liveTranslationAttempts = 0;
      liveTranslationSuccesses = 0;
      liveLastTranslationError = '';
      const baselineCandidate = findVisibleCaptionCandidate(bestVideo());
      liveBaselineText = baselineCandidate?.text || '';
      liveBaselineSignature = baselineCandidate?.signature || '';
      liveBaselineStrong = Boolean(baselineCandidate?.strong);
      liveTrustedCaptionSignature = '';
      liveTrustedCaptionElement = null;
      liveSawFreshCaption = !liveBaselineText;
      liveCaptionEndedAt = 0;
      syncYouTubeLiveCaptionSuppression();
      syncLiveSdkCaptionSuppression();
      safeRuntimeSendMessage({ type: 'opensub-reset-live-language' }).catch(() => {});
      showStatus(`OpenSub live translation: ${liveConfig.sourceLanguage} → ${liveConfig.targetLanguage}`);
      sendResponse({ ok: true });
      return;
    }

    if (message.type === 'opensub-stop-live') {
      stopLiveRuntimeState();
      liveTranslationAttempts = 0;
      liveTranslationSuccesses = 0;
      liveErrorNoticeShown = false;
      // Mode switches use silent:true so changing from Live -> cached/downloaded subtitles does
      // not leave a transient "stopped" toast over the newly selected track.
      if (!message.silent) showStatus('OpenSub live translation stopped');
      sendResponse({ ok: true });
      return;
    }

  });

  document.addEventListener('loadedmetadata', () => { scheduleAutoRunHtml5Scan(500); scheduleAutoRunNetworkScan(500); }, true);
  document.addEventListener('canplay', () => scheduleAutoRunHtml5Scan(700), true);

  document.addEventListener('fullscreenchange', () => {
    lastGeometry = '';
    closeVocabularyPanel();
    const video = bestVideo();
    if (!document.fullscreenElement) moveUiToHost(getDocumentHost());
    else if (video) {
      const fsHost = fullscreenWrapperFor(video);
      if (fsHost && fsHost !== video) moveUiToHost(fsHost);
    }
  }, true);

  let lastObservedLocationHref = location.href;
  contextWatchIntervalId = setInterval(async () => {
    if (runtimeContextDead) return;
    const rawHref = location.href;
    if (rawHref === lastObservedLocationHref && !(window.top!==window && (autoRunRequest || manualAutoRunProof))) return;
    lastObservedLocationHref = rawHref;
    const now = Date.now();
    if (now - lastContextCheck < 500) return;
    lastContextCheck = now;
    const context = await getTopContext();
    if (runtimeContextDead) return;
    const next = normalizeUrl(context?.tabUrl || rawHref);
    if (!next || next === topPageUrl) return;

    const oldSession = navigationSessionKey(topPageUrl || rawHref);
    const nextSession = navigationSessionKey(next);
    if (nextSession !== oldSession) {
      // SPA navigation/new video: clear only volatile caption discovery state before rebinding.
      // Saved subtitles and global preferences are untouched.
      invalidateAutoRun(); entry=null; cues=[]; sourceCues=[]; translatedCues=[]; hideOverlay();
      resetTransientCaptionSession({ keepLiveRunning: false, replayNetwork: true });
      await loadBinding({ announce: false });
    } else {
      // Incidental URL parameters (for example a YouTube time offset) do not define a new
      // caption session and must not stop Live translation.
      topPageUrl = next;
    }
  }, 1200);

  // There is deliberately no vocabulary prewarm timer in this page. Background/offscreen own
  // model warming and subtitle word-cache priming so extension reloads cannot leave a stale page
  // timer repeatedly calling an invalidated chrome.runtime connection.
  vocabularyPrewarmIntervalId = 0;

  loadBinding({ announce: false });
  if (!rafId) rafId = requestAnimationFrame(render);
})();
