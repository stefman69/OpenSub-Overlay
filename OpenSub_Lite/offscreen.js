'use strict';

const translators = new Map();
const openSubBackupBlobUrls = new Set();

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


function baseLanguageCode(code) {
  const value = String(code || '').trim().replace(/_/g, '-');
  return value ? value.split('-')[0].toLowerCase() : '';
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

  if (Number.isFinite(dur) && dur > 0 && last > dur + Math.max(8,dur*0.025)) return false;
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
    if (group.length && (gap > 1.75 || gap < -8 || chars + text.length > 420 || group.length >= 8 || span > 18 || autoRunStartsSpeaker(text) || independentSubtitleCue(text))) flush();
    group.push(cue);
    chars += text.length + 1;
    if (autoRunEndsSentence(text) || independentSubtitleCue(text)) flush();
  }
  flush();
  return groups.filter(group => group.text);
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


function autoRunLanguageCode(value) {
  const v=String(value||'').trim().replace(/_/g,'-');
  if(/^zh-(?:hant|tw|hk|mo)(?:-|$)/i.test(v))return 'zh-Hant';
  return v.toLowerCase().split('-')[0];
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
  const expected = autoRunLanguageCode(message.expectedSourceLanguage || '');
  const actual = autoRunLanguageCode(sourceLanguage);
  const targetLanguage = String(message.targetLanguage || 'en');
  if (!actual || (expected && expected !== 'auto' && expected !== actual)) {
    return { ok:true, skipped:true, reason:'language-mismatch', sourceLanguage, expectedSourceLanguage:message.expectedSourceLanguage || '', cueCount:cues.length };
  }
  if (autoRunLanguageCode(sourceLanguage) === autoRunLanguageCode(targetLanguage)) {
    return { ok:true, skipped:true, reason:'same-language', sourceLanguage, cueCount:cues.length };
  }

  const groups = autoRunBuildGroups(cues);
  const translatedCues = [];
  for (const group of groups) {
    translatedCues.push(...await translateCueGroup(group,text=>translateWithRecovery(text,sourceLanguage,targetLanguage),targetLanguage));
  }
  return {
    ok:true,
    sourceLanguage,
    targetLanguage,
    format:parsed.format,
    sourceCues:cues,
    translatedCues,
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
        const translated = await translateWithRecovery(text, sourceLanguage, targetLanguage);
        const translatedText = String(translated || '').trim() || text;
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


  if (message.type === 'opensub-offscreen-reset-session') {
    detectedLanguages.delete(String(message.sessionKey || 'default'));
    sendResponse({ ok: true });
  }
});
