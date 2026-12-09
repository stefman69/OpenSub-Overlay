'use strict';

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
  'openSubGlobal',
  'openSubSiteTiming',
  'openSubPlutoBindings',
  'openSubRollingBindings',
];
const AUTO_BACKUP_FILENAME = 'OpenSub-Overlay-auto-backup.json';
const BACKUP_DB_NAME = 'opensub-device-backup';
const BACKUP_DB_STORE = 'handles';
const BACKUP_HANDLE_KEY = 'backup-directory';
const AUTO_BACKUP_MIN_INTERVAL_MS = 5 * 60 * 1000;
let autoBackupTimer = null;

const LIBRARY_KEY = 'openSubLibrary';
const GLOBAL_KEY = 'openSubGlobal';
const SITE_TIMING_KEY = 'openSubSiteTiming';
const autoRunInFlight = new Map();

function baseLanguageCode(value) {
  return String(value || '').trim().toLowerCase().split('-')[0];
}

function autoRunLanguageCode(value) {
  const v=String(value||'').trim().replace(/_/g,'-');
  if(/^zh-(?:hant|tw|hk|mo)(?:-|$)/i.test(v))return 'zh-Hant';
  return v.toLowerCase().split('-')[0];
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


// Lite uses subtitle selectors only; no language-learning profile exists.
async function resolveAutoRunLanguageProfile() {
  const data = await chrome.storage.local.get([GLOBAL_KEY, LIBRARY_KEY]);
  const global = { enabled:true, autoRun:false, sourceLanguage:'auto', targetLanguage:'en', ...(data[GLOBAL_KEY] || {}) };
  if (global.enabled === false || global.autoRun !== true) return { enabled:false, global };
  const targetLanguage = String(global.targetLanguage || 'en');
  const chosenSource = String(global.sourceLanguage || 'auto');
  if (chosenSource !== 'auto' && autoRunLanguageCode(chosenSource) === autoRunLanguageCode(targetLanguage))
    return { enabled:false, global, reason:'same-language' };
  return { enabled:true, global, studyLanguage:chosenSource, nativeLanguage:targetLanguage };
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
    library: state.openSubLibrary || {}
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

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (!message || typeof message !== 'object') return;
  if (message.target === 'opensub-offscreen') return;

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
