'use strict';

const LIBRARY_KEY = 'openSubLibrary';
const GLOBAL_KEY = 'openSubGlobal';
const SITE_TIMING_KEY = 'openSubSiteTiming';

function isExtensionContextInvalid(error) {
  const message = String(error?.message || error || '');
  return /extension context invalidated|context invalidated/i.test(message);
}

async function safeStorageGet(keys) {
  if (!globalThis.chrome?.runtime?.id || !chrome.storage?.local) return {};
  try {
    return await chrome.storage.local.get(keys);
  } catch (error) {
    if (isExtensionContextInvalid(error)) return {};
    throw error;
  }
}

const LANGUAGES = [
  ['auto', 'Auto-detect'],
  ['ar', 'Arabic'], ['bg', 'Bulgarian'], ['bn', 'Bengali'], ['cs', 'Czech'], ['da', 'Danish'],
  ['de', 'German'], ['el', 'Greek'], ['en', 'English'], ['es', 'Spanish'], ['fi', 'Finnish'], ['fr', 'French'],
  ['he', 'Hebrew'], ['hi', 'Hindi'], ['hr', 'Croatian'], ['hu', 'Hungarian'],
  ['id', 'Indonesian'], ['it', 'Italian'], ['ja', 'Japanese'], ['kn', 'Kannada'], ['ko', 'Korean'],
  ['lt', 'Lithuanian'],
  ['mr', 'Marathi'], ['nl', 'Dutch'],
  ['no', 'Norwegian'], ['pl', 'Polish'], ['pt', 'Portuguese'], ['ro', 'Romanian'], ['ru', 'Russian'], ['sk', 'Slovak'],
  ['sl', 'Slovenian'], ['sv', 'Swedish'], ['ta', 'Tamil'], ['te', 'Telugu'], ['th', 'Thai'], ['tr', 'Turkish'],
  ['uk', 'Ukrainian'], ['vi', 'Vietnamese'], ['zh', 'Chinese (Simplified)'], ['zh-Hant', 'Chinese (Traditional)']
];

let currentTab = null;
let pageKey = '';
let library = {};
let globalSettings = { enabled: true, autoRun: false, subtitleSize: 'medium', hideOriginalCaptions: false, hideTranslationCaptions: false, sourceMode: 'html5', sourceLanguage: 'auto', targetLanguage: 'en' };
let sourceCues = [];
let sourceText = '';
let sourceFileName = '';
// Sentence-aware batching is deliberately limited to complete file/network subtitle sources.
// Live DOM captions and rolling/replaced HTML5 tracks keep their low-latency cue-by-cue paths.
let sourceInputKind = 'none'; // none | file | opensubtitles | network | html5
let sourceTimingScope = 'none'; // none | cached-page | independent | legacy-unknown
let translationMethod = 'chrome';
let providedTranslationCues = [];
let providedTranslationText = '';
let providedTranslationFileName = '';
let providedTranslationAlignment = null;
let siteTimingProfiles = {};
let detectedTracks = [];
let detectedNetwork = [];
let frameInfo = [];
let bestFrameId = 0;
let busy = false;
let liveActive = false;
let selectedSourceMode = 'html5';
let loadedDetectedSelection = '';
let detectedSelectionWasManual = false;
let autoDetectedSelection = '';
let websiteSourceSnapshot = null;
let uploadedSourceSnapshot = null;
let openSubtitlesSourceSnapshot = null;
let openSubtitlesResults = [];
let openSubtitlesApiStatusCache = null;
let openSubtitlesBusy = false;
let batchSubtitleFiles = [];
let batchTranslatedSubtitleFiles = [];
let uploadWorkspaceMode = 'single';
let batchTranslationMethod = 'chrome';
let batchOutputMode = 'dual'; // dual | translation; chosen before Chrome batch translation starts
let batchPairWarning = '';
let batchBusy = false;
let selectionLoadSerial = 0;
let detectedVideoCount = 0;
let detectedLiveCaptionVisible = false;

function normalizeUrl(raw) {
  try {
    const u = new URL(raw);
    u.hash = '';
    return u.href;
  } catch (_) {
    return String(raw || '').split('#')[0];
  }
}

function cleanTitle(title) {
  return String(title || 'Video page').replace(/\s+-\s+Google Chrome$/i, '').trim();
}

function isPlutoPage() {
  try {
    const host = new URL(currentTab?.url || '').hostname.toLowerCase();
    return host === 'pluto.tv' || host.endsWith('.pluto.tv');
  } catch (_) {
    return false;
  }
}

function isPlutoUrl(raw) {
  try {
    const host = new URL(raw || '').hostname.toLowerCase();
    return host === 'pluto.tv' || host.endsWith('.pluto.tv');
  } catch (_) {
    return false;
  }
}

function isMissingRuntimeReceiver(error) {
  const message = String(error?.message || error || '');
  return /receiving end does not exist|could not establish connection/i.test(message);
}

function waitMs(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

async function pingOpenSubRuntime(frameId) {
  try {
    const result = await chrome.tabs.sendMessage(
      currentTab.id,
      { type: 'opensub-frame-inspect' },
      { frameId }
    );
    return { ok: true, result };
  } catch (error) {
    return { ok: false, error };
  }
}

async function injectOpenSubRuntime(frameId, frameUrl = '') {
  if (!currentTab?.id) return false;

  // A tab that was already open when the extension was reloaded can keep the old page while
  // losing its extension message receiver. Reinstall the exact same runtime into that frame;
  // do not reload or alter the site's player state.
  try {
    try {
      await chrome.scripting.insertCSS({
        target: { tabId: currentTab.id, frameIds: [frameId] },
        files: ['content.css']
      });
    } catch (_) {}

    const isolatedFiles = ['content.js', 'rolling_tracks.js', 'caption_guard.js', 'subtitle_discovery.js'];
    if (isPlutoUrl(frameUrl || currentTab.url)) isolatedFiles.push('pluto_shaka.js');

    await chrome.scripting.executeScript({
      target: { tabId: currentTab.id, frameIds: [frameId] },
      files: isolatedFiles
    });

    // Restore the MAIN-world subtitle network observer too. It is internally idempotent, so
    // a surviving probe from the old extension instance will simply ignore this reinjection.
    try {
      await chrome.scripting.executeScript({
        target: { tabId: currentTab.id, frameIds: [frameId] },
        files: ['page_probe.js'],
        world: 'MAIN'
      });
    } catch (_) {}

    await waitMs(160);
    const ping = await pingOpenSubRuntime(frameId);
    if (!ping.ok) return false;

    // Ask any surviving/new MAIN-world probe to replay caption responses from this exact page
    // session so recovery does not unnecessarily lose already-captured subtitle resources.
    try {
      await chrome.tabs.sendMessage(
        currentTab.id,
        { type: 'opensub-reset-caption-session' },
        { frameId }
      );
    } catch (_) {}
    return true;
  } catch (_) {
    return false;
  }
}

async function ensureOpenSubRuntime() {
  if (!currentTab?.id) return 0;
  let frames = [];
  try {
    frames = await chrome.scripting.executeScript({
      target: { tabId: currentTab.id, allFrames: true },
      func: () => ({
        frameUrl: location.href,
        hasVideo: Boolean(document.querySelector('video'))
      })
    });
  } catch (_) {
    return 0;
  }

  // Heal the top document and any frame actually hosting video. Avoid touching unrelated ad,
  // login, and analytics frames merely because they share the tab.
  const targets = frames.filter(item => item.frameId === 0 || item.result?.hasVideo);
  let recovered = 0;
  for (const item of targets) {
    let ping = await pingOpenSubRuntime(item.frameId);
    if (ping.ok) continue;
    if (!isMissingRuntimeReceiver(ping.error)) continue;

    // Content scripts can still be finishing document_start on a freshly navigated page. Give
    // them one short grace period before concluding this is genuinely a stale extension tab.
    await waitMs(140);
    ping = await pingOpenSubRuntime(item.frameId);
    if (ping.ok) continue;
    if (!isMissingRuntimeReceiver(ping.error)) continue;

    if (await injectOpenSubRuntime(item.frameId, item.result?.frameUrl || '')) recovered++;
  }

  if (recovered) await waitMs(180);
  return recovered;
}

async function startPlutoDynamicWatcher(sourceLanguage, targetLanguage) {
  if (!isPlutoPage()) return { ok: false, skipped: true };
  const match = String(loadedDetectedSelection || '').match(/^html5:(\d+)$/);
  if (!match) return { ok: false, skipped: true };
  const trackInfo = detectedTracks[Number(match[1])];
  if (!trackInfo) return { ok: false, skipped: true };
  try {
    const result = await chrome.tabs.sendMessage(currentTab.id, {
      type: 'opensub-pluto-start-track',
      binding: {
        pageUrl: pageKey,
        videoIndex: trackInfo.videoIndex,
        trackIndex: trackInfo.trackIndex,
        label: trackInfo.label || '',
        language: trackInfo.language || '',
        kind: trackInfo.kind || '',
        sourceLanguage: sourceLanguage || 'auto',
        targetLanguage: targetLanguage || 'en'
      }
    }, { frameId: trackInfo.frameId });
    return result || { ok: false };
  } catch (error) {
    return { ok: false, error: error?.message || String(error) };
  }
}

async function rollingFrameIds() {
  if (!currentTab?.id) return [];
  try {
    const results = await chrome.scripting.executeScript({
      target: { tabId: currentTab.id, allFrames: true },
      func: () => location.href
    });
    return [...new Set(results.map(result => result.frameId).filter(Number.isInteger))];
  } catch (_) {
    return [];
  }
}

async function stopUniversalRollingWatchers({ forget = false } = {}) {
  const frameIds = await rollingFrameIds();
  await Promise.all(frameIds.map(frameId => chrome.tabs.sendMessage(
    currentTab.id,
    { type: 'opensub-rolling-stop-track', forget },
    { frameId }
  ).catch(() => null)));
}

async function startUniversalRollingWatcher(sourceLanguage, targetLanguage = '') {
  // Pluto already has its proven Shaka-specific rolling watcher plus original-caption
  // suppression. Every other explicitly selected HTML5 caption/subtitle track uses this
  // universal watcher.
  if (isPlutoPage()) return { ok: false, skipped: true, reason: 'pluto-specialized' };
  const match = String(loadedDetectedSelection || '').match(/^html5:(\d+)$/);
  if (!match) return { ok: false, skipped: true, reason: 'not-html5' };
  const trackInfo = detectedTracks[Number(match[1])];
  if (!trackInfo) return { ok: false, skipped: true, reason: 'track-missing' };
  try {
    // Stop a watcher that may still be running in a different frame from an earlier source
    // selection, but keep the persisted binding until the new one successfully starts.
    await stopUniversalRollingWatchers({ forget: false });
    const result = await chrome.tabs.sendMessage(currentTab.id, {
      type: 'opensub-rolling-start-track',
      binding: {
        pageUrl: pageKey,
        videoIndex: trackInfo.videoIndex,
        trackIndex: trackInfo.trackIndex,
        label: trackInfo.label || '',
        language: trackInfo.language || '',
        kind: trackInfo.kind || '',
        sourceLanguage: sourceLanguage || 'auto',
        targetLanguage: targetLanguage || '',
        sourceFileName: sourceFileName || `${trackInfo.label || 'site-subtitles'}.srt`
      }
    }, { frameId: trackInfo.frameId });
    return result || { ok: false };
  } catch (error) {
    return { ok: false, error: error?.message || String(error) };
  }
}


async function stopPlutoDynamicWatchers({ forget = false } = {}) {
  if (!currentTab?.id) return;
  const frameIds = await rollingFrameIds();
  await Promise.all(frameIds.map(frameId => chrome.tabs.sendMessage(
    currentTab.id,
    { type: 'opensub-pluto-stop-track', forget },
    { frameId }
  ).catch(() => null)));
}

async function stopLiveTranslationEverywhere({ silent = true } = {}) {
  if (!currentTab?.id) return;
  const frameIds = await rollingFrameIds();
  const targets = frameIds.length ? frameIds : [bestFrameId || 0];
  await Promise.all([...new Set(targets)].map(frameId => chrome.tabs.sendMessage(
    currentTab.id,
    { type: 'opensub-stop-live', silent },
    { frameId }
  ).catch(() => null)));
  liveActive = false;
  const start = document.getElementById('startLive');
  const stop = document.getElementById('stopLive');
  if (start) start.disabled = false;
  if (stop) stop.disabled = true;
}

async function activateExclusiveSavedOverlayMode() {
  // Cached/uploaded/OpenSubtitles tracks share one complete-track renderer. Before activating it,
  // stop every live or rolling renderer that could still own the same page. A subsequently
  // selected HTML5 source can start a fresh rolling watcher after createEntry() succeeds.
  await stopLiveTranslationEverywhere({ silent: true });
  await stopUniversalRollingWatchers({ forget: true });
  await stopPlutoDynamicWatchers({ forget: true });
}

async function suspendSavedOverlayForLive() {
  // Live translation owns the overlay exclusively. Preserve the cached entry itself but disable
  // it while Live is active so the content script cannot fall back to it between live captions.
  await stopUniversalRollingWatchers({ forget: true });
  await stopPlutoDynamicWatchers({ forget: true });
  const saved = library[pageKey];
  const wasEnabled = Boolean(saved && saved.enabled !== false);
  if (saved && wasEnabled) {
    saved.enabled = false;
    await saveLibrary();
    renderSavedEntry();
    await notifyTab();
  }
  return { saved, wasEnabled };
}

async function restoreSavedOverlayAfterFailedLiveStart(state) {
  if (!state?.saved || !state.wasEnabled || !library[pageKey]) return;
  library[pageKey].enabled = true;
  await saveLibrary();
  renderSavedEntry();
  await notifyTab();
}

function parseTimestamp(value) {
  const text = String(value || '').trim().replace(',', '.');
  let m = text.match(/^(\d+):(\d{2}):(\d{2})\.(\d{1,3})$/);
  if (m) return Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]) + Number(`0.${m[4].padEnd(3, '0')}`);
  m = text.match(/^(\d{1,2}):(\d{2})\.(\d{1,3})$/);
  if (m) return Number(m[1]) * 60 + Number(m[2]) + Number(`0.${m[3].padEnd(3, '0')}`);
  return null;
}

function parseFlexibleTime(value, keyHint = '') {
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

function cleanSubtitleText(text) {
  const holder = document.createElement('textarea');
  holder.innerHTML = String(text || '').replace(/<br\s*\/?>/gi, '\n').replace(/<[^>]*>/g, '');
  return holder.value.replace(/\u200b/g, '').replace(/\n{3,}/g, '\n\n').trim();
}

function flattenSubtitleCueText(text) {
  return cleanSubtitleText(text)
    .replace(/\s*\n+\s*/g, ' ')
    .replace(/[ \t]{2,}/g, ' ')
    .trim();
}

function normalizeSubtitleCueList(cues) {
  const normalized = [];
  for (const cue of cues || []) {
    const start = Number(cue?.start);
    const end = Number(cue?.end);
    const text = flattenSubtitleCueText(cue?.text || '');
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

function parseSrtVtt(input) {
  const normalized = String(input || '').replace(/^\uFEFF/, '').replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  const blocks = normalized.split(/\n{2,}/);
  const cues = [];
  for (const block of blocks) {
    const lines = block.split('\n').map(line => line.trimEnd());
    const timeIndex = lines.findIndex(line => line.includes('-->'));
    if (timeIndex < 0) continue;
    const m = lines[timeIndex].match(/\s*((?:\d+:)?\d{1,2}:\d{2}[,.]\d{1,3})\s*-->\s*((?:\d+:)?\d{1,2}:\d{2}[,.]\d{1,3})/);
    if (!m) continue;
    const start = parseTimestamp(m[1]);
    const end = parseTimestamp(m[2]);
    if (start === null || end === null || end < start) continue;
    const text = cleanSubtitleText(lines.slice(timeIndex + 1).join('\n'));
    if (!text || /^NOTE(?:\s|$)/i.test(text)) continue;
    cues.push({ start, end, text });
  }
  cues.sort((a, b) => a.start - b.start);
  return normalizeSubtitleCueList(cues);
}

function parseTtml(input) {
  const parser = new DOMParser();
  const doc = parser.parseFromString(String(input || ''), 'application/xml');
  if (doc.querySelector('parsererror')) return [];

  // EBU-TT-D (used by ARD/KiKA and other European broadcasters) is TTML with namespace
  // prefixes such as <tt:tt>, <tt:p>, <tt:span> and <tt:br>. Query by localName so both
  // prefixed and unprefixed TTML work identically.
  const root = doc.documentElement;
  const frameRate = Number(root?.getAttributeNS?.('http://www.w3.org/ns/ttml#parameter', 'frameRate') || root?.getAttribute?.('ttp:frameRate') || 30) || 30;
  const tickRate = Number(root?.getAttributeNS?.('http://www.w3.org/ns/ttml#parameter', 'tickRate') || root?.getAttribute?.('ttp:tickRate') || 0) || 0;

  function ttmlTime(value) {
    if (value === null || value === undefined || value === '') return null;
    const raw = String(value).trim();
    if (!raw) return null;
    let m = raw.match(/^(\d+):(\d{2}):(\d{2}):(\d{1,3})(?:\.(\d+))?$/);
    if (m) {
      const frames = Number(m[4]) + (m[5] ? Number(`0.${m[5]}`) : 0);
      return Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]) + frames / Math.max(1, frameRate);
    }
    m = raw.match(/^(-?\d+(?:\.\d+)?)f$/i);
    if (m) return Number(m[1]) / Math.max(1, frameRate);
    m = raw.match(/^(-?\d+(?:\.\d+)?)t$/i);
    if (m && tickRate > 0) return Number(m[1]) / tickRate;
    return parseFlexibleTime(raw);
  }

  function nodeText(node) {
    const parts = [];
    function walk(current) {
      for (const child of current?.childNodes || []) {
        if (child.nodeType === Node.TEXT_NODE || child.nodeType === Node.CDATA_SECTION_NODE) {
          parts.push(child.nodeValue || '');
        } else if (child.nodeType === Node.ELEMENT_NODE) {
          const local = String(child.localName || child.nodeName || '').toLowerCase().replace(/^.*:/, '');
          if (local === 'br') parts.push('\n');
          else walk(child);
        }
      }
    }
    walk(node);
    return cleanSubtitleText(parts.join('').replace(/[ \t]+\n/g, '\n').replace(/\n[ \t]+/g, '\n'));
  }

  const nodes = [...doc.getElementsByTagName('*')].filter(node => String(node.localName || '').toLowerCase() === 'p');
  const cues = [];
  for (const p of nodes) {
    const beginRaw = p.getAttribute('begin');
    const endRaw = p.getAttribute('end');
    const durRaw = p.getAttribute('dur');
    const start = ttmlTime(beginRaw);
    let end = ttmlTime(endRaw);
    const dur = ttmlTime(durRaw);
    if (end === null && start !== null && dur !== null) end = start + dur;
    if (start === null || end === null || end < start) continue;
    const text = nodeText(p);
    if (text) cues.push({ start, end, text });
  }
  cues.sort((a, b) => a.start - b.start);
  return normalizeSubtitleCueList(cues);
}

function parseSami(input) {
  const text = String(input || '');
  const matches = [...text.matchAll(/<sync\b[^>]*\bstart\s*=\s*["']?(\d+)["']?[^>]*>([\s\S]*?)(?=<sync\b|$)/ig)];
  const cues = [];
  for (let i = 0; i < matches.length; i++) {
    const start = Number(matches[i][1]) / 1000;
    const next = matches[i + 1] ? Number(matches[i + 1][1]) / 1000 : start + 4;
    const body = matches[i][2].replace(/<br\s*\/?>/gi, '\n');
    const caption = cleanSubtitleText(body).replace(/&nbsp;/gi, ' ').trim();
    if (caption) cues.push({ start, end: Math.max(start + 0.1, next), text: caption });
  }
  return normalizeSubtitleCueList(cues);
}

function jsonText(obj) {
  if (!obj || typeof obj !== 'object') return '';
  if (Array.isArray(obj.segs)) return cleanSubtitleText(obj.segs.map(s => s?.utf8 || s?.text || '').join(''));
  for (const key of ['text', 'caption', 'subtitle', 'content', 'payload', 'utf8', 'value']) {
    if (typeof obj[key] === 'string' && obj[key].trim()) return cleanSubtitleText(obj[key]);
  }
  return '';
}

function parseJsonCues(input) {
  let data;
  try { data = typeof input === 'string' ? JSON.parse(input) : input; } catch (_) { return []; }
  const cues = [];
  const seen = new Set();

  function add(start, end, text) {
    if (start === null || end === null || !text || end < start) return;
    const key = `${start.toFixed(3)}|${end.toFixed(3)}|${text}`;
    if (seen.has(key)) return;
    seen.add(key);
    cues.push({ start, end, text });
  }

  function visit(node) {
    if (!node || typeof node !== 'object') return;

    if (node.tStartMs !== undefined && (node.dDurationMs !== undefined || node.dDuration !== undefined)) {
      const start = parseFlexibleTime(node.tStartMs, 'tStartMs');
      const dur = parseFlexibleTime(node.dDurationMs ?? node.dDuration, node.dDurationMs !== undefined ? 'durationMs' : 'duration');
      add(start, start !== null && dur !== null ? start + dur : null, jsonText(node));
    } else {
      const startKeys = ['startTimeMs','startMs','start_time_ms','startTime','start_time','start','begin','from','offsetMs','offset'];
      const endKeys = ['endTimeMs','endMs','end_time_ms','endTime','end_time','end','to'];
      const durKeys = ['durationMs','duration_ms','dDurationMs','duration','dur'];
      const startKey = startKeys.find(k => node[k] !== undefined);
      const endKey = endKeys.find(k => node[k] !== undefined);
      const durKey = durKeys.find(k => node[k] !== undefined);
      if (startKey) {
        const start = parseFlexibleTime(node[startKey], startKey);
        let end = endKey ? parseFlexibleTime(node[endKey], endKey) : null;
        if (end === null && durKey && start !== null) {
          const dur = parseFlexibleTime(node[durKey], durKey);
          if (dur !== null) end = start + dur;
        }
        add(start, end, jsonText(node));
      }
    }

    if (Array.isArray(node)) {
      for (const item of node) visit(item);
    } else {
      for (const value of Object.values(node)) if (value && typeof value === 'object') visit(value);
    }
  }

  visit(data);
  cues.sort((a, b) => a.start - b.start);
  return normalizeSubtitleCueList(cues);
}

function parseUniversalSubtitle(input, meta = {}) {
  const text = String(input || '');
  let cues = parseSrtVtt(text);
  if (cues.length) return { cues, format: /WEBVTT/i.test(text.slice(0, 300)) ? 'WebVTT' : 'SRT' };

  if (/<(?:[a-z0-9_.-]+:)?tt(?:\s|>)/i.test(text) || /ttml|dfxp|ebu-?tt|ebutt|application\/xml/i.test(`${meta.url || ''} ${meta.contentType || ''} ${meta.format || ''}`)) {
    cues = parseTtml(text);
    if (cues.length) {
      const isEbu = /ebu-?tt|ebutt|EBU-TT-D/i.test(`${text.slice(0, 1200)} ${meta.url || ''} ${meta.format || ''}`);
      return { cues, format: isEbu ? 'EBU-TT-D / TTML' : 'TTML/DFXP' };
    }
  }

  if (/<sync\b/i.test(text) || /sami|\.smi/i.test(`${meta.url || ''} ${meta.format || ''}`)) {
    cues = parseSami(text);
    if (cues.length) return { cues, format: 'SAMI' };
  }

  if (/^[\s\r\n]*[\[{]/.test(text) || /json/i.test(`${meta.contentType || ''} ${meta.format || ''}`)) {
    cues = parseJsonCues(text);
    if (cues.length) return { cues, format: 'JSON timed text' };
  }

  if (/^#EXTM3U/m.test(text)) {
    throw new Error('This is an HLS playlist, not the caption text itself. Keep the site captions playing a little longer and Refresh detection; OpenSub is looking for the VTT/TTML caption segments referenced by this playlist.');
  }

  throw new Error('OpenSub captured this player resource, but could not recognize timed subtitle cues inside it yet.');
}

function srtTime(seconds) {
  const ms = Math.max(0, Math.round(Number(seconds || 0) * 1000));
  const h = Math.floor(ms / 3600000);
  const m = Math.floor((ms % 3600000) / 60000);
  const s = Math.floor((ms % 60000) / 1000);
  const r = ms % 1000;
  return `${String(h).padStart(2,'0')}:${String(m).padStart(2,'0')}:${String(s).padStart(2,'0')},${String(r).padStart(3,'0')}`;
}

function cuesToSrt(cues) {
  return cues.map((cue, i) => `${i + 1}\n${srtTime(cue.start)} --> ${srtTime(cue.end)}\n${cue.text}`).join('\n\n') + '\n';
}

// Cue alignment v2: keep source timing, preserve context only when the translated
// sentence can be partitioned with positive per-cue evidence. Never guess by length.
function independentSubtitleCue(text) {
  const value=String(text||'').trim();
  if (/^[♪♫\[(（【]/u.test(value) || /[♪♫]$/u.test(value)) return true;
  // Enumerations are independent units, not the beginning of an unfinished sentence.
  const items=value.split(/[,，、;；]/u).map(s=>s.trim()).filter(Boolean);
  return items.length>=3 && items.every(s=>s.length<=28 && s.split(/\s+/u).length<=3);
}
function cueAlignmentWords(text,locale) {
  const value=String(text||'').normalize('NFC');
  try {
    return [...new Intl.Segmenter(locale||undefined,{granularity:'word'}).segment(value)]
      .filter(x=>x.isWordLike).map(x=>({start:x.index,end:x.index+x.segment.length,key:x.segment.toLowerCase().normalize('NFKC')}));
  } catch (_) {
    return [...value.matchAll(/[\p{L}\p{M}\p{N}]+(?:['’][\p{L}\p{M}\p{N}]+)*/gu)]
      .map(x=>({start:x.index,end:x.index+x[0].length,key:x[0].toLowerCase().normalize('NFKC')}));
  }
}
function cueAlignedTranslation(cues, translation, hints, locale) {
  const text=String(translation||'').replace(/\s+/gu,' ').trim().normalize('NFC');
  const clean=hints.map(x=>String(x||'').replace(/\s+/gu,' ').trim().normalize('NFC'));
  const output=parts=>cues.map((cue,i)=>({start:cue.start,end:cue.end,text:parts[i]}));
  if (!cues.length) return [];
  if (cues.length===1) {
    if (!text && !clean[0]) throw Error('Empty subtitle translation');
    return output([text||clean[0]]);
  }
  if(clean.length!==cues.length || clean.some(x=>!x)) throw Error('Missing cue translation: refusing to guess subtitle alignment');
  const fallback=()=>output(clean);
  if (!text || cues.some(c=>independentSubtitleCue(c.text))) return fallback();
  const words=cueAlignmentWords(text,locale), keys=words.map(x=>x.key);
  const hk=clean.map(x=>cueAlignmentWords(x,locale).map(w=>w.key));
  const n=cues.length,m=keys.length;
  if(m<n || m>120 || n>8 || hk.some(x=>!x.length)) return fallback();
  // Downweight words shared by multiple hints (articles, auxiliaries, repeated words).
  const frequency=new Map();
  for(const hint of hk)for(const k of new Set(hint))frequency.set(k,(frequency.get(k)||0)+1);
  const weight=k=>1/Math.sqrt(frequency.get(k)||1);
  function similarity(a,b) {
    const counts=new Map();for(const k of b)counts.set(k,(counts.get(k)||0)+1);
    let common=0;for(const k of a){const c=counts.get(k)||0;if(c){common+=weight(k);counts.set(k,c-1);}}
    const total=a.reduce((s,k)=>s+weight(k),0)+b.reduce((s,k)=>s+weight(k),0);
    return total?2*common/total:0;
  }
  const dp=Array.from({length:n+1},()=>new Map());dp[0].set(0,{score:0,path:[],confidence:1});
  for(let i=0;i<n;i++)for(const [begin,prev] of dp[i]){
    for(let end=begin+1;end<=m-(n-i-1);end++){
      const match=similarity(keys.slice(begin,end),hk[i]);
      if(match<0.45)continue;
      const gap=end<m?text.slice(words[end-1].end,words[end].start):'';
      const punctuation=/[.!?…。！？;；,，、]/u.test(gap)?0.10:0;
      const score=prev.score+match+punctuation;
      if(!dp[i+1].has(end)||dp[i+1].get(end).score<score)dp[i+1].set(end,{score,path:[...prev.path,end],confidence:Math.min(prev.confidence,match)});
    }
  }
  const best=dp[n].get(m);
  if(!best || best.confidence<0.62 || best.score/n<0.78) return fallback();
  // Slice original string by word offsets, not normalized tokens; retain accents,
  // punctuation, spaces and the original writing system (including no-space scripts).
  const parts=[];let start=0;
  for(let i=0;i<n;i++){
    const end=i===n-1?text.length:words[best.path[i]].start;
    parts.push(text.slice(start,end).trim());start=end;
  }
  if(parts.some(x=>!x))return fallback();
  return output(parts);
}
async function translateCueGroup(group,translate,locale) {
  const cues=group.cues;
  if(cues.length===1){const text=String(await translate(cues[0].text)||'').trim();return cueAlignedTranslation(cues,text,[],locale);}
  const hints=[];
  // Sequential calls avoid racing model initialization and permit bounded model use.
  for(const cue of cues)hints.push(String(await translate(cue.text)||'').trim());
  let translated='';
  if(!cues.some(c=>independentSubtitleCue(c.text))){try{translated=String(await translate(group.text)||'').trim();}catch(_){}}
  return cueAlignedTranslation(cues,translated,hints,locale);
}


function getSiteKey(raw = currentTab?.url || '') {
  try {
    let host = new URL(raw).hostname.toLowerCase();
    if (host.startsWith('www.')) host = host.slice(4);
    return host;
  } catch (_) {
    return '';
  }
}

function timingObservationPageKey(raw = currentTab?.url || '') {
  try {
    const url = new URL(raw);
    url.hash = '';
    for (const key of [...url.searchParams.keys()]) {
      if (/^(?:t|start|time_continue|utm_.+|fbclid|gclid)$/i.test(key)) url.searchParams.delete(key);
    }
    return url.href;
  } catch (_) {
    return pageKey;
  }
}

function roundOffset(value) {
  return Math.round(Number(value || 0) * 100) / 100;
}

const SITE_TIMING_SCOPE_VERSION = 3;
const SITE_TIMING_CACHED_PAGE_SCOPE = 'cached-page';

function isSiteTimingEligibleScope(scope) {
  return String(scope || '') === SITE_TIMING_CACHED_PAGE_SCOPE;
}

function currentTimingSourceKind() {
  return String(library?.[pageKey]?.sourceInputKind || sourceInputKind || '');
}

function currentTimingSourceScope() {
  return String(library?.[pageKey]?.sourceTimingScope || sourceTimingScope || '');
}

function currentSourceUsesSiteTiming() {
  return isSiteTimingEligibleScope(currentTimingSourceScope());
}

function scopedTimingObservations(profile) {
  return Object.values(profile?.observations || {})
    .filter(item => Number(item?.scopeVersion || 0) === SITE_TIMING_SCOPE_VERSION)
    .filter(item => isSiteTimingEligibleScope(String(item?.sourceTimingScope || '')));
}

function siteTimingProfile() {
  const key = getSiteKey();
  return key ? siteTimingProfiles[key] || null : null;
}

function learnedSiteOffset(scope = currentTimingSourceScope()) {
  if (!isSiteTimingEligibleScope(scope)) return null;
  const profile = siteTimingProfile();
  if (Number(profile?.scopeVersion || 0) !== SITE_TIMING_SCOPE_VERSION) return null;
  const value = Number(profile?.learnedOffset);
  return Number.isFinite(value) ? value : null;
}

function recomputeSiteTimingProfile(profile) {
  const observations = scopedTimingObservations(profile)
    .map(item => ({ offset: Number(item?.offset), updatedAt: item?.updatedAt || '' }))
    .filter(item => Number.isFinite(item.offset));
  profile.scopeVersion = SITE_TIMING_SCOPE_VERSION;
  if (observations.length < 2) {
    delete profile.learnedOffset;
    profile.sampleCount = 0;
    return profile;
  }

  let best = [];
  for (const candidate of observations) {
    const tolerance = Math.max(0.35, Math.min(1.5, 0.25 + Math.abs(candidate.offset) * 0.15));
    const cluster = observations.filter(item => Math.abs(item.offset - candidate.offset) <= tolerance);
    if (cluster.length > best.length) best = cluster;
    else if (cluster.length === best.length && cluster.length) {
      const spread = values => Math.max(...values.map(v => v.offset)) - Math.min(...values.map(v => v.offset));
      if (spread(cluster) < spread(best)) best = cluster;
    }
  }

  if (best.length < 2) {
    delete profile.learnedOffset;
    profile.sampleCount = 0;
    return profile;
  }
  const mean = best.reduce((sum, item) => sum + item.offset, 0) / best.length;
  const maxDeviation = Math.max(...best.map(item => Math.abs(item.offset - mean)));
  const allowed = Math.max(0.4, Math.min(1.5, 0.3 + Math.abs(mean) * 0.15));
  if (maxDeviation > allowed) {
    delete profile.learnedOffset;
    profile.sampleCount = 0;
    return profile;
  }
  profile.learnedOffset = roundOffset(mean);
  profile.sampleCount = best.length;
  return profile;
}

async function recordSiteTimingObservation(offset) {
  const siteKey = getSiteKey();
  const sourceKind = currentTimingSourceKind();
  const timingScope = currentTimingSourceScope();
  if (!siteKey || !isSiteTimingEligibleScope(timingScope)) return;
  const profile = siteTimingProfiles[siteKey] || { observations: {} };
  profile.observations = profile.observations && typeof profile.observations === 'object' ? profile.observations : {};
  profile.observations[timingObservationPageKey()] = {
    offset: roundOffset(offset),
    sourceKind,
    sourceTimingScope: timingScope,
    scopeVersion: SITE_TIMING_SCOPE_VERSION,
    updatedAt: new Date().toISOString()
  };

  const recent = Object.entries(profile.observations)
    .sort((a, b) => String(b[1]?.updatedAt || '').localeCompare(String(a[1]?.updatedAt || '')))
    .slice(0, 20);
  profile.observations = Object.fromEntries(recent);
  profile.updatedAt = new Date().toISOString();
  profile.scopeVersion = SITE_TIMING_SCOPE_VERSION;
  recomputeSiteTimingProfile(profile);
  siteTimingProfiles[siteKey] = profile;
  await chrome.storage.local.set({ [SITE_TIMING_KEY]: siteTimingProfiles });
}

function renderSiteTimingState() {
  const state = document.getElementById('siteTimingState');
  const forget = document.getElementById('forgetSiteTiming');
  if (!state || !forget) return;
  const profile = siteTimingProfile();
  const sourceKind = currentTimingSourceKind();
  const timingScope = currentTimingSourceScope();
  const eligible = isSiteTimingEligibleScope(timingScope);
  const learned = learnedSiteOffset(timingScope);
  const observationCount = scopedTimingObservations(profile).length;

  if (!eligible && sourceKind) {
    state.textContent = '';
    forget.disabled = !profile;
    return;
  }

  if (learned !== null && Number(profile?.sampleCount || 0) >= 2) {
    state.textContent = `Site timing: ${learned >= 0 ? '+' : ''}${learned.toFixed(2)}s learned from ${profile.sampleCount} similar website-subtitle corrections.`;
    forget.disabled = false;
  } else if (observationCount) {
    state.textContent = `Site timing: learning from ${observationCount} website-subtitle correction${observationCount === 1 ? '' : 's'}; OpenSub needs at least two similar corrections before applying one automatically.`;
    forget.disabled = false;
  } else {
    state.textContent = '';
    forget.disabled = !profile;
  }
}

function summarizeSiteTimingForDebug() {
  const profile = siteTimingProfile();
  if (!profile) return null;
  const sourceKind = currentTimingSourceKind();
  return {
    site: getSiteKey(),
    sourceKind,
    sourceTimingScope: currentTimingSourceScope(),
    currentSourceEligible: isSiteTimingEligibleScope(currentTimingSourceScope()),
    scopeVersion: Number(profile.scopeVersion || 0),
    learnedOffset: learnedSiteOffset(currentTimingSourceScope()),
    sampleCount: Number(profile.sampleCount || 0),
    eligibleObservationCount: scopedTimingObservations(profile).length,
    totalLegacyAndScopedObservationCount: Object.keys(profile.observations || {}).length,
    updatedAt: profile.updatedAt || ''
  };
}

function cueSampleIndices(length, maxPerSection = 10) {
  if (!length) return [];
  const picks = new Set();
  const addRange = (start, end, count) => {
    if (end <= start) return;
    const n = Math.min(count, end - start);
    for (let i = 0; i < n; i++) {
      const index = Math.min(end - 1, start + Math.floor((i * (end - start)) / n));
      picks.add(index);
    }
  };
  addRange(0, Math.min(length, Math.max(12, Math.floor(length * 0.18))), maxPerSection);
  const middleStart = Math.max(0, Math.floor(length * 0.42));
  const middleEnd = Math.min(length, Math.ceil(length * 0.58));
  addRange(middleStart, middleEnd, maxPerSection);
  const lateStart = Math.max(0, Math.floor(length * 0.82));
  addRange(lateStart, length, maxPerSection);
  return [...picks].sort((a, b) => a - b);
}

function nearestCueStartDistance(cues, value) {
  let lo = 0, hi = cues.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (Number(cues[mid].start) < value) lo = mid + 1;
    else hi = mid;
  }
  let best = Infinity;
  for (let i = Math.max(0, lo - 2); i <= Math.min(cues.length - 1, lo + 2); i++) {
    best = Math.min(best, Math.abs(Number(cues[i].start) - value));
  }
  return best;
}

function overlapScoreForCue(source, translatedCue, shift) {
  const start = Number(translatedCue.start) + shift;
  const end = Number(translatedCue.end) + shift;
  const duration = Math.max(0.1, end - start);
  let bestOverlap = 0;
  let lo = 0, hi = source.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (Number(source[mid].end) < start - 1) lo = mid + 1;
    else hi = mid;
  }
  for (let i = Math.max(0, lo - 2); i < source.length && Number(source[i].start) <= end + 1; i++) {
    const sStart = Number(source[i].start);
    const sEnd = Number(source[i].end);
    const overlap = Math.max(0, Math.min(end, sEnd) - Math.max(start, sStart));
    const denom = Math.max(0.1, Math.min(duration, sEnd - sStart));
    bestOverlap = Math.max(bestOverlap, overlap / denom);
  }
  const startDistance = nearestCueStartDistance(source, start);
  const startScore = Math.max(0, 1 - startDistance / 1.1);
  return Math.max(Math.min(1, bestOverlap), startScore * 0.9);
}

function scoreAlignmentShift(source, translated, shift) {
  const indices = cueSampleIndices(translated.length, 10);
  if (!indices.length) return { score: 0, sectionMin: 0 };
  const sections = [[], [], []];
  let total = 0;
  indices.forEach(index => {
    const score = overlapScoreForCue(source, translated[index], shift);
    total += score;
    const fraction = translated.length <= 1 ? 0 : index / (translated.length - 1);
    const section = fraction < 0.34 ? 0 : (fraction < 0.67 ? 1 : 2);
    sections[section].push(score);
  });
  const sectionMeans = sections.filter(section => section.length).map(section => section.reduce((a, b) => a + b, 0) / section.length);
  return {
    score: total / indices.length,
    sectionMin: sectionMeans.length ? Math.min(...sectionMeans) : 0
  };
}

function analyzeSubtitleAlignment(sourceCuesInput, translatedCuesInput) {
  const source = (sourceCuesInput || []).filter(c => c?.text && Number.isFinite(Number(c.start)) && Number.isFinite(Number(c.end))).sort((a, b) => a.start - b.start);
  const translated = (translatedCuesInput || []).filter(c => c?.text && Number.isFinite(Number(c.start)) && Number.isFinite(Number(c.end))).sort((a, b) => a.start - b.start);
  if (source.length < 2 || translated.length < 2) return { status: 'mismatch', shift: 0, score: 0, message: 'Not enough timed cues to compare these subtitle files reliably.' };

  const earlySource = source.slice(0, Math.min(14, source.length));
  const earlyTranslated = translated.slice(0, Math.min(14, translated.length));
  const candidates = new Set([0]);
  for (const sourceCue of earlySource) for (const translatedCue of earlyTranslated) {
    const delta = Number(sourceCue.start) - Number(translatedCue.start);
    if (Math.abs(delta) <= 30) candidates.add(Math.round(delta * 20) / 20);
  }

  let best = { shift: 0, score: -1, sectionMin: -1 };
  const consider = shift => {
    const scored = scoreAlignmentShift(source, translated, shift);
    const combined = scored.score * 0.72 + scored.sectionMin * 0.28;
    const bestCombined = best.score * 0.72 + best.sectionMin * 0.28;
    if (combined > bestCombined) best = { shift, ...scored };
  };
  for (const shift of candidates) consider(shift);
  const coarse = best.shift;
  for (let step = -20; step <= 20; step++) consider(Math.round((coarse + step * 0.05) * 100) / 100);

  const sourceDuration = Number(source[source.length - 1].end) - Number(source[0].start);
  const translatedDuration = Number(translated[translated.length - 1].end) - Number(translated[0].start);
  const durationRatio = sourceDuration > 1 && translatedDuration > 1 ? translatedDuration / sourceDuration : 1;
  const timelinePlausible = durationRatio > 0.78 && durationRatio < 1.28;
  const strong = best.score >= 0.62 && best.sectionMin >= 0.38 && timelinePlausible;
  const fair = best.score >= 0.50 && best.sectionMin >= 0.25 && timelinePlausible;
  const shift = Math.abs(best.shift) < 0.35 ? 0 : roundOffset(best.shift);

  if (strong) {
    if (!shift) return { status: 'matched', shift: 0, score: best.score, message: `✓ Subtitle timing looks aligned (${Math.round(best.score * 100)}% timing confidence).` };
    const direction = shift < 0 ? 'earlier' : 'later';
    return { status: 'offset', shift, score: best.score, message: `✓ The files appear synchronized with a consistent ${Math.abs(shift).toFixed(2)}s offset. OpenSub will shift the translated file ${Math.abs(shift).toFixed(2)}s ${direction}.` };
  }
  if (fair) {
    return { status: 'warning', shift: 0, score: best.score, message: `⚠ The files may describe the same video, but their cue timing/segmentation is inconsistent (${Math.round(best.score * 100)}% timing confidence). Review them or choose “Use anyway.”` };
  }
  return { status: 'mismatch', shift: 0, score: best.score, message: `⚠ These subtitle files do not appear reliably synchronized to the same timeline (${Math.round(best.score * 100)}% timing confidence). Choose “Use anyway” only if you know they belong together.` };
}

function shiftSubtitleCues(cues, shift) {
  const delta = Number(shift || 0);
  return (cues || []).map(cue => ({
    start: Math.max(0, Number(cue.start) + delta),
    end: Math.max(0.01, Number(cue.end) + delta),
    text: cue.text
  })).filter(cue => cue.end > cue.start);
}

function clearProvidedTranslation() {
  providedTranslationCues = [];
  providedTranslationText = '';
  providedTranslationFileName = '';
  providedTranslationAlignment = null;
  const input = document.getElementById('translatedSubtitleFile');
  if (input) input.value = '';
  const useAnyway = document.getElementById('pairUseAnyway');
  if (useAnyway) useAnyway.checked = false;
}

function updateProvidedTranslationAlignment() {
  const state = document.getElementById('pairSyncState');
  const useAnywayRow = document.getElementById('pairUseAnywayRow');
  const useAnyway = document.getElementById('pairUseAnyway');
  const action = document.getElementById('useProvidedTranslation');
  if (!state || !useAnywayRow || !useAnyway || !action) return;
  state.classList.remove('syncgood', 'syncwarn');
  useAnywayRow.classList.add('hidden');

  if (!providedTranslationCues.length) {
    providedTranslationAlignment = null;
    state.textContent = 'Choose a translated subtitle file to check timing.';
    action.disabled = true;
    return;
  }
  if (!sourceCues.length) {
    providedTranslationAlignment = null;
    state.textContent = `✓ Loaded ${providedTranslationFileName} • ${providedTranslationCues.length} cues. Now choose the website/original subtitle source.`;
    state.classList.add('syncwarn');
    action.disabled = true;
    return;
  }

  providedTranslationAlignment = analyzeSubtitleAlignment(sourceCues, providedTranslationCues);
  state.textContent = `${providedTranslationAlignment.message} Source: ${sourceCues.length} cues • Translation: ${providedTranslationCues.length} cues.`;
  const warning = providedTranslationAlignment.status === 'warning' || providedTranslationAlignment.status === 'mismatch';
  state.classList.add(warning ? 'syncwarn' : 'syncgood');
  useAnywayRow.classList.toggle('hidden', !warning);
  action.disabled = warning && !useAnyway.checked;
}

function setTranslationMethod(method) {
  translationMethod = method === 'provided' ? 'provided' : 'chrome';
  document.getElementById('translationMethod').value = translationMethod;
  document.getElementById('providedTranslationPanel').classList.toggle('hidden', translationMethod !== 'provided');
  updateTrackActionMode();
  updateProvidedTranslationAlignment();
}

function safeFileName(value) {
  return String(value || 'subtitles').replace(/[<>:"/\\|?*\x00-\x1F]/g, '_').replace(/\s+/g, ' ').trim().slice(0, 120) || 'subtitles';
}

function setMessage(text, error = false) {
  const el = document.getElementById('actionMessage');
  el.textContent = text || '';
  el.style.color = error ? '#ff9ba4' : '#cdd4df';
}

function setBusy(value) {
  busy = value;
  for (const id of ['translateSave', 'saveOriginal', 'refreshDetection', 'sourceHtml5', 'sourceLive', 'sourceUpload']) {
    const el = document.getElementById(id);
    if (el) el.disabled = value;
  }
  const providedAction = document.getElementById('useProvidedTranslation');
  if (providedAction) {
    if (value) providedAction.disabled = true;
    else updateProvidedTranslationAlignment();
  }
}

function progress(pct, text) {
  document.getElementById('progressWrap').classList.remove('hidden');
  document.getElementById('progressBar').style.width = `${Math.max(0, Math.min(100, pct))}%`;
  document.getElementById('progressText').textContent = text || '';
}

function hideProgress() {
  document.getElementById('progressWrap').classList.add('hidden');
  document.getElementById('progressBar').style.width = '0%';
  document.getElementById('progressText').textContent = '';
}

async function saveLibrary() {
  await chrome.storage.local.set({ [LIBRARY_KEY]: library });
}

// Explicitly applying/saving a subtitle track means the user is asking OpenSub to show it.
// Keep the global kill switch meaningful when the user turns it off manually, but do not let
// an old disabled global flag silently accept a downloaded/uploaded subtitle and then discard
// it from the content-script runtime. Store the repaired global state before notifying the tab.
async function ensureGlobalOverlayEnabled() {
  if (globalSettings.enabled !== false) return false;
  globalSettings.enabled = true;
  const checkbox = document.getElementById('globalEnabled');
  if (checkbox) checkbox.checked = true;
  await chrome.storage.local.set({ [GLOBAL_KEY]: globalSettings });
  return true;
}

async function notifyTab() {
  if (!currentTab?.id) return;
  try { await chrome.tabs.sendMessage(currentTab.id, { type: 'opensub-reload' }); } catch (_) {}
}

function populateLanguages() {
  const source = document.getElementById('sourceLanguage');
  const target = document.getElementById('targetLanguage');
  for (const [code, name] of LANGUAGES) {
    const localized = code === 'auto' ? name : browserLanguageName(code, name);
    source.add(new Option(localized, code));
    if (code !== 'auto') target.add(new Option(localized, code));
  }
  source.value = 'auto';
  target.value = 'en';
}

function browserLanguageName(code, fallback = '') {
  try {
    const locale = chrome.i18n?.getUILanguage?.() || navigator.language || 'en';
    return new Intl.DisplayNames([locale], { type: 'language' }).of(code) || fallback || code;
  } catch (_) { return fallback || code; }
}


function openSubtitlesLanguageCode(code) {
  if (code === 'pt') return 'pt-pt';
  if (code === 'zh') return 'zh-cn';
  if (code === 'zh-Hant') return 'zh-tw';
  return code === 'auto' ? '' : String(code || '');
}

function populateOpenSubtitlesLanguages() {
  const select = document.getElementById('openSubLanguage');
  if (!select) return;
  select.innerHTML = '';
  select.add(new Option('Any language', ''));

  const seen = new Set();
  for (const [code, name] of LANGUAGES) {
    if (code === 'auto') continue;
    if (code === 'pt') {
      for (const [value, label] of [['pt-pt', 'Portuguese'], ['pt-br', 'Portuguese (Brazilian)']]) {
        if (!seen.has(value)) {
          select.add(new Option(browserLanguageName(value, label), value));
          seen.add(value);
        }
      }
      continue;
    }
    const mapped = openSubtitlesLanguageCode(code);
    if (!mapped || seen.has(mapped)) continue;
    select.add(new Option(browserLanguageName(code, name), mapped));
    seen.add(mapped);
  }

  const sourceLanguage = document.getElementById('sourceLanguage')?.value || 'auto';
  const preferred = openSubtitlesLanguageCode(sourceLanguage);
  select.value = [...select.options].some(option => option.value === preferred) ? preferred : '';
}

function suggestedOpenSubtitlesQuery() {
  let title = cleanTitle(currentTab?.title || '');
  title = title
    .replace(/\s+[|•·]\s+(?:Netflix|YouTube|Prime Video|Amazon Prime Video|Hulu|Disney\+|Max|HBO Max|Pluto TV).*$/i, '')
    .replace(/\s+-\s+(?:Netflix|YouTube|Prime Video|Amazon Prime Video|Hulu|Disney\+|Max|HBO Max|Pluto TV)$/i, '')
    .trim();
  return title || 'Video title';
}

function setOpenSubtitlesBusy(value) {
  openSubtitlesBusy = Boolean(value);
  for (const id of ['openSubSearchButton', 'openSubSaveSettings', 'openSubLogin', 'openSubLogout']) {
    const el = document.getElementById(id);
    if (el) el.disabled = openSubtitlesBusy;
  }
  document.querySelectorAll('#openSubResults button[data-opensub-result-index]').forEach(button => {
    button.disabled = openSubtitlesBusy || button.dataset.unavailable === '1';
  });
}

function renderOpenSubtitlesApiStatus(status) {
  openSubtitlesApiStatusCache = status?.ok ? status : null;
  const keyInput = document.getElementById('openSubApiKey');
  const usernameInput = document.getElementById('openSubUsername');
  const passwordInput = document.getElementById('openSubPassword');
  const state = document.getElementById('openSubApiState');
  const logout = document.getElementById('openSubLogout');
  if (!state) return;

  if (!status?.ok) {
    state.textContent = status?.error || 'OpenSubtitles API status is unavailable.';
    logout?.classList.add('hidden');
    return;
  }

  if (keyInput && document.activeElement !== keyInput) keyInput.value = status.apiKey || '';
  if (usernameInput && document.activeElement !== usernameInput) usernameInput.value = status.username || '';
  const packagedKey = status.apiKeySource === 'packaged';
  document.getElementById('openSubDeveloperKeyField')?.classList.toggle('hidden', packagedKey);
  document.getElementById('openSubConsumerLink')?.classList.toggle('hidden', packagedKey);
  if (status.loggedIn) {
    const user = status.user || {};
    const quota = Number.isFinite(Number(user.allowed_downloads)) ? ` • quota ${user.allowed_downloads}/day` : '';
    state.textContent = `✓ Signed in${status.username ? ` as ${status.username}` : ''}${quota}. Password is not stored.`;
    logout?.classList.remove('hidden');
    if (passwordInput) passwordInput.value = '';
  } else if (status.hasApiKey) {
    const keyState = status.apiKeySource === 'packaged'
      ? '✓ Extension API key configured'
      : '✓ Developer API key override saved locally';
    state.textContent = `${keyState}${status.username ? ` • ${status.username} ready to sign in` : ''}. Search is available. Downloads will use anonymous access when this API consumer allows it, otherwise OpenSubtitles will ask you to sign in.`;
    logout?.classList.add('hidden');
  } else {
    state.textContent = 'Developer setup required: add this extension’s OpenSubtitles API consumer key to enable search. End users should not create their own app key.';
    logout?.classList.add('hidden');
  }
}

async function refreshOpenSubtitlesApiStatus() {
  try {
    const status = await chrome.runtime.sendMessage({ type: 'opensub-api-status' });
    renderOpenSubtitlesApiStatus(status || { ok: false, error: 'No response from OpenSubtitles API helper.' });
    return status;
  } catch (error) {
    const status = { ok: false, error: error?.message || String(error) };
    renderOpenSubtitlesApiStatus(status);
    return status;
  }
}

async function saveOpenSubtitlesApiSettings({ quiet = false } = {}) {
  const apiKey = document.getElementById('openSubApiKey')?.value?.trim() || '';
  const username = document.getElementById('openSubUsername')?.value?.trim() || '';
  const result = await chrome.runtime.sendMessage({
    type: 'opensub-api-save-settings',
    apiKey,
    username
  });
  renderOpenSubtitlesApiStatus(result);
  if (!result?.ok) throw new Error(result?.error || 'Could not save OpenSubtitles API settings.');
  if (!quiet) setMessage('✓ OpenSubtitles API settings saved locally.');
  return result;
}

async function loginOpenSubtitlesFromPopup() {
  const apiKey = document.getElementById('openSubApiKey')?.value?.trim() || '';
  const username = document.getElementById('openSubUsername')?.value?.trim() || '';
  const password = document.getElementById('openSubPassword')?.value || '';
  const result = await chrome.runtime.sendMessage({
    type: 'opensub-api-login',
    apiKey,
    username,
    password
  });
  renderOpenSubtitlesApiStatus(result);
  if (!result?.ok) throw new Error(result?.error || 'OpenSubtitles sign-in failed.');
  return result;
}

async function logoutOpenSubtitlesFromPopup() {
  const result = await chrome.runtime.sendMessage({ type: 'opensub-api-logout' });
  renderOpenSubtitlesApiStatus(result);
  if (!result?.ok) throw new Error(result?.error || 'Could not sign out of OpenSubtitles.');
  return result;
}

function openSubtitlesLanguageName(code) {
  const raw = String(code || '').trim();
  if (!raw) return '';

  const normalized = raw.replace(/_/g, '-').toLowerCase();
  const overrides = {
    'pt-br': 'Portuguese (Brazilian)',
    'pt-pt': 'Portuguese (Portugal)',
    'zh-cn': 'Chinese (Simplified)',
    'zh-hans': 'Chinese (Simplified)',
    'zh-tw': 'Chinese (Traditional)',
    'zh-hant': 'Chinese (Traditional)'
  };
  if (overrides[normalized]) return browserLanguageName(normalized, overrides[normalized]);

  for (const [languageCode, languageName] of LANGUAGES) {
    if (languageCode === 'auto') continue;
    const nativeCode = String(languageCode).toLowerCase();
    const openSubCode = String(openSubtitlesLanguageCode(languageCode)).toLowerCase();
    if (normalized === nativeCode || normalized === openSubCode) return browserLanguageName(languageCode, languageName);
  }

  try {
    const locale = Intl.getCanonicalLocales(raw.replace(/_/g, '-'))[0];
    const displayName = new Intl.DisplayNames([chrome.i18n?.getUILanguage?.() || navigator.language || 'en'], { type: 'language' }).of(locale);
    if (displayName) return displayName;
  } catch (_) {}

  return raw.toUpperCase();
}

function openSubtitlesResultEpisodeLabel(result) {
  const featureType = String(result?.featureType || '').trim().toLowerCase();
  if (featureType.includes('movie')) return '';

  const rawSeason = result?.seasonNumber;
  const rawEpisode = result?.episodeNumber;
  const hasSeason = rawSeason !== null && rawSeason !== undefined && rawSeason !== '';
  const hasEpisode = rawEpisode !== null && rawEpisode !== undefined && rawEpisode !== '';
  if (!hasEpisode) return '';

  const season = hasSeason ? Number(rawSeason) : null;
  const episode = Number(rawEpisode);
  if (!Number.isInteger(episode) || episode <= 0) return '';

  const s = Number.isInteger(season) && season >= 0 ? `S${String(season).padStart(2, '0')}` : '';
  const e = `E${String(episode).padStart(2, '0')}`;
  return `${s}${e}`;
}

function renderOpenSubtitlesResults() {
  const container = document.getElementById('openSubResults');
  if (!container) return;
  container.textContent = '';

  openSubtitlesResults.forEach((result, index) => {
    const card = document.createElement('div');
    card.className = 'opensubresult';

    const title = document.createElement('div');
    title.className = 'opensubresulttitle';
    const episode = openSubtitlesResultEpisodeLabel(result);
    title.textContent = `${result.title || result.fileName || 'Subtitle'}${result.year ? ` (${result.year})` : ''}${episode ? ` • ${episode}` : ''}`;
    card.appendChild(title);

    const meta = document.createElement('div');
    meta.className = 'opensubresultmeta';
    const parts = [];
    if (result.language) parts.push(openSubtitlesLanguageName(result.language));
    if (Number(result.downloadCount) > 0) parts.push(`${Number(result.downloadCount).toLocaleString()} downloads`);
    if (result.trusted) parts.push('trusted');
    if (result.hd) parts.push('HD');
    if (result.hearingImpaired) parts.push('HI');
    if (result.aiTranslated) parts.push('AI translated');
    else if (result.machineTranslated) parts.push('machine translated');
    if (result.fps) parts.push(`${result.fps} fps`);
    if (result.fileCount > 1) parts.push(`${result.fileCount} subtitle files`);
    if (result.release) parts.push(result.release);
    if (result.fileName && result.fileName !== result.release) parts.push(result.fileName);
    meta.textContent = parts.join(' • ');
    card.appendChild(meta);

    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'secondary';
    button.dataset.opensubResultIndex = String(index);
    if (!result.fileId) {
      button.textContent = 'No downloadable file';
      button.disabled = true;
      button.dataset.unavailable = '1';
    } else {
      button.textContent = result.fileCount > 1 ? 'Load first subtitle file' : 'Load into OpenSub';
    }
    card.appendChild(button);
    container.appendChild(card);
  });
}

async function searchOpenSubtitlesFromPopup() {
  const query = document.getElementById('openSubQuery')?.value?.trim() || '';
  const language = document.getElementById('openSubLanguage')?.value || '';
  const state = document.getElementById('openSubSearchState');
  if (query.length < 2) {
    if (state) state.textContent = 'Enter at least two characters to search.';
    return;
  }

  setOpenSubtitlesBusy(true);
  try {
    const saved = await saveOpenSubtitlesApiSettings({ quiet: true });
    if (!saved?.hasApiKey) {
      document.getElementById('openSubApiSetup')?.setAttribute('open', '');
      throw new Error('Developer setup required: add this extension’s OpenSubtitles API consumer key before searching.');
    }
    if (state) state.textContent = `Searching OpenSubtitles for “${query}”…`;
    const response = await chrome.runtime.sendMessage({
      type: 'opensub-api-search',
      query,
      language
    });
    if (!response?.ok) throw new Error(response?.error || 'OpenSubtitles search failed.');

    openSubtitlesResults = Array.isArray(response.results) ? response.results : [];
    renderOpenSubtitlesResults();
    if (state) {
      state.textContent = openSubtitlesResults.length
        ? `Found ${response.totalCount || openSubtitlesResults.length} matching subtitle upload${Number(response.totalCount || openSubtitlesResults.length) === 1 ? '' : 's'}. Showing the first ${openSubtitlesResults.length}.`
        : 'No OpenSubtitles results matched this search. Try a shorter title, release name, or a different language.';
    }
  } catch (error) {
    openSubtitlesResults = [];
    renderOpenSubtitlesResults();
    if (state) state.textContent = error?.message || String(error);
  } finally {
    setOpenSubtitlesBusy(false);
  }
}

async function loadOpenSubtitlesResult(index) {
  const result = openSubtitlesResults[Number(index)];
  if (!result?.fileId) return;
  const state = document.getElementById('openSubSearchState');

  setOpenSubtitlesBusy(true);
  try {
    if (state) state.textContent = `Downloading ${result.fileName || result.title || 'subtitle'} from OpenSubtitles…`;
    let downloaded = await chrome.runtime.sendMessage({
      type: 'opensub-api-download',
      fileId: result.fileId
    });

    if (!downloaded?.ok && downloaded?.requiresLogin) {
      document.getElementById('openSubApiSetup')?.setAttribute('open', '');
      const password = document.getElementById('openSubPassword')?.value || '';
      if (password) {
        await loginOpenSubtitlesFromPopup();
        downloaded = await chrome.runtime.sendMessage({
          type: 'opensub-api-download',
          fileId: result.fileId
        });
      } else {
        throw new Error('This OpenSubtitles download requires sign-in. Enter your password in API setup and click Sign in, then load the result again.');
      }
    }
    if (!downloaded?.ok) throw new Error(downloaded?.error || 'OpenSubtitles download failed.');

    const fileName = downloaded.fileName || result.fileName || `opensubtitles-${result.fileId}.srt`;
    const parsed = parseUniversalSubtitle(downloaded.text || '', {
      url: fileName,
      contentType: 'application/x-subrip'
    });
    sourceInputKind = 'opensubtitles';
    sourceTimingScope = 'independent';
    sourceCues = parsed.cues;
    sourceText = cuesToSrt(parsed.cues);
    sourceFileName = fileName;
    openSubtitlesSourceSnapshot = sourceSnapshot();

    const select = document.getElementById('uploadOriginalSource');
    if (select) select.value = 'opensubtitles';
    activateUploadOriginalSource();
    updateProvidedTranslationAlignment();

    const remaining = downloaded.remaining !== null && downloaded.remaining !== undefined
      ? ` • ${downloaded.remaining} OpenSubtitles download${Number(downloaded.remaining) === 1 ? '' : 's'} remaining`
      : '';
    if (state) state.textContent = `✓ Loaded ${sourceFileName} • ${sourceCues.length} cues${remaining}.`;
    setMessage(`✓ OpenSubtitles subtitle loaded. Translate it, pair it with a supplied translation, or overlay it as-is.`);
  } catch (error) {
    if (state) state.textContent = error?.message || String(error);
    setMessage(error?.message || String(error), true);
  } finally {
    setOpenSubtitlesBusy(false);
  }
}


function sourceSnapshot() {
  if (!sourceCues.length) return null;
  return {
    cues: sourceCues.map(cue => ({ start: Number(cue.start), end: Number(cue.end), text: String(cue.text || '') })),
    text: sourceText,
    fileName: sourceFileName,
    inputKind: sourceInputKind,
    timingScope: sourceTimingScope
  };
}

function restoreSourceSnapshot(snapshot) {
  if (!snapshot?.cues?.length) {
    sourceCues = [];
    sourceText = '';
    sourceFileName = '';
    sourceInputKind = 'none';
    sourceTimingScope = 'none';
  } else {
    sourceCues = normalizeSubtitleCueList(snapshot.cues);
    sourceText = snapshot.text || cuesToSrt(sourceCues);
    sourceFileName = snapshot.fileName || 'subtitles.srt';
    sourceInputKind = snapshot.inputKind || 'file';
    sourceTimingScope = snapshot.timingScope || 'independent';
  }
  updateProvidedTranslationAlignment();
}

function updateUploadOriginalUi() {
  const select = document.getElementById('uploadOriginalSource');
  const openSubtitlesOption = select?.querySelector('option[value="opensubtitles"]');
  const hasOpenSubtitles = Boolean(openSubtitlesSourceSnapshot?.cues?.length);

  if (openSubtitlesOption) {
    openSubtitlesOption.disabled = !hasOpenSubtitles;
    openSubtitlesOption.textContent = hasOpenSubtitles
      ? `Use OpenSubtitles result (${openSubtitlesSourceSnapshot.fileName || `${openSubtitlesSourceSnapshot.cues.length} cues`})`
      : 'Use subtitle selected from OpenSubtitles';
  }
  if (select?.value === 'opensubtitles' && !hasOpenSubtitles) select.value = 'file';

  const useOpenSubtitles = select?.value === 'opensubtitles';
  // Upload Subs is intentionally a local-file/OpenSubtitles workspace. The file chooser
  // always stays visible and cached webpage subtitles are never silently substituted here.
  document.getElementById('uploadFileSourcePanel')?.classList.remove('hidden');
  document.getElementById('uploadOpenSubtitlesSourcePanel')?.classList.toggle('hidden', !useOpenSubtitles);

  const openSubtitlesState = document.getElementById('uploadOpenSubtitlesSourceState');
  if (openSubtitlesState) openSubtitlesState.textContent = hasOpenSubtitles
    ? `✓ OpenSubtitles original ready: ${openSubtitlesSourceSnapshot.fileName || 'downloaded subtitles'} • ${openSubtitlesSourceSnapshot.cues.length} cues.`
    : 'Choose a subtitle from OpenSubtitles below first.';

  const state = document.getElementById('uploadSourceState');
  if (state) {
    if (useOpenSubtitles && hasOpenSubtitles) state.textContent = `✓ Using OpenSubtitles as the original • ${openSubtitlesSourceSnapshot.cues.length} cues. You can still choose a local file above to replace it.`;
    else if (uploadedSourceSnapshot?.cues?.length) state.textContent = `✓ Uploaded original: ${uploadedSourceSnapshot.fileName} • ${uploadedSourceSnapshot.cues.length} cues.`;
    else state.textContent = 'Choose an original subtitle file above, or search OpenSubtitles below.';
  }
}

function activateUploadOriginalSource() {
  const select = document.getElementById('uploadOriginalSource');
  const mode = select?.value || 'file';
  if (mode === 'opensubtitles') restoreSourceSnapshot(openSubtitlesSourceSnapshot);
  else restoreSourceSnapshot(uploadedSourceSnapshot);
  updateUploadOriginalUi();
}

function originalOnlyDisplayModeActive() {
  return selectedSourceMode === 'upload' && uploadWorkspaceMode === 'single' && Boolean(globalSettings.hideTranslationCaptions);
}

function updateTrackActionMode() {
  const live = selectedSourceMode === 'live';
  const upload = selectedSourceMode === 'upload';
  const uploadBatch = upload && uploadWorkspaceMode === 'batch';
  const originalOnly = originalOnlyDisplayModeActive();
  const translateButton = document.getElementById('translateSave');
  const providedButton = document.getElementById('useProvidedTranslation');
  document.getElementById('trackActions')?.classList.toggle('hidden', live || uploadBatch);
  translateButton?.classList.toggle('hidden', live || uploadBatch || (upload && translationMethod === 'provided' && !originalOnly));
  if (translateButton) translateButton.textContent = originalOnly ? 'Overlay original' : 'Translate & overlay';
  providedButton?.classList.toggle('hidden', !upload || uploadBatch || translationMethod !== 'provided' || originalOnly);
  document.getElementById('hideTranslationCaptionsRow')?.classList.toggle('hidden', !upload || uploadBatch);
  document.getElementById('languageBox')?.classList.toggle('hidden', uploadBatch && batchTranslationMethod === 'provided');
}

function setUploadWorkspaceMode(mode) {
  uploadWorkspaceMode = mode === 'batch' ? 'batch' : 'single';
  document.getElementById('uploadModeSingle')?.classList.toggle('selected', uploadWorkspaceMode === 'single');
  document.getElementById('uploadModeBatch')?.classList.toggle('selected', uploadWorkspaceMode === 'batch');
  document.getElementById('uploadSinglePanel')?.classList.toggle('hidden', uploadWorkspaceMode !== 'single');
  document.getElementById('uploadBatchPanel')?.classList.toggle('hidden', uploadWorkspaceMode !== 'batch');
  updateTrackActionMode();
  updateBatchUi();
}

function setBatchTranslationMethod(method) {
  batchTranslationMethod = method === 'provided' ? 'provided' : 'chrome';
  batchPairWarning = '';
  const select = document.getElementById('batchTranslationMethod');
  if (select) select.value = batchTranslationMethod;
  const useAnyway = document.getElementById('batchUseAnyway');
  if (useAnyway) useAnyway.checked = false;
  document.getElementById('batchUseAnywayRow')?.classList.add('hidden');
  document.getElementById('batchChromeOutputPanel')?.classList.toggle('hidden', batchTranslationMethod !== 'chrome');
  document.getElementById('batchProvidedTranslationPanel')?.classList.toggle('hidden', batchTranslationMethod !== 'provided');
  updateTrackActionMode();
  updateBatchUi();
}

function setBatchOutputMode(mode) {
  batchOutputMode = mode === 'translation' ? 'translation' : 'dual';
  document.getElementById('batchOutputDual')?.classList.toggle('selected', batchOutputMode === 'dual');
  document.getElementById('batchOutputTranslation')?.classList.toggle('selected', batchOutputMode === 'translation');
  const state = document.getElementById('batchOutputState');
  if (state) {
    state.textContent = batchOutputMode === 'dual'
      ? 'Dual subtitles is the default: every translated episode is packaged with the original beneath it in one SRT.'
      : 'Translation only packages only the translated SRT for each episode.';
  }
  updateBatchUi();
}

function setSourceMode(mode, { persist = false } = {}) {
  const previousKind = sourceInputKind;
  selectedSourceMode = mode === 'live' ? 'live' : (mode === 'upload' ? 'upload' : 'html5');
  globalSettings.sourceMode = selectedSourceMode;

  document.getElementById('sourceHtml5').classList.toggle('selected', selectedSourceMode === 'html5');
  document.getElementById('sourceLive').classList.toggle('selected', selectedSourceMode === 'live');
  document.getElementById('sourceUpload').classList.toggle('selected', selectedSourceMode === 'upload');
  document.getElementById('html5Panel').classList.toggle('hidden', selectedSourceMode !== 'html5');
  document.getElementById('uploadPanel').classList.toggle('hidden', selectedSourceMode !== 'upload');
  document.getElementById('livePanel').classList.toggle('hidden', selectedSourceMode !== 'live');
  document.getElementById('liveActions').classList.toggle('hidden', selectedSourceMode !== 'live');
  document.getElementById('sourcePanelTitle').textContent = selectedSourceMode === 'live'
    ? 'Live translation'
    : (selectedSourceMode === 'upload' ? 'Upload Subs' : 'Find subtitles on this page');

  if (selectedSourceMode === 'html5') {
    restoreSourceSnapshot(websiteSourceSnapshot);
  } else if (selectedSourceMode === 'upload') {
    const select = document.getElementById('uploadOriginalSource');
    // Entering Upload Subs always starts from the user's own original file. Cached webpage
    // subtitles belong to Find on page and are deliberately never inherited into this workflow.
    if (select) select.value = 'file';
    restoreSourceSnapshot(uploadedSourceSnapshot);
  }
  updateUploadOriginalUi();
  updateTrackActionMode();

  if (persist) chrome.storage.local.set({ [GLOBAL_KEY]: globalSettings }).catch(() => {});
}

function setSourceBadge(id, text, state = 'off') {
  const badge = document.getElementById(id);
  badge.textContent = text;
  badge.classList.remove('active', 'ready', 'running', 'off');
  badge.classList.add(state);
}

function renderSavedEntry() {
  const entry = library[pageKey];
  const card = document.getElementById('controlsCard');
  if (!entry) {
    card.classList.add('hidden');
    document.getElementById('savedState').textContent = '';
    renderSiteTimingState();
    return;
  }
  card.classList.remove('hidden');
  document.getElementById('entryEnabled').checked = entry.enabled !== false;
  document.getElementById('offsetValue').textContent = `${Number(entry.offset || 0) >= 0 ? '+' : ''}${Number(entry.offset || 0).toFixed(2)}s`;
  const language = entry.translatedText ? `${entry.sourceLanguage || '?'} → ${entry.targetLanguage || '?'}` : `${entry.sourceLanguage || 'original'}`;
  const methodNote = entry.translationMethod === 'provided' ? ' • supplied translation' : '';
  document.getElementById('savedState').textContent = `Saved track: ${entry.cueCount || '?'} cues • ${language}${methodNote}`;
  document.getElementById('downloadTranslation').disabled = !entry.translatedText;
  document.getElementById('downloadSource').disabled = !entry.sourceText;
  document.getElementById('downloadDual').disabled = !(entry.sourceText && entry.translatedText);
  renderSiteTimingState();
}

async function inspectFrames() {
  if (!currentTab?.id) return [];
  let baseResults = [];
  try {
    baseResults = await chrome.scripting.executeScript({
      target: { tabId: currentTab.id, allFrames: true },
      func: () => {
        const videos = [...document.querySelectorAll('video')];
        return {
          frameUrl: location.href,
          videos: videos.map((video, videoIndex) => {
            const r = video.getBoundingClientRect();
            const textTracks = [...video.textTracks].map((track, trackIndex) => ({
              videoIndex,
              trackIndex,
              label: track.label || `Track ${trackIndex + 1}`,
              language: track.language || '',
              kind: track.kind || '',
              mode: track.mode || '',
              cueCount: track.cues ? track.cues.length : null
            }));
            const elements = [...video.querySelectorAll('track')].map((track, trackIndex) => ({
              videoIndex,
              trackIndex,
              label: track.label || `Track ${trackIndex + 1}`,
              language: track.srclang || '',
              kind: track.kind || '',
              src: track.src || ''
            }));
            return {
              videoIndex,
              width: Math.round(r.width),
              height: Math.round(r.height),
              area: Math.round(Math.max(0, r.width) * Math.max(0, r.height)),
              playing: !video.paused && !video.ended,
              currentTime: Number.isFinite(video.currentTime) ? video.currentTime : null,
              duration: Number.isFinite(video.duration) ? video.duration : null,
              textTracks,
              elements
            };
          })
        };
      }
    });
  } catch (error) {
    setMessage(`Could not inspect this page: ${error.message}`, true);
    return [];
  }

  for (const result of baseResults) {
    try {
      result.extra = await chrome.tabs.sendMessage(currentTab.id, { type: 'opensub-frame-inspect' }, { frameId: result.frameId });
    } catch (_) {
      result.extra = null;
    }
  }
  return baseResults;
}

function shortResourceName(url) {
  try {
    const u = new URL(url);
    const tail = u.pathname.split('/').filter(Boolean).pop() || u.hostname;
    return `${u.hostname} / ${tail}`.slice(0, 78);
  } catch (_) {
    return String(url || 'captured captions').slice(0, 78);
  }
}

function isLikelyFullNetworkSubtitle(resource, maxSizeForFrame = 0) {
  const size = Number(resource?.size || 0);
  const url = String(resource?.url || '');
  const format = String(resource?.format || '').toLowerCase();
  const timedText = /(?:timedtext|caption|subtitle|\.vtt(?:$|[?#])|\.srt(?:$|[?#])|\.ttml(?:$|[?#])|\.dfxp(?:$|[?#]))/i.test(url)
    || /(?:timed text|webvtt|srt|ttml|dfxp|sami)/i.test(format);
  const relativeFull = maxSizeForFrame > 0 && size >= Math.max(4096, maxSizeForFrame * 0.60);
  const substantialTimedText = timedText && size >= 12000;
  return relativeFull || substantialTimedText;
}

function bestVideoForFrame(frameId) {
  const frame = frameInfo.find(item => item.frameId === frameId);
  const videos = Array.isArray(frame?.videos) ? frame.videos : [];
  return videos.slice().sort((a, b) => Number(b.playing) - Number(a.playing) || Number(b.area || 0) - Number(a.area || 0))[0] || null;
}

function looksLikeCompleteCachedCueSet(cues, frameId) {
  const list = Array.isArray(cues) ? cues.filter(c => Number.isFinite(Number(c?.start)) && Number.isFinite(Number(c?.end))) : [];
  if (list.length < 8) return false;
  const first = Math.min(...list.map(c => Number(c.start)));
  const last = Math.max(...list.map(c => Number(c.end)));
  if (!Number.isFinite(first) || !Number.isFinite(last) || last - first < 45) return false;

  const video = bestVideoForFrame(frameId);
  const currentTime = Number(video?.currentTime);
  const duration = Number(video?.duration);
  if (Number.isFinite(duration) && duration > 0) {
    const nearEnd = Number.isFinite(currentTime) && currentTime >= duration - 45;
    const reachesMostOfVideo = last >= Math.max(45, duration * 0.72);
    const hasFutureCoverage = Number.isFinite(currentTime) && last >= currentTime + Math.min(90, Math.max(20, duration * 0.03));
    return reachesMostOfVideo || (!nearEnd && hasFutureCoverage);
  }
  return list.length >= 25 && last - first >= 180;
}

function classifyFindOnPageTimingScope(kind, index, cues) {
  if (kind === 'network') {
    const resource = detectedNetwork[Number(index)];
    if (!resource) return 'independent';
    const sameFrame = detectedNetwork.filter(item => item.frameId === resource.frameId);
    const maxSize = Math.max(0, ...sameFrame.map(item => Number(item.size || 0)));
    if (!isLikelyFullNetworkSubtitle(resource, maxSize)) return 'independent';
    return looksLikeCompleteCachedCueSet(cues, resource.frameId) ? SITE_TIMING_CACHED_PAGE_SCOPE : 'independent';
  }
  if (kind === 'html5') {
    const track = detectedTracks[Number(index)];
    if (!track) return 'independent';
    // A real <track src> is static by construction. For script-created TextTracks, require
    // clear future/full-timeline coverage so live/rolling tracks cannot teach persistent timing.
    if (String(track.src || '').trim()) return SITE_TIMING_CACHED_PAGE_SCOPE;
    return looksLikeCompleteCachedCueSet(cues, track.frameId) ? SITE_TIMING_CACHED_PAGE_SCOPE : 'independent';
  }
  return 'independent';
}

function networkSubtitleFormatPreference(resource) {
  const format = String(resource?.format || '').toLowerCase();
  const url = String(resource?.url || '').toLowerCase();
  if (/webvtt|\.vtt(?:$|[?#])/.test(`${format} ${url}`)) return 5;
  if (/\bsrt\b|subrip|\.srt(?:$|[?#])/.test(`${format} ${url}`)) return 4;
  if (/ebu-?tt|ttml|dfxp|xml/.test(`${format} ${url}`)) return 3;
  if (/json timed text|timedtext|json/.test(`${format} ${url}`)) return 2;
  return 1;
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

function recommendedDetectedSelection() {
  if (!detectedTracks.length && !detectedNetwork.length) return '';

  // A full captured subtitle file is usually the most reliable input for translation because
  // it already contains the complete timeline. Pick the newest candidate only from the
  // complete-looking size tier so a tiny, later fragment cannot steal the default selection.
  const networkByPreferredFrame = [
    ...detectedNetwork.map((item, index) => ({ item, index })).filter(x => x.item.frameId === bestFrameId),
    ...detectedNetwork.map((item, index) => ({ item, index })).filter(x => x.item.frameId !== bestFrameId)
  ];
  if (networkByPreferredFrame.length) {
    const frameGroups = new Map();
    for (const candidate of networkByPreferredFrame) {
      const key = candidate.item.frameId;
      const list = frameGroups.get(key) || [];
      list.push(candidate);
      frameGroups.set(key, list);
    }
    const fullish = networkByPreferredFrame.filter(candidate => {
      const group = frameGroups.get(candidate.item.frameId) || [];
      const maxSize = Math.max(0, ...group.map(x => Number(x.item.size || 0)));
      return isLikelyFullNetworkSubtitle(candidate.item, maxSize);
    });
    const eligible=networkByPreferredFrame.filter(x=>episodeCandidateRank(pageKey,x.item.url)>=0);
    const exact=eligible.filter(x=>episodeCandidateRank(pageKey,x.item.url)>0);
    const preferred=exact.length ? exact : eligible;
    const complete=fullish.filter(x=>preferred.includes(x));
    const pool=exact.length?exact:complete.length?complete:preferred;
    pool.sort((a, b) =>
      Number(b.item.frameId === bestFrameId) - Number(a.item.frameId === bestFrameId)
      // When a site exposes the same complete subtitles in several formats, prefer the format
      // that preserves cue text most directly. WebVTT/SRT beat TTML/JSON here; this avoids a
      // newer-but-lossier representation stealing the default (KiKA exposes both TTML + VTT).
      || networkSubtitleFormatPreference(b.item) - networkSubtitleFormatPreference(a.item)
      || Number(b.item.size || 0) - Number(a.item.size || 0)
      || Number(b.item.capturedAt || 0) - Number(a.item.capturedAt || 0)
    );
    if (pool[0]) return `network:${pool[0].index}`;
  }

  const trackCandidates = detectedTracks.map((item, index) => ({ item, index }));
  trackCandidates.sort((a, b) =>
    Number(b.item.frameId === bestFrameId) - Number(a.item.frameId === bestFrameId)
    || Number(b.item.mode === 'showing') - Number(a.item.mode === 'showing')
    || Number(b.item.cueCount || 0) - Number(a.item.cueCount || 0)
  );
  return trackCandidates[0] ? `html5:${trackCandidates[0].index}` : '';
}


function forceLivePlatformForCurrentPage() {
  try {
    const url = new URL(currentTab?.url || '');
    const host = String(url.hostname || '').toLowerCase();
    const path = String(url.pathname || '');
    if (host === 'hulu.com' || host.endsWith('.hulu.com')) return 'Hulu';
    if (host === 'primevideo.com' || host.endsWith('.primevideo.com')) return 'Amazon Prime Video';
    if ((host === 'amazon.com' || host.endsWith('.amazon.com') || /^www\.amazon\.[a-z.]+$/i.test(host))
        && /\/(?:gp\/video|video\/detail|Prime-Video|hz\/mycd\/digital-console\/contentlist\/video)/i.test(path)) {
      return 'Amazon Prime Video';
    }
  } catch (_) {}
  return '';
}

function cachedPageAutoCandidates() {
  const candidates = [];

  // Prefer complete-looking captured subtitle files. When they are genuinely full timelines
  // they are usually the most faithful representation of what the site cached for the video.
  // Merely looking large is not enough: the parsed cue coverage still has to pass the strict
  // cached/static classifier before Find on page is selected.
  const frameMax = new Map();
  for (const item of detectedNetwork) {
    frameMax.set(item.frameId, Math.max(Number(frameMax.get(item.frameId) || 0), Number(item.size || 0)));
  }
  let network = detectedNetwork.map((item, index) => ({ item, index })).filter(({ item }) =>
    episodeCandidateRank(pageKey,item.url)>0 || (episodeCandidateRank(pageKey,item.url)>=0 && isLikelyFullNetworkSubtitle(item, Number(frameMax.get(item.frameId) || 0)))
  );
  const exact=network.filter(x=>episodeCandidateRank(pageKey,x.item.url)>0);
  if(exact.length)network=exact;
  network.sort((a, b) =>
    Number(b.item.frameId === bestFrameId) - Number(a.item.frameId === bestFrameId)
    || networkSubtitleFormatPreference(b.item)-networkSubtitleFormatPreference(a.item)
    || Number(b.item.size || 0) - Number(a.item.size || 0)
    || Number(b.item.capturedAt || 0) - Number(a.item.capturedAt || 0)
  );
  for (const candidate of network) candidates.push(`network:${candidate.index}`);

  // HTML5 tracks come next. A real <track src> is strongly static; script-created tracks are
  // probed and must prove future/full-timeline coverage so rolling captions do not qualify.
  const html = detectedTracks.map((item, index) => ({ item, index }));
  html.sort((a, b) =>
    Number(Boolean(String(b.item.src || '').trim())) - Number(Boolean(String(a.item.src || '').trim()))
    || Number(b.item.frameId === bestFrameId) - Number(a.item.frameId === bestFrameId)
    || Number(b.item.mode === 'showing') - Number(a.item.mode === 'showing')
    || Number(b.item.cueCount || 0) - Number(a.item.cueCount || 0)
  );
  for (const candidate of html) candidates.push(`html5:${candidate.index}`);

  return [...new Set(candidates)];
}

function clearAutoFindSource() {
  loadedDetectedSelection = '';
  autoDetectedSelection = '';
  websiteSourceSnapshot = null;
  sourceTimingScope = 'none';
  if (selectedSourceMode === 'html5') restoreSourceSnapshot(null);
  const select = document.getElementById('detectedSubtitle');
  if (select && !detectedSelectionWasManual) select.value = '';
  updateUploadOriginalUi();
  updateProvidedTranslationAlignment();
}

async function autoRouteSourceMode() {
  // Auto-selection is a default, not permission to replace a running Live session.
  // This applies to every site: a new cached track must never silently displace a
  // Live translation the user has already started.
  if (liveActive) {
    setSourceMode('live');
    setMessage('✓ Live translation is running. Automatic subtitle source selection is paused until Live is stopped.');
    return 'live';
  }
  const forcedPlatform = forceLivePlatformForCurrentPage();
  // Hulu's streaming cues still default to Live. Prime's complete captured TTML track
  // is now usable: let the same full-timeline validation used by every site try it
  // *before* falling back to Live. Never mistake a manifest or rolling fragment for
  // a complete subtitle file merely because it came from Amazon.
  if (forcedPlatform && forcedPlatform !== 'Amazon Prime Video') {
    clearAutoFindSource();
    setSourceMode('live');
    setMessage(`✓ ${forcedPlatform} defaults to Live captions because its apparent full subtitle resources are not reliably tied to the currently playing episode.`);
    return 'live';
  }

  const candidates = cachedPageAutoCandidates();
  for (const selection of candidates) {
    const result = await loadDetectedSelection(selection, { automatic: true, quiet: true });
    if (result?.ok && result.timingScope === SITE_TIMING_CACHED_PAGE_SCOPE) {
      autoDetectedSelection = selection;
      const select = document.getElementById('detectedSubtitle');
      if (select) select.value = selection;
      setSourceMode('html5');
      setMessage(`✓ Complete cached/static subtitles detected${forcedPlatform ? ` on ${forcedPlatform}` : ''}. Find on page was selected automatically (${sourceCues.length} cues).`);
      return 'html5';
    }
  }

  // Anything that looks like a player/caption path but lacks a proven complete static timeline
  // belongs in Live. This includes fragment-only network captures and rolling/script captions.
  clearAutoFindSource();
  const hasLivePath = detectedVideoCount > 0 || detectedLiveCaptionVisible || detectedTracks.length > 0 || detectedNetwork.length > 0;
  if (hasLivePath) {
    setSourceMode('live');
    const fragmentNote = detectedTracks.length || detectedNetwork.length
      ? `No validated complete subtitle timeline was found${forcedPlatform ? ` on ${forcedPlatform}` : ''}; only fragmentary/unusable resources were available.`
      : 'No complete cached subtitle timeline was found.';
    setMessage(`${fragmentNote} Live captions was selected automatically.`);
    return 'live';
  }

  setSourceMode('upload');
  setMessage('No usable cached or live subtitle source was detected. Upload Subs / OpenSubtitles was selected automatically.');
  return 'upload';
}

function renderDetectedFrames(results) {
  const priorSelect=document.getElementById('detectedSubtitle')?.value || '';
  const identity=(selection,tracks,network)=>{
    const [kind,index]=String(selection||'').split(':');
    const item=(kind==='network'?network:kind==='html5'?tracks:[])[Number(index)];
    return item ? kind+'|'+item.frameId+'|'+(kind==='network'?item.id:[item.videoIndex,item.trackIndex,item.label,item.language,item.src].join('|')) : '';
  };
  const previousId=identity(priorSelect,detectedTracks,detectedNetwork);
  const loadedId=identity(loadedDetectedSelection,detectedTracks,detectedNetwork);
  frameInfo = [];
  detectedTracks = [];
  detectedNetwork = [];
  const allVideos = [];

  for (const result of results) {
    const frameId = result.frameId;
    const frameUrl = result.result?.frameUrl || result.extra?.frameUrl || '';
    const extra = result.extra || {};
    const videos = result.result?.videos || [];
    for (const video of videos) {
      const item = { frameId, frameUrl, ...video, extra };
      allVideos.push(item);
      for (const track of video.textTracks || []) {
        detectedTracks.push({ frameId, frameUrl, ...track, src: (video.elements || [])[track.trackIndex]?.src || '' });
      }
    }
    for (const resource of extra.networkCandidates || []) {
      if (!detectedNetwork.some(x => x.frameId === frameId && x.id === resource.id)) detectedNetwork.push({ frameId, frameUrl, ...resource });
    }
    frameInfo.push({ frameId, frameUrl, extra, videos });
  }

  allVideos.sort((a, b) => Number(b.playing) - Number(a.playing) || Number(b.area || 0) - Number(a.area || 0));
  bestFrameId = allVideos[0]?.frameId ?? 0;
  detectedVideoCount = allVideos.length;

  const videoState = document.getElementById('videoState');
  if (!allVideos.length) videoState.textContent = '';
  else {
    const playing = allVideos.filter(v => v.playing).length;
    videoState.textContent = `✓ ${allVideos.length} video player${allVideos.length === 1 ? '' : 's'} detected across this tab${playing ? ` • ${playing} playing` : ''}.`;
  }

  detectedNetwork.sort((a, b) => Number(b.capturedAt || 0) - Number(a.capturedAt || 0));

  const subtitleSelect = document.getElementById('detectedSubtitle');
  const lookup=id=>id ? [...detectedNetwork.map((_,i)=>`network:${i}`),...detectedTracks.map((_,i)=>`html5:${i}`)].find(v=>identity(v,detectedTracks,detectedNetwork)===id)||'' : '';
  const previousSelection=lookup(previousId);
  loadedDetectedSelection=lookup(loadedId);
  if(!loadedDetectedSelection) websiteSourceSnapshot=null;
  subtitleSelect.innerHTML = '';

  const totalDetected = detectedTracks.length + detectedNetwork.length;
  const placeholder = new Option(
    totalDetected ? `Choose from ${totalDetected} detected subtitle source${totalDetected === 1 ? '' : 's'}…` : 'No downloadable subtitle tracks detected',
    ''
  );
  subtitleSelect.add(placeholder);

  if (detectedTracks.length) {
    const group = document.createElement('optgroup');
    group.label = 'HTML5 / player tracks';
    detectedTracks.forEach((track, i) => {
      const label = `${track.label || 'Subtitle'}${track.language ? ` [${track.language}]` : ''}${track.mode === 'showing' ? ' • active' : ''}${track.cueCount !== null ? ` • ${track.cueCount} cues` : ''}`;
      group.appendChild(new Option(label, `html5:${i}`));
    });
    subtitleSelect.appendChild(group);
  }

  if (detectedNetwork.length) {
    const group = document.createElement('optgroup');
    group.label = 'Captured timed-text / subtitle files';
    const recommendation = recommendedDetectedSelection();
    detectedNetwork.forEach((resource, i) => {
      const kb = Math.max(1, Math.round(Number(resource.size || 0) / 1024));
      const value = `network:${i}`;
      const recommended = value === recommendation ? ' • recommended' : '';
      group.appendChild(new Option(`${resource.format || 'Timed text'} • ${kb} KB${recommended} • ${shortResourceName(resource.url)}`, value));
    });
    subtitleSelect.appendChild(group);
  }

  const recommendedSelection = recommendedDetectedSelection();
  if (detectedSelectionWasManual && previousSelection && [...subtitleSelect.options].some(option => option.value === previousSelection)) {
    subtitleSelect.value = previousSelection;
  } else if (detectedSelectionWasManual && loadedDetectedSelection && [...subtitleSelect.options].some(option => option.value === loadedDetectedSelection)) {
    subtitleSelect.value = loadedDetectedSelection;
  } else if (!detectedSelectionWasManual && recommendedSelection) {
    // The source-mode auto router decides whether this candidate is genuinely a complete
    // cached/static subtitle before loading it. Merely detecting a network fragment must not
    // force Find on page or start using an incomplete timeline.
    subtitleSelect.value = recommendedSelection;
    autoDetectedSelection = recommendedSelection;
  } else {
    subtitleSelect.value = '';
  }

  const bestFrame = frameInfo.find(f => f.frameId === bestFrameId) || frameInfo[0];
  const dom = bestFrame?.extra;
  liveActive = Boolean(dom?.liveActive);
  document.getElementById('startLive').disabled = liveActive || !allVideos.length;
  document.getElementById('stopLive').disabled = !liveActive;

  const domState = document.getElementById('domCaptionState');
  if (dom?.domCaptionVisible) {
    domState.textContent = `✓ Custom/DOM caption text detected: “${String(dom.domCaptionSample || '').replace(/\s+/g, ' ').slice(0, 110)}”${liveActive ? ' • live translation running' : ''}`;
  } else if (liveActive) {
    domState.textContent = 'Live translation is running. OpenSub is waiting for the next visible site caption.';
  } else {
    domState.textContent = '';
  }

  const html5Active = detectedTracks.some(track => track.mode === 'showing');
  const liveVisible = Boolean(dom?.domCaptionVisible);
  detectedLiveCaptionVisible = liveVisible;

  if (html5Active) setSourceBadge('html5SourceBadge', 'Active', 'active');
  else if (detectedTracks.length) setSourceBadge('html5SourceBadge', 'Available', 'ready');
  else if (detectedNetwork.length) setSourceBadge('html5SourceBadge', 'Captured', 'ready');
  else setSourceBadge('html5SourceBadge', 'Not detected', 'off');

  if (liveActive) setSourceBadge('liveSourceBadge', liveVisible ? 'Active + running' : 'Running', 'running');
  else if (liveVisible) setSourceBadge('liveSourceBadge', 'Active', 'active');
  else setSourceBadge('liveSourceBadge', 'Not detected', 'off');

  // The source buttons already display availability and running status.
  // Leave the old status hook empty for compatibility without duplicate UI copy.
  document.getElementById('captureState').textContent = '';
}

async function captureTrack(index) {
  const trackInfo = detectedTracks[Number(index)];
  if (!trackInfo) throw new Error('Choose an HTML5 subtitle track first.');
  const results = await chrome.scripting.executeScript({
    target: { tabId: currentTab.id, frameIds: [trackInfo.frameId] },
    args: [trackInfo.videoIndex, trackInfo.trackIndex],
    func: async (videoIndex, trackIndex) => {
      const video = [...document.querySelectorAll('video')][videoIndex];
      if (!video) return { error: 'Video element disappeared.' };
      const track = video.textTracks[trackIndex];
      if (!track) return { error: 'Subtitle track disappeared.' };
      const oldMode = track.mode;
      try { if (track.mode === 'disabled') track.mode = 'hidden'; } catch (_) {}
      const deadline = Date.now() + 2600;
      while ((!track.cues || !track.cues.length) && Date.now() < deadline) await new Promise(r => setTimeout(r, 120));
      const cues = track.cues ? [...track.cues].map(c => ({ start: c.startTime, end: c.endTime, text: c.text || '' })) : [];
      try { if (oldMode === 'disabled') track.mode = oldMode; } catch (_) {}
      return { cues, language: track.language || '', label: track.label || '' };
    }
  });
  const result = results?.[0]?.result;
  if (result?.error) throw new Error(result.error);
  if (!result?.cues?.length) throw new Error('The HTML5 track exists, but its cue list is inaccessible. Try another detected subtitle source or Live translation.');
  sourceCues = normalizeSubtitleCueList(result.cues);
  sourceText = cuesToSrt(sourceCues);
  sourceFileName = `${result.label || 'site-subtitles'}.srt`;
  if (result.language && LANGUAGES.some(([code]) => code === result.language) && document.getElementById('sourceLanguage').value === 'auto') document.getElementById('sourceLanguage').value = result.language;
}

async function captureNetworkResource(index) {
  const info = detectedNetwork[Number(index)];
  if (!info) throw new Error('Choose a captured timed-text resource first.');
  const result = await chrome.tabs.sendMessage(currentTab.id, { type: 'opensub-get-network-candidate', id: info.id }, { frameId: info.frameId });
  if (!result?.ok) throw new Error(result?.error || 'Could not retrieve that captured resource.');
  const parsed = parseUniversalSubtitle(result.text, result);
  sourceCues = parsed.cues;
  sourceText = cuesToSrt(sourceCues);
  sourceFileName = `${parsed.format.replace(/[^a-z0-9]+/gi, '_') || 'captured'}_subtitles.srt`;
}

async function detectLanguage(cues) {
  if (!('LanguageDetector' in self)) throw new Error('Chrome Language Detector API is unavailable. Pick the source language manually.');
  const sample = cues.slice(0, 120).map(c => c.text).join(' ').slice(0, 12000);
  if (!sample.trim()) throw new Error('There is no subtitle text to detect.');
  progress(2, 'Loading Chrome language detector…');
  const detector = await LanguageDetector.create({
    monitor(m) {
      m.addEventListener('downloadprogress', e => progress(Math.max(2, e.loaded * 15), `Downloading language detector… ${Math.round(e.loaded * 100)}%`));
    }
  });
  const results = await detector.detect(sample);
  detector.destroy?.();
  const best = results?.[0];
  if (!best?.detectedLanguage) throw new Error('Chrome could not identify the subtitle language.');
  return best.detectedLanguage;
}

function sentenceBoundaryText(text) {
  return String(text || '').replace(/\s+/g, ' ').trim();
}

function isStandaloneNonSpeechCue(text) {
  const value = sentenceBoundaryText(text);
  if (!value) return true;
  // Music/sound/action captions are already complete semantic units even without a period.
  return /^(?:\[[^\]]+\]|\([^\)]+\)|♪[^♪]*♪|♫[^♫]*♫)$/u.test(value);
}

function startsNewSpeakerTurn(text) {
  const value = sentenceBoundaryText(text);
  return /^(?:[-–—]\s+|[A-ZÀ-ÖØ-Þ][A-ZÀ-ÖØ-Þ0-9 .'-]{1,28}:\s+)/u.test(value);
}

function endsSentence(text) {
  const value = sentenceBoundaryText(text);
  if (!value) return false;
  if (isStandaloneNonSpeechCue(value)) return true;

  // Do not split on a few very common abbreviations even though they end in a period.
  const stripped = value.replace(/["'”’»）)\]}]+$/u, '').trim();
  if (/\b(?:Mr|Mrs|Ms|Dr|Prof|Sr|Jr|St|vs|etc)\.$/i.test(stripped)) return false;
  if (/\b[A-Z]\.$/.test(stripped)) return false;

  return /[.!?…。！？]["'”’»）)\]}]*$/u.test(value);
}

function joinSentenceFragments(cues) {
  let out = '';
  for (const cue of cues) {
    const part = sentenceBoundaryText(cue.text);
    if (!part) continue;
    if (!out) {
      out = part;
      continue;
    }

    // Subtitle files sometimes split a word with a trailing hyphen. Rejoin only when the next
    // fragment begins lower-case; dialogue dashes remain untouched.
    if (/-$/u.test(out) && /^[\p{Ll}]/u.test(part)) out = `${out.slice(0, -1)}${part}`;
    else out += ` ${part}`;
  }
  return out.replace(/\s+([,.;:!?…])/gu, '$1').trim();
}

function buildSentenceTranslationGroups(cues) {
  const groups = [];
  let group = [];
  let chars = 0;

  const flush = () => {
    if (!group.length) return;
    groups.push({
      cues: group,
      start: group[0].start,
      end: group[group.length - 1].end,
      text: joinSentenceFragments(group)
    });
    group = [];
    chars = 0;
  };

  for (const cue of cues) {
    const text = sentenceBoundaryText(cue.text);
    if (!text) continue;

    const previous = group[group.length - 1];
    const gap = previous ? Number(cue.start) - Number(previous.end) : 0;
    const spanIfAdded = group.length ? Number(cue.end) - Number(group[0].start) : 0;

    // These limits keep malformed/no-punctuation subtitle files from becoming giant paragraphs.
    // A clear speaker change is also a safe semantic boundary when punctuation is missing.
    if (group.length && (
      gap > 1.75 ||
      gap < -8 ||
      chars + text.length > 420 ||
      group.length >= 8 ||
      spanIfAdded > 18 ||
      startsNewSpeakerTurn(text) || independentSubtitleCue(text)
    )) flush();

    group.push(cue);
    chars += text.length + 1;

    if (endsSentence(text) || independentSubtitleCue(text)) flush();
  }
  flush();
  return groups.filter(group => group.text);
}

async function translateCompleteFileCues(cues, sourceLanguage, targetLanguage) {
  // Sentence-aware translation is intentionally *not* used for HTML5/live/rolling sources.
  // It is only called for uploaded or captured/downloaded complete subtitle resources.
  const groups = buildSentenceTranslationGroups(cues);
  if (!groups.length) return [];

  if (!('Translator' in self)) throw new Error('Chrome Translator API is unavailable. Update desktop Chrome and try again.');
  const availability = await Translator.availability({ sourceLanguage, targetLanguage });
  if (availability === 'unavailable') throw new Error(`Chrome does not currently support ${sourceLanguage} → ${targetLanguage} on this computer.`);
  progress(4, `Preparing ${sourceLanguage} → ${targetLanguage} translator…`);
  const translator = await Translator.create({
    sourceLanguage,
    targetLanguage,
    monitor(m) {
      m.addEventListener('downloadprogress', e => progress(4 + e.loaded * 16, `Downloading translation model… ${Math.round(e.loaded * 100)}%`));
    }
  });

  const out = [];
  try {
    for (let i = 0; i < groups.length; i++) {
      const group = groups[i];
      out.push(...await translateCueGroup(group,text=>translator.translate(text),targetLanguage));
      if (i % 2 === 0 || i === groups.length - 1) {
        progress(
          20 + ((i + 1) / groups.length) * 78,
          `Translating sentence ${i + 1} of ${groups.length}…`
        );
      }
    }
  } finally {
    translator.destroy?.();
  }
  return out;
}

async function translateCues(cues, sourceLanguage, targetLanguage) {
  if (!('Translator' in self)) throw new Error('Chrome Translator API is unavailable. Update desktop Chrome and try again.');
  const availability = await Translator.availability({ sourceLanguage, targetLanguage });
  if (availability === 'unavailable') throw new Error(`Chrome does not currently support ${sourceLanguage} → ${targetLanguage} on this computer.`);
  progress(4, `Preparing ${sourceLanguage} → ${targetLanguage} translator…`);
  const translator = await Translator.create({
    sourceLanguage,
    targetLanguage,
    monitor(m) {
      m.addEventListener('downloadprogress', e => progress(4 + e.loaded * 16, `Downloading translation model… ${Math.round(e.loaded * 100)}%`));
    }
  });
  const out = [];
  for (let i = 0; i < cues.length; i++) {
    const translated = await translator.translate(cues[i].text);
    out.push({ start: cues[i].start, end: cues[i].end, text: String(translated || '').trim() || cues[i].text });
    if (i % 3 === 0 || i === cues.length - 1) progress(20 + ((i + 1) / cues.length) * 78, `Translating subtitle ${i + 1} of ${cues.length}…`);
  }
  translator.destroy?.();
  return out;
}


function batchProgress(pct, text) {
  const wrap = document.getElementById('batchProgressWrap');
  const bar = document.getElementById('batchProgressBar');
  const label = document.getElementById('batchProgressText');
  wrap?.classList.remove('hidden');
  if (bar) bar.style.width = `${Math.max(0, Math.min(100, Number(pct || 0)))}%`;
  if (label) label.textContent = text || '';
}

function batchNaturalSort(files) {
  const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });
  return [...(files || [])].sort((a, b) => collator.compare(String(a?.name || ''), String(b?.name || '')));
}

function batchFileSummary(files, emptyText) {
  if (!files?.length) return emptyText;
  const names = batchNaturalSort(files).slice(0, 3).map(file => file.name).join(', ');
  const more = files.length > 3 ? ` + ${files.length - 3} more` : '';
  return `✓ ${files.length} file${files.length === 1 ? '' : 's'} selected: ${names}${more}`;
}

function batchPairStatus() {
  if (batchTranslationMethod !== 'provided') return { ready: Boolean(batchSubtitleFiles.length), warning: false, text: '' };
  if (!batchSubtitleFiles.length || !batchTranslatedSubtitleFiles.length) {
    return {
      ready: false,
      warning: false,
      text: 'Choose both complete subtitle sets. OpenSub pairs them in natural filename order and timing-checks every episode before export.'
    };
  }
  if (batchSubtitleFiles.length !== batchTranslatedSubtitleFiles.length) {
    return {
      ready: false,
      warning: true,
      text: `⚠ The sets contain different numbers of files (${batchSubtitleFiles.length} original vs ${batchTranslatedSubtitleFiles.length} translated). Add/remove files so every episode has a pair.`
    };
  }
  return {
    ready: true,
    warning: false,
    text: `✓ ${batchSubtitleFiles.length} episode pair${batchSubtitleFiles.length === 1 ? '' : 's'} ready for timing validation and dual-subtitle ZIP export.`
  };
}

function updateBatchUi() {
  const button = document.getElementById('batchTranslateZip');
  const hint = document.getElementById('batchHint');
  const pairState = document.getElementById('batchPairState');
  const useAnywayRow = document.getElementById('batchUseAnywayRow');
  const status = batchPairStatus();

  if (batchTranslationMethod === 'provided') {
    if (button) button.textContent = 'Pair subtitle sets & download dual ZIP';
    if (hint) hint.textContent = 'No machine translation is used. OpenSub pairs both sets in natural filename order, timing-checks each episode, auto-corrects consistent per-file offsets, and creates one dual-language SRT per episode.';
    if (pairState) {
      pairState.textContent = batchPairWarning ? `⚠ Timing warning: ${batchPairWarning}` : status.text;
      pairState.classList.toggle('syncwarn', Boolean(batchPairWarning) || status.warning);
      pairState.classList.toggle('syncgood', !batchPairWarning && status.ready && !status.warning);
    }
    useAnywayRow?.classList.toggle('hidden', !batchPairWarning);
  } else {
    if (button) button.textContent = batchOutputMode === 'dual'
      ? 'Translate batch & download dual ZIP'
      : 'Translate batch & download translation-only ZIP';
    if (hint) hint.textContent = batchOutputMode === 'dual'
      ? 'Uses the From / To languages below. Each original is translated once, then the translation + original are compiled into one dual-language SRT per episode. Keep the OpenSub popup open until the ZIP starts downloading.'
      : 'Uses the From / To languages below. With Auto-detect, each file is detected independently. The ZIP contains only the translated SRT for each episode. Keep the OpenSub popup open until the ZIP starts downloading.';
    if (pairState) {
      pairState.textContent = 'Choose a translated set with the same number of episodes. Files are paired in natural filename order and each pair is timing-checked before export.';
      pairState.classList.remove('syncwarn', 'syncgood');
    }
    useAnywayRow?.classList.add('hidden');
  }

  if (button) button.disabled = batchBusy || !status.ready;
}

function setBatchBusy(value) {
  batchBusy = Boolean(value);
  for (const id of ['batchSubtitleFiles', 'batchTranslatedSubtitleFiles', 'batchTranslationMethod', 'batchOutputDual', 'batchOutputTranslation', 'uploadModeSingle', 'uploadModeBatch']) {
    const input = document.getElementById(id);
    if (input) input.disabled = batchBusy;
  }
  updateBatchUi();
}

async function parseBatchFileSet(files, label = 'subtitle') {
  const sorted = batchNaturalSort(files);
  const parsed = [];
  for (let i = 0; i < sorted.length; i++) {
    const file = sorted[i];
    batchProgress(1 + ((i + 1) / Math.max(1, sorted.length)) * 3, `Reading ${label} ${i + 1}/${sorted.length}: ${file.name}`);
    const text = await file.text();
    const result = parseUniversalSubtitle(text, { url: file.name, contentType: file.type || '' });
    if (!result.cues.length) throw new Error(`${file.name}: no timed subtitle cues were found.`);
    parsed.push({ file, cues: result.cues, format: result.format });
  }
  return parsed;
}

function compileDualCueArrays(sourceInput, translatedInput) {
  const clean = cues => (cues || [])
    .map(cue => ({ start: Number(cue.start), end: Number(cue.end), text: cleanSubtitleText(cue.text) }))
    .filter(cue => cue.text && Number.isFinite(cue.start) && Number.isFinite(cue.end) && cue.end > cue.start)
    .sort((a, b) => a.start - b.start || a.end - b.end);
  const source = clean(sourceInput);
  const translated = clean(translatedInput);
  if (!source.length || !translated.length) return [];

  const boundaries = [...new Set([...source, ...translated].flatMap(cue => [cue.start, cue.end]))]
    .filter(Number.isFinite)
    .sort((a, b) => a - b);
  const compiled = [];
  for (let i = 0; i < boundaries.length - 1; i++) {
    const start = boundaries[i];
    const end = boundaries[i + 1];
    if (end - start < 0.004) continue;
    const midpoint = start + (end - start) / 2;
    const translatedIndex = findCueIndexForExport(translated, midpoint);
    const sourceIndex = findCueIndexForExport(source, midpoint);
    const translatedText = translatedIndex >= 0 ? translated[translatedIndex].text : '';
    const sourceText = sourceIndex >= 0 ? source[sourceIndex].text : '';
    const text = translatedText && sourceText ? `${translatedText}\n${sourceText}` : (translatedText || sourceText);
    if (!text) continue;
    const previous = compiled[compiled.length - 1];
    if (previous && previous.text === text && Math.abs(previous.end - start) < 0.006) previous.end = end;
    else compiled.push({ start, end, text });
  }
  return compiled;
}

function uniqueBatchDualOutputName(fileName, used) {
  const base = safeFileName(stripSubtitleExtension(fileName || 'subtitles')) || 'subtitles';
  let name = `${base} (dual).srt`;
  let n = 2;
  while (used.has(name.toLowerCase())) name = `${base} (dual) ${n++}.srt`;
  used.add(name.toLowerCase());
  return name;
}

async function buildProvidedBatchPairs(originalFiles, translatedFiles, allowWarnings = false) {
  if (originalFiles.length !== translatedFiles.length) throw new Error('The original and translated sets must contain the same number of files.');
  const originals = await parseBatchFileSet(originalFiles, 'original');
  const translations = await parseBatchFileSet(translatedFiles, 'translated');
  const pairs = [];
  const warnings = [];

  for (let i = 0; i < originals.length; i++) {
    const original = originals[i];
    const translated = translations[i];
    batchProgress(8 + ((i + 1) / Math.max(1, originals.length)) * 76, `Checking pair ${i + 1}/${originals.length}: ${original.file.name} ↔ ${translated.file.name}`);
    const alignment = analyzeSubtitleAlignment(original.cues, translated.cues);
    const risky = alignment.status === 'warning' || alignment.status === 'mismatch';
    if (risky) warnings.push(`${original.file.name} ↔ ${translated.file.name}: ${alignment.message.replace(/^⚠\s*/, '')}`);
    if (risky && !allowWarnings) {
      const err = new Error(`Timing warning for ${original.file.name} ↔ ${translated.file.name}. ${alignment.message} Check “Continue even if one or more subtitle pairs have timing warnings” to force the batch.`);
      err.batchPairWarnings = warnings;
      throw err;
    }
    const shift = alignment.status === 'offset' ? Number(alignment.shift || 0) : 0;
    const aligned = shiftSubtitleCues(translated.cues, shift);
    const dual = compileDualCueArrays(original.cues, aligned);
    if (!dual.length) throw new Error(`${original.file.name}: OpenSub could not compile a dual-language subtitle from this pair.`);
    pairs.push({ original, translated, alignment, appliedShift: shift, cues: dual });
  }
  return { pairs, warnings };
}

async function detectLanguageForBatch(cues, detector) {
  const sample = (cues || []).slice(0, 140).map(cue => cue.text).join(' ').slice(0, 14000);
  if (!sample.trim()) throw new Error('There is no subtitle text to detect.');
  const results = await detector.detect(sample);
  const best = results?.[0];
  if (!best?.detectedLanguage) throw new Error('Chrome could not identify the subtitle language.');
  return best.detectedLanguage;
}

async function translateBatchFiles(parsedFiles, sourceLanguageSetting, targetLanguage) {
  if (!('Translator' in self)) throw new Error('Chrome Translator API is unavailable. Update desktop Chrome and try again.');
  if (!parsedFiles.length) return [];

  let detector = null;
  const translators = new Map();
  const plans = [];
  try {
    if (sourceLanguageSetting === 'auto') {
      if (!('LanguageDetector' in self)) throw new Error('Chrome Language Detector API is unavailable. Pick the source language manually.');
      batchProgress(2, 'Preparing language detection…');
      detector = await LanguageDetector.create();
    }

    for (let i = 0; i < parsedFiles.length; i++) {
      const item = parsedFiles[i];
      const sourceLanguage = sourceLanguageSetting === 'auto'
        ? await detectLanguageForBatch(item.cues, detector)
        : sourceLanguageSetting;
      if (sourceLanguage === targetLanguage) throw new Error(`${item.file.name}: source and target languages are both ${targetLanguage}.`);
      const groups = buildSentenceTranslationGroups(item.cues);
      if (!groups.length) throw new Error(`${item.file.name}: no translatable timed subtitle cues were found.`);
      plans.push({ ...item, sourceLanguage, groups });
    }

    const totalGroups = plans.reduce((sum, item) => sum + item.groups.length, 0);
    let completedGroups = 0;
    const outputs = [];

    for (let fileIndex = 0; fileIndex < plans.length; fileIndex++) {
      const item = plans[fileIndex];
      const key = `${item.sourceLanguage}->${targetLanguage}`;
      let translator = translators.get(key);
      if (!translator) {
        const availability = await Translator.availability({ sourceLanguage: item.sourceLanguage, targetLanguage });
        if (availability === 'unavailable') throw new Error(`Chrome does not currently support ${item.sourceLanguage} → ${targetLanguage} on this computer.`);
        batchProgress(4 + (completedGroups / Math.max(1, totalGroups)) * 92, `Preparing ${item.sourceLanguage} → ${targetLanguage} translator…`);
        translator = await Translator.create({ sourceLanguage: item.sourceLanguage, targetLanguage });
        translators.set(key, translator);
      }

      const translatedCues = [];
      for (let groupIndex = 0; groupIndex < item.groups.length; groupIndex++) {
        const group = item.groups[groupIndex];
        translatedCues.push(...await translateCueGroup(group,text=>translator.translate(text),targetLanguage));
        completedGroups++;
        if (completedGroups % 2 === 0 || completedGroups === totalGroups) {
          batchProgress(
            5 + (completedGroups / Math.max(1, totalGroups)) * 92,
            `Translating ${fileIndex + 1}/${plans.length}: ${item.file.name} • sentence ${groupIndex + 1} / ${item.groups.length}`
          );
        }
      }
      outputs.push({ file: item.file, sourceLanguage: item.sourceLanguage, targetLanguage, cues: translatedCues });
    }
    return outputs;
  } finally {
    detector?.destroy?.();
    for (const translator of translators.values()) translator?.destroy?.();
  }
}

let crc32Table = null;
function getCrc32Table() {
  if (crc32Table) return crc32Table;
  crc32Table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = (c & 1) ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1);
    crc32Table[n] = c >>> 0;
  }
  return crc32Table;
}

function crc32(bytes) {
  const table = getCrc32Table();
  let crc = 0xFFFFFFFF;
  for (const byte of bytes) crc = table[(crc ^ byte) & 0xFF] ^ (crc >>> 8);
  return (crc ^ 0xFFFFFFFF) >>> 0;
}

function zipHeader(size) {
  return new Uint8Array(size);
}

function setZip16(view, offset, value) { view.setUint16(offset, Number(value) & 0xFFFF, true); }
function setZip32(view, offset, value) { view.setUint32(offset, Number(value) >>> 0, true); }

function zipDosDateTime(date = new Date()) {
  const year = Math.max(1980, date.getFullYear());
  return {
    time: ((date.getHours() & 31) << 11) | ((date.getMinutes() & 63) << 5) | (Math.floor(date.getSeconds() / 2) & 31),
    date: (((year - 1980) & 127) << 9) | (((date.getMonth() + 1) & 15) << 5) | (date.getDate() & 31)
  };
}

function createStoredZip(entries) {
  const encoder = new TextEncoder();
  const localParts = [];
  const centralParts = [];
  let localOffset = 0;
  const now = zipDosDateTime(new Date());

  if (entries.length > 65535) throw new Error('Too many files for a standard ZIP archive.');
  for (const entry of entries) {
    const nameBytes = encoder.encode(String(entry.name || 'subtitles.srt'));
    const dataBytes = entry.data instanceof Uint8Array ? entry.data : encoder.encode(String(entry.data || ''));
    const checksum = crc32(dataBytes);
    const flags = 0x0800; // UTF-8 file names.

    const localHeader = zipHeader(30);
    const localView = new DataView(localHeader.buffer);
    setZip32(localView, 0, 0x04034B50);
    setZip16(localView, 4, 20);
    setZip16(localView, 6, flags);
    setZip16(localView, 8, 0); // STORE: no compression, maximum compatibility.
    setZip16(localView, 10, now.time);
    setZip16(localView, 12, now.date);
    setZip32(localView, 14, checksum);
    setZip32(localView, 18, dataBytes.length);
    setZip32(localView, 22, dataBytes.length);
    setZip16(localView, 26, nameBytes.length);
    setZip16(localView, 28, 0);
    localParts.push(localHeader, nameBytes, dataBytes);

    const centralHeader = zipHeader(46);
    const centralView = new DataView(centralHeader.buffer);
    setZip32(centralView, 0, 0x02014B50);
    setZip16(centralView, 4, 20);
    setZip16(centralView, 6, 20);
    setZip16(centralView, 8, flags);
    setZip16(centralView, 10, 0);
    setZip16(centralView, 12, now.time);
    setZip16(centralView, 14, now.date);
    setZip32(centralView, 16, checksum);
    setZip32(centralView, 20, dataBytes.length);
    setZip32(centralView, 24, dataBytes.length);
    setZip16(centralView, 28, nameBytes.length);
    setZip16(centralView, 30, 0);
    setZip16(centralView, 32, 0);
    setZip16(centralView, 34, 0);
    setZip16(centralView, 36, 0);
    setZip32(centralView, 38, 0);
    setZip32(centralView, 42, localOffset);
    centralParts.push(centralHeader, nameBytes);

    localOffset += localHeader.length + nameBytes.length + dataBytes.length;
    if (localOffset > 0xFFFFFFFF) throw new Error('This subtitle batch is too large for a standard ZIP archive.');
  }

  const centralSize = centralParts.reduce((sum, part) => sum + part.length, 0);
  const end = zipHeader(22);
  const endView = new DataView(end.buffer);
  setZip32(endView, 0, 0x06054B50);
  setZip16(endView, 4, 0);
  setZip16(endView, 6, 0);
  setZip16(endView, 8, entries.length);
  setZip16(endView, 10, entries.length);
  setZip32(endView, 12, centralSize);
  setZip32(endView, 16, localOffset);
  setZip16(endView, 20, 0);
  return new Blob([...localParts, ...centralParts, end], { type: 'application/zip' });
}

function uniqueBatchOutputName(fileName, targetLanguage, used) {
  const base = safeFileName(String(fileName || 'subtitles').replace(/\.[^.]+$/, '')) || 'subtitles';
  const suffix = targetLanguage ? ` (${targetLanguage})` : ' (translated)';
  let name = `${base}${suffix}.srt`;
  let n = 2;
  while (used.has(name.toLowerCase())) name = `${base}${suffix} ${n++}.srt`;
  used.add(name.toLowerCase());
  return name;
}

function downloadBlob(blob, fileName) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = safeFileName(fileName);
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2500);
}

async function createEntry({ translatedCues = null, sourceLanguage = '', targetLanguage = '', translationMetadata = null }) {
  const liveTab=await chrome.tabs.get(currentTab.id);
  if(normalizeUrl(liveTab.url)!==pageKey) throw Error('The video page changed during translation. Reopen OpenSub and select the current subtitles.');
  const fresh=await safeStorageGet([LIBRARY_KEY]);
  library=fresh[LIBRARY_KEY] || {};
  const title = cleanTitle(currentTab?.title || 'Video page');
  const entry = library[pageKey] || {};
  const resolvedSourceKind = sourceInputKind !== 'none' ? sourceInputKind : (entry.sourceInputKind || '');
  const resolvedTimingScope = sourceInputKind !== 'none' ? sourceTimingScope : String(entry.sourceTimingScope || 'legacy-unknown');
  const siteTimingEligible = isSiteTimingEligibleScope(resolvedTimingScope);
  const hasExistingOffset = Object.prototype.hasOwnProperty.call(entry, 'offset');
  const learned = siteTimingEligible ? learnedSiteOffset(resolvedTimingScope) : null;
  const startingOffset = hasExistingOffset ? Number(entry.offset || 0) : (learned ?? 0);
  library[pageKey] = {
    ...entry,
    pageUrl: pageKey,
    title,
    enabled: true,
    offset: roundOffset(startingOffset),
    fontScale: Number(entry.fontScale || 0.045),
    sourceLanguage: sourceLanguage || entry.sourceLanguage || '',
    targetLanguage: translatedCues ? targetLanguage : '',
    sourceFileName: sourceFileName || entry.sourceFileName || 'subtitles.srt',
    sourceInputKind: resolvedSourceKind,
    sourceTimingScope: resolvedTimingScope,
    sourceText: sourceText || cuesToSrt(sourceCues),
    translatedText: translatedCues ? cuesToSrt(translatedCues) : '',
    cueCount: sourceCues.length,
    translationMethod: translatedCues ? (translationMetadata?.method || 'chrome') : '',
    translatedFileName: translatedCues ? (translationMetadata?.translatedFileName || '') : '',
    pairAlignment: translatedCues && translationMetadata?.pairAlignment ? translationMetadata.pairAlignment : null,
    siteTimingApplied: siteTimingEligible && !hasExistingOffset && learned !== null,
    autoRunGenerated: false,
    autoRunSignature: '',
    autoRunFormatPreference: 0,
    autoRunSourceUrl:'',
    alignmentVersion:translatedCues && translationMetadata?.method==='chrome' ? 2 : 0,
    updatedAt: new Date().toISOString()
  };
  // Enable the overlay before publishing the new library entry. The content script gates
  // complete/cached tracks on globalSettings.enabled, while Live mode historically bypassed
  // that gate; doing this first prevents the saved entry from being loaded as null.
  const restoredGlobalOverlay = await ensureGlobalOverlayEnabled();
  if(['network','html5'].includes(resolvedSourceKind)) try { await chrome.tabs.sendMessage(currentTab.id,{type:'opensub-manual-subtitle-applied',pageUrl:pageKey,updatedAt:library[pageKey].updatedAt},{frameId:bestFrameId||0}); } catch (_) {}
  await saveLibrary();
  await notifyTab();
  renderSavedEntry();
  // Vocabulary prewarm/cache priming is triggered by the background storage listener as soon
  // as this translated subtitle entry is saved. Keeping that work out of the page content
  // script avoids stale-runtime failures after unpacked-extension reloads.
  return {
    appliedSiteOffset: siteTimingEligible && !hasExistingOffset && learned !== null ? learned : null,
    restoredGlobalOverlay
  };
}

function downloadText(text, fileName) {
  const blob = new Blob([text], { type: 'application/x-subrip;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = safeFileName(fileName);
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1500);
}


function findCueIndexForExport(cues, time) {
  let lo = 0;
  let hi = cues.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const cue = cues[mid];
    if (time < cue.start) hi = mid - 1;
    else if (time > cue.end) lo = mid + 1;
    else return mid;
  }
  return -1;
}

function compileDualSubtitleCues(entry) {
  if (!entry?.sourceText || !entry?.translatedText) return [];
  const parse = text => parseUniversalSubtitle(text || '', { url: 'compiled-export.srt' }).cues
    .map(cue => ({ start: Number(cue.start), end: Number(cue.end), text: cleanSubtitleText(cue.text) }))
    .filter(cue => cue.text && Number.isFinite(cue.start) && Number.isFinite(cue.end) && cue.end > cue.start)
    .sort((a, b) => a.start - b.start || a.end - b.end);

  const offset = Number(entry.offset || 0);
  const shift = cues => cues
    .map(cue => ({
      start: Math.max(0, cue.start - offset),
      end: cue.end - offset,
      text: cue.text
    }))
    .filter(cue => cue.end > 0 && cue.end > cue.start + 0.001);

  const source = shift(parse(entry.sourceText));
  const translated = shift(parse(entry.translatedText));
  if (!source.length || !translated.length) return [];

  // Split at every timing boundary from either track. This preserves the same independent
  // source/translation timing OpenSub uses on-screen even when a supplied translation has
  // different cue segmentation from the original subtitle file.
  const boundarySet = new Set([0]);
  for (const cue of [...source, ...translated]) {
    boundarySet.add(Math.max(0, cue.start));
    boundarySet.add(Math.max(0, cue.end));
  }
  const boundaries = [...boundarySet].filter(Number.isFinite).sort((a, b) => a - b);
  const compiled = [];

  for (let i = 0; i < boundaries.length - 1; i++) {
    const start = boundaries[i];
    const end = boundaries[i + 1];
    if (end - start < 0.004) continue;
    const midpoint = start + (end - start) / 2;
    const translatedIndex = findCueIndexForExport(translated, midpoint);
    const sourceIndex = findCueIndexForExport(source, midpoint);
    const translatedText = translatedIndex >= 0 ? translated[translatedIndex].text : '';
    const sourceText = sourceIndex >= 0 ? source[sourceIndex].text : '';
    const text = translatedText && sourceText
      ? `${translatedText}\n${sourceText}`
      : (translatedText || sourceText);
    if (!text) continue;

    const previous = compiled[compiled.length - 1];
    if (previous && previous.text === text && Math.abs(previous.end - start) < 0.006) {
      previous.end = end;
    } else {
      compiled.push({ start, end, text });
    }
  }
  return compiled;
}

function stripSubtitleExtension(fileName) {
  const name = String(fileName || '').trim().replace(/^.*[\\/]/, '');
  return name.replace(/\.(?:srt|vtt|ass|ssa|ttml|dfxp|xml|json|smi|sami|sbv)$/i, '') || 'subtitles';
}

function looksLikeGeneratedWebsiteSourceName(fileName) {
  const name = String(fileName || '').trim().toLowerCase();
  return !name ||
    name === 'subtitles.srt' ||
    name === 'site-subtitles.srt' ||
    name.endsWith('_subtitles.srt') ||
    /shaka\s+player\s+texttrack/.test(name);
}

function websiteExportBaseName(entry) {
  try {
    const host = new URL(entry?.pageUrl || currentTab?.url || '').hostname.toLowerCase().replace(/^www\./, '');
    if (host) return host;
  } catch (_) {}
  return 'OpenSub subtitles';
}

function dualExportBaseName(entry) {
  // New entries explicitly remember whether their original subtitles came from a local upload.
  // For older saved entries, preserve a plausible user filename unless it clearly looks like one
  // of OpenSub's generated website-source names.
  const kind = String(entry?.sourceInputKind || '');
  const originalName = String(entry?.sourceFileName || '').trim();
  const fileNamedSource = kind === 'file' || kind === 'opensubtitles';
  const uploaded = fileNamedSource || (!kind && originalName && !looksLikeGeneratedWebsiteSourceName(originalName));
  return safeFileName(uploaded ? stripSubtitleExtension(originalName) : websiteExportBaseName(entry));
}

function dualSubtitleFileName(entry) {
  return `${dualExportBaseName(entry)} (dual).srt`;
}


const ASS_EXPORT_FONT_SIZES = Object.freeze({
  xsmall: 28,
  small: 34,
  medium: 40,
  large: 48,
  xlarge: 58
});

function assExportSizeName(sizeKey) {
  return ({ xsmall: 'extra-small', small: 'small', medium: 'medium', large: 'large', xlarge: 'extra-large' })[sizeKey] || 'medium';
}

function assTimestamp(seconds) {
  const totalCentiseconds = Math.max(0, Math.round(Number(seconds || 0) * 100));
  const hours = Math.floor(totalCentiseconds / 360000);
  const minutes = Math.floor((totalCentiseconds % 360000) / 6000);
  const secs = Math.floor((totalCentiseconds % 6000) / 100);
  const centiseconds = totalCentiseconds % 100;
  return `${hours}:${String(minutes).padStart(2, '0')}:${String(secs).padStart(2, '0')}.${String(centiseconds).padStart(2, '0')}`;
}

function assEscapeDialogueText(text) {
  return String(text || '')
    .replace(/\\/g, '\\\\')
    .replace(/\{/g, '\\{')
    .replace(/\}/g, '\\}')
    .replace(/\r\n|\r|\n/g, '\\N');
}

function cuesToAss(cues, sizeKey = 'medium', title = 'OpenSub dual subtitles') {
  const fontSize = ASS_EXPORT_FONT_SIZES[sizeKey] || ASS_EXPORT_FONT_SIZES.medium;
  const safeTitle = String(title || 'OpenSub dual subtitles').replace(/[\r\n]+/g, ' ').trim();
  const header = [
    '\ufeff[Script Info]',
    `Title: ${safeTitle}`,
    'ScriptType: v4.00+',
    'WrapStyle: 0',
    'ScaledBorderAndShadow: yes',
    'PlayResX: 1920',
    'PlayResY: 1080',
    '',
    '[V4+ Styles]',
    'Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding',
    `Style: OpenSub,Arial,${fontSize},&H00FFFFFF,&H000000FF,&H00000000,&H78000000,0,0,0,0,100,100,0,0,1,2,0,2,60,60,54,1`,
    '',
    '[Events]',
    'Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text'
  ];
  const events = (Array.isArray(cues) ? cues : [])
    .filter(cue => Number.isFinite(Number(cue?.start)) && Number.isFinite(Number(cue?.end)) && Number(cue.end) > Number(cue.start))
    .map(cue => `Dialogue: 0,${assTimestamp(cue.start)},${assTimestamp(cue.end)},OpenSub,,0,0,0,,${assEscapeDialogueText(cue.text)}`);
  return [...header, ...events, ''].join('\r\n');
}

function dualSubtitleAssFileName(entry, sizeKey) {
  return `${dualExportBaseName(entry)} (dual).ass`;
}

function downloadAssText(text, fileName) {
  const blob = new Blob([text], { type: 'text/x-ssa;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = safeFileName(fileName);
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1500);
}

async function resetCaptionDiscoverySession() {
  if (!currentTab?.id) return;
  try {
    const frameResults = await chrome.scripting.executeScript({
      target: { tabId: currentTab.id, allFrames: true },
      func: () => location.href
    });
    const frameIds = [...new Set(frameResults.map(result => result.frameId).filter(Number.isInteger))];
    await Promise.all(frameIds.map(frameId =>
      chrome.tabs.sendMessage(
        currentTab.id,
        { type: 'opensub-reset-caption-session' },
        { frameId }
      ).catch(() => null)
    ));
    // Give the MAIN-world probe a moment to replay only the subtitle responses captured in
    // this current page session before the dropdown is rebuilt.
    await new Promise(resolve => setTimeout(resolve, 180));
  } catch (_) {}
}

function summarizeSavedEntry(entry) {
  if (!entry) return null;
  const previewCues = text => {
    try { return parseUniversalSubtitle(text || '', { url: 'debug.srt' }).cues.slice(0, 12); } catch (_) { return []; }
  };
  return {
    title: entry.title || '',
    pageUrl: entry.pageUrl || entry.url || '',
    enabled: entry.enabled !== false,
    sourceLanguage: entry.sourceLanguage || '',
    targetLanguage: entry.targetLanguage || '',
    sourceFileName: entry.sourceFileName || '',
    sourceInputKind: entry.sourceInputKind || '',
    sourceTimingScope: entry.sourceTimingScope || '',
    cueCount: entry.cueCount ?? null,
    offset: Number(entry.offset || 0),
    updatedAt: entry.updatedAt || '',
    dynamicSource: entry.dynamicSource || '',
    translationMethod: entry.translationMethod || '',
    translatedFileName: entry.translatedFileName || '',
    pairAlignment: entry.pairAlignment || null,
    siteTimingApplied: Boolean(entry.siteTimingApplied),
    sourcePreview: previewCues(entry.sourceText),
    translatedPreview: previewCues(entry.translatedText)
  };
}

function downloadJson(data, fileName) {
  const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = safeFileName(fileName);
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1500);
}

async function buildDebugDump() {
  const frames = await inspectFrames();
  const detailedFrames = [];
  for (const frame of frames) {
    let runtimeDebug = null;
    try {
      runtimeDebug = await chrome.tabs.sendMessage(currentTab.id, { type: 'opensub-debug-dump' }, { frameId: frame.frameId });
    } catch (error) {
      runtimeDebug = { ok: false, error: error?.message || String(error) };
    }
    detailedFrames.push({
      frameId: frame.frameId,
      frameUrl: frame.result?.frameUrl || frame.extra?.frameUrl || '',
      inspectedVideos: frame.result?.videos || [],
      normalOpenSubInspection: frame.extra || null,
      runtimeDebug
    });
  }

  let plutoBindings = {};
  let rollingBindings = {};
  try {
    const data = await chrome.storage.local.get(['openSubPlutoBindings', 'openSubRollingBindings']);
    plutoBindings = data.openSubPlutoBindings || {};
    rollingBindings = data.openSubRollingBindings || {};
  } catch (_) {}

  // Query the universal rolling watcher separately so reports from live/rotating TextTrack
  // sites show whether the source was reacquired or its timeline/window was replaced.
  // The source-echo guard is source-agnostic, so include its status too; this lets reports
  // distinguish a TextTrack issue from a site DOM renderer that is duplicating the source.
  for (const frame of detailedFrames) {
    try {
      frame.rollingTrackStatus = await chrome.tabs.sendMessage(currentTab.id, { type: 'opensub-rolling-status' }, { frameId: frame.frameId });
    } catch (_) {
      frame.rollingTrackStatus = null;
    }
    try {
      frame.captionGuardStatus = await chrome.tabs.sendMessage(currentTab.id, { type: 'opensub-caption-guard-status' }, { frameId: frame.frameId });
    } catch (_) {
      frame.captionGuardStatus = null;
    }
    try {
      frame.subtitleDiscoveryStatus = await chrome.tabs.sendMessage(currentTab.id, { type: 'opensub-subtitle-discovery-status' }, { frameId: frame.frameId });
    } catch (_) {
      frame.subtitleDiscoveryStatus = null;
    }
  }

  return {
    generatedAt: new Date().toISOString(),
    extension: {
      name: chrome.runtime.getManifest().name,
      version: chrome.runtime.getManifest().version,
      versionName: chrome.runtime.getManifest().version_name || ''
    },
    tab: {
      id: currentTab?.id ?? null,
      title: currentTab?.title || '',
      url: currentTab?.url || '',
      normalizedPageKey: pageKey
    },
    popupState: {
      selectedSourceMode,
      selectedDetectedSubtitle: document.getElementById('detectedSubtitle')?.value || '',
      loadedDetectedSelection,
      autoDetectedSelection,
      detectedSelectionWasManual,
      recommendedDetectedSelection: recommendedDetectedSelection(),
      sourceFileName,
      loadedSourceCueCount: sourceCues.length,
      sourceInputKind,
      sourceTimingScope,
      translationMethod,
      providedTranslationFileName,
      providedTranslationCueCount: providedTranslationCues.length,
      providedTranslationAlignment,
      sourceLanguage: document.getElementById('sourceLanguage')?.value || '',
      targetLanguage: document.getElementById('targetLanguage')?.value || '',
      liveActive,
      bestFrameId,
      detectedTrackCount: detectedTracks.length,
      detectedNetworkCount: detectedNetwork.length
    },
    globalSettings: { ...globalSettings },
    siteTimingForThisSite: summarizeSiteTimingForDebug(),
    savedEntryForThisPage: summarizeSavedEntry(library[pageKey]),
    savedEntryBlockedByGlobalDisable: Boolean(library[pageKey] && library[pageKey].enabled !== false && globalSettings.enabled === false),
    plutoBindingForThisPage: plutoBindings[pageKey] || null,
    rollingBindingForThisPage: rollingBindings[pageKey] || null,
    detectedTracks,
    detectedNetwork: detectedNetwork.map(item => ({ ...item })),
    frames: detailedFrames
  };
}

async function refreshDetection() {
  setMessage('Refreshing player and caption detection…');
  const recovered = await ensureOpenSubRuntime();
  if (recovered) {
    // The first reset in init may have run before a stale frame was healed. Re-arm discovery
    // now that the receiver exists, then give current-session network payloads time to replay.
    await resetCaptionDiscoverySession();
  }
  const frames = await inspectFrames();
  renderDetectedFrames(frames);
  const autoMode = await autoRouteSourceMode();
  if (recovered) {
    const detail = autoMode === 'html5' ? 'Find on page' : (autoMode === 'live' ? 'Live captions' : 'Upload Subs / OpenSubtitles');
    setMessage(`✓ OpenSub restored its runtime in ${recovered} stale video frame${recovered === 1 ? '' : 's'} and selected ${detail} automatically.`);
  }
}

function migrateSiteTimingScope() {
  let changed = false;
  for (const profile of Object.values(siteTimingProfiles || {})) {
    if (!profile || typeof profile !== 'object') continue;
    if (Number(profile.scopeVersion || 0) === SITE_TIMING_SCOPE_VERSION) continue;
    // Older observations did not prove that the source was a complete cached/static
    // Find-on-page track rather than a live/rolling capture. Do not trust them.
    delete profile.learnedOffset;
    profile.sampleCount = 0;
    profile.scopeVersion = SITE_TIMING_SCOPE_VERSION;
    changed = true;
  }
  return changed;
}

function markLegacyTimingScopesUnknown() {
  let changed = false;
  for (const entry of Object.values(library || {})) {
    if (!entry || typeof entry !== 'object') continue;
    if (entry.sourceTimingScope) continue;
    entry.sourceTimingScope = 'legacy-unknown';
    changed = true;
  }
  return changed;
}

function scrubIneligibleAppliedSiteTiming() {
  let changed = false;
  for (const entry of Object.values(library || {})) {
    if (!entry || typeof entry !== 'object') continue;
    if (isSiteTimingEligibleScope(String(entry.sourceTimingScope || ''))) continue;
    if (entry.siteTimingApplied) {
      // setOffsetValue() clears siteTimingApplied after any manual correction, so a
      // remaining true flag means this value came from the old automatic site rule.
      entry.offset = 0;
      entry.siteTimingApplied = false;
      changed = true;
    }
  }
  return changed;
}

async function init() {
  populateLanguages();
  [currentTab] = await chrome.tabs.query({ active: true, currentWindow: true });
  pageKey = normalizeUrl(currentTab?.url || '');
  document.getElementById('pageTitle').textContent = cleanTitle(currentTab?.title || 'Current page');
  document.getElementById('pageUrl').textContent = pageKey;
  const data = await safeStorageGet([LIBRARY_KEY, GLOBAL_KEY, SITE_TIMING_KEY]);
  library = data[LIBRARY_KEY] || {};
  siteTimingProfiles = data[SITE_TIMING_KEY] || {};
  const timingScopeMigrated = migrateSiteTimingScope();
  const markedLegacyTimingScopes = markLegacyTimingScopesUnknown();
  const scrubbedLegacyOffsets = scrubIneligibleAppliedSiteTiming();
  if (timingScopeMigrated || markedLegacyTimingScopes || scrubbedLegacyOffsets) {
    await chrome.storage.local.set({
      [SITE_TIMING_KEY]: siteTimingProfiles,
      [LIBRARY_KEY]: library
    });
  }
  globalSettings = { enabled: true, autoRun: false, subtitleSize: 'medium', hideOriginalCaptions: false, hideTranslationCaptions: false, sourceMode: 'html5', sourceLanguage: 'auto', targetLanguage: 'en', ...(data[GLOBAL_KEY] || {}) };
  if (globalSettings.hideOriginalCaptions && globalSettings.hideTranslationCaptions) globalSettings.hideTranslationCaptions = false;
  document.getElementById('globalEnabled').checked = globalSettings.enabled !== false;
  document.getElementById('autoRunEnabled').checked = globalSettings.autoRun === true;
  document.getElementById('subtitleSize').value = globalSettings.subtitleSize || 'medium';
  document.getElementById('hideOriginalCaptions').checked = Boolean(globalSettings.hideOriginalCaptions);
  document.getElementById('hideTranslationCaptions').checked = Boolean(globalSettings.hideTranslationCaptions);
  document.getElementById('sourceLanguage').value = LANGUAGES.some(([code]) => code === globalSettings.sourceLanguage) ? globalSettings.sourceLanguage : 'auto';
  document.getElementById('targetLanguage').value = LANGUAGES.some(([code]) => code === globalSettings.targetLanguage && code !== 'auto') ? globalSettings.targetLanguage : 'en';
  populateOpenSubtitlesLanguages();
  const openSubQuery = document.getElementById('openSubQuery');
  if (openSubQuery && !openSubQuery.value) openSubQuery.value = suggestedOpenSubtitlesQuery();
  await refreshOpenSubtitlesApiStatus();
  setSourceMode(globalSettings.sourceMode || 'html5');
  setTranslationMethod('chrome');
  setUploadWorkspaceMode('single');
  setBatchTranslationMethod('chrome');
  setBatchOutputMode('dual');
  updateUploadOriginalUi();
  setBatchBusy(false);
  renderSavedEntry();

  // Opening OpenSub starts a fresh transient caption-discovery session. Saved subtitles and
  // preferences stay intact; only stale network candidates / DOM trust are re-armed.
  await resetCaptionDiscoverySession();
  await refreshDetection();
}

document.getElementById('sourceHtml5').addEventListener('click', () => setSourceMode('html5', { persist: true }));
document.getElementById('sourceLive').addEventListener('click', () => setSourceMode('live', { persist: true }));
document.getElementById('sourceUpload').addEventListener('click', () => setSourceMode('upload', { persist: true }));

document.getElementById('uploadOriginalSource').addEventListener('change', () => {
  activateUploadOriginalSource();
});

document.getElementById('openSubSearchButton').addEventListener('click', searchOpenSubtitlesFromPopup);

document.getElementById('openSubQuery').addEventListener('keydown', event => {
  if (event.key !== 'Enter') return;
  event.preventDefault();
  searchOpenSubtitlesFromPopup();
});

document.getElementById('openSubResults').addEventListener('click', event => {
  const button = event.target.closest('button[data-opensub-result-index]');
  if (!button || button.disabled) return;
  loadOpenSubtitlesResult(Number(button.dataset.opensubResultIndex));
});

document.getElementById('openSubSaveSettings').addEventListener('click', async () => {
  setOpenSubtitlesBusy(true);
  try {
    await saveOpenSubtitlesApiSettings();
  } catch (error) {
    setMessage(error?.message || String(error), true);
  } finally {
    setOpenSubtitlesBusy(false);
  }
});

document.getElementById('openSubLogin').addEventListener('click', async () => {
  setOpenSubtitlesBusy(true);
  try {
    await loginOpenSubtitlesFromPopup();
    setMessage('✓ Signed in to OpenSubtitles. Search results can now be downloaded directly into OpenSub.');
  } catch (error) {
    setMessage(error?.message || String(error), true);
  } finally {
    setOpenSubtitlesBusy(false);
  }
});

document.getElementById('openSubLogout').addEventListener('click', async () => {
  setOpenSubtitlesBusy(true);
  try {
    await logoutOpenSubtitlesFromPopup();
    setMessage('Signed out of OpenSubtitles. Your username remains saved locally; the extension API key is unchanged.');
  } catch (error) {
    setMessage(error?.message || String(error), true);
  } finally {
    setOpenSubtitlesBusy(false);
  }
});

document.getElementById('subtitleFile').addEventListener('change', async e => {
  const file = e.target.files?.[0];
  if (!file) return;
  try {
    const text = await file.text();
    const parsed = parseUniversalSubtitle(text, { url: file.name });
    sourceInputKind = 'file';
    sourceTimingScope = 'independent';
    sourceCues = parsed.cues;
    sourceText = cuesToSrt(parsed.cues);
    sourceFileName = file.name;
    uploadedSourceSnapshot = sourceSnapshot();
    document.getElementById('uploadOriginalSource').value = 'file';
    updateUploadOriginalUi();
    updateProvidedTranslationAlignment();
    setMessage(`✓ Loaded ${file.name} • ${parsed.cues.length} cues • ${parsed.format}`);
  } catch (error) {
    setMessage(error.message, true);
  }
});

async function loadDetectedSelection(selection, { automatic = false, quiet = false } = {}) {
  if (!selection) {
    if (!automatic) detectedSelectionWasManual = true;
    websiteSourceSnapshot = null;
    loadedDetectedSelection = '';
    if (selectedSourceMode === 'html5') restoreSourceSnapshot(null);
    document.getElementById('sourceState').textContent = '';
    updateUploadOriginalUi();
    updateProvidedTranslationAlignment();
    return { ok: false, empty: true };
  }

  if (!automatic) {
    detectedSelectionWasManual = true;
    autoDetectedSelection = '';
  }
  const serial = ++selectionLoadSerial;
  const [kind, indexText] = selection.split(':');
  const index = Number(indexText);
  setBusy(true);

  try {
    if (kind === 'html5') {
      setMessage('Loading the selected HTML5 subtitle track…');
      await captureTrack(index);
      if (serial !== selectionLoadSerial) return;
      sourceInputKind = 'html5';
      sourceTimingScope = classifyFindOnPageTimingScope('html5', index, sourceCues);
      loadedDetectedSelection = selection;
      websiteSourceSnapshot = sourceSnapshot();
      document.getElementById('sourceState').textContent = `✓ ${automatic ? 'Auto-selected' : 'Loaded'} ${sourceFileName} • ${sourceCues.length} cues • HTML5 track`;
      updateUploadOriginalUi();
      updateProvidedTranslationAlignment();
      if (!quiet) setMessage(automatic ? '✓ Best detected subtitle selected automatically.' : 'Subtitle track loaded. Translate it or overlay it as-is.');
      return { ok: true, selection, timingScope: sourceTimingScope, kind: 'html5' };
    } else if (kind === 'network') {
      setMessage('Loading the selected timed-text subtitle resource…');
      await captureNetworkResource(index);
      if (serial !== selectionLoadSerial) return;
      sourceInputKind = 'network';
      sourceTimingScope = classifyFindOnPageTimingScope('network', index, sourceCues);
      loadedDetectedSelection = selection;
      websiteSourceSnapshot = sourceSnapshot();
      document.getElementById('sourceState').textContent = `✓ ${automatic ? 'Auto-selected' : 'Loaded'} captured subtitles • ${sourceCues.length} cues`;
      updateUploadOriginalUi();
      updateProvidedTranslationAlignment();
      if (!quiet) setMessage(automatic ? '✓ Best detected full subtitle selected automatically.' : 'Subtitle resource loaded. Translate it or overlay it as-is.');
      return { ok: true, selection, timingScope: sourceTimingScope, kind: 'network' };
    } else {
      throw new Error('That subtitle source is no longer available. Refresh detection and try again.');
    }
  } catch (error) {
    if (serial === selectionLoadSerial) {
      loadedDetectedSelection = '';
      if (automatic) {
        autoDetectedSelection = '';
        const select = document.getElementById('detectedSubtitle');
        if (select?.value === selection) select.value = '';
        document.getElementById('sourceState').textContent = 'Automatic subtitle choice was not usable. Choose another detected source.';
      }
      if (!quiet) setMessage(error.message, true);
    }
    return { ok: false, selection, error: error?.message || String(error) };
  } finally {
    if (serial === selectionLoadSerial) setBusy(false);
  }
}

document.getElementById('detectedSubtitle').addEventListener('change', async e => {
  await loadDetectedSelection(e.target.value, { automatic: false });
});


document.getElementById('uploadModeSingle').addEventListener('click', () => setUploadWorkspaceMode('single'));
document.getElementById('uploadModeBatch').addEventListener('click', () => setUploadWorkspaceMode('batch'));

document.getElementById('batchTranslationMethod').addEventListener('change', e => {
  setBatchTranslationMethod(e.target.value);
});

document.getElementById('batchOutputDual').addEventListener('click', () => setBatchOutputMode('dual'));
document.getElementById('batchOutputTranslation').addEventListener('click', () => setBatchOutputMode('translation'));

document.getElementById('batchSubtitleFiles').addEventListener('change', e => {
  batchSubtitleFiles = [...(e.target.files || [])];
  const state = document.getElementById('batchFileState');
  if (state) state.textContent = batchFileSummary(batchSubtitleFiles, 'Select an entire season or other subtitle batch.');
  const useAnyway = document.getElementById('batchUseAnyway');
  if (useAnyway) useAnyway.checked = false;
  batchPairWarning = '';
  document.getElementById('batchUseAnywayRow')?.classList.add('hidden');
  updateBatchUi();
});

document.getElementById('batchTranslatedSubtitleFiles').addEventListener('change', e => {
  batchTranslatedSubtitleFiles = [...(e.target.files || [])];
  const useAnyway = document.getElementById('batchUseAnyway');
  if (useAnyway) useAnyway.checked = false;
  batchPairWarning = '';
  document.getElementById('batchUseAnywayRow')?.classList.add('hidden');
  updateBatchUi();
});

document.getElementById('batchUseAnyway').addEventListener('change', updateBatchUi);

document.getElementById('batchTranslateZip').addEventListener('click', async () => {
  if (!batchSubtitleFiles.length || batchBusy) return;
  const sourceLanguageSetting = document.getElementById('sourceLanguage').value;
  const targetLanguage = document.getElementById('targetLanguage').value;
  setBatchBusy(true);
  setMessage('');

  try {
    if (batchTranslationMethod === 'provided') {
      if (batchSubtitleFiles.length !== batchTranslatedSubtitleFiles.length) throw new Error('Choose the same number of original and translated subtitle files.');
      batchProgress(1, `Reading and checking ${batchSubtitleFiles.length} subtitle pair${batchSubtitleFiles.length === 1 ? '' : 's'}…`);
      const allowWarnings = Boolean(document.getElementById('batchUseAnyway')?.checked);
      let paired;
      try {
        paired = await buildProvidedBatchPairs(batchSubtitleFiles, batchTranslatedSubtitleFiles, allowWarnings);
      } catch (error) {
        if (error?.batchPairWarnings?.length) {
          batchPairWarning = error.batchPairWarnings[0];
          const row = document.getElementById('batchUseAnywayRow');
          row?.classList.remove('hidden');
          const pairState = document.getElementById('batchPairState');
          if (pairState) {
            pairState.textContent = `⚠ Timing warning: ${batchPairWarning}`;
            pairState.classList.add('syncwarn');
            pairState.classList.remove('syncgood');
          }
        }
        throw error;
      }

      batchPairWarning = '';
      batchProgress(92, 'Building dual-language subtitle ZIP…');
      const used = new Set();
      const entries = paired.pairs.map(item => ({
        name: uniqueBatchDualOutputName(item.original.file.name, used),
        data: cuesToSrt(item.cues)
      }));
      const zip = createStoredZip(entries);
      const stamp = new Date().toISOString().slice(0, 10);
      downloadBlob(zip, `OpenSub dual subtitle batch ${stamp}.zip`);
      const shifted = paired.pairs.filter(item => Math.abs(item.appliedShift) > 0.0001).length;
      batchProgress(100, `Done — ${entries.length} dual-language SRT file${entries.length === 1 ? '' : 's'} packaged into one ZIP.`);
      setMessage(`✓ Batch pair complete: ${entries.length} dual subtitle file${entries.length === 1 ? '' : 's'} created from your two language sets.${shifted ? ` OpenSub automatically aligned ${shifted} pair${shifted === 1 ? '' : 's'} with consistent timing offsets.` : ''}`);
    } else {
      batchProgress(1, `Reading ${batchSubtitleFiles.length} subtitle file${batchSubtitleFiles.length === 1 ? '' : 's'}…`);
      const parsedFiles = await parseBatchFileSet(batchSubtitleFiles, 'subtitle');
      const outputs = await translateBatchFiles(parsedFiles, sourceLanguageSetting, targetLanguage);
      const used = new Set();
      let entries;
      const stamp = new Date().toISOString().slice(0, 10);

      if (batchOutputMode === 'dual') {
        batchProgress(98, 'Compiling translated + original dual subtitles…');
        entries = outputs.map((item, index) => {
          const original = parsedFiles[index];
          const dualCues = compileDualCueArrays(original?.cues || [], item.cues);
          if (!dualCues.length) throw new Error(`${item.file.name}: OpenSub could not compile the translated batch into a dual-language subtitle.`);
          return {
            name: uniqueBatchDualOutputName(item.file.name, used),
            data: cuesToSrt(dualCues)
          };
        });
        const zip = createStoredZip(entries);
        downloadBlob(zip, `OpenSub dual subtitle batch (${targetLanguage}) ${stamp}.zip`);
        batchProgress(100, `Done — ${entries.length} dual-language SRT file${entries.length === 1 ? '' : 's'} packaged into one ZIP.`);
        const detected = sourceLanguageSetting === 'auto' ? ' with per-file language detection' : ` from ${sourceLanguageSetting}`;
        setMessage(`✓ Batch complete: ${entries.length} subtitle file${entries.length === 1 ? '' : 's'} translated${detected} → ${targetLanguage}, combined with the originals, and downloaded as a dual-subtitle ZIP.`);
      } else {
        batchProgress(98, 'Building translation-only subtitle ZIP…');
        entries = outputs.map(item => ({
          name: uniqueBatchOutputName(item.file.name, targetLanguage, used),
          data: cuesToSrt(item.cues)
        }));
        const zip = createStoredZip(entries);
        downloadBlob(zip, `OpenSub subtitle batch (${targetLanguage}) ${stamp}.zip`);
        batchProgress(100, `Done — ${entries.length} translated SRT file${entries.length === 1 ? '' : 's'} packaged into one ZIP.`);
        const detected = sourceLanguageSetting === 'auto' ? ' with per-file language detection' : ` from ${sourceLanguageSetting}`;
        setMessage(`✓ Batch complete: ${entries.length} subtitle file${entries.length === 1 ? '' : 's'} translated${detected} → ${targetLanguage} and downloaded as a translation-only ZIP.`);
      }
    }
  } catch (error) {
    setMessage(`Batch operation failed: ${error.message}`, true);
    batchProgress(0, 'Batch stopped. Fix the file/timing/language issue above and try again.');
  } finally {
    setBatchBusy(false);
  }
});

document.getElementById('translateSave').addEventListener('click', async () => {
  if (!sourceCues.length) return setMessage('Choose/capture a complete subtitle track first, or use Live translation for custom rendered captions.', true);
  if (originalOnlyDisplayModeActive()) {
    document.getElementById('saveOriginal')?.click();
    return;
  }
  setBusy(true);
  hideProgress();
  try {
    await activateExclusiveSavedOverlayMode();
    let sourceLanguage = document.getElementById('sourceLanguage').value;
    const targetLanguage = document.getElementById('targetLanguage').value;
    if (sourceLanguage === 'auto') {
      sourceLanguage = await detectLanguage(sourceCues);
      setMessage(`Detected source language: ${sourceLanguage}`);
    }
    if (sourceLanguage === targetLanguage) throw new Error('Source and target languages are the same. Choose “Show original only” in Display if you only want the source subtitles.');
    const sentenceAware = sourceInputKind === 'file' || sourceInputKind === 'opensubtitles' || sourceInputKind === 'network';
    const translated = sentenceAware
      ? await translateCompleteFileCues(sourceCues, sourceLanguage, targetLanguage)
      : await translateCues(sourceCues, sourceLanguage, targetLanguage);
    const created = await createEntry({ translatedCues: translated, sourceLanguage, targetLanguage, translationMetadata: { method: 'chrome' } });
    const plutoWatcher = await startPlutoDynamicWatcher(sourceLanguage, targetLanguage);
    const rollingWatcher = await startUniversalRollingWatcher(sourceLanguage, targetLanguage);
    progress(100, sentenceAware
      ? `Done — sentence-aware translation saved across ${translated.length} timed cues from ${sourceCues.length} source cues.`
      : `Done — ${translated.length} cues translated and saved.`);
    if (plutoWatcher?.ok) setMessage(`✓ Saved ${sourceLanguage} → ${targetLanguage} subtitles. Rolling Pluto/Shaka tracking is active.`);
    else if (rollingWatcher?.ok) setMessage(`✓ Saved ${sourceLanguage} → ${targetLanguage} subtitles. Rolling/replaced TextTrack monitoring is active.`);
    else setMessage(`✓ Saved ${sourceLanguage} → ${targetLanguage} subtitles for this page.${created?.appliedSiteOffset !== null && created?.appliedSiteOffset !== undefined ? ` Applied learned site timing ${created.appliedSiteOffset >= 0 ? '+' : ''}${Number(created.appliedSiteOffset).toFixed(2)}s.` : ''}`);
  } catch (error) {
    setMessage(`Translation failed: ${error.message}`, true);
  } finally {
    setBusy(false);
  }
});

document.getElementById('translationMethod').addEventListener('change', e => {
  setTranslationMethod(e.target.value);
});

document.getElementById('translatedSubtitleFile').addEventListener('change', async e => {
  const file = e.target.files?.[0];
  if (!file) {
    clearProvidedTranslation();
    updateProvidedTranslationAlignment();
    return;
  }
  try {
    const text = await file.text();
    const parsed = parseUniversalSubtitle(text, { url: file.name });
    providedTranslationCues = parsed.cues;
    providedTranslationText = cuesToSrt(parsed.cues);
    providedTranslationFileName = file.name;
    document.getElementById('pairUseAnyway').checked = false;
    updateProvidedTranslationAlignment();
    setMessage(`Loaded translated file ${file.name}. OpenSub checked its timing against the current original source.`);
  } catch (error) {
    clearProvidedTranslation();
    updateProvidedTranslationAlignment();
    setMessage(`Could not load translated subtitle file: ${error.message}`, true);
  }
});

document.getElementById('pairUseAnyway').addEventListener('change', updateProvidedTranslationAlignment);

document.getElementById('useProvidedTranslation').addEventListener('click', async () => {
  if (!sourceCues.length) return setMessage('Choose the website/original subtitle source first.', true);
  if (!providedTranslationCues.length) return setMessage('Choose a translated subtitle file first.', true);
  updateProvidedTranslationAlignment();
  const alignment = providedTranslationAlignment;
  const warning = alignment?.status === 'warning' || alignment?.status === 'mismatch';
  if (warning && !document.getElementById('pairUseAnyway').checked) return setMessage('OpenSub found a timing mismatch. Check “Use this translated file anyway” if you want to continue.', true);

  setBusy(true);
  try {
    await activateExclusiveSavedOverlayMode();

    const pairShift = alignment?.status === 'offset' ? Number(alignment.shift || 0) : 0;
    const alignedTranslated = shiftSubtitleCues(providedTranslationCues, pairShift);
    let sourceLanguage = document.getElementById('sourceLanguage').value;
    if (sourceLanguage === 'auto') sourceLanguage = '';
    const targetLanguage = document.getElementById('targetLanguage').value;
    const created = await createEntry({
      translatedCues: alignedTranslated,
      sourceLanguage,
      targetLanguage,
      translationMetadata: {
        method: 'provided',
        translatedFileName: providedTranslationFileName,
        pairAlignment: {
          status: alignment?.status || 'unknown',
          appliedShift: pairShift,
          confidence: Number(alignment?.score || 0)
        }
      }
    });
    const shiftNote = pairShift ? ` Translated-file alignment: ${pairShift >= 0 ? '+' : ''}${pairShift.toFixed(2)}s.` : '';
    const siteNote = created?.appliedSiteOffset !== null && created?.appliedSiteOffset !== undefined
      ? ` Applied learned site timing ${created.appliedSiteOffset >= 0 ? '+' : ''}${Number(created.appliedSiteOffset).toFixed(2)}s.`
      : '';
    setMessage(`✓ Saved your translated subtitle file with the original track.${shiftNote}${siteNote}`);
  } catch (error) {
    setMessage(`Could not save the translated subtitle pair: ${error.message}`, true);
  } finally {
    setBusy(false);
  }
});

document.getElementById('saveOriginal').addEventListener('click', async () => {
  if (!sourceCues.length) return setMessage('Choose/capture a complete subtitle track first.', true);
  setBusy(true);
  try {
    await activateExclusiveSavedOverlayMode();
    let lang = document.getElementById('sourceLanguage').value;
    if (lang === 'auto') lang = '';
    await createEntry({ translatedCues: null, sourceLanguage: lang, targetLanguage: '' });
    const rollingWatcher = await startUniversalRollingWatcher(lang || 'auto', '');
    setMessage(rollingWatcher?.ok
      ? `✓ Saved ${sourceCues.length} original subtitle cues. Rolling/replaced TextTrack monitoring is active.`
      : `✓ Saved ${sourceCues.length} original subtitle cues for this page.`);
  } catch (error) {
    setMessage(error.message, true);
  } finally {
    setBusy(false);
  }
});

function normalizeChromeLanguageHint(raw) {
  const value = String(raw || '').trim().replace(/_/g, '-');
  if (!value) return '';
  if (/^zh-(?:hant|tw|hk|mo)(?:-|$)/i.test(value)) return 'zh-Hant';
  if (/^zh(?:-|$)/i.test(value)) return 'zh';
  if (LANGUAGES.some(([code]) => code !== 'auto' && code === value)) return value;
  const base = value.split('-')[0].toLowerCase();
  return LANGUAGES.some(([code]) => code !== 'auto' && code === base) ? base : '';
}

function inferLiveSourceLanguageFromDetection() {
  const preferredNetwork = [
    ...detectedNetwork.filter(item => item.frameId === bestFrameId),
    ...detectedNetwork.filter(item => item.frameId !== bestFrameId)
  ];
  for (const item of preferredNetwork) {
    try {
      const u = new URL(item.url || '');
      if (/\/api\/timedtext$/i.test(u.pathname) && /(^|\.)youtube\.com$/i.test(u.hostname)) {
        const hinted = normalizeChromeLanguageHint(u.searchParams.get('tlang') || u.searchParams.get('lang'));
        if (hinted) return hinted;
      }
    } catch (_) {}
  }

  const preferredTracks = [
    ...detectedTracks.filter(item => item.frameId === bestFrameId && item.mode === 'showing'),
    ...detectedTracks.filter(item => item.frameId === bestFrameId),
    ...detectedTracks
  ];
  for (const track of preferredTracks) {
    const hinted = normalizeChromeLanguageHint(track.language);
    if (hinted) return hinted;
  }
  return '';
}

function liveCaptionSampleFromDetection() {
  const best = frameInfo.find(item => item.frameId === bestFrameId) || frameInfo[0];
  return String(best?.extra?.domCaptionSample || '').trim();
}

async function detectLiveLanguageInPopup(sample) {
  const text = String(sample || '').trim();
  if (!text || !('LanguageDetector' in self)) return '';
  let detector = null;
  try {
    const availability = await LanguageDetector.availability();
    if (availability === 'unavailable') return '';
    detector = await LanguageDetector.create();
    const results = await detector.detect(text.slice(0, 1000));
    return normalizeChromeLanguageHint(results?.[0]?.detectedLanguage || '');
  } catch (_) {
    return '';
  } finally {
    try { detector?.destroy?.(); } catch (_) {}
  }
}

function isGenericTranslatorFailure(error) {
  return /Other generic failures occurred|UnknownError/i.test(`${error?.name || ''}: ${error?.message || error || ''}`);
}

async function createPrimingTranslator(sourceLanguage, targetLanguage, onProgress = null) {
  return Translator.create({
    sourceLanguage,
    targetLanguage,
    monitor(m) {
      m.addEventListener('downloadprogress', event => {
        const pct = Math.max(0, Math.min(100, Math.round(Number(event.loaded || 0) * 100)));
        onProgress?.(pct);
      });
    }
  });
}

async function primeLiveTranslator(sourceLanguage, targetLanguage, sample = '') {
  if (!sourceLanguage || sourceLanguage === 'auto' || sourceLanguage === targetLanguage) return;
  if (!('Translator' in self)) throw new Error('Chrome Translator API is unavailable. Update desktop Chrome and try again.');

  const availability = await Translator.availability({ sourceLanguage, targetLanguage });
  if (availability === 'unavailable') throw new Error(`Chrome does not support ${sourceLanguage} → ${targetLanguage} on this computer.`);

  const progress = pct => setMessage(`Preparing Chrome ${sourceLanguage} → ${targetLanguage} translation… ${pct}%`);
  let translator = null;
  try {
    translator = await createPrimingTranslator(sourceLanguage, targetLanguage, progress);
    const probe = String(sample || '').trim();
    if (probe) {
      try {
        await translator.translate(probe.slice(0, 500));
      } catch (error) {
        if (!isGenericTranslatorFailure(error)) throw error;
        // Chrome can leave a Translator unusable after a TranslateKit failure. Recreate once
        // here while we still have the Start-button user activation, then verify the new one.
        try { translator?.destroy?.(); } catch (_) {}
        translator = await createPrimingTranslator(sourceLanguage, targetLanguage, progress);
        await translator.translate(probe.slice(0, 500));
      }
    }
  } finally {
    try { translator?.destroy?.(); } catch (_) {}
  }
}

document.getElementById('startLive').addEventListener('click', async () => {
  if (!currentTab?.id) return;
  const sourceLanguage = document.getElementById('sourceLanguage').value;
  const targetLanguage = document.getElementById('targetLanguage').value;
  if (sourceLanguage === targetLanguage) return setMessage('For live translation, choose a different target language.', true);
  const startButton = document.getElementById('startLive');
  startButton.disabled = true;
  let suspendedSavedState = null;
  try {
    suspendedSavedState = await suspendSavedOverlayForLive();
    // Prepare a known pair from the popup while the Start click still supplies user activation.
    // Auto mode prefers the actual player/timed-text language (YouTube exposes it as lang=...).
    // If that is unavailable, try the visible caption sample with Chrome LanguageDetector.
    let sourceLanguageHint = sourceLanguage === 'auto' ? inferLiveSourceLanguageFromDetection() : sourceLanguage;
    const sample = liveCaptionSampleFromDetection();
    if (!sourceLanguageHint && sourceLanguage === 'auto') sourceLanguageHint = await detectLiveLanguageInPopup(sample);
    if (sourceLanguageHint && sourceLanguageHint !== targetLanguage) {
      setMessage(`Preparing Chrome ${sourceLanguageHint} → ${targetLanguage} live translation…`);
      await primeLiveTranslator(sourceLanguageHint, targetLanguage, sample);
    }

    const result = await chrome.tabs.sendMessage(currentTab.id, {
      type: 'opensub-start-live', sourceLanguage, sourceLanguageHint, targetLanguage
    }, { frameId: bestFrameId });
    if (!result?.ok) throw new Error(result?.error || 'Could not start live translation.');
    liveActive = true;
    document.getElementById('stopLive').disabled = false;
    setMessage(`✓ Live translation started${sourceLanguage === 'auto' && sourceLanguageHint ? ` (${sourceLanguageHint} detected from the player)` : ''}. You can close this popup; OpenSub will keep translating visible site captions in the background.`);
  } catch (error) {
    await restoreSavedOverlayAfterFailedLiveStart(suspendedSavedState);
    startButton.disabled = false;
    setMessage(`Could not start live translation: ${error.message}`, true);
  }
});

document.getElementById('stopLive').addEventListener('click', async () => {
  try {
    await stopLiveTranslationEverywhere({ silent: true });
    setMessage('Live translation stopped.');
  } catch (error) {
    setMessage(error.message, true);
  }
});

document.getElementById('refreshDetection').addEventListener('click', refreshDetection);

document.getElementById('downloadDebugDump').addEventListener('click', async () => {
  try {
    setMessage('Collecting subtitle diagnostics…');
    const dump = await buildDebugDump();
    const host = (() => { try { return new URL(currentTab?.url || '').hostname.replace(/[^a-z0-9.-]+/gi, '_') || 'page'; } catch (_) { return 'page'; } })();
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    downloadJson(dump, `OpenSub-debug-${host}-${stamp}.json`);
    setMessage('✓ Debug dump downloaded. It is read-only and did not change subtitle state.');
  } catch (error) {
    setMessage(`Could not create debug dump: ${error.message}`, true);
  }
});




document.getElementById('sourceLanguage').addEventListener('change', async e => {
  globalSettings.sourceLanguage = e.target.value || 'auto';
  await chrome.storage.local.set({ [GLOBAL_KEY]: globalSettings });
});

document.getElementById('targetLanguage').addEventListener('change', async e => {
  globalSettings.targetLanguage = e.target.value || 'en';
  await chrome.storage.local.set({ [GLOBAL_KEY]: globalSettings });
});

document.getElementById('autoRunEnabled').addEventListener('change', async e => {
  globalSettings.autoRun = Boolean(e.target.checked);
  await chrome.storage.local.set({ [GLOBAL_KEY]: globalSettings });
  await notifyTab();
  setMessage(globalSettings.autoRun
    ? 'Auto-run enabled. OpenSub will automatically translate complete subtitles only when they match your current learning language.'
    : 'Auto-run disabled. Subtitle detection remains automatic, but translation waits for you.');
});

document.getElementById('globalEnabled').addEventListener('change', async e => {
  globalSettings.enabled = e.target.checked;
  await chrome.storage.local.set({ [GLOBAL_KEY]: globalSettings });
  await notifyTab();
});

document.getElementById('subtitleSize').addEventListener('change', async e => {
  globalSettings.subtitleSize = e.target.value || 'medium';
  await chrome.storage.local.set({ [GLOBAL_KEY]: globalSettings });
  await notifyTab();
  setMessage(`Subtitle size set to ${e.target.options[e.target.selectedIndex]?.text || 'Medium'}.`);
});

document.getElementById('hideOriginalCaptions').addEventListener('change', async e => {
  globalSettings.hideOriginalCaptions = e.target.checked;
  if (e.target.checked) {
    globalSettings.hideTranslationCaptions = false;
    const originalOnly = document.getElementById('hideTranslationCaptions');
    if (originalOnly) originalOnly.checked = false;
  }
  await chrome.storage.local.set({ [GLOBAL_KEY]: globalSettings });
  updateTrackActionMode();
  await notifyTab();
  setMessage(e.target.checked
    ? 'Translation-only mode enabled.'
    : (originalOnlyDisplayModeActive()
      ? 'Original-only mode enabled.'
      : 'Dual-caption mode enabled: OpenSub will show translation + original in one managed stack.'));
});

document.getElementById('hideTranslationCaptions').addEventListener('change', async e => {
  globalSettings.hideTranslationCaptions = e.target.checked;
  if (e.target.checked) {
    globalSettings.hideOriginalCaptions = false;
    const translationOnly = document.getElementById('hideOriginalCaptions');
    if (translationOnly) translationOnly.checked = false;
  }
  await chrome.storage.local.set({ [GLOBAL_KEY]: globalSettings });
  updateTrackActionMode();
  await notifyTab();
  setMessage(e.target.checked
    ? 'Original-only mode enabled. The main action will overlay the source subtitles using OpenSub formatting without translating them.'
    : (globalSettings.hideOriginalCaptions
      ? 'Translation-only mode enabled.'
      : 'Dual-caption mode enabled: OpenSub will show translation + original in one managed stack.'));
});

document.getElementById('entryEnabled').addEventListener('change', async e => {
  if (!library[pageKey]) return;
  if (e.target.checked) {
    await activateExclusiveSavedOverlayMode();
    await ensureGlobalOverlayEnabled();
  }
  library[pageKey].enabled = e.target.checked;
  await saveLibrary();
  await notifyTab();
});

async function setOffsetValue(value, { recordSite = false } = {}) {
  if (!library[pageKey]) return;
  library[pageKey].offset = roundOffset(value);
  library[pageKey].siteTimingApplied = false;
  await saveLibrary();
  if (recordSite) await recordSiteTimingObservation(library[pageKey].offset);
  await notifyTab();
  renderSavedEntry();
}

async function adjustOffset(delta) {
  if (!library[pageKey]) return;
  await setOffsetValue(Number(library[pageKey].offset || 0) + Number(delta || 0), { recordSite: true });
}

document.querySelectorAll('[data-offset-delta]').forEach(button => {
  button.addEventListener('click', () => adjustOffset(Number(button.dataset.offsetDelta || 0)));
});

document.getElementById('resetOffset').addEventListener('click', () => setOffsetValue(0, { recordSite: true }));

document.getElementById('forgetSiteTiming').addEventListener('click', async () => {
  const siteKey = getSiteKey();
  if (!siteKey || !siteTimingProfiles[siteKey]) return;
  delete siteTimingProfiles[siteKey];
  await chrome.storage.local.set({ [SITE_TIMING_KEY]: siteTimingProfiles });
  renderSiteTimingState();
  setMessage('Forgot the learned timing for this site. The current video offset was left unchanged.');
});

document.getElementById('downloadSource').addEventListener('click', () => {
  const e = library[pageKey];
  if (!e?.sourceText) return;
  downloadText(e.sourceText, `${safeFileName(e.title)}.${e.sourceLanguage || 'source'}.srt`);
});

document.getElementById('downloadTranslation').addEventListener('click', () => {
  const e = library[pageKey];
  if (!e?.translatedText) return;
  downloadText(e.translatedText, `${safeFileName(e.title)}.${e.targetLanguage || 'translated'}.srt`);
});

function updateDualExportUi() {
  const useAss = Boolean(document.getElementById('dualExportAss')?.checked);
  const button = document.getElementById('downloadDual');
  if (button) button.textContent = useAss ? '↓ Download dual subtitles (.ass)' : '↓ Download dual subtitles (.srt)';
}

document.getElementById('dualExportAss').addEventListener('change', updateDualExportUi);
updateDualExportUi();

document.getElementById('downloadDual').addEventListener('click', () => {
  const e = library[pageKey];
  if (!e?.sourceText || !e?.translatedText) return setMessage('A completed translation + original subtitle pair is required for dual export.', true);
  try {
    const compiled = compileDualSubtitleCues(e);
    if (!compiled.length) return setMessage('OpenSub could not compile this saved subtitle pair for export.', true);

    const useAss = Boolean(document.getElementById('dualExportAss')?.checked);
    const offset = Number(e.offset || 0);
    const offsetNote = Math.abs(offset) > 0.0001 ? ` Current ${offset >= 0 ? '+' : ''}${offset.toFixed(2)}s timing was baked into the file.` : '';

    if (useAss) {
      const sizeKey = globalSettings.subtitleSize || 'medium';
      const fontSize = ASS_EXPORT_FONT_SIZES[sizeKey] || ASS_EXPORT_FONT_SIZES.medium;
      downloadAssText(cuesToAss(compiled, sizeKey, e.title), dualSubtitleAssFileName(e, sizeKey));
      setMessage(`✓ Downloaded ${compiled.length} dual-language cues as styled ASS using OpenSub's ${assExportSizeName(sizeKey).replace('-', ' ')} size (ASS font size ${fontSize} at a 1080p reference canvas).${offsetNote}`);
    } else {
      downloadText(cuesToSrt(compiled), dualSubtitleFileName(e));
      setMessage(`✓ Downloaded ${compiled.length} dual-language cues as standard SRT (translation above original).${offsetNote}`);
    }
  } catch (error) {
    setMessage(`Could not export dual subtitles: ${error.message}`, true);
  }
});

document.getElementById('removeEntry').addEventListener('click', async () => {
  await stopUniversalRollingWatchers({ forget: true });
  delete library[pageKey];
  await saveLibrary();
  await notifyTab();
  renderSavedEntry();
  setMessage('Removed the saved subtitles for this page.');
});

document.getElementById('openLibrary').addEventListener('click', () => chrome.tabs.create({ url: chrome.runtime.getURL('library.html') }));
document.getElementById('openVocabulary').addEventListener('click', () => chrome.tabs.create({ url: chrome.runtime.getURL('vocab.html') }));

init().catch(error => setMessage(`Initialization error: ${error.message}`, true));
