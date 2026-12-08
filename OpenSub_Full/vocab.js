"use strict";

const VOCAB_KEY = 'openSubVocabulary';
const LIBRARY_KEY = 'openSubLibrary';
const AI_LANGUAGES = new Set(['en','de','es','fr','ja']);
const EXAMPLES_KEY = globalThis.OpenSubLearningExamples?.KEY || 'openSubVocabularyExamplesV1';
const VOICE_SETTINGS_KEY = 'openSubVoiceSettings';

let voiceSettings = { rate: 0.9, voices: {} };
let chromeVoices = [];
const LEARNING_SETTINGS_KEY = 'openSubLearningSettings';

const PUBLIC_DOMAIN_READING = {
  en: [
    {
      title: "Alice's Adventures in Wonderland",
      author: "Lewis Carroll",
      year: 1865,
      sourceName: "Project Gutenberg",
      sourceUrl: "https://www.gutenberg.org/ebooks/11",
      text: "Alice was beginning to get very tired of sitting by her sister on the bank, and of having nothing to do. Once or twice she had peeped into the book her sister was reading, but it had no pictures or conversations in it. So she was considering in her own mind whether the pleasure of making a daisy-chain would be worth the trouble of getting up and picking the daisies."
    },
    {
      title: "The Adventures of Sherlock Holmes",
      author: "Arthur Conan Doyle",
      year: 1892,
      sourceName: "Project Gutenberg",
      sourceUrl: "https://www.gutenberg.org/ebooks/1661",
      text: "To Sherlock Holmes she is always the woman. I have seldom heard him mention her under any other name. In his eyes she eclipses and predominates the whole of her sex. It was not that he felt any emotion akin to love for Irene Adler. All emotions, and that one particularly, were abhorrent to his cold, precise but admirably balanced mind."
    }
  ],
  de: [
    {
      title: "Hänsel und Gretel",
      author: "Brüder Grimm",
      year: 1812,
      sourceName: "Wikisource",
      sourceUrl: "https://de.wikisource.org/wiki/H%C3%A4nsel_und_Gretel_%281812%29",
      text: "Vor einem großen Walde wohnte ein armer Holzhacker mit seiner Frau und seinen zwei Kindern; das Bübchen hieß Hänsel und das Mädchen Gretel. Er hatte wenig zu beißen und zu brechen, und einmal, als große Teuerung ins Land kam, konnte er das tägliche Brot nicht mehr schaffen."
    },
    {
      title: "Die Bremer Stadtmusikanten",
      author: "Brüder Grimm",
      year: 1819,
      sourceName: "Wikisource",
      sourceUrl: "https://de.wikisource.org/wiki/Die_Bremer_Stadtmusikanten_%281819%29",
      text: "Es hatte ein Mann einen Esel, der schon lange Jahre die Säcke unverdrossen zur Mühle getragen hatte, dessen Kräfte aber nun zu Ende gingen, so daß er zur Arbeit immer untauglicher ward. Da dachte der Herr daran, ihn aus dem Futter zu schaffen, aber der Esel merkte, daß kein guter Wind wehte."
    }
  ],
  es: [
    {
      title: "Don Quijote de la Mancha",
      author: "Miguel de Cervantes",
      year: 1605,
      sourceName: "Project Gutenberg",
      sourceUrl: "https://www.gutenberg.org/ebooks/2000",
      text: "En un lugar de la Mancha, de cuyo nombre no quiero acordarme, no ha mucho tiempo que vivía un hidalgo de los de lanza en astillero, adarga antigua, rocín flaco y galgo corredor. Una olla de algo más vaca que carnero, salpicón las más noches, duelos y quebrantos los sábados y algún palomino de añadidura los domingos consumían las tres partes de su hacienda."
    },
    {
      title: "Lazarillo de Tormes",
      author: "Anónimo",
      year: 1554,
      sourceName: "Project Gutenberg",
      sourceUrl: "https://www.gutenberg.org/ebooks/320",
      text: "Pues sepa vuestra merced ante todas cosas que a mí llaman Lázaro de Tormes, hijo de Tomé González y de Antona Pérez, naturales de Tejares, aldea de Salamanca. Mi nacimiento fue dentro del río Tormes, por la cual causa tomé el sobrenombre."
    }
  ],
  fr: [
    {
      title: "Le Corbeau et le Renard",
      author: "Jean de La Fontaine",
      year: 1668,
      sourceName: "Wikisource",
      sourceUrl: "https://fr.wikisource.org/wiki/Le_Corbeau_et_le_Renard_%28La_Fontaine%29",
      text: "Maître Corbeau, sur un arbre perché, tenait en son bec un fromage. Maître Renard, par l'odeur alléché, lui tint à peu près ce langage : Hé ! bonjour, Monsieur du Corbeau. Que vous êtes joli ! que vous me semblez beau ! Sans mentir, si votre ramage se rapporte à votre plumage, vous êtes le Phénix des hôtes de ces bois."
    },
    {
      title: "Les Misérables",
      author: "Victor Hugo",
      year: 1862,
      sourceName: "Project Gutenberg",
      sourceUrl: "https://www.gutenberg.org/ebooks/17489",
      text: "En 1815, M. Charles-François-Bienvenu Myriel était évêque de Digne. C'était un vieillard d'environ soixante-quinze ans; il occupait le siège de Digne depuis 1806. Quoique ce détail ne touche en aucune manière au fond même de ce que nous avons à raconter, il n'est peut-être pas inutile."
    }
  ],
  ja: [
    {
      title: "坊っちゃん",
      author: "夏目漱石",
      year: 1906,
      sourceName: "青空文庫",
      sourceUrl: "https://www.aozora.gr.jp/cards/000148/card50420.html",
      text: "親譲りの無鉄砲で小供の時から損ばかりしている。小学校に居る時分学校の二階から飛び降りて一週間ほど腰を抜かした事がある。なぜそんな無闇をしたと聞く人があるかも知れぬ。別段深い理由でもない。"
    },
    {
      title: "吾輩は猫である",
      author: "夏目漱石",
      year: 1905,
      sourceName: "青空文庫",
      sourceUrl: "https://www.aozora.gr.jp/cards/000148/card789.html",
      text: "吾輩は猫である。名前はまだ無い。どこで生れたかとんと見当がつかぬ。何でも薄暗いじめじめした所でニャーニャー泣いていた事だけは記憶している。吾輩はここで始めて人間というものを見た。"
    }
  ]
};

let vocabulary = {};
let subtitleLibrary = {};
let minedSubtitleExamples = {};
let capabilityRevision = 0;
let currentQuestion = null;
let sessionCorrect = 0;
let sessionAnswered = 0;
let lastQuestionId = '';
let autoAdvanceTimer = 0;
let gameCorrect = 0;
let gameAnswered = 0;
let gameRound = null;
let gameAdvanceTimer = 0;
let gameEpoch = 0;
const lastExerciseEntryByMode = { cloze: '', listen: '' };
let gameGeneratedSession = null;
let gameGeneratedSessionKey = '';
const gameSentenceCache = new Map();
let contextEntries = [];
let activeContextWordId = '';
let currentContextText = '';
let currentContextLanguage = '';
let currentContextTargetLanguage = '';
let currentContextTitle = '';
let contextLookupRequest = 0;
let generatedSession = null;
let learningSettings = {};
let currentStudyLanguage = '';
let currentNativeLanguage = '';
let currentReadingCandidates = [];
let currentLookupSelection = null;
let currentContextSourceUrl = '';
const gutenbergTextCache = new Map();
const readingDiscoveryCache = new Map();
let wordGameState = null;
let wordGameEpoch = 0;
let corpusWordCache = new Map();

function allEntries() {
  return Object.values(vocabulary || {}).filter(e => e && e.original && Array.isArray(e.translations) && e.translations.length);
}

function allWordExamples(saved) {
  const original = Array.isArray(saved.examples) ? saved.examples : [];
  const discovered = Array.isArray(minedSubtitleExamples[saved.id]) ? minedSubtitleExamples[saved.id] : [];
  const seen = new Set();
  return [...original, ...discovered].filter(example => {
    const key = normalizeAnswer(example?.original || '');
    if (!key || seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

// Present either stored subtitle direction as STUDY -> NATIVE without changing the
// saved record. An English->German word is therefore available in a German->English
// bank, including every German alternative. storageId always identifies the real
// record: grading, editing, deleting and backups never operate on a synthetic id.
function orientedEntries(studyLanguage = currentStudyLanguage, nativeLanguage = currentNativeLanguage) {
  const study = baseLanguage(studyLanguage), native = baseLanguage(nativeLanguage);
  if (!study || !native || study === native) return [];
  const result = [];
  for (const saved of allEntries()) {
    const source = baseLanguage(saved.sourceLanguage), target = baseLanguage(saved.targetLanguage);
    if (source === study && target === native) {
      result.push({ ...saved, examples:allWordExamples(saved), storageId: saved.id, reversed: false });
    } else if (source === native && target === study) {
      saved.translations.forEach((word, reverseIndex) => {
        if (!String(word || '').trim()) return;
        result.push({ ...saved, id: `${saved.id}~reverse~${reverseIndex}`,
          storageId: saved.id, reversed: true, reverseIndex,
          original: String(word).trim(), translations: [saved.original],
          standardMeaning: saved.original,
          dictionaryMeanings: [saved.original],
          contextMeaning: '',
          sourceLanguage: study, targetLanguage: native,
          contextOriginal: saved.contextTranslated || '',
          contextTranslated: saved.contextOriginal || '',
          examples:allWordExamples(saved).map(example => ({ ...example,
            original: example.translated || '', translated:example.original || '', meaning:'' })) });
      });
    }
  }
  // Exact duplicates can be saved from both playback directions. Keep every
  // physical record, but show/practice that word pair only once.
  const seen = new Set();
  return result.filter(e => {
    const key = `${normalizeAnswer(e.original)}|${(e.translations || []).map(normalizeAnswer).sort().join('|')}`;
    if (seen.has(key)) return false;
    seen.add(key); return true;
  });
}

function entries() {
  return orientedEntries();
}

function reversedPracticeView(e) {
  return { ...e, id: `${e.id}~practice`, storageId: e.storageId || e.id,
    original: String(e.translations?.[0] || ''), translations: [e.original],
    dictionaryMeanings: [e.original],
    sourceLanguage: e.targetLanguage, targetLanguage: e.sourceLanguage,
    contextOriginal: e.contextTranslated || '', contextTranslated: e.contextOriginal || '' };
}

function exerciseEntries() {
  return document.getElementById('gameDirection')?.value === 'native'
    ? entries().filter(e => e.translations?.length).map(reversedPracticeView)
    : entries();
}

function baseLanguage(code) {
  const value = String(code || '').trim().replace(/_/g,'-');
  if (!value) return '';
  if (/^zh-hant/i.test(value)) return 'zh-Hant';
  return value.split('-')[0].toLowerCase();
}

function languageName(code) {
  const value = String(code || '').trim();
  if (!value) return '?';
  try { return new Intl.DisplayNames([chrome.i18n?.getUILanguage?.() || navigator.language || 'en'], { type: 'language' }).of(value) || value; }
  catch (_) { return value; }
}

function vocabularyId(sourceLanguage, targetLanguage, original) {
  const raw = `${baseLanguage(sourceLanguage)}|${baseLanguage(targetLanguage)}|${String(original || '').normalize('NFKC').toLocaleLowerCase()}`;
  let hash = 2166136261;
  for (let i = 0; i < raw.length; i++) {
    hash ^= raw.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return `word-${(hash >>> 0).toString(16)}`;
}



function languageCounts() {
  const sources = new Map();
  const targets = new Map();
  const bump = (map, code, amount = 1) => {
    const lang = baseLanguage(code);
    if (!lang || lang === 'auto') return;
    map.set(lang, (map.get(lang) || 0) + amount);
  };
  for (const e of allEntries()) {
    bump(sources, e.sourceLanguage, 4); bump(sources, e.targetLanguage, 4);
    bump(targets, e.sourceLanguage, 4); bump(targets, e.targetLanguage, 4);
  }
  for (const lib of Object.values(subtitleLibrary || {})) {
    bump(sources, lib?.sourceLanguage, 1); bump(sources, lib?.targetLanguage, 1);
    bump(targets, lib?.sourceLanguage, 1); bump(targets, lib?.targetLanguage, 1);
  }
  return { sources, targets };
}

function maxCountLanguage(map, exclude = '') {
  return [...map.entries()]
    .filter(([lang]) => lang && lang !== exclude)
    .sort((a,b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0]?.[0] || '';
}

function inferLanguageDefaults() {
  const { sources, targets } = languageCounts();
  const browser = baseLanguage(chrome.i18n?.getUILanguage?.() || navigator.language || 'en') || 'en';
  // Chrome's language is a safer first-time native-language suggestion than
  // whichever side of a subtitle pair happened to be downloaded first.
  const inferredNative = browser;
  const inferredStudy = maxCountLanguage(sources, inferredNative) || maxCountLanguage(sources) || '';
  return { inferredNative, inferredStudy, sources, targets };
}

function fillLanguageSelect(select, languages, selected, fallbackLabel = 'No language detected') {
  select.replaceChildren();
  const ordered = [...new Set(languages.filter(Boolean))].sort((a,b) => languageName(a).localeCompare(languageName(b)));
  if (!ordered.length) {
    const opt = document.createElement('option');
    opt.value = '';
    opt.textContent = fallbackLabel;
    select.appendChild(opt);
    return '';
  }
  for (const lang of ordered) {
    const opt = document.createElement('option');
    opt.value = lang;
    opt.textContent = languageName(lang);
    select.appendChild(opt);
  }
  select.value = ordered.includes(selected) ? selected : ordered[0];
  return select.value;
}

async function saveLearningSettings() {
  learningSettings = {
    ...learningSettings,
    studyLanguage: currentStudyLanguage,
    nativeLanguage: currentNativeLanguage,
    nativeLanguageConfirmed: Boolean(learningSettings.nativeLanguageConfirmed),
    quizDirection: document.getElementById('quizDirection')?.value || 'original',
    gameDirection: document.getElementById('gameDirection')?.value || 'study',
    wordleDirection: document.getElementById('wordleDirection')?.value || 'study',
    crosswordDirection: document.getElementById('crosswordDirection')?.value || 'study',
    scrabbleDirection: document.getElementById('scrabbleDirection')?.value || 'study',
    gameSentenceSource: document.getElementById('gameSentenceSource')?.value || learningSettings.gameSentenceSource || 'ai'
  };
  await chrome.storage.local.set({ [LEARNING_SETTINGS_KEY]: learningSettings });
  requestPermanentDictionaryExpansion();
}

function requestPermanentDictionaryExpansion() {
  // CacheStorage keeps uncompressed selected-language dictionaries on disk;
  // existing parsed JSON in memory stays bounded by the shard LRU.
  if (!currentStudyLanguage || !currentNativeLanguage ||
      currentStudyLanguage === currentNativeLanguage ||
      typeof OpenSubDictionary?.keepLanguagePairUnpacked !== 'function') return;
  void OpenSubDictionary.keepLanguagePairUnpacked(currentStudyLanguage, currentNativeLanguage)
    .catch(error => console.warn('OpenSub dictionary expansion will retry next time:', error));
}

function offerNativeLanguageSetup() {
  // Existing users who explicitly chose a native language should not be
  // interrupted after an extension update. Fresh users confirm it once.
  if (learningSettings.nativeLanguageConfirmed || learningSettings.nativeLanguage) return;
  const dialog = document.getElementById('nativeLanguageSetup');
  const select = document.getElementById('nativeSetupChoice');
  if (!dialog || !select) return;
  const languages = new Set([...languageCounts().sources.keys(),
    'en','de','es','fr','it','pt','nl','sv','pl','ru','ja','ko','zh','ar','hi','tr','uk']);
  fillLanguageSelect(select, [...languages], currentNativeLanguage || 'en');
  try { dialog.showModal(); } catch (_) { dialog.setAttribute('open',''); }
}

function refreshLanguageSelectors({ infer = false } = {}) {
  const studySelect = document.getElementById('studyLanguage');
  const nativeSelect = document.getElementById('nativeLanguage');
  if (!studySelect || !nativeSelect) return;
  const info = inferLanguageDefaults();
  if (infer || !currentNativeLanguage) currentNativeLanguage = baseLanguage(learningSettings.nativeLanguage) || info.inferredNative;
  if (infer || !currentStudyLanguage) currentStudyLanguage = baseLanguage(learningSettings.studyLanguage) || info.inferredStudy;

  const sourceLanguages = [...info.sources.keys()];
  const targetLanguages = [...info.targets.keys()];
  if (currentStudyLanguage && !sourceLanguages.includes(currentStudyLanguage)) sourceLanguages.push(currentStudyLanguage);
  if (currentNativeLanguage && !targetLanguages.includes(currentNativeLanguage)) targetLanguages.push(currentNativeLanguage);
  const browser = baseLanguage(chrome.i18n?.getUILanguage?.() || navigator.language || 'en');
  if (browser && !sourceLanguages.includes(browser)) sourceLanguages.push(browser);
  if (browser && !targetLanguages.includes(browser)) targetLanguages.push(browser);

  if (currentStudyLanguage === currentNativeLanguage) {
    currentStudyLanguage = maxCountLanguage(info.sources, currentNativeLanguage) || '';
  }

  currentStudyLanguage = fillLanguageSelect(studySelect, sourceLanguages, currentStudyLanguage, 'No subtitle language detected');
  currentNativeLanguage = fillLanguageSelect(nativeSelect, targetLanguages, currentNativeLanguage, 'No translation language detected');
  const note = document.getElementById('languageAssumption');
  if (note) {
    note.textContent = currentStudyLanguage
      ? `Shared ${languageName(currentStudyLanguage)} ↔ ${languageName(currentNativeLanguage || info.inferredNative)} vocabulary bank. Words saved from either subtitle direction are included. Change your learning or native language here.`
      : 'Save or translate a subtitle track and OpenSub will infer the language you are learning.';
  }
}

function refreshLanguageScopedViews() {
  sessionCorrect = 0;
  sessionAnswered = 0;
  lastQuestionId = '';
  updateScore();
  gameCorrect = 0;
  gameAnswered = 0;
  updateGameScore();
  updateCount();
  updateWordGameLanguageControls();
  renderWords();
  refreshContextPairs();
  updateContextButton();
  void refreshLearningCapabilities();
  nextQuestion();
  if (!document.getElementById('exercisesPanel')?.classList.contains('hidden')) startGameRound();
  if (!document.getElementById('gamesPanel')?.classList.contains('hidden')) startWordGame();
}

function stripPracticeMarkdown(value) {
  return String(value || '')
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/__([^_]+)__/g, '$1')
    .replace(/^\s{0,3}#{1,6}\s+/gm, '')
    .replace(/^\s*[-*]\s+/gm, '')
    .replace(/\*+/g, '')
    .replace(/_{2,}/g, '')
    .trim();
}

function cleanLookupTranslationText(value) {
  let text = stripPracticeMarkdown(value).replace(/\s+/g, ' ').trim();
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

function cleanSpeechText(value) {
  return stripPracticeMarkdown(value)
    .replace(/[`~]/g, '')
    .replace(/\s+\n/g, '\n')
    .trim();
}

function normalizeAnswer(value) {
  let s = String(value || '').trim().toLocaleLowerCase();
  s = s.normalize('NFKD').replace(/\p{M}+/gu, '');
  s = s.replace(/ß/g, 'ss').replace(/æ/g, 'ae').replace(/œ/g, 'oe').replace(/ø/g, 'o').replace(/ł/g, 'l');
  s = s.replace(/[‐‑‒–—―\-_]/g, '');
  s = s.replace(/[^\p{L}\p{N}\s]/gu, '');
  s = s.replace(/\s+/g, ' ').trim();
  return s;
}

function answerMatches(answer, accepted) {
  const n = normalizeAnswer(answer);
  const compact = n.replace(/\s/g, '');
  if (!n) return false;
  return accepted.some(candidate => {
    const c = normalizeAnswer(candidate);
    return n === c || compact === c.replace(/\s/g, '');
  });
}

async function saveVocabulary() {
  // A new word (including one saved from Wordle/Scrabble) must be available to
  // the Scrabble rack/corpus on the next round, whichever direction is chosen.
  corpusWordCache.clear();
  await chrome.storage.local.set({ [VOCAB_KEY]: vocabulary });
}

function updateCount() {
  document.getElementById('wordCount').textContent = String(entries().length);
}

function updateScore() {
  document.getElementById('scoreCorrect').textContent = String(sessionCorrect);
  document.getElementById('scoreAnswered').textContent = String(sessionAnswered);
  document.getElementById('scorePercent').textContent = sessionAnswered ? `${Math.round(sessionCorrect / sessionAnswered * 100)}%` : '—';
}

function chooseQuestion() {
  const list = entries();
  if (!list.length) return null;
  const pool = list.length > 1 ? list.filter(e => e.id !== lastQuestionId) : list;
  const entry = pool[Math.floor(Math.random() * pool.length)];
  const setting = document.getElementById('quizDirection').value;
  const direction = setting === 'random' ? (Math.random() < .5 ? 'original' : 'translation') : setting;
  const translationPrompt = entry.translations[Math.floor(Math.random() * entry.translations.length)];
  return {
    id: entry.id,
    direction,
    prompt: direction === 'original' ? entry.original : translationPrompt,
    accepted: direction === 'original'
      ? [...new Set([...(entry.translations || []), ...(entry.dictionaryMeanings || [])])]
      : [entry.original],
    promptLanguage: direction === 'original' ? entry.sourceLanguage : entry.targetLanguage,
    answerLanguage: direction === 'original' ? entry.targetLanguage : entry.sourceLanguage,
    entry
  };
}

function nextQuestion() {
  if (autoAdvanceTimer) {
    clearTimeout(autoAdvanceTimer);
    autoAdvanceTimer = 0;
  }
  currentQuestion = chooseQuestion();
  const empty = document.getElementById('quizEmpty');
  const card = document.getElementById('quizCard');
  if (!currentQuestion) {
    empty.classList.remove('hidden');
    card.classList.add('hidden');
    return;
  }
  empty.classList.add('hidden');
  card.classList.remove('hidden');
  lastQuestionId = currentQuestion.id;
  document.getElementById('quizLanguage').textContent = `${languageName(currentQuestion.promptLanguage)} → ${languageName(currentQuestion.answerLanguage)}`;
  document.getElementById('quizPrompt').textContent = currentQuestion.prompt;
  const e = currentQuestion.entry;
  document.getElementById('quizContext').textContent = [e.contextOriginal, e.contextTranslated].filter(Boolean).join('  →  ');
  const answer = document.getElementById('quizAnswer');
  answer.value = '';
  answer.disabled = false;
  document.getElementById('submitAnswer').disabled = false;
  const result = document.getElementById('quizResult');
  result.textContent = '';
  result.className = 'result';
  document.getElementById('nextQuestion').classList.add('hidden');
  document.getElementById('skipQuestion').classList.remove('hidden');
  setTimeout(() => answer.focus(), 0);
}

async function gradeAnswer() {
  if (!currentQuestion) return;
  const answerEl = document.getElementById('quizAnswer');
  const answer = answerEl.value;
  if (!String(answer).trim()) return;
  const correct = answerMatches(answer, currentQuestion.accepted);
  sessionAnswered += 1;
  if (correct) sessionCorrect += 1;
  const e = vocabulary[currentQuestion.entry.storageId || currentQuestion.id];
  if (e) {
    if (correct) e.correctCount = Number(e.correctCount || 0) + 1;
    else e.incorrectCount = Number(e.incorrectCount || 0) + 1;
    e.lastReviewedAt = new Date().toISOString();
    e.updatedAt = e.updatedAt || e.createdAt || new Date().toISOString();
    await saveVocabulary();
  }
  updateScore();
  const result = document.getElementById('quizResult');
  result.className = `result ${correct ? 'correct' : 'wrong'}`;
  result.replaceChildren();
  const verdict = document.createElement('div');
  verdict.className = 'quiz-verdict';
  verdict.textContent = correct ? '✓ Correct' : '✕ Incorrect';
  result.appendChild(verdict);
  if (!correct) {
    const correction = document.createElement('div');
    correction.className = 'correct-answer';
    correction.textContent = `Correct: ${currentQuestion.accepted.join(' / ')}`;
    result.appendChild(correction);
  }
  // Reveal the primary sense and two alternatives only AFTER grading: displaying
  // these on the question face would give away the answer.
  const entry = currentQuestion.entry;
  if (currentQuestion.direction === 'original' && entry) {
    const meanings = [...new Set((entry.dictionaryMeanings || entry.translations || [])
      .map(x => String(x || '').trim()).filter(Boolean))].slice(0,3);
    if (meanings.length) {
      const senses = document.createElement('div');
      senses.className = 'correct-answer';
      senses.textContent = `Dictionary: ${meanings[0]}${meanings.length > 1 ? ' (' + meanings.slice(1).join(', ') + ')' : ''}`;
      result.appendChild(senses);
    }
  }
  answerEl.disabled = true;
  document.getElementById('submitAnswer').disabled = true;
  document.getElementById('nextQuestion').classList.add('hidden');
  document.getElementById('skipQuestion').classList.add('hidden');
  renderWords();
  autoAdvanceTimer = setTimeout(() => {
    autoAdvanceTimer = 0;
    nextQuestion();
  }, 2500);
}

function wordAccuracy(e) {
  const c = Number(e.correctCount || 0), w = Number(e.incorrectCount || 0), t = c + w;
  return t ? c / t : null;
}

function weaknessScore(e) {
  const c = Number(e.correctCount || 0);
  const w = Number(e.incorrectCount || 0);
  const total = c + w;
  const acc = total ? c / total : 0;
  return (total === 0 ? 8 : 0) + w * 4 + (1 - acc) * 5 - Math.min(c, 8) * 0.2;
}

function sortedFilteredEntries() {
  const filter = normalizeAnswer(document.getElementById('wordFilter').value);
  let list = entries().filter(e => !filter || normalizeAnswer(`${e.original} ${(e.translations || []).join(' ')}`).includes(filter));
  const sort = document.getElementById('wordSort').value;
  list.sort((a,b) => {
    if (sort === 'fewest-correct') return Number(a.correctCount || 0) - Number(b.correctCount || 0) || String(a.original).localeCompare(String(b.original));
    if (sort === 'most-correct') return Number(b.correctCount || 0) - Number(a.correctCount || 0) || String(a.original).localeCompare(String(b.original));
    if (sort === 'most-missed') return Number(b.incorrectCount || 0) - Number(a.incorrectCount || 0) || String(a.original).localeCompare(String(b.original));
    if (sort === 'lowest-accuracy') {
      const aa = wordAccuracy(a), bb = wordAccuracy(b);
      return (aa === null ? -.01 : aa) - (bb === null ? -.01 : bb) || Number(b.incorrectCount || 0) - Number(a.incorrectCount || 0);
    }
    if (sort === 'newest') return String(b.createdAt || '').localeCompare(String(a.createdAt || ''));
    return String(a.original).localeCompare(String(b.original), undefined, { sensitivity:'base' });
  });
  return list;
}

function updateVocabularyView(view, nextOriginal, nextTranslations) {
  const saved = vocabulary[view.storageId || view.id];
  if (!saved) return false;
  if (view.reversed) {
    if (nextTranslations.length !== 1 || !saved.translations?.[view.reverseIndex]) return false;
    saved.translations[view.reverseIndex] = nextOriginal;
    saved.original = nextTranslations[0];
  } else {
    saved.original = nextOriginal;
    saved.translations = [...new Set(nextTranslations)];
    saved.standardMeaning = saved.translations[0];
  }
  // Manual edits invalidate the previously cached dictionary ranking.
  // The explicitly edited translation list remains authoritative for quizzes.
  saved.dictionaryMeanings = [];
  saved.updatedAt = new Date().toISOString();
  return true;
}

function removeVocabularyView(view) {
  const id = view.storageId || view.id, saved = vocabulary[id];
  if (!saved) return false;
  if (view.reversed && saved.translations.length > 1) {
    saved.translations.splice(view.reverseIndex, 1);
    saved.updatedAt = new Date().toISOString();
  } else delete vocabulary[id];
  return true;
}

function renderWords() {
  updateCount();
  const listEl = document.getElementById('wordList');
  listEl.innerHTML = '';
  const list = sortedFilteredEntries();
  document.getElementById('wordsEmpty').classList.toggle('hidden', list.length !== 0);
  for (const e of list) {
    const row = document.createElement('div');
    row.className = 'wordrow';
    const original = document.createElement('div');
    original.className = 'wordoriginal';
    original.textContent = e.original;
    const translations = document.createElement('div');
    translations.className = 'translations';
    translations.textContent = (e.translations || []).join(', ');
    const languages = document.createElement('div');
    languages.className = 'languages';
    languages.textContent = `${languageName(e.sourceLanguage)} → ${languageName(e.targetLanguage)}`;
    const correct = document.createElement('div');
    correct.className = 'stat';
    correct.textContent = `✓ ${Number(e.correctCount || 0)}`;
    const wrong = document.createElement('div');
    wrong.className = 'stat';
    wrong.textContent = `✕ ${Number(e.incorrectCount || 0)}`;
    const accuracy = document.createElement('div');
    accuracy.className = 'accuracy';
    const acc = wordAccuracy(e);
    accuracy.textContent = acc === null ? '—' : `${Math.round(acc * 100)}%`;
    const actions = document.createElement('div');
    actions.className = 'rowactions';
    const speak = document.createElement('button');
    speak.textContent = '🔊';
    speak.title = 'Hear word';
    speak.onclick = () => speakText(e.original, e.sourceLanguage);
    const edit = document.createElement('button');
    edit.textContent = 'Edit';
    edit.onclick = async () => {
      const nextOriginal = prompt('Original word', e.original);
      if (nextOriginal === null) return;
      const nextTranslations = prompt(e.reversed
        ? 'Native-language meaning (one value; this word was saved from the opposite subtitle direction)'
        : 'Accepted translations, separated by commas', (e.translations || []).join(', '));
      if (nextTranslations === null) return;
      const vals = nextTranslations.split(/[,;]+/).map(v => v.trim()).filter(Boolean);
      if (!nextOriginal.trim() || !vals.length) return;
      if (e.reversed && vals.length !== 1) {
        alert('A reverse-direction entry has one shared native-language meaning. Edit it with one value, or save another word separately.');
        return;
      }
      if (!updateVocabularyView(e, nextOriginal.trim(), vals)) return;
      await saveVocabulary();
      renderWords();
      nextQuestion();
      refreshContextPairs();
    };
    const remove = document.createElement('button');
    remove.className = 'danger';
    remove.textContent = 'Remove';
    remove.onclick = async () => {
      if (!confirm(`Remove “${e.original}” from Language Practice?`)) return;
      if (!removeVocabularyView(e)) return;
      await saveVocabulary();
      renderWords();
      nextQuestion();
      refreshContextPairs();
    };
    actions.append(speak, edit, remove);
    const meaning = document.createElement('div');
    meaning.className = 'wordmeaning';
    const core = e.standardMeaning || e.translations?.[0] || '';
    const cue = e.contextMeaning || '';
    const dictionarySenses = [...new Set((e.dictionaryMeanings || e.translations || [])
      .map(x=>String(x || '').trim()).filter(Boolean))].slice(0, 3);
    const extraSenses = dictionarySenses.filter(x => normalizeAnswer(x) !== normalizeAnswer(core)).slice(0, 2);
    meaning.textContent = `Dictionary: ${core}${extraSenses.length ? ' ('+extraSenses.join(', ')+')' : ''}` +
      (cue && normalizeAnswer(cue) !== normalizeAnswer(core) ? `  ·  In subtitle: ${cue}` : '');
    row.append(original, translations, languages, correct, wrong, accuracy, actions, meaning);
    const examples = Array.isArray(e.examples) && e.examples.length
      ? e.examples : ((e.contextOriginal || e.contextTranslated)
        ? [{ original:e.contextOriginal, translated:e.contextTranslated, meaning:cue }] : []);
    if (examples.length) {
      const detail = document.createElement('details');
      detail.className = 'wordcontext';
      const summary = document.createElement('summary');
      summary.textContent = examples.length > 1 ? `View ${examples.length} subtitle examples` : 'View subtitle example';
      detail.appendChild(summary);
      for (const example of examples) {
        const block = document.createElement('div');
        block.className = 'wordexample';
        for (const [label, value] of [
          ['Original', example.original], ['Translation', example.translated],
          ['Meaning here', example.meaning]
        ]) {
          if (!value) continue;
          const line = document.createElement('p');
          const heading = document.createElement('strong');
          heading.textContent = `${label}: `;
          line.append(heading, document.createTextNode(value));
          block.appendChild(line);
        }
        detail.appendChild(block);
      }
      row.appendChild(detail);
    }
    listEl.appendChild(row);
  }
}

/* ---------------- Speech ---------------- */

function ttsLanguage(code) {
  const base = baseLanguage(code);
  const map = { en:'en-US', de:'de-DE', es:'es-ES', fr:'fr-FR', ja:'ja-JP', it:'it-IT', pt:'pt-BR', ko:'ko-KR', zh:'zh-CN' };
  return map[base] || code || undefined;
}

function clampSpeechRate(value) {
  return Math.max(0.5, Math.min(2, Number(value || 0.9)));
}

function speechRate() {
  return clampSpeechRate(voiceSettings?.rate || document.getElementById('speechRate')?.value || 0.9);
}

function voiceLanguageKey(code) {
  return baseLanguage(code) || String(code || '').trim().toLowerCase();
}

function voiceLabel(voice) {
  const lang = String(voice?.lang || '').trim();
  const locality = voice?.remote ? 'remote' : 'local';
  return `${String(voice?.voiceName || 'Unnamed voice')} · ${lang || 'unknown locale'} · ${locality}`;
}

function voicesForLanguage(language) {
  const wanted = voiceLanguageKey(language);
  if (!wanted) return chromeVoices.slice();
  const matches = chromeVoices.filter(v => voiceLanguageKey(v.lang) === wanted);
  return matches.length ? matches : chromeVoices.slice();
}

function configuredVoiceForLanguage(language) {
  const key = voiceLanguageKey(language);
  const wantedName = String(voiceSettings?.voices?.[key] || '').trim();
  if (!wantedName) return null;
  return chromeVoices.find(v => v.voiceName === wantedName && (!key || voiceLanguageKey(v.lang) === key))
    || chromeVoices.find(v => v.voiceName === wantedName)
    || null;
}

function availableVoiceLanguages() {
  const langs = new Set();
  for (const e of entries()) {
    if (baseLanguage(e.sourceLanguage)) langs.add(baseLanguage(e.sourceLanguage));
    if (baseLanguage(e.targetLanguage)) langs.add(baseLanguage(e.targetLanguage));
  }
  for (const e of Object.values(subtitleLibrary || {})) {
    if (baseLanguage(e?.sourceLanguage)) langs.add(baseLanguage(e.sourceLanguage));
    if (baseLanguage(e?.targetLanguage)) langs.add(baseLanguage(e.targetLanguage));
  }
  for (const v of chromeVoices) if (baseLanguage(v?.lang)) langs.add(baseLanguage(v.lang));
  if (currentStudyLanguage) langs.add(baseLanguage(currentStudyLanguage));
  if (currentNativeLanguage) langs.add(baseLanguage(currentNativeLanguage));
  return [...langs].filter(Boolean).sort((a,b) => languageName(a).localeCompare(languageName(b)));
}

function previewPhrase(language) {
  const lang = baseLanguage(language);
  const samples = {
    de: 'Hallo. So klingt diese Stimme beim Sprachenlernen.',
    en: 'Hello. This is how this voice sounds for language practice.',
    es: 'Hola. Así suena esta voz para practicar idiomas.',
    fr: 'Bonjour. Voici cette voix pour la pratique des langues.',
    ja: 'こんにちは。これは語学練習用の音声です。',
    it: 'Ciao. Questa è la voce per la pratica della lingua.',
    pt: 'Olá. Esta é a voz para praticar idiomas.',
    ko: '안녕하세요. 언어 학습용 음성입니다.',
    zh: '你好。这是语言练习的语音示例。'
  };
  return samples[lang] || 'Hello. This is a voice preview for language practice.';
}

async function saveVoiceSettings() {
  voiceSettings.rate = speechRate();
  voiceSettings.voices = voiceSettings.voices && typeof voiceSettings.voices === 'object' ? voiceSettings.voices : {};
  await chrome.storage.local.set({ [VOICE_SETTINGS_KEY]: voiceSettings });
}

function syncRateControls(value) {
  const normalized = String(clampSpeechRate(value));
  const context = document.getElementById('speechRate');
  const header = document.getElementById('voiceRate');
  if (context) context.value = normalized;
  if (header) header.value = normalized;
}

function refreshVoiceLanguageOptions({ preferStudy = false } = {}) {
  const select = document.getElementById('voiceLanguage');
  if (!select) return;
  const previous = preferStudy && currentStudyLanguage ? baseLanguage(currentStudyLanguage) : baseLanguage(select.value || currentStudyLanguage || '');
  select.replaceChildren();
  const langs = availableVoiceLanguages();
  for (const lang of langs) {
    const option = document.createElement('option');
    option.value = lang;
    const count = chromeVoices.filter(v => voiceLanguageKey(v.lang) === lang).length;
    option.textContent = `${languageName(lang)}${count ? ` · ${count} voice${count === 1 ? '' : 's'}` : ''}`;
    select.appendChild(option);
  }
  if (!select.options.length) {
    const option = document.createElement('option');
    option.value = currentStudyLanguage || 'en';
    option.textContent = languageName(option.value);
    select.appendChild(option);
  }
  if (previous && [...select.options].some(o => o.value === previous)) select.value = previous;
  else if (currentStudyLanguage && [...select.options].some(o => o.value === baseLanguage(currentStudyLanguage))) select.value = baseLanguage(currentStudyLanguage);
  refreshVoiceOptions();
}

function refreshVoiceOptions() {
  const langSelect = document.getElementById('voiceLanguage');
  const voiceSelect = document.getElementById('voiceName');
  const status = document.getElementById('voiceStatus');
  if (!langSelect || !voiceSelect) return;
  const language = baseLanguage(langSelect.value || currentStudyLanguage || '');
  const wanted = String(voiceSettings?.voices?.[language] || '');
  voiceSelect.replaceChildren();
  const auto = document.createElement('option');
  auto.value = '';
  auto.textContent = 'Automatic · Chrome default';
  voiceSelect.appendChild(auto);
  const list = voicesForLanguage(language);
  for (const voice of list) {
    const option = document.createElement('option');
    option.value = voice.voiceName || '';
    option.textContent = voiceLabel(voice);
    voiceSelect.appendChild(option);
  }
  if (wanted && [...voiceSelect.options].some(o => o.value === wanted)) voiceSelect.value = wanted;
  else voiceSelect.value = '';
  if (status) {
    const matching = chromeVoices.filter(v => voiceLanguageKey(v.lang) === language).length;
    status.textContent = matching
      ? `${matching} ${languageName(language)} voice${matching === 1 ? '' : 's'} exposed by Chrome on this computer.`
      : chromeVoices.length
        ? `No exact ${languageName(language)} voice was reported. Showing all ${chromeVoices.length} Chrome voices as fallbacks.`
        : 'Chrome did not report any selectable TTS voices. Automatic playback may still work.';
  }
}

function loadChromeVoices() {
  return new Promise(resolve => {
    try {
      chrome.tts.getVoices(voices => {
        chromeVoices = Array.isArray(voices) ? voices.slice().sort((a,b) => {
          const la = String(a?.lang || ''), lb = String(b?.lang || '');
          return la.localeCompare(lb) || String(a?.voiceName || '').localeCompare(String(b?.voiceName || ''));
        }) : [];
        refreshVoiceLanguageOptions();
        resolve(chromeVoices);
      });
    } catch (_) {
      chromeVoices = [];
      refreshVoiceLanguageOptions();
      resolve([]);
    }
  });
}

function stopSpeech() {
  try { chrome.tts.stop(); } catch (_) {}
}

function speakText(text, language) {
  const value = cleanSpeechText(text);
  if (!value) return;
  const selectedVoice = configuredVoiceForLanguage(language);
  const options = {
    lang: selectedVoice?.lang || ttsLanguage(language),
    rate: speechRate(),
    enqueue: false
  };
  if (selectedVoice?.voiceName) options.voiceName = selectedVoice.voiceName;
  try {
    chrome.tts.stop();
    chrome.tts.speak(value, options, () => {
      if (chrome.runtime.lastError) {
        const message = chrome.runtime.lastError.message;
        const status = document.getElementById('contextStatus');
        const voiceStatus = document.getElementById('voiceStatus');
        if (status) status.textContent = `Voice error: ${message}`;
        if (voiceStatus) voiceStatus.textContent = `Voice error: ${message}`;
      }
    });
  } catch (error) {
    const message = error?.message || String(error);
    const status = document.getElementById('contextStatus');
    const voiceStatus = document.getElementById('voiceStatus');
    if (status) status.textContent = `Voice error: ${message}`;
    if (voiceStatus) voiceStatus.textContent = `Voice error: ${message}`;
  }
}

/* ---------------- Context Practice ---------------- */

function pairKey(e) {
  return `${baseLanguage(e.sourceLanguage)}|${baseLanguage(e.targetLanguage)}`;
}

function pairEntries(key) {
  return entries().filter(e => pairKey(e) === key);
}

function activeContextPair() {
  const source = baseLanguage(currentStudyLanguage);
  const target = baseLanguage(currentNativeLanguage);
  return source && target ? `${source}|${target}` : '';
}

function refreshContextPairs() {
  // Context Practice follows the page-wide Learning language / Native language selectors.
  // There is intentionally no second language-pair selector inside Context Practice.
  return activeContextPair();
}

function scopeWordCount(total, scope) {
  if (total <= 0) return 0;
  if (scope === 'targeted') return Math.min(total, Math.max(5, Math.min(10, Math.round(total * 0.12))));
  if (scope === 'focused') return Math.min(total, Math.max(12, Math.min(25, Math.round(total * 0.28))));
  if (scope === 'broad') return Math.min(total, Math.max(Math.min(total, 30), Math.min(60, Math.round(total * 0.62))));
  return Math.min(total, 100);
}

function pickWeakWords(key, scope) {
  const list = pairEntries(key).slice().sort((a,b) =>
    weaknessScore(b) - weaknessScore(a) ||
    Number(a.correctCount || 0) - Number(b.correctCount || 0) ||
    String(a.original).localeCompare(String(b.original))
  );
  const count = scopeWordCount(list.length, scope);
  return list.slice(0, count);
}

function pickReadingProfileWords(key) {
  const list = pairEntries(key).slice().sort((a,b) =>
    weaknessScore(b) - weaknessScore(a) ||
    Number(a.correctCount || 0) - Number(b.correctCount || 0) ||
    String(a.original).localeCompare(String(b.original))
  );
  const raw = document.getElementById('readingProfile')?.value || '300';
  const limit = raw === 'all' ? 1500 : Math.max(100, Math.min(1500, Number(raw) || 300));
  return list.slice(0, Math.min(list.length, limit));
}

function restorePracticeCardHome() {
  const marker = document.getElementById('contextPracticeHome');
  const card = document.getElementById('contextPracticeCard');
  if (marker && card && card.previousElementSibling !== marker) marker.after(card);
}

function updateContextButton() {
  const mode = document.getElementById('contextMode').value;
  const button = document.getElementById('generateContext');
  const scope = document.getElementById('contextScope');
  const noneOption = document.getElementById('contextScopeNone');
  if (noneOption) noneOption.hidden = mode !== 'reading';
  if (mode !== 'reading' && scope?.value === 'none') scope.value = 'focused';
  document.getElementById('readingSourceWrap')?.classList.toggle('hidden', mode !== 'reading');
  document.getElementById('readingProfileWrap')?.classList.toggle('hidden', mode !== 'reading');
  if (mode !== 'reading') restorePracticeCardHome();
  const canGenerate = AI_LANGUAGES.has(baseLanguage(currentStudyLanguage));
  button.textContent =
    (mode === 'story' || mode === 'conversation') && !canGenerate ? 'Find subtitle examples' :
    mode === 'story' ? 'Generate story' :
    mode === 'conversation' ? 'Generate conversation' :
    mode === 'subtitles' ? 'Find subtitle examples' :
    'Load reading passage';
}

function applyLearningCapabilities(contextAI, exerciseAI) {
  const contextMode = document.getElementById('contextMode');
  for (const mode of ['story', 'conversation']) {
    const option = [...contextMode.options].find(item => item.value === mode);
    if (option) { option.disabled = !contextAI; option.hidden = !contextAI; }
  }
  if (!contextAI && ['story','conversation'].includes(contextMode.value)) contextMode.value = 'subtitles';
  const lang = baseLanguage(currentStudyLanguage);
  const readingOption = [...document.getElementById('readingSource').options].find(item => item.value === 'builtin');
  if (readingOption) readingOption.disabled = !PUBLIC_DOMAIN_READING[lang]?.length;
  if (readingOption?.disabled && document.getElementById('readingSource').value === 'builtin') {
    document.getElementById('readingSource').value = 'all';
  }
  const contextNote = document.getElementById('contextCapabilityNote');
  if (contextNote) contextNote.textContent = contextAI
    ? 'AI Story and Conversation are available. Real subtitle examples and public-domain readings work independently of AI.'
    : `AI Story and Conversation are disabled for ${languageName(lang)} on this browser. Real subtitle examples and public-domain reading remain available wherever source material exists.`;

  const gameSource = document.getElementById('gameSentenceSource');
  const aiOption = [...gameSource.options].find(item => item.value === 'ai');
  if (aiOption) { aiOption.disabled = !exerciseAI; aiOption.hidden = !exerciseAI; }
  if (!exerciseAI && gameSource.value === 'ai') {
    gameSource.value = 'subtitles';
    learningSettings.gameSentenceSource = 'subtitles';
  }
  const directionLanguage = document.getElementById('gameDirection').value === 'native'
    ? currentNativeLanguage : currentStudyLanguage;
  const sentences = gameSentenceEntries();
  const hasCloze = sentences.length > 0;
  const hasBuild = sentences.some(entry => {
    const count = wordSegments(entry.contextOriginal || '', entry.sourceLanguage).filter(piece => piece.isWordLike).length;
    return !!entry.contextTranslated && count >= 3 && count <= 16;
  });
  const gameMode = document.getElementById('gameMode');
  for (const option of gameMode.options) {
    const needsSentence = option.value === 'cloze' || option.value === 'sentence';
    const canPlay = option.value === 'cloze' ? hasCloze : option.value === 'sentence' ? hasBuild : true;
    option.disabled = needsSentence && !exerciseAI && !canPlay;
  }
  if (gameMode.selectedOptions[0]?.disabled) gameMode.value = 'match';
  const exerciseNote = document.getElementById('exerciseCapabilityNote');
  if (exerciseNote) exerciseNote.textContent = exerciseAI
    ? 'Sentence generation is available; captured subtitle examples are used when AI fails. Matching, listening, and word games do not require AI.'
    : `AI sentence generation is disabled for ${languageName(directionLanguage)} → ${languageName(document.getElementById('gameDirection').value === 'native' ? currentStudyLanguage : currentNativeLanguage)}. ${sentences.length} captured sentence example${sentences.length === 1 ? '' : 's'} available; matching and listening still work without AI.`;
  updateContextButton();
}

async function refreshLearningCapabilities() {
  const revision = ++capabilityRevision;
  const contextLang = baseLanguage(currentStudyLanguage);
  const source = baseLanguage(document.getElementById('gameDirection').value === 'native' ? currentNativeLanguage : currentStudyLanguage);
  const target = baseLanguage(document.getElementById('gameDirection').value === 'native' ? currentStudyLanguage : currentNativeLanguage);
  const available = typeof LanguageModel !== 'undefined' && typeof LanguageModel.availability === 'function';
  const contextPossible = available && AI_LANGUAGES.has(contextLang);
  const gamePossible = available && AI_LANGUAGES.has(source) && AI_LANGUAGES.has(target);
  applyLearningCapabilities(contextPossible, gamePossible);
  if (!contextPossible && !gamePossible) return;
  const check = async options => {
    try { return (await LanguageModel.availability(options)) !== 'unavailable'; }
    catch (_) { return false; }
  };
  const [contextAI, exerciseAI] = await Promise.all([
    contextPossible ? check(aiOptions(contextLang)) : false,
    gamePossible ? check({
      expectedInputs:[{ type:'text', languages:[...new Set(['en', source, target])] }],
      expectedOutputs:[{ type:'text', languages:[source] }]
    }) : false
  ]);
  if (revision === capabilityRevision) applyLearningCapabilities(contextAI, exerciseAI);
}

function renderPracticeWordChips(_list) {
  // Do not expose saved translations above an exercise: that gives away the answers.
  const box = document.getElementById('contextWords');
  if (!box) return;
  box.replaceChildren();
  box.classList.add('hidden');
}

function containsSavedWord(text, word, language) {
  const source = String(text || '');
  const target = String(word || '');
  if (!source || !target) return false;
  const base = baseLanguage(language);
  if (base === 'ja' || base.startsWith('zh')) return source.includes(target);
  const escaped = target.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  try {
    return new RegExp(`(^|[^\\p{L}\\p{N}])${escaped}(?=$|[^\\p{L}\\p{N}])`, 'iu').test(source);
  } catch (_) {
    return source.toLocaleLowerCase().includes(target.toLocaleLowerCase());
  }
}

function matchRanges(text, vocabList, language) {
  const ranges = [];
  const source = String(text || '');
  const base = baseLanguage(language);
  for (const e of vocabList.slice().sort((a,b) => String(b.original).length - String(a.original).length)) {
    const word = String(e.original || '');
    if (!word) continue;
    if (base === 'ja' || base.startsWith('zh')) {
      let from = 0;
      while (from < source.length) {
        const idx = source.indexOf(word, from);
        if (idx < 0) break;
        ranges.push({ start: idx, end: idx + word.length, entry: e });
        from = idx + word.length;
      }
    } else {
      const escaped = word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      let re;
      try { re = new RegExp(`(^|[^\\p{L}\\p{N}])(${escaped})(?=$|[^\\p{L}\\p{N}])`, 'giu'); }
      catch (_) { continue; }
      let m;
      while ((m = re.exec(source))) {
        const start = m.index + m[1].length;
        ranges.push({ start, end: start + m[2].length, entry: e });
        if (re.lastIndex === m.index) re.lastIndex += 1;
      }
    }
  }
  ranges.sort((a,b) => a.start - b.start || (b.end - b.start) - (a.end - a.start));
  const clean = [];
  let end = -1;
  for (const r of ranges) {
    if (r.start < end) continue;
    clean.push(r);
    end = r.end;
  }
  return clean;
}

function targetEntryForSegment(start, end, ranges) {
  for (const r of ranges) {
    if (start < r.end && end > r.start) return r.entry;
  }
  return null;
}

function wordSegments(text, language) {
  const source = String(text || '');
  try {
    const segmenter = new Intl.Segmenter(baseLanguage(language) || undefined, { granularity: 'word' });
    return [...segmenter.segment(source)].map(part => ({
      segment: part.segment,
      index: part.index,
      isWordLike: Boolean(part.isWordLike)
    }));
  } catch (_) {
    const out = [];
    const re = /[\p{L}\p{N}]+(?:['’][\p{L}\p{N}]+)*/gu;
    let pos = 0, m;
    while ((m = re.exec(source))) {
      if (m.index > pos) out.push({ segment: source.slice(pos, m.index), index: pos, isWordLike: false });
      out.push({ segment: m[0], index: m.index, isWordLike: true });
      pos = m.index + m[0].length;
    }
    if (pos < source.length) out.push({ segment: source.slice(pos), index: pos, isWordLike: false });
    return out;
  }
}

function sentenceAroundOffset(text, offset) {
  const source = String(text || '');
  const at = Math.max(0, Math.min(source.length, Number(offset) || 0));
  let start = 0;
  let end = source.length;
  for (let i = at - 1; i >= 0; i--) {
    if (/[.!?…\n]/.test(source[i])) { start = i + 1; break; }
  }
  for (let i = at; i < source.length; i++) {
    if (/[.!?…\n]/.test(source[i])) { end = i + 1; break; }
  }
  let value = source.slice(start, end).trim();
  if (value.split(/\s+/).length < 4) {
    value = source.slice(Math.max(0, at - 90), Math.min(source.length, at + 140)).trim();
  }
  return value;
}

function renderTranslationChoices(box, options, onSelect = null, selectedText = '') {
  box.replaceChildren();
  const list = Array.isArray(options) ? options.filter(o => o?.text) : [];
  if (!list.length) {
    box.classList.add('hidden');
    return;
  }
  const selectedKey = normalizeAnswer(selectedText || list[0]?.text || '');
  box.classList.remove('hidden');
  list.forEach((option, index) => {
    const button = document.createElement('button');
    button.type = 'button';
    const optionKey = normalizeAnswer(option.text || '');
    button.className = `translation-choice${(selectedKey && optionKey === selectedKey) || (!selectedKey && index === 0) ? ' selected' : ''}`;
    const label = document.createElement('span');
    label.className = 'translation-choice-label';
    label.textContent = option.label || 'Alternative';
    const value = document.createElement('span');
    value.className = 'translation-choice-value';
    value.textContent = stripPracticeMarkdown(option.text || '');
    button.append(label, value);
    button.addEventListener('click', () => {
      box.querySelectorAll('.translation-choice.selected').forEach(el => el.classList.remove('selected'));
      button.classList.add('selected');
      onSelect?.(option);
    });
    box.appendChild(button);
  });
}

function exactContextSpan(value, translatedContext) {
  const clean = cleanLookupTranslationText(value || '');
  const haystack = String(translatedContext || '').trim();
  if (!clean || !haystack || clean.length > 60 || clean.split(/\s+/).length > 6) return '';
  const at = haystack.toLocaleLowerCase().indexOf(clean.toLocaleLowerCase());
  return at >= 0 ? haystack.slice(at, at + clean.length) : '';
}

function mergedLookupOptions(responseOptions, quickText, alignedText, translatedContext,
  standardText = '', contextText = '') {
  const out = [];
  const seen = new Set();
  const push = (text, label) => {
    const clean = cleanLookupTranslationText(text || '');
    const key = normalizeAnswer(clean);
    if (!clean || !key || seen.has(key)) return;
    seen.add(key);
    out.push({ text: clean, label });
  };
  const winner = (Array.isArray(responseOptions) ? responseOptions : []).find(item =>
    normalizeAnswer(cleanLookupTranslationText(item?.text || '')) ===
      normalizeAnswer(cleanLookupTranslationText(standardText)));
  if (standardText) push(standardText, winner?.label || 'Dictionary · weighted consensus');
  for (const option of Array.isArray(responseOptions) ? responseOptions : []) push(option?.text, option?.label || 'Validated alternative');
  if (contextText) push(contextText, 'Subtitle context · not independently corroborated');
  if (quickText) push(quickText, 'Quick translation · provisional');
  const aligned = exactContextSpan(alignedText, translatedContext);
  if (aligned) {
    const key = normalizeAnswer(aligned);
    const matched = out.find(item => normalizeAnswer(item.text) === key);
    if (matched && !/\bcontext\b/i.test(matched.label)) matched.label += ' + context';
  }
  return { options: out, aligned };
}

function renderInteractiveText(container, text, vocabList, language, translatedContext = '', interaction = {}) {
  const source = stripPracticeMarkdown(text);
  container.replaceChildren();
  const ranges = matchRanges(source, vocabList, language);
  const segments = wordSegments(source, language);
  for (const part of segments) {
    if (!part.isWordLike) {
      container.appendChild(document.createTextNode(part.segment));
      continue;
    }
    const entry = targetEntryForSegment(part.index, part.index + part.segment.length, ranges);
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = `practice-token${entry ? ' practice-vocab' : ''}`;
    btn.textContent = part.segment;
    if (entry) btn.dataset.wordId = entry.id;
    btn.addEventListener('click', () => {
      const shouldLookup = interaction.alwaysLookup || !entry;
      if (!shouldLookup && entry) {
        selectContextWord(entry, btn);
        return;
      }
      const explicitContext = String(interaction.sourceContext || '').trim();
      const sourceContext = explicitContext || sentenceAroundOffset(source, part.index);
      let sourceOffset = null;
      if (explicitContext && normalizeAnswer(explicitContext) === normalizeAnswer(source)) {
        sourceOffset = part.index;
      } else {
        const exactAt = sourceContext.indexOf(part.segment);
        if (exactAt >= 0) sourceOffset = exactAt;
      }
      lookupContextWord(part.segment, btn, {
        sourceContext,
        sourceOffset,
        translatedContext: String(translatedContext || '').trim(),
        translationElement: interaction.translationElement || null,
        pageTitle: interaction.pageTitle || currentContextTitle || '',
        pageUrl: interaction.pageUrl || currentContextSourceUrl || '',
        existingEntry: entry || null
      });
    });
    container.appendChild(btn);
  }
  return ranges;
}

function clearSelectedPracticeToken() {
  document.querySelectorAll('.practice-token.selected').forEach(el => el.classList.remove('selected'));
}

function setChallengeLanguageLabels(sourceLanguage, targetLanguage) {
  document.getElementById('challengeSourceLanguage').textContent = languageName(sourceLanguage || currentContextLanguage || '');
  document.getElementById('challengeTargetLanguage').textContent = languageName(targetLanguage || currentContextTargetLanguage || '');
}

function moveContextChallengeNear(button = null) {
  const challenge = document.getElementById('contextChallenge');
  const example = button?.closest?.('.example-card');
  if (example) {
    example.appendChild(challenge);
    return;
  }
  document.getElementById('contextPracticeCard')?.appendChild(challenge);
}

function resetTranslationHighlight(element) {
  if (!element) return;
  const raw = element.dataset.rawTranslation ?? element.textContent ?? '';
  element.dataset.rawTranslation = raw;
  element.replaceChildren(document.createTextNode(raw));
}

function highlightTranslationAlignment(element, alignedText, meta = {}) {
  if (!element) return false;
  const raw = element.dataset.rawTranslation ?? element.textContent ?? '';
  element.dataset.rawTranslation = raw;
  element.replaceChildren();
  const needle = String(alignedText || '').trim();
  if (!needle) {
    element.appendChild(document.createTextNode(raw));
    return false;
  }

  const hay = raw.toLocaleLowerCase();
  const targetNeedle = needle.toLocaleLowerCase();
  const targetHits = [];
  let cursor = 0;
  while (cursor <= hay.length - targetNeedle.length) {
    const at = hay.indexOf(targetNeedle, cursor);
    if (at < 0) break;
    targetHits.push(at);
    cursor = at + Math.max(1, targetNeedle.length);
  }
  if (!targetHits.length) {
    element.appendChild(document.createTextNode(raw));
    return false;
  }

  let at = targetHits[0];
  if (targetHits.length > 1) {
    const sourceContext = String(meta.sourceContext || '');
    const selectedWord = String(meta.selectedWord || '');
    const sourceOffset = Number(meta.sourceOffset);
    let ordinal = -1;
    if (sourceContext && selectedWord && Number.isFinite(sourceOffset)) {
      const selectedKey = normalizeAnswer(selectedWord);
      let count = 0;
      for (const part of wordSegments(sourceContext, currentContextLanguage)) {
        if (!part.isWordLike || normalizeAnswer(part.segment) !== selectedKey) continue;
        if (part.index <= sourceOffset + 1) ordinal = count;
        count += 1;
      }
    }
    if (ordinal >= 0 && ordinal < targetHits.length) {
      at = targetHits[ordinal];
    } else if (sourceContext && Number.isFinite(sourceOffset) && sourceContext.length > 1) {
      const ratio = Math.max(0, Math.min(1, sourceOffset / sourceContext.length));
      const wanted = ratio * raw.length;
      at = targetHits.reduce((best, hit) => Math.abs(hit - wanted) < Math.abs(best - wanted) ? hit : best, targetHits[0]);
    }
  }

  if (at) element.appendChild(document.createTextNode(raw.slice(0, at)));
  const mark = document.createElement('span');
  mark.className = 'translation-aligned';
  mark.textContent = raw.slice(at, at + needle.length);
  element.appendChild(mark);
  if (at + needle.length < raw.length) element.appendChild(document.createTextNode(raw.slice(at + needle.length)));
  return true;
}

async function saveCurrentLookupWord() {
  const state = currentLookupSelection;
  if (!state?.word || !state?.selectedTranslation) return;
  const sourceLanguage = baseLanguage(state.sourceLanguage || currentContextLanguage || 'auto');
  const targetLanguage = baseLanguage(state.targetLanguage || currentContextTargetLanguage || 'en');
  const id = vocabularyId(sourceLanguage, targetLanguage, state.word);
  const existing = vocabulary[id] || {};
  const translations = [];
  const seen = new Set();
  for (const value of [...(existing.translations || []), state.selectedTranslation]) {
    const clean = String(value || '').trim();
    const key = clean.normalize('NFKC').toLocaleLowerCase();
    if (!clean || seen.has(key)) continue;
    seen.add(key);
    translations.push(clean);
  }
  vocabulary[id] = {
    ...existing,
    id,
    original: state.word,
    translations,
    sourceLanguage,
    targetLanguage,
    contextOriginal: state.sourceContext || existing.contextOriginal || '',
    contextTranslated: state.translatedContext || existing.contextTranslated || '',
    selectedWord: state.word,
    selectedSide: 'context',
    pageTitle: state.pageTitle || existing.pageTitle || currentContextTitle || '',
    pageUrl: state.pageUrl || existing.pageUrl || currentContextSourceUrl || '',
    createdAt: existing.createdAt || new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    correctCount: Number(existing.correctCount || 0),
    incorrectCount: Number(existing.incorrectCount || 0),
    contextCorrectCount: Number(existing.contextCorrectCount || 0),
    contextIncorrectCount: Number(existing.contextIncorrectCount || 0),
    lastReviewedAt: existing.lastReviewedAt || '',
    lastContextReviewedAt: existing.lastContextReviewedAt || ''
  };
  await saveVocabulary();
  currentLookupSelection.savedId = id;
  if (state.button?.isConnected) {
    state.button.classList.add('practice-vocab');
    state.button.dataset.wordId = id;
  }
  if (!contextEntries.some(e => e.id === id)) contextEntries.push(vocabulary[id]);
  const saveButton = document.getElementById('saveContextWord');
  if (saveButton) {
    saveButton.textContent = existing.id ? 'Updated saved word' : 'Saved word';
    saveButton.disabled = true;
  }
  updateCount();
  renderWords();
  refreshContextPairs();
}

function selectContextWord(entry, button = null) {
  activeContextWordId = entry?.id || '';
  currentLookupSelection = null;
  clearSelectedPracticeToken();
  if (button) button.classList.add('selected');
  moveContextChallengeNear(button);
  const challenge = document.getElementById('contextChallenge');
  const form = document.getElementById('contextAnswerForm');
  const lookup = document.getElementById('contextLookup');
  const choices = document.getElementById('contextTranslationChoices');
  const targetSide = document.getElementById('challengeTranslationSide');
  const saveButton = document.getElementById('saveContextWord');
  saveButton.classList.add('hidden');
  saveButton.disabled = false;
  if (!entry) {
    challenge.classList.add('hidden');
    return;
  }
  challenge.classList.remove('hidden');
  document.getElementById('challengeLabel').textContent = 'Meaning in context';
  document.getElementById('challengeWord').textContent = entry.original;
  setChallengeLanguageLabels(entry.sourceLanguage, entry.targetLanguage);
  targetSide.classList.add('hidden');
  document.getElementById('challengeArrow').classList.add('hidden');
  form.classList.remove('hidden');
  lookup.classList.add('hidden');
  choices.classList.add('hidden');
  choices.replaceChildren();
  lookup.textContent = '';
  const answer = document.getElementById('contextAnswer');
  answer.value = '';
  answer.disabled = false;
  document.getElementById('contextAnswerResult').textContent = '';
  document.getElementById('contextAnswerResult').className = 'result';
  setTimeout(() => answer.focus(), 0);
}

async function gradeContextAnswer() {
  const answerEl = document.getElementById('contextAnswer');
  const result = document.getElementById('contextAnswerResult');
  const answer = String(answerEl?.value || '').trim();
  if (!answer || !result) return;
  const view = contextEntries.find(e => e.id === activeContextWordId);
  const accepted = view?.translations?.length ? view.translations
    : (currentLookupSelection?.selectedTranslation ? [currentLookupSelection.selectedTranslation] : []);
  if (!accepted.length) {
    result.textContent = 'Select a word and its translation first.';
    return;
  }
  const correct = answerMatches(answer, accepted);
  result.className = `result ${correct ? 'correct' : 'wrong'}`;
  result.textContent = correct ? '✓ Correct' : `✕ Correct: ${accepted.join(' / ')}`;
  if (view) {
    const saved = vocabulary[view.storageId || view.id];
    if (saved) {
      const field = correct ? 'contextCorrectCount' : 'contextIncorrectCount';
      saved[field] = Number(saved[field] || 0) + 1;
      saved.lastContextReviewedAt = new Date().toISOString();
      await saveVocabulary();
    }
  }
}

async function lookupContextWord(word, button = null, context = {}) {
  const selected = String(word || '').trim();
  if (!selected) return;
  activeContextWordId = '';
  currentLookupSelection = null;
  clearSelectedPracticeToken();
  if (button) button.classList.add('selected');
  moveContextChallengeNear(button);
  const challenge = document.getElementById('contextChallenge');
  const form = document.getElementById('contextAnswerForm');
  const lookup = document.getElementById('contextLookup');
  const choices = document.getElementById('contextTranslationChoices');
  const result = document.getElementById('contextAnswerResult');
  const targetSide = document.getElementById('challengeTranslationSide');
  const saveButton = document.getElementById('saveContextWord');
  challenge.classList.remove('hidden');
  form.classList.add('hidden');
  result.textContent = '';
  result.className = 'result';
  lookup.classList.remove('hidden');
  choices.classList.add('hidden');
  choices.replaceChildren();
  saveButton.classList.add('hidden');
  saveButton.disabled = true;
  saveButton.textContent = context.existingEntry ? 'Update saved word' : 'Save word';
  document.getElementById('challengeLabel').textContent = 'Quick translation';
  document.getElementById('challengeWord').textContent = selected;
  const requestedSource = currentContextLanguage || 'auto';
  const requestedTarget = currentContextTargetLanguage || 'en';
  setChallengeLanguageLabels(requestedSource, requestedTarget);
  targetSide.classList.remove('hidden');
  document.getElementById('challengeArrow').classList.remove('hidden');
  document.getElementById('challengeTranslation').textContent = '…';
  lookup.textContent = 'Getting quick translation…';
  resetTranslationHighlight(context.translationElement);
  const requestId = ++contextLookupRequest;
  let quickValue = '';

  const quickPromise = chrome.runtime.sendMessage({
    type: 'opensub-vocab-translate', text: selected,
    sourceLanguage: requestedSource, targetLanguage: requestedTarget
  }).catch(error => ({ ok: false, error: error?.message || String(error) }));

  const fullPromise = quickPromise.then(quick => chrome.runtime.sendMessage({
    type: 'opensub-vocab-context-options', text: selected,
    sourceLanguage: requestedSource, targetLanguage: requestedTarget,
    sourceContext: context.sourceContext || '', translatedContext: context.translatedContext || '',
    quickTranslation: quick?.ok ? cleanLookupTranslationText(quick.text || '') : '',
    onlineConsensus: true
  })).catch(error => ({ ok: false, error: error?.message || String(error) }));

  quickPromise.then(quick => {
    if (requestId !== contextLookupRequest || !quick?.ok || !quick.text) return;
    const value = cleanLookupTranslationText(quick.text || '');
    if (!value) return;
    quickValue = value;
    const sourceLanguage = quick.sourceLanguage || requestedSource;
    setChallengeLanguageLabels(sourceLanguage, requestedTarget);
    document.getElementById('challengeTranslation').textContent = value;
    currentLookupSelection = {
      word: selected, selectedTranslation: value, sourceLanguage, targetLanguage: requestedTarget,
      sourceContext: context.sourceContext || '', translatedContext: context.translatedContext || '',
      pageTitle: context.pageTitle || currentContextTitle || '', pageUrl: context.pageUrl || currentContextSourceUrl || '',
      button, translationElement: context.translationElement || null
    };
    lookup.textContent = 'Quick translation ready — you can save now. Loading context meaning and alternates…';
    saveButton.classList.remove('hidden');
    saveButton.disabled = false;
    const existingId = vocabularyId(sourceLanguage, requestedTarget, selected);
    if (vocabulary[existingId]) saveButton.textContent = 'Update saved word';
  });

  try {
    const response = await fullPromise;
    if (requestId !== contextLookupRequest) return;
    const quick = await quickPromise;
    if (requestId !== contextLookupRequest) return;
    const quickText = quickValue || (quick?.ok ? cleanLookupTranslationText(quick.text || '') : '');

    if (!response?.ok || !Array.isArray(response.options) || !response.options.length) {
      if (quickText) {
        lookup.textContent = 'Quick translation ready. No additional contextual meanings were returned.';
        return;
      }
      throw new Error(response?.error || 'No translation choices were returned.');
    }

    const sourceLanguage = response.sourceLanguage || quick?.sourceLanguage || currentContextLanguage || 'auto';
    const targetLanguage = response.targetLanguage || currentContextTargetLanguage || 'en';
    setChallengeLanguageLabels(sourceLanguage, targetLanguage);
    const merged = mergedLookupOptions(response.options, quickText, response.alignedText,
      context.translatedContext || '', response.standardText || '', response.contextText || '');
    if (!merged.options.length) throw new Error('No usable translation choices were returned.');

    // The quick result is provisional. Once independent source verification
    // finishes, the shared dictionary-first consensus becomes the default.
    let selectedValue = cleanLookupTranslationText(response.standardText || '') ||
      quickText || merged.options[0].text || cleanLookupTranslationText(response.bestText || '');
    document.getElementById('challengeTranslation').textContent = selectedValue;
    currentLookupSelection = {
      word: selected, selectedTranslation: selectedValue, sourceLanguage, targetLanguage,
      sourceContext: context.sourceContext || '', translatedContext: context.translatedContext || '',
      pageTitle: context.pageTitle || currentContextTitle || '', pageUrl: context.pageUrl || currentContextSourceUrl || '',
      button, translationElement: context.translationElement || null
    };

    const aligned = highlightTranslationAlignment(context.translationElement, response.alignedText || merged.aligned || '', {
      sourceContext: context.sourceContext || '',
      sourceOffset: context.sourceOffset,
      selectedWord: selected
    });
    lookup.textContent = merged.aligned
      ? `Weighted dictionary meaning selected; alternate sources and subtitle context are shown below${aligned ? ', with the corresponding subtitle phrase highlighted in blue.' : '.'}`
      : 'Weighted dictionary meaning selected. Verified alternatives are available below.';

    renderTranslationChoices(choices, merged.options, option => {
      const value = cleanLookupTranslationText(option.text || '');
      document.getElementById('challengeTranslation').textContent = value;
      if (currentLookupSelection) currentLookupSelection.selectedTranslation = value;
    }, selectedValue);
    saveButton.classList.remove('hidden');
    saveButton.disabled = false;
    const existingId = vocabularyId(sourceLanguage, targetLanguage, selected);
    if (vocabulary[existingId]) saveButton.textContent = 'Update saved word';
  } catch (error) {
    if (requestId !== contextLookupRequest) return;
    if (currentLookupSelection?.selectedTranslation) {
      lookup.textContent = `Quick translation ready; alternates could not be loaded${error?.message ? `: ${error.message}` : '.'}`;
      saveButton.classList.remove('hidden');
      saveButton.disabled = false;
      return;
    }
    lookup.textContent = `Could not translate: ${error?.message || error}`;
  }
}

function setContextStatus(text, cls = '') {
  const el = document.getElementById('contextStatus');
  el.textContent = text;
  el.className = `context-status ${cls}`.trim();
}


function setReadingProgress(active, title = '', detail = '') {
  const box = document.getElementById('readingProgress');
  if (!box) return;
  box.classList.toggle('hidden', !active);
  if (!active) return;
  document.getElementById('readingProgressTitle').textContent = title || 'Searching public-domain sources…';
  document.getElementById('readingProgressDetail').textContent = detail || 'Still working…';
}

async function fetchWithTimeout(url, options = {}, timeoutMs = 7000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), Math.max(1000, Number(timeoutMs) || 7000));
  try {
    return await fetch(url, { ...options, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

function showPracticeArticle({ title, sourceType, text, language, targetLanguage, words, sourceUrl = '', sourceName = '' }) {
  moveContextChallengeNear(null);
  currentContextText = stripPracticeMarkdown(text);
  currentContextSourceUrl = sourceUrl || '';
  currentContextLanguage = language || '';
  currentContextTargetLanguage = targetLanguage || currentContextTargetLanguage || '';
  currentContextTitle = title || '';
  contextEntries = words || [];
  activeContextWordId = '';
  document.getElementById('contextPracticeCard').classList.remove('hidden');
  document.getElementById('subtitleExamples').classList.add('hidden');
  document.getElementById('contextTitle').textContent = title || '';
  document.getElementById('contextSourceType').textContent = sourceName ? `${sourceType || ''} · ${sourceName}` : (sourceType || '');
  const link = document.getElementById('contextSourceLink');
  if (sourceUrl) {
    link.href = sourceUrl;
    link.classList.remove('hidden');
  } else {
    link.removeAttribute('href');
    link.classList.add('hidden');
  }
  const passage = document.getElementById('contextPassage');
  const ranges = renderInteractiveText(passage, currentContextText, contextEntries, currentContextLanguage);
  document.getElementById('contextChallenge').classList.add('hidden');
  document.getElementById('speakContext').disabled = !currentContextText;
  setContextStatus(ranges.length
    ? 'Highlighted words are current study vocabulary. Click any word in the passage for a translation.'
    : 'Click any word in the passage for a translation.');
}
function parseSrtTimestamp(value) {
  const m = String(value || '').trim().match(/(?:(\d+):)?(\d{1,2}):(\d{2})[,.](\d{1,3})/);
  if (!m) return NaN;
  return (Number(m[1] || 0) * 3600) + Number(m[2] || 0) * 60 + Number(m[3] || 0) + Number(String(m[4] || '0').padEnd(3,'0').slice(0,3)) / 1000;
}

function parseStoredSrt(text) {
  const blocks = String(text || '').replace(/\r/g,'').split(/\n{2,}/);
  const out = [];
  for (const block of blocks) {
    const lines = block.split('\n');
    const idx = lines.findIndex(line => line.includes('-->'));
    if (idx < 0) continue;
    const tm = lines[idx].match(/(.+?)\s*-->\s*(.+?)(?:\s|$)/);
    if (!tm) continue;
    const start = parseSrtTimestamp(tm[1]), end = parseSrtTimestamp(tm[2]);
    const cueText = lines.slice(idx + 1).join(' ').replace(/<[^>]+>/g,'').replace(/\s+/g,' ').trim();
    if (Number.isFinite(start) && Number.isFinite(end) && cueText) out.push({ start, end, text: cueText });
  }
  return out;
}

function normalizeRollingToken(token) {
  return normalizeAnswer(token).replace(/\s/g, '');
}

function mergeRollingCueTexts(cues) {
  const parts = cues.map(c => String(c?.text || '').replace(/\s+/g, ' ').trim()).filter(Boolean);
  if (!parts.length) return '';
  let words = parts[0].split(/\s+/);
  for (const part of parts.slice(1)) {
    const next = part.split(/\s+/);
    let overlap = 0;
    const max = Math.min(words.length, next.length, 12);
    for (let k = max; k >= 1; k--) {
      let same = true
      for (let i = 0; i < k; i++) {
        if (normalizeRollingToken(words[words.length - k + i]) !== normalizeRollingToken(next[i])) {
          same = false;
          break;
        }
      }
      if (same) { overlap = k; break; }
    }
    words.push(...next.slice(overlap));
  }
  return words.join(' ').replace(/\s+([,.;!?])/g, '$1').replace(/\s+/g, ' ').trim();
}

function trimContextToSentence(text, word) {
  const value = String(text || '').trim();
  if (!value) return '';
  const sentences = value.split(/(?<=[.!?…])\s+/);
  if (sentences.length <= 1) return value;
  const index = sentences.findIndex(s => containsSavedWord(s, word, ''));
  if (index < 0) return value;
  let chosen = sentences[index];
  if (chosen.split(/\s+/).length < 6) {
    if (index > 0) chosen = `${sentences[index - 1]} ${chosen}`;
    if (chosen.split(/\s+/).length < 6 && index + 1 < sentences.length) chosen = `${chosen} ${sentences[index + 1]}`;
  }
  return chosen.trim();
}

function cuesInWindow(cues, start, end) {
  return cues.filter(c => c.end >= start && c.start <= end);
}

function stitchedExampleContext(source, translated, cueIndex, word) {
  const cue = source[cueIndex];
  if (!cue) return { source: '', translation: '' };
  // Rolling/ASR tracks often expose 2–5 second fragments with no punctuation.
  // Pull a broader time window, then collapse overlapping rolling text.
  const windowStart = Math.max(0, cue.start - 7.5);
  const windowEnd = cue.end + 7.5;
  const sourceWindow = cuesInWindow(source, windowStart, windowEnd);
  const translatedWindow = cuesInWindow(translated, windowStart, windowEnd);
  let sourceText = mergeRollingCueTexts(sourceWindow);
  let translatedText = mergeRollingCueTexts(translatedWindow);
  sourceText = trimContextToSentence(sourceText, word);
  // Keep giant ASR windows from becoming paragraphs while preserving a useful sentence-sized context.
  const words = sourceText.split(/\s+/);
  if (words.length > 42) {
    const hit = words.findIndex(w => normalizeAnswer(w) === normalizeAnswer(word));
    const center = hit >= 0 ? hit : Math.floor(words.length / 2);
    const from = Math.max(0, center - 18);
    sourceText = words.slice(from, from + 38).join(' ');
  }
  const translatedWords = translatedText.split(/\s+/);
  if (translatedWords.length > 48) translatedText = translatedWords.slice(0, 48).join(' ');
  return { source: sourceText.trim(), translation: translatedText.trim() };
}

function exampleFingerprint(text) {
  return normalizeAnswer(text).replace(/\s+/g, ' ').slice(0, 220);
}

function findSubtitleExamples(words, pair, limit = 16) {
  const [sourceLang, targetLang] = pair.split('|');
  const allLibraries = Object.values(subtitleLibrary || {}).flatMap(lib => {
    if (!lib?.sourceText) return [];
    const source = baseLanguage(lib.sourceLanguage), target = baseLanguage(lib.targetLanguage);
    if (source === sourceLang && (!targetLang || target === targetLang))
      return [{ ...lib, exactPair:true, studySourceText: lib.sourceText,
        studyTranslatedText: lib.translatedText || '' }];
    // A video watched in the user's native language with foreign subtitles is
    // just as useful for context if both timed tracks were saved.
    if (source === targetLang && target === sourceLang && lib.translatedText)
      return [{ ...lib, exactPair:true, studySourceText: lib.translatedText,
        studyTranslatedText: lib.sourceText }];
    // A captured French subtitle remains valuable French reading practice
    // even if its saved translation is English and the new native choice is
    // Italian. Never mislabel the English translation as Italian: omit it.
    if (source === sourceLang)
      return [{ ...lib, exactPair:false, studySourceText:lib.sourceText, studyTranslatedText:'' }];
    return [];
  });
  const libraries = allLibraries.sort((a,b) => Number(b.exactPair) - Number(a.exactPair));
  const results = [];
  const seen = new Set();
  const maxPerWord = Math.max(1, Math.min(3, Math.ceil(limit / Math.max(1, Math.min(words.length, 8)))));

  // The background worker indexes new translated tracks against *existing*
  // vocabulary. Use those examples immediately, including when an old track has
  // since been replaced in the per-page subtitle library.
  for (const e of words) {
    if (results.length >= limit) break;
    let used = 0;
    for (const example of (e.examples || [])) {
      const source = String(example.original || '').trim();
      if (!containsSavedWord(source, e.original, sourceLang) || source.length < 12) continue;
      const fingerprint = `${e.id}|${exampleFingerprint(source)}`;
      if (seen.has(fingerprint)) continue;
      seen.add(fingerprint);
      results.push({ entry:e, source, translation:String(example.translated || '').trim(),
        title:example.title || e.pageTitle || 'Captured subtitle', pageUrl:example.pageUrl || e.pageUrl || '',
        sourceLanguage:sourceLang });
      if (++used >= maxPerWord || results.length >= limit) break;
    }
  }

  // Round-robin by study word so very common words cannot consume the entire result set.
  for (const e of words) {
    if (results.length >= limit) break;
    let foundForWord = results.filter(result => result.entry.id === e.id).length;
    if (foundForWord >= maxPerWord) continue;
    for (const lib of libraries) {
      const source = parseStoredSrt(lib.studySourceText);
      const translated = parseStoredSrt(lib.studyTranslatedText);
      for (let i = 0; i < source.length; i++) {
        if (!containsSavedWord(source[i].text, e.original, sourceLang)) continue;
        const stitched = stitchedExampleContext(source, translated, i, e.original);
        if (!stitched.source || stitched.source.split(/\s+/).length < 5) continue;
        const fp = `${e.id}|${exampleFingerprint(stitched.source)}`;
        if (seen.has(fp)) continue;
        seen.add(fp);
        results.push({
          entry: e,
          source: stitched.source,
          translation: stitched.translation,
          title: lib.title || lib.sourceFileName || 'Saved subtitle',
          pageUrl: lib.pageUrl || '',
          sourceLanguage: sourceLang
        });
        foundForWord += 1;
        if (foundForWord >= maxPerWord || results.length >= limit) break;
      }
      if (foundForWord >= maxPerWord || results.length >= limit) break;
    }
    if (results.length >= limit) break;
  }
  // Captured one-off word-click contexts work even if a full subtitle track
  // was never imported; these need no AI or offline bilingual dictionary.
  for (const e of words) {
    if (results.length >= limit) break;
    const source = String(e.contextOriginal || '').trim();
    if (!source || !containsSavedWord(source, e.original, sourceLang)) continue;
    const fingerprint = `${e.id}|${exampleFingerprint(source)}`;
    if (seen.has(fingerprint)) continue;
    seen.add(fingerprint);
    results.push({entry:e, source, translation:String(e.contextTranslated || '').trim(),
      title:e.pageTitle || e.title || 'Saved subtitle context', pageUrl:e.pageUrl || '',
      sourceLanguage:sourceLang});
  }
  return results;
}
function renderSubtitleExamples(examples, words, language, targetLanguage) {
  moveContextChallengeNear(null);
  currentContextText = '';
  currentContextSourceUrl = '';
  currentContextLanguage = language;
  currentContextTargetLanguage = targetLanguage || '';
  contextEntries = words;
  document.getElementById('contextPracticeCard').classList.add('hidden');
  const box = document.getElementById('subtitleExamples');
  box.replaceChildren();
  box.classList.remove('hidden');
  document.getElementById('speakContext').disabled = true;
  if (!examples.length) {
    const empty = document.createElement('div');
    empty.className = 'empty';
    empty.textContent = 'No matching saved subtitle lines were found yet. Save more words from subtitles or import subtitle tracks to build this practice set.';
    box.appendChild(empty);
    setContextStatus('No matching captured subtitle examples found. Save subtitle contexts or import more tracks.');
    return;
  }
  for (const ex of examples) {
    const card = document.createElement('div');
    card.className = 'example-card';
    const label = document.createElement('div');
    label.className = 'example-word-label';
    label.textContent = `Target: ${ex.entry.original}`;
    const source = document.createElement('div');
    source.className = 'example-source';
    const translation = document.createElement('div');
    translation.className = 'example-translation';
    translation.dataset.rawTranslation = stripPracticeMarkdown(ex.translation || 'No saved translated context for this example.');
    translation.textContent = translation.dataset.rawTranslation;
    renderInteractiveText(source, ex.source, [ex.entry], language, ex.translation || '', {
      alwaysLookup: true,
      translationElement: translation,
      sourceContext: ex.source,
      pageTitle: ex.title,
      pageUrl: ex.pageUrl
    });
    const meta = document.createElement('div');
    meta.className = 'example-meta';
    meta.textContent = ex.title;
    const listen = document.createElement('button');
    listen.className = 'secondary';
    listen.type = 'button';
    listen.textContent = '🔊 Hear sentence';
    listen.style.width = 'auto';
    listen.style.marginTop = '9px';
    listen.onclick = () => speakText(ex.source, language);
    card.append(label, source, translation, meta, listen);
    box.appendChild(card);
  }
  setContextStatus(`Found ${examples.length} sentence-sized real subtitle example${examples.length === 1 ? '' : 's'}. Every word is clickable; target vocabulary is red.`);
}
function stableHash(value) {
  let h = 2166136261;
  for (const ch of String(value || '')) {
    h ^= ch.codePointAt(0);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

function readingMatchCount(text, words, language) {
  return words.reduce((count, e) => count + (containsSavedWord(text, e.original, language) ? 1 : 0), 0);
}

function localReadingCandidates(language, words) {
  const lang = baseLanguage(language);
  const pool = PUBLIC_DOMAIN_READING[lang] || [];
  const seed = words.map(e => e.original).join('|');
  return pool.map(item => ({
    ...item,
    sourceType: 'Built-in public-domain excerpt',
    matches: words.filter(e => containsSavedWord(item.text, e.original, language)),
    matchCount: readingMatchCount(item.text, words, language),
    tie: stableHash(`${seed}|${item.title}`)
  })).filter(item => item.matchCount > 0)
    .sort((a,b) => b.matchCount - a.matchCount || a.tie - b.tie);
}

function wikisourceHost(language) {
  let lang = baseLanguage(language).toLowerCase();
  if (lang === 'zh-hant' || lang === 'zh-hans') lang = 'zh';
  return lang ? `${lang}.wikisource.org` : '';
}

function compactPassageText(value) {
  return String(value || '')
    .replace(/\[[0-9]+\]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function bestWikisourcePassage(html, words, language) {
  const doc = new DOMParser().parseFromString(String(html || ''), 'text/html');
  doc.querySelectorAll('script,style,table,.mw-editsection,sup.reference,.navbox,.metadata,.sistersitebox').forEach(el => el.remove());
  const paragraphs = [...doc.querySelectorAll('p,dd,blockquote,div.poem')]
    .map(el => compactPassageText(el.textContent))
    .filter(text => text.length >= 120);
  const candidates = paragraphs.map((text, index) => ({
    text,
    index,
    matches: readingMatchCount(text, words, language)
  })).sort((a,b) => b.matches - a.matches || Math.abs(a.text.length - 900) - Math.abs(b.text.length - 900));
  const best = candidates[0];
  if (!best) return compactPassageText(doc.body?.textContent || '').slice(0, 1800);
  let passage = best.text;
  const next = paragraphs[best.index + 1];
  if (passage.length < 700 && next) passage += ` ${next}`;
  const prev = paragraphs[best.index - 1];
  if (passage.length < 700 && prev) passage = `${prev} ${passage}`;
  return passage.slice(0, 2400).trim();
}

async function mapWithConcurrency(items, limit, worker) {
  const list = Array.from(items || []);
  const results = new Array(list.length);
  let cursor = 0;
  const runners = Array.from({ length: Math.max(1, Math.min(Number(limit) || 1, list.length || 1)) }, async () => {
    while (true) {
      const index = cursor++;
      if (index >= list.length) return;
      try { results[index] = await worker(list[index], index); }
      catch (_) { results[index] = null; }
    }
  });
  await Promise.all(runners);
  return results.filter(Boolean);
}

async function searchWikisourceReadings(language, words, onProgress = null) {
  const host = wikisourceHost(language);
  if (!host || !words.length) return [];
  const terms = words.slice(0, 24).map(e => String(e.original || '').replace(/["\\]/g, '').trim()).filter(Boolean);
  if (!terms.length) return [];
  const hitMap = new Map();
  const groups = [];
  for (let offset = 0; offset < terms.length; offset += 8) groups.push(terms.slice(offset, offset + 8));

  // Deliberately sequential again: the prior aggressive concurrent search could swamp
  // Wikimedia/Gutenberg and appear to hang. This mirrors the earlier reliable path.
  for (let i = 0; i < groups.length; i++) {
    const group = groups[i];
    onProgress?.('Wikisource', `Searching vocabulary group ${i + 1} of ${groups.length}…`);
    const query = group.map(term => `"${term}"`).join(' OR ');
    const searchUrl = new URL(`https://${host}/w/api.php`);
    searchUrl.search = new URLSearchParams({
      origin: '*', action: 'query', list: 'search', srsearch: query,
      srnamespace: '0', srlimit: '8', format: 'json', formatversion: '2'
    }).toString();
    try {
      const response = await fetchWithTimeout(searchUrl.toString(), { credentials: 'omit' }, 7000);
      if (!response.ok) continue;
      const data = await response.json();
      for (const hit of Array.isArray(data?.query?.search) ? data.query.search : []) {
        if (hit?.pageid && !hitMap.has(hit.pageid)) hitMap.set(hit.pageid, hit);
      }
    } catch (_) {}
  }

  const hits = [...hitMap.values()].slice(0, 12);
  const results = [];
  for (let i = 0; i < hits.length; i++) {
    const hit = hits[i];
    onProgress?.('Wikisource', `Checking candidate ${i + 1} of ${hits.length}: ${hit.title || 'untitled'}…`);
    try {
      const parseUrl = new URL(`https://${host}/w/api.php`);
      parseUrl.search = new URLSearchParams({
        origin: '*', action: 'parse', pageid: String(hit.pageid), prop: 'text',
        format: 'json', formatversion: '2'
      }).toString();
      const parsedResponse = await fetchWithTimeout(parseUrl.toString(), { credentials: 'omit' }, 7000);
      if (!parsedResponse.ok) continue;
      const parsed = await parsedResponse.json();
      const text = bestWikisourcePassage(parsed?.parse?.text || '', words, language);
      if (!text || text.length < 120) continue;
      const matching = words.filter(e => containsSavedWord(text, e.original, language));
      if (!matching.length) continue;
      results.push({
        title: parsed?.parse?.title || hit.title || 'Wikisource text', author: '', year: '',
        sourceName: 'Wikisource', sourceType: 'Live Wikisource match',
        sourceUrl: `https://${host}/?curid=${encodeURIComponent(hit.pageid)}`,
        text, matches: matching, matchCount: matching.length, online: true
      });
    } catch (_) {}
    if (results.length >= 8) break;
  }
  return results;
}

function bestPlainTextPassage(text, words, language) {
  const cleaned = String(text || '')
    .replace(/\r/g, '')
    .replace(/^.*?\*\*\*\s*START OF (?:THE|THIS) PROJECT GUTENBERG EBOOK.*?\*\*\*/is, '')
    .replace(/\*\*\*\s*END OF (?:THE|THIS) PROJECT GUTENBERG EBOOK[\s\S]*$/i, '');
  const paragraphs = cleaned.split(/\n{2,}/)
    .map(compactPassageText)
    .filter(value => value.length >= 120 && value.length <= 5000);
  const windows = [];
  for (let i = 0; i < paragraphs.length; i++) {
    let value = paragraphs[i];
    if (value.length < 650 && paragraphs[i + 1]) value += ` ${paragraphs[i + 1]}`;
    if (value.length < 650 && paragraphs[i + 2]) value += ` ${paragraphs[i + 2]}`;
    windows.push({ text: value.slice(0, 2600), matches: readingMatchCount(value, words, language) });
  }
  windows.sort((a,b) => b.matches - a.matches || Math.abs(a.text.length - 1100) - Math.abs(b.text.length - 1100));
  return windows[0]?.text || '';
}

function gutenbergPlainTextUrl(book) {
  const formats = book?.formats || {};
  const entries = Object.entries(formats).filter(([type, url]) => type.startsWith('text/plain') && /^https?:/i.test(String(url || '')));
  entries.sort(([a], [b]) => Number(/utf-8/i.test(b)) - Number(/utf-8/i.test(a)));
  return entries[0]?.[1] || '';
}

async function fetchGutenbergText(url) {
  if (!url) return '';
  if (gutenbergTextCache.has(url)) return gutenbergTextCache.get(url);
  const response = await fetchWithTimeout(url, { credentials: 'omit' }, 7000);
  if (!response.ok) throw new Error(`Gutenberg text returned HTTP ${response.status}.`);
  const text = await response.text();
  gutenbergTextCache.set(url, text);
  return text;
}

async function searchGutenbergReadings(language, words, onProgress = null) {
  let lang = baseLanguage(language).toLowerCase();
  if (lang === 'zh-hant' || lang === 'zh-hans') lang = 'zh';
  if (!/^[a-z]{2}$/.test(lang) || !words.length) return [];
  const catalogUrl = new URL('https://gutendex.com/books');
  // Do not filter by MIME type in the catalog request. Gutenberg records often expose
  // charset-qualified plain-text formats that a strict MIME query can accidentally hide.
  catalogUrl.search = new URLSearchParams({ languages: lang, sort: 'popular' }).toString();

  const loadCatalog = async (url, label) => {
    onProgress?.('Project Gutenberg', label);
    const response = await fetchWithTimeout(url, { credentials: 'omit' }, 9000);
    if (!response.ok) throw new Error(`Project Gutenberg catalog returned HTTP ${response.status}.`);
    return response.json();
  };
  const scanBooks = async (books, pageLabel = '') => {
    let scanned = 0;
    return mapWithConcurrency(books, 2, async (book) => {
      const textUrl = gutenbergPlainTextUrl(book);
      if (!textUrl) return null;
      const index = ++scanned;
      onProgress?.('Project Gutenberg', `Scanning ${pageLabel}${index} of ${books.length}: ${book.title || 'untitled'}…`);
      try {
        const full = await fetchGutenbergText(textUrl);
        const passage = bestPlainTextPassage(full, words, language);
        if (!passage || passage.length < 120) return null;
        const matching = words.filter(e => containsSavedWord(passage, e.original, language));
        if (!matching.length) return null;
        return {
          title: book.title || 'Project Gutenberg ebook',
          author: Array.isArray(book.authors) && book.authors.length ? String(book.authors[0]?.name || '') : '',
          year: '', sourceName: 'Project Gutenberg', sourceType: 'Project Gutenberg vocabulary match',
          sourceUrl: `https://www.gutenberg.org/ebooks/${encodeURIComponent(book.id)}`,
          text: passage, matches: matching, matchCount: matching.length, online: true
        };
      } catch (_) { return null; }
    });
  };

  const first = await loadCatalog(catalogUrl.toString(), `Loading ${languageName(lang)} catalog…`);
  const firstBooks = (Array.isArray(first?.results) ? first.results : []).filter(book => gutenbergPlainTextUrl(book)).slice(0, 24);
  let results = await scanBooks(firstBooks);

  // If the popular first page has no overlap, look one page deeper before concluding that
  // Gutenberg has nothing useful for this vocabulary profile. This is especially helpful
  // for smaller non-English catalogs where the first popular titles can be a poor vocabulary fit.
  if (!results.length && first?.next) {
    try {
      const second = await loadCatalog(String(first.next), 'No overlap on the first catalog page — checking more Gutenberg titles…');
      const secondBooks = (Array.isArray(second?.results) ? second.results : []).filter(book => gutenbergPlainTextUrl(book)).slice(0, 24);
      results = await scanBooks(secondBooks, 'additional book ');
    } catch (_) {}
  }
  return results.sort((a,b) => Number(b.matchCount||0)-Number(a.matchCount||0)).slice(0, 8);
}

async function discoverReadingCandidates(language, words, sourcePreference = 'all', onProgress = null) {
  const lang = baseLanguage(language);
  const vocabKey = words.map(e => String(e.original || '').normalize('NFKC').toLocaleLowerCase()).sort().join('|');
  const cacheKey = `${lang}|${sourcePreference}|${vocabKey}`;
  const cached = readingDiscoveryCache.get(cacheKey);
  if (cached && Date.now() - cached.at < 10 * 60 * 1000 && cached.value) {
    onProgress?.('Reading search', 'Using a recent cached result.');
    return cached.value;
  }

  let wiki = [];
  let gutenberg = [];
  if (sourcePreference === 'all' || sourcePreference === 'wikisource') {
    try { wiki = await searchWikisourceReadings(language, words, onProgress); } catch (_) {}
  }
  if (sourcePreference === 'all' || sourcePreference === 'gutenberg') {
    try { gutenberg = await searchGutenbergReadings(language, words, onProgress); } catch (_) {}
  }
  onProgress?.('Reading search', 'Scoring vocabulary overlap and removing zero-match results…');
  const local = (sourcePreference === 'all' || sourcePreference === 'builtin') ? localReadingCandidates(language, words).filter(item => Number(item.matchCount || 0) > 0) : [];
  const all = [...wiki, ...gutenberg, ...local];
  const seen = new Set();
  const unique = [];
  for (const item of all) {
    const matches = Number(item.matchCount || item.matches?.length || 0);
    if (!item.text || matches <= 0) continue;
    const key = `${String(item.title || '').toLocaleLowerCase()}|${item.sourceUrl || ''}`;
    if (seen.has(key)) continue;
    seen.add(key);
    unique.push(item);
  }
  const ranked = unique.sort((a,b) =>
    Number(b.matchCount || b.matches?.length || 0) - Number(a.matchCount || a.matches?.length || 0) ||
    Number(Boolean(b.online)) - Number(Boolean(a.online)) || String(a.title || '').localeCompare(String(b.title || ''))
  );
  let value = ranked.slice(0, 12);
  if (sourcePreference === 'all') {
    // Keep source diversity: a strong Wikisource set must not crowd every Gutenberg result
    // out of the visible list merely because it was searched first.
    const wikiBest = ranked.filter(x => x.sourceName === 'Wikisource').slice(0, 5);
    const gutenBest = ranked.filter(x => x.sourceName === 'Project Gutenberg').slice(0, 4);
    const localBest = ranked.filter(x => x.sourceName !== 'Wikisource' && x.sourceName !== 'Project Gutenberg').slice(0, 2);
    const seeded = [...wikiBest, ...gutenBest, ...localBest];
    const keys = new Set(seeded.map(x => `${x.sourceName}|${x.sourceUrl}|${x.title}`));
    value = [...seeded, ...ranked.filter(x => !keys.has(`${x.sourceName}|${x.sourceUrl}|${x.title}`))].slice(0, 12);
  }
  readingDiscoveryCache.set(cacheKey, { at: Date.now(), value });
  return value;
}

function loadReadingCandidate(item, language, targetLanguage, words, row = null) {
  if (!item) return;
  restorePracticeCardHome();
  showPracticeArticle({
    title: [item.title, item.author, item.year].filter(Boolean).join(' — '),
    sourceType: item.sourceType || 'Public-domain reading',
    sourceName: item.sourceName || '',
    sourceUrl: item.sourceUrl || '',
    text: item.text,
    language,
    targetLanguage,
    words
  });
  document.querySelectorAll('.reading-candidate').forEach(el => el.classList.toggle('selected', el.dataset.readingKey === String(item.sourceUrl || item.title)));
  const card = document.getElementById('contextPracticeCard');
  if (row?.isConnected && card) row.after(card);
}


function renderReadingCandidates(candidates, language, targetLanguage, words, levelOnly = false) {
  restorePracticeCardHome();
  const box = document.getElementById('readingCandidates');
  box.replaceChildren();
  if (!candidates.length) {
    box.classList.add('hidden');
    return;
  }
  box.classList.remove('hidden');
  const title = document.createElement('div');
  title.className = 'reading-candidates-title';
  title.textContent = levelOnly ? 'Public-domain readings near your vocabulary level' : 'Matching public-domain readings';
  box.appendChild(title);
  for (const item of candidates) {
    const row = document.createElement('div');
    row.className = 'reading-candidate';
    row.dataset.readingKey = String(item.sourceUrl || item.title);
    const main = document.createElement('div');
    main.className = 'reading-candidate-main';
    const heading = document.createElement('div');
    heading.className = 'reading-candidate-title';
    heading.textContent = item.title || 'Public-domain text';
    const meta = document.createElement('div');
    meta.className = 'reading-candidate-meta';
    const matches = Number(item.matchCount || item.matches?.length || 0);
    meta.textContent = levelOnly
      ? `${matches} familiar-vocabulary match${matches === 1 ? '' : 'es'} in the sampled passage`
      : `${matches} selected vocabulary match${matches === 1 ? '' : 'es'}`;
    const sourcePill = document.createElement('span');
    sourcePill.className = 'reading-candidate-source';
    sourcePill.textContent = item.sourceName || 'Public domain';
    heading.appendChild(sourcePill);
    main.append(heading, meta);
    if (item.sourceUrl) {
      const link = document.createElement('a');
      link.href = item.sourceUrl;
      link.target = '_blank';
      link.rel = 'noopener noreferrer';
      link.textContent = 'Open full text ↗';
      main.appendChild(link);
    }
    const use = document.createElement('button');
    use.type = 'button';
    use.className = 'secondary';
    use.textContent = 'Use passage';
    use.addEventListener('click', () => loadReadingCandidate(item, language, targetLanguage, words, row));
    row.append(main, use);
    box.appendChild(row);
  }
}

function aiOptions(language) {
  const lang = baseLanguage(language);
  const inputs = [...new Set(['en', lang])];
  return {
    expectedInputs: [{ type: 'text', languages: inputs }],
    expectedOutputs: [{ type: 'text', languages: [lang] }]
  };
}

function chunkWords(words, chunkSize = 22) {
  const chunks = [];
  for (let i = 0; i < words.length; i += chunkSize) chunks.push(words.slice(i, i + chunkSize));
  return chunks;
}

async function generateWithChromeAI(mode, words, language) {
  const lang = baseLanguage(language);
  if (!AI_LANGUAGES.has(lang)) {
    throw new Error(`Chrome's local story generator currently supports English, German, Spanish, French, and Japanese. ${languageName(lang)} can still use Real subtitle examples and Reading practice.`);
  }
  if (!('LanguageModel' in self)) {
    throw new Error('Chrome LanguageModel is unavailable on this computer. Real subtitle examples and Reading practice still work without it.');
  }

  const options = aiOptions(lang);
  const availability = await LanguageModel.availability(options);
  if (availability === 'unavailable') {
    throw new Error('Chrome\'s on-device language model is unavailable on this computer. Real subtitle examples and Reading practice still work.');
  }

  setContextStatus(availability === 'downloadable' || availability === 'downloading'
    ? 'Preparing Chrome’s local language model… this can take a while the first time.'
    : `Generating locally with Chrome using ${words.length} study words…`, 'ai-note');

  try { generatedSession?.destroy?.(); } catch (_) {}
  generatedSession = await LanguageModel.create({
    ...options,
    monitor(m) {
      m.addEventListener('downloadprogress', event => {
        const pct = Math.max(0, Math.min(100, Math.round(Number(event.loaded || 0) * 100)));
        setContextStatus(`Preparing Chrome’s local language model… ${pct}%`, 'ai-note');
      });
    }
  });

  const label = languageName(lang);
  const chunks = chunkWords(words, words.length > 45 ? 20 : 24);
  const sections = [];
  for (let i = 0; i < chunks.length; i++) {
    const exactWords = chunks[i].map(e => e.original);
    setContextStatus(`Generating locally with Chrome… section ${i + 1} of ${chunks.length} (${exactWords.length} vocabulary words)`, 'ai-note');

    const first = i === 0;
    let prompt;
    if (mode === 'story') {
      prompt = first
        ? `Write the opening of one coherent natural story for a language learner entirely in ${label}. Use every vocabulary item below at least once in exactly the written form shown. Aim for about ${Math.max(170, exactWords.length * 14)} words. Keep the grammar natural and roughly A2-B1 when possible. IMPORTANT: plain text only. Never put asterisks, underscores, markdown emphasis, headings, bullet points, glosses, definitions, or translations around vocabulary. Vocabulary: ${exactWords.join(' | ')}`
        : `Continue the SAME story naturally in ${label}. Do not restart it. In this next section use every new vocabulary item below at least once in exactly the written form shown. Aim for about ${Math.max(170, exactWords.length * 14)} words. Plain text only: no asterisks, markdown, headings, lists, definitions, glosses, or translations. New vocabulary: ${exactWords.join(' | ')}`;
    } else {
      prompt = first
        ? `Write the opening of one realistic everyday dialogue for a language learner entirely in ${label}. Use every vocabulary item below at least once in exactly the written form shown. Use simple speaker labels such as A: and B:, one turn per line, and roughly ${Math.max(12, exactWords.length)} short turns. Keep it natural and roughly A2-B1. IMPORTANT: plain text only. Never put asterisks, underscores, markdown emphasis, headings, bullets, definitions, glosses, or translations around vocabulary. Vocabulary: ${exactWords.join(' | ')}`
        : `Continue the SAME dialogue naturally in ${label}. Do not restart it. Use every new vocabulary item below at least once in exactly the written form shown. Continue with roughly ${Math.max(10, exactWords.length)} short turns. Plain text only: no asterisks, markdown, headings, lists, definitions, glosses, or translations. New vocabulary: ${exactWords.join(' | ')}`;
    }

    const result = await generatedSession.prompt(prompt);
    const clean = stripPracticeMarkdown(result);
    if (clean) sections.push(clean);
  }
  return sections.join('\n\n').trim();
}
async function runContextPractice() {
  const pair = activeContextPair();
  const mode = document.getElementById('contextMode').value;
  const scope = document.getElementById('contextScope').value || 'focused';
  if (!pair) {
    setContextStatus('Choose a learning language and native / translation language above.');
    return;
  }
  const [sourceLang, targetLang] = pair.split('|');
  const total = pairEntries(pair).length;
  const readingLevelOnly = mode === 'reading' && scope === 'none';
  const words = readingLevelOnly ? [] : pickWeakWords(pair, scope);
  if (!total) {
    setContextStatus('No saved vocabulary exists for the selected learning/native language pair.');
    return;
  }
  if (!readingLevelOnly && !words.length) {
    setContextStatus('No saved vocabulary exists for the selected learning/native language pair.');
    return;
  }
  currentContextTargetLanguage = targetLang || '';
  renderPracticeWordChips(words);
  document.getElementById('generateContext').disabled = true;
  if (mode !== 'reading') { document.getElementById('readingCandidates').classList.add('hidden'); document.getElementById('readingCandidates').replaceChildren(); setReadingProgress(false); }
  setContextStatus(readingLevelOnly
    ? `Reading-level mode will search without target study words and use your saved vocabulary profile to rank material near your level.`
    : `Selected ${words.length} of ${total} saved words for ${scope} practice. Harder and less-practiced words are prioritized.`, 'scope-note');

  try {
    if (mode === 'subtitles') {
      const examples = findSubtitleExamples(words, pair);
      renderSubtitleExamples(examples, words, sourceLang, targetLang);
      return;
    }

    if (mode === 'reading') {
      const readingWords = pickReadingProfileWords(pair);
      setContextStatus(`Searching public-domain sources using a ${readingWords.length}-word saved-vocabulary profile…`);
      setReadingProgress(true, 'Searching public-domain sources…', `Scoring passages against ${readingWords.length} saved words.`);
      const sourcePreference = document.getElementById('readingSource')?.value || 'all';
      const candidates = await discoverReadingCandidates(sourceLang, readingWords, sourcePreference, (title, detail) => {
        setReadingProgress(true, title, detail);
      });
      currentReadingCandidates = candidates;
      const passageStudyWords = readingLevelOnly ? [] : words;
      renderReadingCandidates(candidates, sourceLang, targetLang, passageStudyWords, readingLevelOnly);
      const item = candidates[0];
      if (!item) {
        throw new Error(`No public-domain reading match was found for ${languageName(sourceLang)}. Try a larger reading profile or another source.`);
      }
      const firstRow = document.querySelector('.reading-candidate');
      loadReadingCandidate(item, sourceLang, targetLang, passageStudyWords, firstRow);
      setReadingProgress(false);
      setContextStatus(readingLevelOnly
        ? `Found ${candidates.length} public-domain reading option${candidates.length === 1 ? '' : 's'} ranked with a ${readingWords.length}-word familiarity profile and no required study-word scope.`
        : `Found ${candidates.length} public-domain reading option${candidates.length === 1 ? '' : 's'} using ${readingWords.length} saved words. Selecting Use passage expands that passage directly below its result.`);
      return;
    }

    // The model only supports a limited set of output languages. Treat its
    // absence as a practice-mode fallback, never a language-learning lockout.
    if (!AI_LANGUAGES.has(sourceLang)) {
      const examples = findSubtitleExamples(words, pair);
      renderSubtitleExamples(examples, words, sourceLang, targetLang);
      setContextStatus(examples.length
        ? `Chrome cannot generate ${languageName(sourceLang)} ${mode}s on this device; showing ${examples.length} real captured subtitle example${examples.length === 1 ? '' : 's'} instead.`
        : `Chrome cannot generate ${languageName(sourceLang)} ${mode}s here. No matching captured subtitle examples yet; save subtitles in ${languageName(sourceLang)} to practice.`);
      return;
    }
    let text;
    try { text = await generateWithChromeAI(mode, words, sourceLang); }
    catch (error) {
      const examples = findSubtitleExamples(words, pair);
      renderSubtitleExamples(examples, words, sourceLang, targetLang);
      setContextStatus(examples.length
        ? `AI exercise unavailable (${String(error?.message || 'unsupported model')}). Showing ${examples.length} captured subtitle example${examples.length === 1 ? '' : 's'} instead.`
        : `AI exercise unavailable. No matching captured subtitle examples yet; save more subtitle context and try again.`);
      return;
    }
    if (!text) throw new Error('Chrome returned an empty generated passage.');
    showPracticeArticle({
      title: mode === 'story' ? 'Vocabulary story' : 'Vocabulary conversation',
      sourceType: 'Generated locally by Chrome',
      text,
      language: sourceLang,
      targetLanguage: targetLang,
      words
    });
  } catch (error) {
    setReadingProgress(false);
    setContextStatus(error?.message || String(error));
  } finally {
    document.getElementById('generateContext').disabled = false;
  }
}


async function ensureGameLanguageModel(sourceLanguage, targetLanguage) {
  const source = baseLanguage(sourceLanguage);
  const target = baseLanguage(targetLanguage);
  if (!AI_LANGUAGES.has(source) || !('LanguageModel' in self)) return null;
  const key = `${source}|${target}`;
  if (gameGeneratedSession && gameGeneratedSessionKey === key) return gameGeneratedSession;
  try { gameGeneratedSession?.destroy?.(); } catch (_) {}
  gameGeneratedSession = null;
  gameGeneratedSessionKey = '';
  const languages = [...new Set(['en', source, target].filter(Boolean))];
  const options = {
    expectedInputs: [{ type: 'text', languages }],
    expectedOutputs: [{ type: 'text', languages: [source] }]
  };
  try {
    const availability = await LanguageModel.availability(options);
    if (availability === 'unavailable') return null;
    gameGeneratedSession = await LanguageModel.create(options);
    gameGeneratedSessionKey = key;
    return gameGeneratedSession;
  } catch (_) { return null; }
}

function cleanGeneratedGameSentence(value) {
  let text = stripPracticeMarkdown(value)
    .replace(/^\s*(?:sentence|source|original)\s*[:=-]\s*/i, '')
    .replace(/^['"“”]+|['"“”]+$/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  const first = text.match(/^(.+?[.!?。！？])(?:\s|$)/u);
  if (first && first[1].length >= 12) text = first[1].trim();
  return text;
}

async function generatedGameSentence(entry, mode) {
  const source = baseLanguage(entry.sourceLanguage || currentStudyLanguage);
  const target = baseLanguage(entry.targetLanguage || currentNativeLanguage);
  const key = `${source}|${target}|${mode}|${normalizeAnswer(entry.original)}`;
  if (gameSentenceCache.has(key)) return gameSentenceCache.get(key);
  const model = await ensureGameLanguageModel(source, target);
  if (!model) throw new Error('Chrome local AI is unavailable for this language.');
  const exact = entry.original;
  const lengthRule = mode === 'sentence' ? 'Use 6 to 10 words total.' : 'Use 8 to 14 words total.';
  const prompt = [
    `Write exactly ONE complete, natural ${languageName(source)} sentence for a language learner.`,
    `It MUST contain the exact vocabulary form: ${exact}`,
    lengthRule,
    'Give enough context that the word meaning is reasonably clear. Use ordinary everyday language around A2-B1 difficulty.',
    'Plain text only. No translation, labels, quotation marks, markdown, blanks, explanations, or multiple sentences.'
  ].join('\n');
  let sentence = cleanGeneratedGameSentence(await model.prompt(prompt));
  if (!sentence || !containsSavedWord(sentence, exact, source)) {
    sentence = cleanGeneratedGameSentence(await model.prompt(`${prompt}\nCRITICAL: the exact text ${exact} was missing before. Include it unchanged.`));
  }
  if (!sentence || !containsSavedWord(sentence, exact, source)) throw new Error('Chrome did not generate a usable sentence containing the selected word.');
  const translated = await chrome.runtime.sendMessage({
    type: 'opensub-vocab-translate', text: sentence,
    sourceLanguage: source || 'auto', targetLanguage: target || 'en'
  });
  if (!translated?.ok || !translated.text) throw new Error(translated?.error || 'Could not translate the generated sentence.');
  const result = { source: sentence, translated: String(translated.text).trim(), sourceType: 'AI-generated sentence' };
  gameSentenceCache.set(key, result);
  return result;
}

function savedSubtitleGameSentence(entry) {
  const source = String(entry.contextOriginal || '').trim();
  const translated = String(entry.contextTranslated || '').trim();
  if (!source) return null;
  return { source, translated, sourceType: entry.sentenceSourceTitle || 'Saved subtitle sentence' };
}

function subtitleSentenceVariants(entry) {
  const out = [];
  const seen = new Set();
  const add = (source, translated, title = '') => {
    source = String(source || '').trim();
    translated = String(translated || '').trim();
    if (!source || source.length < 12 || !containsSavedWord(source, entry.original, entry.sourceLanguage)) return;
    const fingerprint = normalizeAnswer(source);
    if (seen.has(fingerprint)) return;
    seen.add(fingerprint);
    out.push({ ...entry, contextOriginal:source, contextTranslated:translated,
      sentenceSourceTitle:title || 'Captured subtitle' });
  };
  add(entry.contextOriginal, entry.contextTranslated, entry.pageTitle || 'Saved subtitle');
  for (const example of (entry.examples || []).slice(0, 9)) add(example.original, example.translated, example.title);
  return out;
}

async function resolveGameSentence(entry, mode) {
  const sourceMode = document.getElementById('gameSentenceSource')?.value || 'ai';
  if (sourceMode === 'subtitles') return savedSubtitleGameSentence(entry);
  try { return await generatedGameSentence(entry, mode); }
  catch (_) {
    const fallback = subtitleSentenceVariants(entry)[0] ||
      gameSentenceEntries().find(candidate => candidate.storageId === (entry.storageId || entry.id));
    return fallback ? savedSubtitleGameSentence(fallback) : null;
  }
}

function clearGameAnswerReveal() {
  const box = document.getElementById('gameAnswerReveal');
  if (!box) return;
  box.classList.add('hidden');
  document.getElementById('gameCorrectAnswer').textContent = '';
  document.getElementById('gameCorrectDetail').textContent = '';
}

function showGameWrongAnswer(answer, detail = '') {
  setGameFeedback('✕ Incorrect', 'wrong');
  document.getElementById('gameCorrectAnswer').textContent = String(answer || '');
  document.getElementById('gameCorrectDetail').textContent = String(detail || '');
  document.getElementById('gameAnswerReveal').classList.remove('hidden');
}

function showGameCorrect() {
  clearGameAnswerReveal();
  setGameFeedback('✓ Correct', 'correct');
  scheduleGameAdvance(2000);
}

/* ---------------- Vocabulary Games ---------------- */

function shuffleArray(values) {
  const out = values.slice();
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

function gameWeight(entry) {
  const base = Math.max(1, 8 + weaknessScore(entry));
  const gc = Number(entry.gameCorrectCount || 0);
  const gw = Number(entry.gameIncorrectCount || 0);
  return Math.max(1, base + gw * 2 - Math.min(gc, 6) * .4);
}

function weightedGameEntry(list, excluded = new Set()) {
  const pool = list.filter(e => !excluded.has(e.id));
  if (!pool.length) return null;
  const weights = pool.map(gameWeight);
  let roll = Math.random() * weights.reduce((a,b) => a + b, 0);
  for (let i = 0; i < pool.length; i++) {
    roll -= weights[i];
    if (roll <= 0) return pool[i];
  }
  return pool[pool.length - 1];
}

function gameSentenceEntries() {
  const result = [];
  for (const entry of exerciseEntries()) {
    result.push(...subtitleSentenceVariants(entry));
    if (result.length >= 750) break;
  }
  return result;
}

function gameSentencePairEntries({ maxWords = 14 } = {}) {
  const seen = new Set();
  return gameSentenceEntries().filter(e => {
    const source = String(e.contextOriginal || '').trim();
    const translated = String(e.contextTranslated || '').trim();
    if (!translated) return false;
    const words = wordSegments(source, e.sourceLanguage).filter(p => p.isWordLike).map(p => p.segment);
    if (words.length < 3 || words.length > maxWords) return false;
    const key = `${normalizeAnswer(source)}|${normalizeAnswer(translated)}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function updateGameScore() {
  document.getElementById('gameCorrect').textContent = String(gameCorrect);
  document.getElementById('gameAnswered').textContent = String(gameAnswered);
  document.getElementById('gamePercent').textContent = gameAnswered ? `${Math.round(gameCorrect / gameAnswered * 100)}%` : '—';
}

function setGameFeedback(text = '', type = '') {
  const el = document.getElementById('gameFeedback');
  el.textContent = text;
  el.className = `game-feedback ${type}`.trim();
}

async function recordGameResult(entry, correct) {
  if (!entry?.id || !vocabulary[entry.storageId || entry.id]) return;
  const saved = vocabulary[entry.storageId || entry.id];
  if (correct) saved.gameCorrectCount = Number(saved.gameCorrectCount || 0) + 1;
  else saved.gameIncorrectCount = Number(saved.gameIncorrectCount || 0) + 1;
  saved.lastGameReviewedAt = new Date().toISOString();
  await saveVocabulary();
}

function scheduleGameAdvance(delay = 2500) {
  if (gameAdvanceTimer) clearTimeout(gameAdvanceTimer);
  const epoch = gameEpoch;
  gameAdvanceTimer = setTimeout(() => {
    gameAdvanceTimer = 0;
    if (epoch === gameEpoch && !document.getElementById('exercisesPanel').classList.contains('hidden')) startGameRound();
  }, delay);
}

function blankWordInSentence(sentence, word, language) {
  const source = String(sentence || '');
  const key = normalizeAnswer(word);
  const parts = wordSegments(source, language);
  const hits = parts.filter(p => p.isWordLike && normalizeAnswer(p.segment) === key);
  if (!hits.length) return { text: source, found: false };
  const hit = hits[Math.floor(Math.random() * hits.length)];
  return { before: source.slice(0, hit.index), after: source.slice(hit.index + hit.segment.length), found: true };
}

function createGameTile(text, onClick, extraClass = '') {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = `game-tile ${extraClass}`.trim();
  button.textContent = text;
  button.addEventListener('click', () => onClick(button));
  return button;
}

async function renderClozeGame(epoch) {
  const board = document.getElementById('gameBoard');
  const sourceMode = document.getElementById('gameSentenceSource')?.value || 'ai';
  const offlineOnly = sourceMode === 'subtitles' || !AI_LANGUAGES.has(baseLanguage(
    document.getElementById('gameDirection')?.value === 'native' ? currentNativeLanguage : currentStudyLanguage));
  const candidates = offlineOnly ? gameSentenceEntries() : exerciseEntries().filter(e => e.translations?.length);
  if (!candidates.length) return false;
  const excluded = new Set();
  if (candidates.length > 1 && lastExerciseEntryByMode.cloze) excluded.add(lastExerciseEntryByMode.cloze);
  const entry = weightedGameEntry(candidates, excluded);
  if (!entry) return false;
  board.innerHTML = '<div class="game-loading">Preparing a complete sentence…</div>';
  const pair = await resolveGameSentence(entry, 'cloze');
  if (epoch !== gameEpoch || !pair?.source) return false;
  const blank = blankWordInSentence(pair.source, entry.original, entry.sourceLanguage);
  if (!blank.found) return false;
  const distractors = shuffleArray(exerciseEntries().filter(e => e.id !== entry.id && normalizeAnswer(e.original) !== normalizeAnswer(entry.original))).slice(0, 5);
  const options = shuffleArray([entry, ...distractors.slice(0, Math.max(2, Math.min(5, distractors.length)))]);
  lastExerciseEntryByMode.cloze = entry.id;
  gameRound = { mode:'cloze', entry, answered:false, pair };

  const eyebrow = document.createElement('div'); eyebrow.className='game-eyebrow'; eyebrow.textContent='Fill in the blank';
  const sourceNote = document.createElement('div'); sourceNote.className='game-source-note'; sourceNote.textContent=pair.sourceType;
  const prompt = document.createElement('div'); prompt.className='game-prompt';
  prompt.append(document.createTextNode(blank.before));
  const gap = document.createElement('span'); gap.className='cloze-blank'; gap.textContent='?'; prompt.appendChild(gap);
  prompt.append(document.createTextNode(blank.after));
  const translation = document.createElement('div'); translation.className='game-translation'; translation.textContent = pair.translated || `Word meaning: ${entry.translations?.[0] || ''}`;
  const bank = document.createElement('div'); bank.className='game-bank';
  for (const option of options) {
    bank.appendChild(createGameTile(option.original, async button => {
      if (gameRound.answered) return;
      gameRound.answered = true;
      const correct = option.id === entry.id;
      gameAnswered += 1; if (correct) gameCorrect += 1; updateGameScore();
      await recordGameResult(entry, correct);
      for (const tile of bank.querySelectorAll('button')) {
        tile.disabled = true;
        if (normalizeAnswer(tile.textContent) === normalizeAnswer(entry.original)) tile.classList.add('correct');
      }
      if (!correct) button.classList.add('wrong');
      gap.textContent = entry.original;
      if (correct) showGameCorrect();
      else showGameWrongAnswer(entry.original, pair.source);
    }));
  }
  board.replaceChildren(eyebrow,sourceNote,prompt,translation,bank);
  return true;
}

async function renderSentenceGame(epoch) {
  const board = document.getElementById('gameBoard');
  const sourceMode = document.getElementById('gameSentenceSource')?.value || 'ai';
  const offlineOnly = sourceMode === 'subtitles' || !AI_LANGUAGES.has(baseLanguage(
    document.getElementById('gameDirection')?.value === 'native' ? currentNativeLanguage : currentStudyLanguage));
  const candidates = offlineOnly ? gameSentencePairEntries({ maxWords: 12 }) : exerciseEntries().filter(e => e.translations?.length);
  if (!candidates.length) return false;
  const entry = weightedGameEntry(candidates);
  board.innerHTML = '<div class="game-loading">Preparing a complete sentence…</div>';
  const pair = await resolveGameSentence(entry, 'sentence');
  if (epoch !== gameEpoch || !pair?.source || !pair?.translated) return false;
  const targetWords = wordSegments(pair.source, entry.sourceLanguage).filter(p => p.isWordLike).map((p,i) => ({ id:i, text:p.segment }));
  if (targetWords.length < 3 || targetWords.length > 16) return false;
  const shuffled = shuffleArray(targetWords);
  const selected = [];
  gameRound = { mode:'sentence', entry, targetWords, selected, answered:false, pair };

  const eyebrow=document.createElement('div'); eyebrow.className='game-eyebrow'; eyebrow.textContent='Build the sentence';
  const sourceNote=document.createElement('div'); sourceNote.className='game-source-note'; sourceNote.textContent=pair.sourceType;
  const translation=document.createElement('div'); translation.className='game-prompt'; translation.textContent=pair.translated;
  const hint=document.createElement('div'); hint.className='game-translation'; hint.textContent=`Build the ${languageName(entry.sourceLanguage)} sentence from the tiles.`;
  const answer=document.createElement('div'); answer.className='builder-answer empty';
  const bank=document.createElement('div'); bank.className='game-bank';

  function redraw() {
    answer.replaceChildren(); answer.classList.toggle('empty', selected.length===0);
    selected.forEach((item, pos) => {
      const b=document.createElement('button'); b.type='button'; b.className='builder-picked'; b.textContent=item.text; b.title='Remove this word';
      b.onclick=()=>{ if(gameRound.answered)return; selected.splice(pos,1); redraw(); };
      answer.appendChild(b);
    });
    bank.replaceChildren();
    const used = new Set(selected.map(x=>x.id));
    for (const item of shuffled) {
      const b=createGameTile(item.text, ()=>{ if(gameRound.answered)return; selected.push(item); redraw(); });
      if (used.has(item.id)) b.disabled=true;
      bank.appendChild(b);
    }
  }

  const controls=document.createElement('div'); controls.className='builder-controls';
  const undo=document.createElement('button'); undo.type='button'; undo.className='ghost'; undo.textContent='Undo'; undo.onclick=()=>{if(!gameRound.answered&&selected.length){selected.pop();redraw();}};
  const clear=document.createElement('button'); clear.type='button'; clear.className='ghost'; clear.textContent='Clear'; clear.onclick=()=>{if(!gameRound.answered){selected.length=0;redraw();}};
  const check=document.createElement('button'); check.type='button'; check.className='primary'; check.textContent='Check sentence';
  check.onclick=async()=>{
    if(gameRound.answered||!selected.length)return;
    gameRound.answered=true;
    const answerKey=selected.map(x=>normalizeAnswer(x.text)).join(' ');
    const targetKey=targetWords.map(x=>normalizeAnswer(x.text)).join(' ');
    const correct=answerKey===targetKey;
    gameAnswered+=1;if(correct)gameCorrect+=1;updateGameScore();await recordGameResult(entry,correct);
    for(const b of board.querySelectorAll('button')) b.disabled=true;
    if(!correct){answer.replaceChildren(); for(const item of targetWords){const span=document.createElement('span');span.className='builder-picked';span.textContent=item.text;answer.appendChild(span);} answer.classList.remove('empty'); showGameWrongAnswer(pair.source, pair.translated);}
    else showGameCorrect();
  };
  controls.append(undo,clear,check);
  board.replaceChildren(eyebrow,sourceNote,translation,hint,answer,bank,controls);
  redraw();
  return true;
}

function renderMatchGame() {
  const board=document.getElementById('gameBoard');
  const raw=exerciseEntries().filter(e=>e.translations?.length);
  const seenMeanings=new Set();
  const list=raw.filter(e=>{ const key=normalizeAnswer(e.translations[0]); if(!key||seenMeanings.has(key)) return false; seenMeanings.add(key); return true; });
  if(list.length<2)return false;
  const chosen=[]; const excluded=new Set();
  while(chosen.length<Math.min(5,list.length)) { const e=weightedGameEntry(list,excluded); if(!e)break; chosen.push(e); excluded.add(e.id); }
  const right=shuffleArray(chosen.map(e=>({id:e.id,text:e.translations[0]})));
  gameRound={mode:'match',chosen,matched:new Set(),left:null,right:null,busy:false};
  const eyebrow=document.createElement('div');eyebrow.className='game-eyebrow';eyebrow.textContent='Click & match';
  const prompt=document.createElement('div');prompt.className='game-translation';prompt.textContent=`Match ${languageName(currentStudyLanguage)} words with ${languageName(currentNativeLanguage)} meanings.`;
  const grid=document.createElement('div');grid.className='match-grid';
  const leftCol=document.createElement('div');leftCol.className='match-column';const lh=document.createElement('h3');lh.textContent=languageName(currentStudyLanguage);leftCol.appendChild(lh);
  const rightCol=document.createElement('div');rightCol.className='match-column';const rh=document.createElement('h3');rh.textContent=languageName(currentNativeLanguage);rightCol.appendChild(rh);

  async function maybeCheck(){
    if(!gameRound.left||!gameRound.right||gameRound.busy)return;
    const l=gameRound.left,r=gameRound.right; const correct=l.dataset.id===r.dataset.id;
    gameAnswered+=1;if(correct)gameCorrect+=1;updateGameScore();
    const e=chosen.find(x=>x.id===l.dataset.id); await recordGameResult(e,correct);
    if(correct){gameRound.matched.add(l.dataset.id);l.classList.add('matched');r.classList.add('matched');l.disabled=true;r.disabled=true;setGameFeedback('✓ Match','correct');gameRound.left=null;gameRound.right=null;
      if(gameRound.matched.size===chosen.length){setGameFeedback('✓ Round complete','correct');scheduleGameAdvance(2000);}
    } else {
      gameRound.busy=true;l.classList.add('bad');r.classList.add('bad');
      for(const b of grid.querySelectorAll('button')) b.disabled=true;
      showGameWrongAnswer(`${e.original} → ${e.translations.join(' / ')}`, 'This was the correct pair for the word you selected.');
    }
  }
  for(const e of shuffleArray(chosen)){const b=document.createElement('button');b.type='button';b.className='match-option';b.textContent=e.original;b.dataset.id=e.id;b.onclick=()=>{if(gameRound.busy||b.disabled)return;if(gameRound.left)gameRound.left.classList.remove('selected');gameRound.left=b;b.classList.add('selected');maybeCheck();};leftCol.appendChild(b);}
  for(const item of right){const b=document.createElement('button');b.type='button';b.className='match-option';b.textContent=item.text;b.dataset.id=item.id;b.onclick=()=>{if(gameRound.busy||b.disabled)return;if(gameRound.right)gameRound.right.classList.remove('selected');gameRound.right=b;b.classList.add('selected');maybeCheck();};rightCol.appendChild(b);}
  grid.append(leftCol,rightCol);board.replaceChildren(eyebrow,prompt,grid);return true;
}

function renderListenGame() {
  const board=document.getElementById('gameBoard');
  const raw=exerciseEntries().filter(e=>e.translations?.length);
  if(raw.length<2)return false;
  const excluded=new Set();
  if(raw.length>1&&lastExerciseEntryByMode.listen)excluded.add(lastExerciseEntryByMode.listen);
  const entry=weightedGameEntry(raw,excluded);
  if(!entry)return false;
  lastExerciseEntryByMode.listen=entry.id;
  const acceptedMeanings=new Set([...(entry.translations || []),...(entry.dictionaryMeanings || [])]
    .map(normalizeAnswer).filter(Boolean));
  const seenMeanings=new Set(acceptedMeanings);
  // Never show an accepted alternate sense as a supposedly wrong audio-bank
  // option merely because it belongs to a different vocabulary record.
  const distractors=shuffleArray(raw.filter(e=>{
    if(e.id===entry.id) return false;
    const key=normalizeAnswer(e.translations[0]);
    if(!key||seenMeanings.has(key)) return false;
    seenMeanings.add(key);
    return true;
  })).slice(0,5);
  const options=shuffleArray([entry,...distractors.slice(0,Math.max(2,Math.min(5,distractors.length)))]);
  gameRound={mode:'listen',entry,answered:false};
  const eyebrow=document.createElement('div');eyebrow.className='game-eyebrow';eyebrow.textContent='Listen & choose';
  const label=document.createElement('div');label.className='listen-label';label.textContent=`Listen to the ${languageName(entry.sourceLanguage)} word, then choose its meaning.`;
  const speaker=document.createElement('button');speaker.type='button';speaker.className='listen-speaker';speaker.textContent='🔊';speaker.title='Replay word';speaker.onclick=()=>speakText(entry.original,entry.sourceLanguage);
  const bank=document.createElement('div');bank.className='game-bank';
  for(const option of options){const text=option.translations[0];bank.appendChild(createGameTile(text,async button=>{if(gameRound.answered)return;gameRound.answered=true;const correct=option.id===entry.id;gameAnswered+=1;if(correct)gameCorrect+=1;updateGameScore();await recordGameResult(entry,correct);for(const tile of bank.querySelectorAll('button')){tile.disabled=true;if(normalizeAnswer(tile.textContent)===normalizeAnswer(entry.translations[0]))tile.classList.add('correct');}if(!correct)button.classList.add('wrong');if(correct)showGameCorrect();else showGameWrongAnswer(`${entry.original} → ${entry.translations.join(' / ')}`,'Listen again before continuing if you want to reinforce the sound.');}));}
  board.replaceChildren(eyebrow,label,speaker,bank);
  setTimeout(()=>{if(gameRound?.entry?.id===entry.id)speakText(entry.original,entry.sourceLanguage);},300);
  return true;
}

async function startGameRound() {
  if (gameAdvanceTimer) { clearTimeout(gameAdvanceTimer); gameAdvanceTimer = 0; }
  gameEpoch += 1;
  const epoch = gameEpoch;
  setGameFeedback('');
  clearGameAnswerReveal();
  const board=document.getElementById('gameBoard');
  const empty=document.getElementById('gameEmpty');
  board.replaceChildren();
  stopSpeech();
  const mode=document.getElementById('gameMode').value;
  const sourceSelect=document.getElementById('gameSentenceSource');
  if(sourceSelect) sourceSelect.disabled = !(mode==='cloze'||mode==='sentence');
  let ok=false;
  try {
    if(mode==='cloze')ok=await renderClozeGame(epoch);
    else if(mode==='sentence')ok=await renderSentenceGame(epoch);
    else if(mode==='match')ok=renderMatchGame();
    else if(mode==='listen')ok=renderListenGame();
  } catch (error) {
    if(epoch!==gameEpoch)return;
    board.replaceChildren();
    setGameFeedback(`Could not prepare this round: ${error?.message || error}`,'wrong');
    ok=false;
  }
  if(epoch!==gameEpoch)return;
  empty.classList.toggle('hidden',ok);
  board.classList.toggle('hidden',!ok);
  if(!ok){
    const need = mode==='sentence' || mode==='cloze'
      ? 'No usable complete sentence could be prepared. Try Saved subtitles only, or save more vocabulary/context.'
      : 'Save at least two translated words for this language pair.';
    empty.textContent=need;
  }
}


/* ---------------- Full Word Games ---------------- */

function setWordGameFeedback(text='', type='') { const el=document.getElementById('wordGameFeedback'); el.textContent=text; el.className=`wordgame-feedback ${type}`.trim(); const inline=document.getElementById('scrabbleInlineFeedback'); if(inline){ inline.textContent=text||'Ready'; inline.className=`scrabble-inline-feedback ${type}`.trim(); } }
function wordGameBoard(){ return document.getElementById('wordGameBoard'); }
// Games use actual letters, not quiz-style accent folding: e.g. Polish a/ą and
// German u/ü must occupy distinct squares and distinct Scrabble rack tiles.
function wordLetters(value){
  const text=String(value||'').trim().normalize('NFC').toLocaleLowerCase();
  const segments=typeof Intl.Segmenter==='function'
    ? [...new Intl.Segmenter(undefined,{granularity:'grapheme'}).segment(text)].map(part=>part.segment)
    : Array.from(text);
  return segments.filter(ch=>/^\p{L}\p{M}*$/u.test(ch));
}
function gameTileKey(value){return String(value||'').normalize('NFC').toLocaleLowerCase();}
function normalizedLetters(value){return wordLetters(value).map(gameTileKey);}
function gameWordKey(value){return normalizedLetters(value).join('');}
function singleWord(value){const parts=String(value||'').trim().normalize('NFC').match(/[\p{L}\p{M}]+/gu)||[];return parts.length===1?parts[0]:'';}

// Letter-by-letter boards cannot faithfully represent Han characters as word
// units, Hangul syllable blocks, Indic combining clusters, Thai segmentation, or
// right-to-left joining scripts. Keep these languages in the regular learning
// exercises, but only offer word-board games for validated alphabetic scripts.
const WORD_GAME_SCRIPT = Object.freeze({
  bg:'cyrillic',ru:'cyrillic',uk:'cyrillic',el:'greek',
  cs:'latin',da:'latin',de:'latin',en:'latin',es:'latin',fi:'latin',fr:'latin',
  hr:'latin',hu:'latin',id:'latin',it:'latin',lt:'latin',nl:'latin',no:'latin',
  pl:'latin',pt:'latin',ro:'latin',sk:'latin',sl:'latin',sv:'latin',
  tr:'latin',vi:'latin'
});
const WORD_GAME_LETTERS = Object.freeze({
  latin:/^[\p{Script=Latin}\p{M}]+$/u,
  cyrillic:/^[\p{Script=Cyrillic}\p{M}]+$/u,
  greek:/^[\p{Script=Greek}\p{M}]+$/u
});
function playableWordGameLanguage(language){return Boolean(WORD_GAME_SCRIPT[baseLanguage(language)]);}
function gameWordForLanguage(value,language){
  const word=singleWord(value);
  const script=WORD_GAME_SCRIPT[baseLanguage(language)];
  if(!word||!script||!WORD_GAME_LETTERS[script].test(word))return '';
  const letters=wordLetters(word);
  return letters.length&&letters.join('').normalize('NFC').toLocaleLowerCase()===word.normalize('NFC').toLocaleLowerCase()?word:'';
}

const dictionaryCheckCache = new Map();
// Wiktionary's English edition is multilingual: a title is NOT proof that
// it belongs to the language being played. Inspect the level-two language
// section rather than accepting the title or falling back to English words.
// Only the script-safe alphabetic languages already enabled for word boards
// are listed here; Korean, Han, Indic and joining-script games remain off.
const WORD_GAME_WIKTIONARY_HEADINGS = Object.freeze({
  bg:['Bulgarian'], ru:['Russian'], uk:['Ukrainian'], el:['Greek'],
  cs:['Czech'], da:['Danish'], de:['German'], en:['English'],
  es:['Spanish'], fi:['Finnish'], fr:['French'], hr:['Croatian','Serbo-Croatian'],
  hu:['Hungarian'], id:['Indonesian'], it:['Italian'], lt:['Lithuanian'],
  nl:['Dutch'], no:['Norwegian Bokmål','Norwegian Nynorsk','Norwegian'],
  pl:['Polish'], pt:['Portuguese'], ro:['Romanian'], sk:['Slovak'],
  sl:['Slovene','Slovenian'], sv:['Swedish'], tr:['Turkish'], vi:['Vietnamese']
});
const WORD_GAME_DIRECT_DICTIONARY_EVIDENCE = new Set([
  'grammar-lexicon','freedict-local','wikdict-local','apertium-local','wiktionary-gloss-local','cc-cedict-local'
]);
function wiktionaryLanguageCode(language) {
  const lang = baseLanguage(language || '');
  return WORD_GAME_WIKTIONARY_HEADINGS[lang] && playableWordGameLanguage(lang) ? lang : '';
}
function wiktionarySectionMatches(section, language) {
  if (Number(section?.hLevel ?? section?.level) !== 2) return false;
  const header = String(section?.line || '')
    .replace(/<[^>]*>/g, '').replace(/&amp;/gi, '&')
    .replace(/\s+/g, ' ').trim().toLowerCase();
  return WORD_GAME_WIKTIONARY_HEADINGS[language]?.some(name => name.toLowerCase() === header) || false;
}
async function localWordGameDictionaryHasWord(word, language) {
  if (typeof OpenSubDictionary === 'undefined' ||
      typeof OpenSubDictionary.lookup !== 'function' ||
      typeof OpenSubDictionary.localIndex !== 'function') return false;
  try {
    const index = await OpenSubDictionary.localIndex();
    const opposite = language === baseLanguage(currentStudyLanguage)
      ? baseLanguage(currentNativeLanguage) : baseLanguage(currentStudyLanguage);
    // Only query packs whose SOURCE matches the played language. Never
    // reverse-translate a target word or take a cross-language pivot as proof.
    for (const target of [...new Set([opposite, 'en'])]) {
      if (!target || target === language || !index?.pairs?.[`${language}-${target}`]) continue;
      const meanings = await OpenSubDictionary.lookup(word, language, target, null, false);
      if (meanings.some(item =>
          !item?.dictionaryLemma && WORD_GAME_DIRECT_DICTIONARY_EVIDENCE.has(item?.dictionaryEvidence))) {
        return true;
      }
    }
  } catch (_) {
    // Missing local shard should not block the language-specific online check.
  }
  return false;
}
async function wiktionaryLanguageEntryExists(word, language) {
  const url = new URL('https://en.wiktionary.org/w/api.php');
  url.searchParams.set('action', 'parse');
  url.searchParams.set('prop', 'tocdata');
  url.searchParams.set('page', word);
  url.searchParams.set('redirects', '1');
  url.searchParams.set('format', 'json');
  url.searchParams.set('formatversion', '2');
  url.searchParams.set('origin', '*');
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 6500);
  try {
    const response = await fetch(url.toString(), {
      signal: controller.signal, cache: 'force-cache', credentials: 'omit'
    });
    if (!response.ok) throw new Error(`Wiktionary HTTP ${response.status}`);
    const data = await response.json();
    if (data?.error) {
      if (['missingtitle','invalidtitle','nosuchpageid'].includes(data.error.code)) {
        return {known:false, available:true, source:'en.wiktionary.org'};
      }
      throw new Error(`Wiktionary ${data.error.code || 'API error'}`);
    }
    const sections = data?.parse?.tocdata?.sections || data?.parse?.sections;
    if (!Array.isArray(sections)) throw new Error('Missing Wiktionary language sections');
    return {
      known: sections.some(section => wiktionarySectionMatches(section, language)),
      available:true, source:`en.wiktionary.org (${language} section)`
    };
  } finally { clearTimeout(timer); }
}
async function wiktionaryTitleExists(word, language) {
  const lang = wiktionaryLanguageCode(language);
  const clean = lang ? gameWordForLanguage(word, lang) : '';
  if (!clean) return {known:false, available:true, source:'unsupported word or language'};
  const cacheKey = `${lang}|${gameWordKey(clean)}`;
  const cached = dictionaryCheckCache.get(cacheKey);
  if (cached && cached.until > Date.now()) return cached.value;
  const value = (async () => {
    if (await localWordGameDictionaryHasWord(clean,lang))
      return {known:true, available:true, source:`OpenSub ${lang} offline dictionary`};
    try { return await wiktionaryLanguageEntryExists(clean, lang); }
    catch (error) { return {known:false, available:false, source:'', error:error?.message || String(error)}; }
  })();
  // Share in-flight requests without keeping a temporary network failure forever.
  dictionaryCheckCache.set(cacheKey, {value, until:Date.now()+7000});
  const result = await value;
  dictionaryCheckCache.set(cacheKey, {value:result, until:Date.now()+(result.available?30*60*1000:30*1000)});
  while (dictionaryCheckCache.size > 512) dictionaryCheckCache.delete(dictionaryCheckCache.keys().next().value);
  return result;
}
async function dictionaryAcceptsWord(word, language) {
  return wiktionaryTitleExists(word, language);
}

function wordleCandidates(){
  const guessStudy = document.getElementById('wordleDirection')?.value === 'study';
  const language=guessStudy?currentStudyLanguage:currentNativeLanguage;
  const seen = new Set(), out = [];
  for (const e of entries()) {
    const candidates = guessStudy ? [e.original] : (e.translations || []);
    for (const value of candidates) {
      const word = gameWordForLanguage(value,language);
      if (!word) continue;
      const letters = normalizedLetters(word);
      if (letters.length < 4 || letters.length > 9 || letters.some(x => !x)) continue;
      const key = letters.join('');
      if (seen.has(key)) continue;
      seen.add(key);
      out.push({ entry:e, answer:word, answerLetters:letters });
      break;
    }
  }
  return out;
}
function evaluateWordle(guess, answer, previousGuesses=[]){
  const out=Array(guess.length).fill('absent');
  const reserved=new Set();
  for(let i=0;i<answer.length;i++){
    if(guess[i]===answer[i]){out[i]='correct';reserved.add(i);}
  }
  // Once a particular answer position has been proven green in an earlier guess, reserve that
  // letter occurrence globally. A later copy of the same letter must be gray unless the answer
  // genuinely contains another occurrence that has not already been accounted for.
  for(const prior of previousGuesses||[]){
    const letters=Array.isArray(prior)?prior:Array.from(String(prior||''));
    for(let i=0;i<Math.min(letters.length,answer.length);i++) if(letters[i]===answer[i]) reserved.add(i);
  }
  const counts=new Map();
  for(let i=0;i<answer.length;i++) if(!reserved.has(i)) counts.set(answer[i],(counts.get(answer[i])||0)+1);
  for(let i=0;i<guess.length;i++){
    if(out[i]==='correct')continue;
    const n=counts.get(guess[i])||0;
    if(n>0){out[i]='present';counts.set(guess[i],n-1);}
  }
  return out;
}
async function saveWordleGuessVocabulary(nativeWord, studyWord, button){
  const original=String(studyWord||'').trim();
  const translated=String(nativeWord||'').trim();
  if(!original||!translated)return;
  const sourceLanguage=baseLanguage(currentStudyLanguage||'');
  const targetLanguage=baseLanguage(currentNativeLanguage||'');
  if(!sourceLanguage||!targetLanguage)return;
  const id=vocabularyId(sourceLanguage,targetLanguage,original);
  const existing=vocabulary[id]||{};
  const translations=[];const seen=new Set();
  for(const value of [...(existing.translations||[]),translated]){
    const clean=String(value||'').trim();const key=normalizeAnswer(clean);if(!clean||!key||seen.has(key))continue;seen.add(key);translations.push(clean);
  }
  vocabulary[id]={
    ...existing,id,original,translations,sourceLanguage,targetLanguage,
    contextOriginal:existing.contextOriginal||'',contextTranslated:existing.contextTranslated||'',
    pageTitle:existing.pageTitle||'Translation Wordle',pageUrl:existing.pageUrl||'',
    createdAt:existing.createdAt||new Date().toISOString(),updatedAt:new Date().toISOString(),
    correctCount:Number(existing.correctCount||0),incorrectCount:Number(existing.incorrectCount||0),
    contextCorrectCount:Number(existing.contextCorrectCount||0),contextIncorrectCount:Number(existing.contextIncorrectCount||0),
    lastReviewedAt:existing.lastReviewedAt||'',lastContextReviewedAt:existing.lastContextReviewedAt||''
  };
  await saveVocabulary();updateCount();renderWords();refreshContextPairs();
  if(button){button.textContent=existing.id?'Updated vocabulary':'Saved vocabulary';button.disabled=true;}
}
async function translateWordleGuess(raw, container, guessLanguage, translationLanguage){
  container.replaceChildren();
  const pair=document.createElement('span');pair.textContent='Translating guess…';container.appendChild(pair);
  try{
    const r=await chrome.runtime.sendMessage({type:'opensub-vocab-translate',text:raw,sourceLanguage:guessLanguage||'auto',targetLanguage:translationLanguage||'en'});
    const translated=String(r?.text||'').trim();
    if(!r?.ok||!translated){pair.textContent='No translation returned.';return;}
    pair.textContent=`${raw} — ${translated}`;
    const save=document.createElement('button');save.type='button';save.className='wordle-save-vocab';save.textContent='Save vocabulary';
    const isStudyGuess=baseLanguage(guessLanguage)===baseLanguage(currentStudyLanguage);
    const study=isStudyGuess?raw:translated, native=isStudyGuess?translated:raw;
    const existingId=vocabularyId(currentStudyLanguage,currentNativeLanguage,study);
    if(vocabulary[existingId]) save.textContent='Update vocabulary';
    save.addEventListener('click',()=>saveWordleGuessVocabulary(native,study,save).catch(error=>setWordGameFeedback(`Could not save vocabulary: ${error?.message||error}`,'wrong')));
    container.appendChild(save);
  }catch(error){pair.textContent=`Translation unavailable: ${error?.message||error}`;}
}
function renderWordle(){
  const guessStudy = document.getElementById('wordleDirection')?.value === 'study';
  const guessLanguage = guessStudy ? currentStudyLanguage : currentNativeLanguage;
  const translationLanguage = guessStudy ? currentNativeLanguage : currentStudyLanguage;
  const candidates=wordleCandidates();
  if(!candidates.length){showWordGameEmpty(`Save at least one vocabulary item with a single 4–9 letter ${languageName(guessLanguage)} word.`);return false;}
  const pick=candidates[Math.floor(Math.random()*candidates.length)],answer=pick.answerLetters;
  wordGameState={mode:'wordle',pick,guesses:[],done:false};
  const board=wordGameBoard();board.replaceChildren();
  const head=document.createElement('div');head.className='wordgame-title';head.textContent=`${languageName(guessLanguage)} Translation Wordle`;
  const help=document.createElement('div');help.className='wordgame-help';help.textContent=`Guess the hidden ${languageName(guessLanguage)} word. Guesses must be real dictionary words. Every accepted guess is translated into ${languageName(translationLanguage)}.`;
  const grid=document.createElement('div');grid.className='wordle-grid';grid.id='wordleGrid';
  const form=document.createElement('form');form.className='wordle-form';
  const input=document.createElement('input');input.type='text';input.autocomplete='off';input.spellcheck=false;input.maxLength=Math.max(16,pick.answer.length*4);input.placeholder=`${answer.length} letters`;
  const submit=document.createElement('button');submit.className='primary';submit.textContent='Guess';form.append(input,submit);
  const history=document.createElement('div');history.className='wordle-history';
  const reveal=document.createElement('div');reveal.className='wordle-reveal hidden';
  board.append(head,help,grid,form,history,reveal);
  form.addEventListener('submit',async ev=>{
    ev.preventDefault();if(wordGameState?.done||submit.disabled)return;
    const raw=input.value.trim();
    if(!gameWordForLanguage(raw,guessLanguage)){setWordGameFeedback(`Use one ${languageName(guessLanguage)} word in the supported alphabet.`,'wrong');return;}
    const guess=normalizedLetters(raw);
    if(guess.length!==answer.length){setWordGameFeedback(`Use exactly ${answer.length} letters.`,'wrong');return;}
    submit.disabled=true;input.disabled=true;submit.textContent='Checking…';setWordGameFeedback('Checking dictionary…');
    const isAnswer=guess.join('')===answer.join('');
    const dict=isAnswer?{known:true,available:true,source:'answer'}:await dictionaryAcceptsWord(raw,guessLanguage);
    if(!dict.known){
      if(!dict.available)setWordGameFeedback('Dictionary check is unavailable right now. This guess was not consumed.','wrong');
      else setWordGameFeedback(`“${raw}” is not recognized as a ${languageName(guessLanguage)} dictionary word.`, 'wrong');
      submit.disabled=false;input.disabled=false;submit.textContent='Guess';input.focus();return;
    }
    setWordGameFeedback('');
    const statuses=evaluateWordle(guess,answer,wordGameState.guesses),row=document.createElement('div');row.className='wordle-row';
    const shownLetters=wordLetters(raw);
    guess.forEach((letter,i)=>{const c=document.createElement('div');c.className=`wordle-cell ${statuses[i]}`;c.textContent=(shownLetters[i]||letter).toLocaleUpperCase();row.appendChild(c);});
    grid.appendChild(row);
    const tr=document.createElement('div');tr.className='wordle-guess-translation';tr.textContent='Translating guess…';history.appendChild(tr);translateWordleGuess(raw,tr,guessLanguage,translationLanguage);
    wordGameState.guesses.push([...guess]);input.value='';
    const won=isAnswer,lost=wordGameState.guesses.length>=6;
    if(won||lost){wordGameState.done=true;reveal.classList.remove('hidden');reveal.innerHTML=`<strong>${won?'Solved':'Answer'}: ${escapeHtml(pick.answer)}</strong><span>${escapeHtml(pick.entry.original)} → ${escapeHtml(pick.entry.translations.join(' / '))}</span>`;setWordGameFeedback(won?'✓ Solved':'Six guesses used',won?'correct':'');await recordGameResult(pick.entry,won);submit.textContent='Guess';return;}
    submit.disabled=false;input.disabled=false;submit.textContent='Guess';input.focus();
  });
  setTimeout(()=>input.focus(),0);return true;
}

function escapeHtml(value){return String(value||'').replace(/[&<>"']/g,ch=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[ch]));}

function crosswordCandidates(){
  const language=document.getElementById('crosswordDirection')?.value==='native'?currentNativeLanguage:currentStudyLanguage;
  const out=[],seen=new Set();
  for(const e of languageGameEntries(language)){
    const w=gameWordForLanguage(e.original,language);
    if(!w)continue;
    const letters=wordLetters(w);
    if(letters.length<3||letters.length>11)continue;
    const key=gameWordKey(w);
    if(!key||seen.has(key))continue;
    seen.add(key);
    out.push({entry:e,word:w,letters,clue:(e.translations||[]).slice(0,3).join(' / ')});
  }
  return out.sort((a,b)=>b.letters.length-a.letters.length);
}

function buildCrossword(items,maxWords=10){
  if(items.length<3)return null;
  const norm=x=>gameTileKey(x);
  const cellKey=(r,c)=>`${r},${c}`;

  function attempt(order){
    const grid=new Map(),placements=[];
    const get=(r,c)=>grid.get(cellKey(r,c));
    const empty=(r,c)=>!get(r,c);
    function canPlace(item,r,c,dir,needOverlap){
      const dr=dir==='down'?1:0,dc=dir==='across'?1:0;
      if(!empty(r-dr,c-dc)||!empty(r+dr*item.letters.length,c+dc*item.letters.length))return false;
      let overlap=0;
      for(let i=0;i<item.letters.length;i++){
        const rr=r+dr*i,cc=c+dc*i,existing=get(rr,cc);
        if(existing){
          if(norm(existing.letter)!==norm(item.letters[i]))return false;
          if(existing.dirs.has(dir))return false;
          overlap++;
        }else{
          // Real crossword rule: a newly placed letter cannot touch a parallel word on either side.
          if(dir==='across'){
            if(!empty(rr-1,cc)||!empty(rr+1,cc))return false;
          }else{
            if(!empty(rr,cc-1)||!empty(rr,cc+1))return false;
          }
        }
      }
      return needOverlap?overlap>0:true;
    }
    function place(item,r,c,dir){
      const dr=dir==='down'?1:0,dc=dir==='across'?1:0;
      for(let i=0;i<item.letters.length;i++){
        const rr=r+dr*i,cc=c+dc*i,k=cellKey(rr,cc),existing=grid.get(k);
        if(existing)existing.dirs.add(dir);
        else grid.set(k,{letter:item.letters[i],dirs:new Set([dir])});
      }
      placements.push({...item,r,c,dir});
    }
    place(order[0],0,0,'across');
    for(const item of order.slice(1)){
      let placed=false;
      const hosts=shuffleArray(placements);
      for(const host of hosts){
        for(let i=0;i<item.letters.length&&!placed;i++){
          for(let j=0;j<host.letters.length&&!placed;j++){
            if(norm(item.letters[i])!==norm(host.letters[j]))continue;
            const dir=host.dir==='across'?'down':'across';
            const r=host.r+(host.dir==='down'?j:0)-(dir==='down'?i:0);
            const c=host.c+(host.dir==='across'?j:0)-(dir==='across'?i:0);
            if(canPlace(item,r,c,dir,true)){place(item,r,c,dir);placed=true;}
          }
        }
      }
      if(placements.length>=maxWords)break;
    }
    if(placements.length<3)return null;

    // Defensive audit: every horizontal/vertical run of 2+ letters must be one of the
    // deliberately placed vocabulary words. This prevents accidental "cwar" / "rs" runs.
    const placedRuns=new Set(placements.map(p=>`${p.dir}:${p.r},${p.c}:${norm(p.word)}`));
    for(const dir of ['across','down']){
      const dr=dir==='down'?1:0,dc=dir==='across'?1:0;
      for(const [k,cell] of grid){
        const [r,c]=k.split(',').map(Number);
        if(grid.has(cellKey(r-dr,c-dc)))continue;
        const chars=[];let rr=r,cc=c;
        while(grid.has(cellKey(rr,cc))){chars.push(grid.get(cellKey(rr,cc)).letter);rr+=dr;cc+=dc;}
        if(chars.length<2)continue;
        if(!placedRuns.has(`${dir}:${r},${c}:${norm(chars.join(''))}`))return null;
      }
    }
    let minR=Infinity,maxR=-Infinity,minC=Infinity,maxC=-Infinity;
    for(const [k] of grid){const [r,c]=k.split(',').map(Number);minR=Math.min(minR,r);maxR=Math.max(maxR,r);minC=Math.min(minC,c);maxC=Math.max(maxC,c);}
    const area=(maxR-minR+1)*(maxC-minC+1);
    return {grid:new Map([...grid].map(([k,v])=>[k,v.letter])),placements,score:placements.length*1000-area};
  }

  let best=null;
  const seeds=items.slice(0,Math.min(items.length,8));
  for(let pass=0;pass<80;pass++){
    const seed=seeds[pass%seeds.length];
    const rest=shuffleArray(items.filter(x=>x!==seed));
    const result=attempt([seed,...rest]);
    if(result&&(!best||result.score>best.score))best=result;
    if(best?.placements.length>=Math.min(maxWords,items.length))break;
  }
  return best;
}

function renderCrossword(){
  const solveNative=document.getElementById('crosswordDirection')?.value==='native';
  const answerLanguage=solveNative?currentNativeLanguage:currentStudyLanguage;
  const clueLanguage=solveNative?currentStudyLanguage:currentNativeLanguage;
  const candidates=crosswordCandidates();
  const cw=buildCrossword(candidates,10);
  if(!cw){
    showWordGameEmpty('Not Enough Saved Words For Crossword Generation. Save more compatible single-word vocabulary so OpenSub can build a real crossword without accidental side-by-side letter strings.');
    return false;
  }
  wordGameState={mode:'crossword',cw,done:false};
  const {placements,grid}=cw;
  let minR=Infinity,maxR=-Infinity,minC=Infinity,maxC=-Infinity;
  for(const p of placements){for(let i=0;i<p.letters.length;i++){const r=p.r+(p.dir==='down'?i:0),c=p.c+(p.dir==='across'?i:0);minR=Math.min(minR,r);maxR=Math.max(maxR,r);minC=Math.min(minC,c);maxC=Math.max(maxC,c);}}
  const starts=new Map();placements.forEach((p,i)=>{const k=`${p.r},${p.c}`;if(!starts.has(k))starts.set(k,i+1);p.number=starts.get(k);});
  const memberships=new Map();
  for(const p of placements){for(let i=0;i<p.letters.length;i++){const r=p.r+(p.dir==='down'?i:0),c=p.c+(p.dir==='across'?i:0),k=`${r},${c}`;if(!memberships.has(k))memberships.set(k,[]);memberships.get(k).push({placement:p,index:i});}}

  const board=wordGameBoard();board.replaceChildren();
  const title=document.createElement('div');title.className='wordgame-title';title.textContent=`${languageName(answerLanguage)} Vocabulary Crossword`;
  const help=document.createElement('div');help.className='wordgame-help';help.textContent=`Fill the ${languageName(answerLanguage)} words from the ${languageName(clueLanguage)} clues. Typing skips already-filled crossing letters. ←/→ or 1/− = Across; ↑/↓ or 2/= = Down.`;
  const wrap=document.createElement('div');wrap.className='crossword-wrap';
  const cells=document.createElement('div');cells.className='crossword-grid';
  const cols=maxC-minC+1;cells.style.gridTemplateColumns=`repeat(${cols}, minmax(30px, 42px))`;
  const inputMap=new Map(),cellMap=new Map();
  let activeDirection='across',activeKey='';

  function coordsFor(p,index){return {r:p.r+(p.dir==='down'?index:0),c:p.c+(p.dir==='across'?index:0)};}
  function membershipFor(key,dir){return (memberships.get(key)||[]).find(m=>m.placement.dir===dir)||null;}
  function refreshSelection(){
    for(const [key,cell] of cellMap){cell.classList.toggle('active',key===activeKey);cell.classList.remove('word-active');}
    const member=membershipFor(activeKey,activeDirection);
    if(member){for(let i=0;i<member.placement.letters.length;i++){const q=coordsFor(member.placement,i);cellMap.get(`${q.r},${q.c}`)?.classList.add('word-active');}}
    acrossButton.classList.toggle('selected',activeDirection==='across');downButton.classList.toggle('selected',activeDirection==='down');
  }
  function selectCell(key,preferredDirection=null,{focus=true}={}){
    if(!inputMap.has(key))return;
    const options=memberships.get(key)||[],dirs=options.map(x=>x.placement.dir);
    if(preferredDirection&&dirs.includes(preferredDirection))activeDirection=preferredDirection;
    else if(!dirs.includes(activeDirection))activeDirection=dirs.includes('across')?'across':(dirs[0]||'across');
    activeKey=key;refreshSelection();if(focus)inputMap.get(key)?.focus();
  }
  function setDirection(dir){
    const requested=dir==='down'?'down':'across';
    const dirs=(memberships.get(activeKey)||[]).map(x=>x.placement.dir);
    if(dirs.includes(requested))activeDirection=requested;
    else if(dirs.length===1)activeDirection=dirs[0];
    else activeDirection=requested;
    refreshSelection();inputMap.get(activeKey)?.focus();
  }
  function move(delta,dir=activeDirection,{skipFilled=false}={}){
    const member=membershipFor(activeKey,dir);if(!member)return false;
    let next=member.index+delta;
    while(next>=0&&next<member.placement.letters.length){
      const q=coordsFor(member.placement,next),key=`${q.r},${q.c}`,input=inputMap.get(key);
      if(!skipFilled||!input?.value){selectCell(key,dir);return true;}
      next+=delta;
    }
    return false;
  }
  function typeLetter(letter){
    let input=inputMap.get(activeKey);if(!input)return;
    if(input.value){
      if(!move(1,activeDirection,{skipFilled:true}))return;
      input=inputMap.get(activeKey);if(!input)return;
    }
    input.value=letter;input.classList.remove('wrong','right');
    move(1,activeDirection,{skipFilled:true});
  }

  const acrossButton=document.createElement('button');acrossButton.type='button';acrossButton.className='secondary';acrossButton.textContent='→ Across  (1 / −)';acrossButton.onclick=()=>setDirection('across');
  const downButton=document.createElement('button');downButton.type='button';downButton.className='secondary';downButton.textContent='↓ Down  (2 / =)';downButton.onclick=()=>setDirection('down');

  for(let r=minR;r<=maxR;r++)for(let c=minC;c<=maxC;c++){
    const k=`${r},${c}`,letter=grid.get(k),cell=document.createElement('div');cell.className=letter?'crossword-cell':'crossword-cell block';
    if(letter){
      const input=document.createElement('input');input.maxLength=4;input.autocomplete='off';input.spellcheck=false;input.dataset.answer=letter;input.dataset.key=k;
      input.addEventListener('focus',()=>selectCell(k,null,{focus:false}));
      input.addEventListener('click',()=>selectCell(k));
      input.addEventListener('beforeinput',event=>{
        const data=String(event.data||'');
        const letters=wordLetters(data);
        if(letters.length){event.preventDefault();typeLetter(letters[letters.length-1]);}
      });
      input.addEventListener('input',()=>{const chars=wordLetters(input.value);input.value=chars.slice(-1)[0]||'';input.classList.remove('wrong','right');if(input.value)move(1,activeDirection,{skipFilled:true});});
      input.addEventListener('keydown',event=>{
        if(event.key==='ArrowRight'){event.preventDefault();setDirection('across');move(1,'across');return;}
        if(event.key==='ArrowLeft'){event.preventDefault();setDirection('across');move(-1,'across');return;}
        if(event.key==='ArrowDown'){event.preventDefault();setDirection('down');move(1,'down');return;}
        if(event.key==='ArrowUp'){event.preventDefault();setDirection('down');move(-1,'down');return;}
        if(event.key==='1'||event.key==='-'){event.preventDefault();setDirection('across');return;}
        if(event.key==='2'||event.key==='='){event.preventDefault();setDirection('down');return;}
        if(event.key==='Backspace'){event.preventDefault();if(input.value){input.value='';input.classList.remove('wrong','right');}else if(move(-1)){const prev=inputMap.get(activeKey);if(prev){prev.value='';prev.classList.remove('wrong','right');}}return;}
        if(event.key==='Delete'){event.preventDefault();input.value='';input.classList.remove('wrong','right');return;}
        if(event.key.length===1&&/\p{L}/u.test(event.key)){event.preventDefault();typeLetter(event.key);return;}
      });
      cell.appendChild(input);inputMap.set(k,input);cellMap.set(k,cell);
      if(starts.has(k)){const n=document.createElement('span');n.className='crossword-number';n.textContent=starts.get(k);cell.appendChild(n);}
    }
    cells.appendChild(cell);
  }

  const clues=document.createElement('div');clues.className='crossword-clues';
  for(const dir of ['across','down']){
    const h=document.createElement('h3');h.textContent=dir[0].toUpperCase()+dir.slice(1);clues.appendChild(h);
    for(const p of placements.filter(x=>x.dir===dir).sort((a,b)=>a.number-b.number)){
      const d=document.createElement('button');d.type='button';d.className='crossword-clue';d.textContent=`${p.number}. ${p.clue}`;d.onclick=()=>selectCell(`${p.r},${p.c}`,dir);clues.appendChild(d);
    }
  }
  wrap.append(cells,clues);
  const direction=document.createElement('div');direction.className='crossword-direction';direction.append(acrossButton,downButton);
  const actions=document.createElement('div');actions.className='crossword-actions';
  const check=document.createElement('button');check.className='primary';check.textContent='Check crossword';
  const reveal=document.createElement('button');reveal.className='secondary';reveal.textContent='Reveal';actions.append(check,reveal);
  board.append(title,help,wrap,direction,actions);

  check.onclick=async()=>{let wrong=0;for(const input of inputMap.values()){const ok=gameTileKey(input.value)===gameTileKey(input.dataset.answer);input.classList.toggle('right',ok);input.classList.toggle('wrong',!ok);if(!ok)wrong++;}if(!wrong){setWordGameFeedback('✓ Crossword complete','correct');wordGameState.done=true;for(const p of placements)await recordGameResult(p.entry,true);}else setWordGameFeedback(`${wrong} square${wrong===1?'':'s'} still need work.`,'wrong');};
  reveal.onclick=async()=>{for(const input of inputMap.values()){input.value=input.dataset.answer;input.classList.add('right');input.classList.remove('wrong');}setWordGameFeedback('Crossword revealed.','');wordGameState.done=true;};
  const first=placements.find(p=>p.dir==='across')||placements[0];if(first)selectCell(`${first.r},${first.c}`,first.dir);
  return true;
}

function languageGameEntries(language) {
  return baseLanguage(language) === baseLanguage(currentNativeLanguage)
    ? entries().map(reversedPracticeView) : entries();
}
function corpusWords(language){
  const lang=baseLanguage(language), cacheKey=`${currentStudyLanguage}|${currentNativeLanguage}|${lang}`;
  if(corpusWordCache.has(cacheKey))return corpusWordCache.get(cacheKey);
  const counts=new Map(),vocabByNorm=new Map();
  const add=(word,boost=1)=>{
    const raw=gameWordForLanguage(word,lang);if(!raw)return;
    const letters=wordLetters(raw);if(letters.length<2||letters.length>10)return;
    const norm=gameWordKey(raw);if(!norm)return;
    counts.set(norm,{word:raw,count:(counts.get(norm)?.count||0)+boost});
  };
  for(const e of languageGameEntries(lang)){
    if(baseLanguage(e.sourceLanguage)!==lang)continue;
    const vocabWord=gameWordForLanguage(e.original,lang);
    if(vocabWord){add(vocabWord,20);vocabByNorm.set(gameWordKey(vocabWord),e);}
  }
  for(const lib of Object.values(subtitleLibrary||{})){
    const source=baseLanguage(lib?.sourceLanguage), target=baseLanguage(lib?.targetLanguage);
    const text=source===lang ? lib.sourceText : target===lang ? lib.translatedText : '';
    const words=String(text||'').normalize('NFC').match(/[\p{L}\p{M}]{2,16}/gu)||[];
    for(const w of words)add(w,1);
  }
  const list=[...counts.values()].sort((a,b)=>b.count-a.count);
  const result={list,map:new Map(list.map(x=>[gameWordKey(x.word),x])),vocabByNorm};
  corpusWordCache.set(cacheKey,result);return result;
}
function letterPoolFromCorpus(corpus){const chars=[];for(const item of corpus.list.slice(0,1500)){for(const ch of wordLetters(item.word))for(let i=0;i<Math.min(4,item.count);i++)chars.push(ch);}return chars;}
function tileScore(word, corpus){const letters=wordLetters(word),freq=new Map(),total=corpus.list.slice(0,1200).reduce((n,x)=>{for(const ch of wordLetters(x.word)){const k=gameTileKey(ch);freq.set(k,(freq.get(k)||0)+x.count);n+=x.count;}return n;},0)||1;let score=0;for(const ch of letters){const f=(freq.get(gameTileKey(ch))||1)/total;score+=f<.005?5:f<.015?3:f<.04?2:1;}if(corpus.vocabByNorm.has(gameWordKey(word)))score+=5;return score;}
function canBuildWord(word,rack){const counts=new Map();for(const ch of rack)counts.set(gameTileKey(ch),(counts.get(gameTileKey(ch))||0)+1);for(const ch of wordLetters(word)){const k=gameTileKey(ch),n=counts.get(k)||0;if(!n)return false;counts.set(k,n-1);}return true;}
function makeBiasedRack(corpus){const focus=weightedGameEntry(entries().filter(e=>singleWord(e.original)&&wordLetters(e.original).length<=7&&wordLetters(e.original).length>=3));const pool=letterPoolFromCorpus(corpus),rack=[];const r=Math.random();if(focus){const letters=wordLetters(focus.original);let take=r<.45?letters.length:r<.8?Math.ceil(letters.length*.6):0;take=Math.min(take,7);rack.push(...shuffleArray(letters).slice(0,take));}while(rack.length<7&&pool.length)rack.push(pool[Math.floor(Math.random()*pool.length)]);return {rack:shuffleArray(rack),focus};}
function bestAiWord(rack,corpus){let best=null,bestScore=-1;for(const item of corpus.list){const letters=wordLetters(item.word);if(letters.length<2||letters.length>rack.length)continue;if(!canBuildWord(item.word,rack))continue;const score=tileScore(item.word,corpus);if(score>bestScore){best={...item,score};bestScore=score;}}return best;}

const SCRABBLE_SIZE = 15;
const SCRABBLE_CENTER = 7;
const SCRABBLE_TW = new Set(['0,0','0,7','0,14','7,0','7,14','14,0','14,7','14,14']);
const SCRABBLE_DW = new Set(['1,1','2,2','3,3','4,4','7,7','10,10','11,11','12,12','13,13','1,13','2,12','3,11','4,10','10,4','11,3','12,2','13,1']);
const SCRABBLE_TL = new Set(['1,5','1,9','5,1','5,5','5,9','5,13','9,1','9,5','9,9','9,13','13,5','13,9']);
const SCRABBLE_DL = new Set(['0,3','0,11','2,6','2,8','3,0','3,7','3,14','6,2','6,6','6,8','6,12','7,3','7,11','8,2','8,6','8,8','8,12','11,0','11,7','11,14','12,6','12,8','14,3','14,11']);

function scrabbleKey(r,c){ return `${r},${c}`; }
function scrabbleBonus(r,c){ const k=scrabbleKey(r,c); if(SCRABBLE_TW.has(k))return 'tw';if(SCRABBLE_DW.has(k))return 'dw';if(SCRABBLE_TL.has(k))return 'tl';if(SCRABBLE_DL.has(k))return 'dl';return ''; }
function emptyScrabbleBoard(){ return Array.from({length:SCRABBLE_SIZE},()=>Array(SCRABBLE_SIZE).fill(null)); }
function scrabbleInBounds(r,c){ return r>=0&&r<SCRABBLE_SIZE&&c>=0&&c<SCRABBLE_SIZE; }
function scrabbleBoardHasTiles(board){ return board.some(row=>row.some(Boolean)); }
function scrabbleLetterValue(ch,corpus){
  const key=gameTileKey(ch),freq=new Map();let total=0;
  for(const item of corpus.list.slice(0,1200)){for(const c of wordLetters(item.word)){const k=gameTileKey(c);freq.set(k,(freq.get(k)||0)+item.count);total+=item.count;}}
  const f=(freq.get(key)||1)/(total||1);return f<.002?8:f<.005?5:f<.015?3:f<.04?2:1;
}
function makeScrabbleBag(corpus){
  const pool=letterPoolFromCorpus(corpus),bag=[];
  if(!pool.length)return bag;
  for(let i=0;i<110;i++)bag.push(pool[Math.floor(Math.random()*pool.length)]);
  return bag;
}
function drawBagTile(state, prefer=''){
  if(!state.bag.length)return null;
  if(prefer){const want=new Set(wordLetters(prefer).map(gameTileKey));const matches=[];for(let i=0;i<state.bag.length;i++)if(want.has(gameTileKey(state.bag[i])))matches.push(i);if(matches.length&&Math.random()<.55){const idx=matches[Math.floor(Math.random()*matches.length)];return state.bag.splice(idx,1)[0];}}
  return state.bag.splice(Math.floor(Math.random()*state.bag.length),1)[0];
}
function weakScrabbleFocus(language){return weightedGameEntry(languageGameEntries(language).filter(e=>baseLanguage(e.sourceLanguage)===baseLanguage(language)&&gameWordForLanguage(e.original,language)&&wordLetters(e.original).length>=3&&wordLetters(e.original).length<=10));}
function refillScrabbleRack(state,which,bias=false){const rack=state[which];const focus=bias?weakScrabbleFocus(state.language):null;while(rack.length<7&&state.bag.length){const letter=drawBagTile(state,focus?.original||'');rack.push({id:`${which}-${state.tileSeq++}`,letter});}}
function rackCanSupply(needed,rack){const counts=new Map();for(const t of rack)counts.set(gameTileKey(t.letter),(counts.get(gameTileKey(t.letter))||0)+1);for(const ch of needed){const k=gameTileKey(ch),n=counts.get(k)||0;if(!n)return false;counts.set(k,n-1);}return true;}
function scrabbleCellLetter(state,r,c){const p=state.pending.find(x=>x.r===r&&x.c===c);return p?.letter||state.board[r][c]?.letter||'';}
function collectBoardWord(state,r,c,dr,dc,includePending=true){
  const at=(rr,cc)=>{if(!scrabbleInBounds(rr,cc))return '';if(includePending){const p=state.pending.find(x=>x.r===rr&&x.c===cc);if(p)return p.letter;}return state.board[rr][cc]?.letter||'';};
  let sr=r,sc=c;while(scrabbleInBounds(sr-dr,sc-dc)&&at(sr-dr,sc-dc)){sr-=dr;sc-=dc;}
  const cells=[];let rr=sr,cc=sc;while(scrabbleInBounds(rr,cc)&&at(rr,cc)){cells.push({r:rr,c:cc,letter:at(rr,cc)});rr+=dr;cc+=dc;}
  return {cells,text:cells.map(x=>x.letter).join('')};
}
function scoreScrabbleWord(state,cells,corpus){let sum=0,wordMult=1;const pendingSet=new Set(state.pending.map(p=>scrabbleKey(p.r,p.c)));for(const cell of cells){let val=scrabbleLetterValue(cell.letter,corpus);if(pendingSet.has(scrabbleKey(cell.r,cell.c))){const b=scrabbleBonus(cell.r,cell.c);if(b==='dl')val*=2;else if(b==='tl')val*=3;else if(b==='dw')wordMult*=2;else if(b==='tw')wordMult*=3;}sum+=val;}return sum*wordMult;}
function validatePendingScrabble(state){
  if(!state.pending.length)return {ok:false,error:'Place at least one tile first.'};
  const selectedDir=state.direction==='down'?{dr:1,dc:0,name:'down'}:{dr:0,dc:1,name:'across'};
  const first=state.pending[0];

  if(state.pending.length>1){
    const sameRow=state.pending.every(p=>p.r===first.r),sameCol=state.pending.every(p=>p.c===first.c);
    if(!sameRow&&!sameCol)return {ok:false,error:'All tiles played in one turn must stay on one row or one column.'};
    const actual=sameRow?'across':'down';
    if(actual!==state.direction)return {ok:false,error:`These tiles form a ${actual} word. Switch direction before placing the second tile, or clear the pending word.`};
  }

  let main=collectBoardWord(state,first.r,first.c,selectedDir.dr,selectedDir.dc,true);
  const perpendicular={dr:selectedDir.dc,dc:selectedDir.dr,name:state.direction==='across'?'down':'across'};
  const singleCross=state.pending.length===1?collectBoardWord(state,first.r,first.c,perpendicular.dr,perpendicular.dc,true):null;

  // A single newly played tile is legal when it completes a pre-existing run. If nothing
  // exists in the selected direction, require at least two existing neighbours (3 letters total).
  if(state.pending.length===1&&main.cells.length<2){
    if(singleCross&&singleCross.cells.length>=3){
      main=singleCross;
    }else{
      return {ok:false,error:'A single played tile must complete a word of at least three letters when no word is formed in the selected direction.'};
    }
  }else if(main.cells.length<2){
    return {ok:false,error:'A played word needs at least two letters.'};
  }

  const hasBoard=scrabbleBoardHasTiles(state.board);
  if(!hasBoard&&!main.cells.some(x=>x.r===SCRABBLE_CENTER&&x.c===SCRABBLE_CENTER))return {ok:false,error:'The first word must cross the center ★ square.'};
  if(hasBoard){
    let touches=false;
    for(const p of state.pending){
      for(const [dr,dc] of [[1,0],[-1,0],[0,1],[0,-1]]){
        const rr=p.r+dr,cc=p.c+dc;
        if(scrabbleInBounds(rr,cc)&&state.board[rr][cc])touches=true;
      }
    }
    for(const x of main.cells)if(state.board[x.r][x.c])touches=true;
    if(!touches)return {ok:false,error:'Your word must connect to at least one tile already on the board.'};
  }

  const words=[];const wordKeys=new Set();
  const addWord=(wordObj)=>{
    if(!wordObj||wordObj.cells.length<2)return;
    const key=wordObj.cells.map(x=>`${x.r},${x.c}`).join('|');
    if(wordKeys.has(key))return;
    wordKeys.add(key);words.push(wordObj);
  };
  addWord(main);
  for(const p of state.pending){
    addWord(collectBoardWord(state,p.r,p.c,perpendicular.dr,perpendicular.dc,true));
  }
  // For a one-tile turn that promoted the perpendicular run to main, also validate any
  // word made in the originally selected direction.
  if(state.pending.length===1)addWord(collectBoardWord(state,first.r,first.c,selectedDir.dr,selectedDir.dc,true));

  let score=0;for(const w of words)score+=scoreScrabbleWord(state,w.cells,state.corpus);
  const mainWord=main.text;
  const crossWords=words.filter(w=>w!==main).map(w=>w.text);
  return {ok:true,mainWord,score,crossWords,cells:main.cells,words:words.map(w=>w.text)};
}
async function validateScrabbleDictionaryWords(words,state){
  const unique=[];const seen=new Set();
  for(const word of words||[]){
    const clean=singleWord(word);
    const key=gameWordKey(clean);
    if(!clean||!key||seen.has(key))continue;
    seen.add(key);unique.push(clean);
  }
  if(!unique.length)return {ok:false,error:'No complete word was formed.'};
  const checks=await Promise.all(unique.map(async word=>({word,result:await dictionaryAcceptsWord(word,state.language)})));
  const rejected=checks.find(item=>item.result?.available&& !item.result.known);
  if(rejected)return {ok:false,error:`“${rejected.word}” is not recognized by the ${languageName(state.language)} dictionary.`};
  const unavailable=checks.filter(item=>!item.result?.available);
  if(unavailable.length){
    const corpusFallback=unique.every(word=>state.corpus.map.has(gameWordKey(word)));
    if(!corpusFallback)return {ok:false,error:'Dictionary lookup is unavailable right now, so OpenSub cannot verify this new word. Try again when the dictionary is reachable.'};
    return {ok:true,degraded:true};
  }
  return {ok:true,degraded:false};
}
function evaluateAiPlacement(state,word,r,c,direction){
  const letters=wordLetters(word);if(letters.length<2)return null;
  const dr=direction==='down'?1:0,dc=direction==='across'?1:0;
  const endR=r+dr*(letters.length-1),endC=c+dc*(letters.length-1);
  if(!scrabbleInBounds(r,c)||!scrabbleInBounds(endR,endC))return null;
  if(scrabbleInBounds(r-dr,c-dc)&&state.board[r-dr][c-dc])return null;
  if(scrabbleInBounds(endR+dr,endC+dc)&&state.board[endR+dr][endC+dc])return null;
  const needed=[],placements=[];let overlap=false,touches=false;
  for(let i=0;i<letters.length;i++){
    const rr=r+dr*i,cc=c+dc*i,existing=state.board[rr][cc];
    if(existing){
      if(gameTileKey(existing.letter)!==gameTileKey(letters[i]))return null;
      overlap=true;
    }else{
      needed.push(letters[i]);placements.push({r:rr,c:cc,letter:letters[i]});
      for(const [ar,ac] of [[1,0],[-1,0],[0,1],[0,-1]]){
        const nr=rr+ar,nc=cc+ac;
        if(scrabbleInBounds(nr,nc)&&state.board[nr][nc])touches=true;
      }
    }
  }
  if(!placements.length||!rackCanSupply(needed,state.aiRack))return null;
  if(scrabbleBoardHasTiles(state.board)&&!overlap&&!touches)return null;
  const oldPending=state.pending,oldDirection=state.direction;
  state.pending=placements.map((p,i)=>({...p,tileId:`ai-temp-${i}`}));state.direction=direction;
  const check=validatePendingScrabble(state);
  state.pending=oldPending;state.direction=oldDirection;
  if(!check.ok)return null;
  return {...check,placements,direction,r,c,word};
}
function rankedAiScrabbleMoves(state,limit=10){
  const occupied=[];
  for(let r=0;r<SCRABBLE_SIZE;r++)for(let c=0;c<SCRABBLE_SIZE;c++)if(state.board[r][c])occupied.push({r,c,letter:state.board[r][c].letter});
  const top=[];const seen=new Set();
  const consider=(ev,item)=>{
    if(!ev)return;
    const sig=`${ev.r},${ev.c}:${ev.direction}:${gameWordKey(ev.mainWord)}`;
    if(seen.has(sig))return;seen.add(sig);
    const vocabBonus=state.corpus.vocabByNorm.has(gameWordKey(item.word))?3:0;
    top.push({...ev,rank:ev.score+vocabBonus});
    top.sort((a,b)=>b.rank-a.rank);
    if(top.length>limit)top.length=limit;
  };
  const candidates=state.corpus.list.slice(0,1800);
  for(const item of candidates){
    const letters=wordLetters(item.word);if(letters.length<2||letters.length>10)continue;
    if(!occupied.length){
      for(const direction of ['across','down']){
        const r=SCRABBLE_CENTER-(direction==='down'?Math.floor(letters.length/2):0);
        const c=SCRABBLE_CENTER-(direction==='across'?Math.floor(letters.length/2):0);
        consider(evaluateAiPlacement(state,item.word,r,c,direction),item);
      }
      continue;
    }
    for(const cell of occupied){
      for(let i=0;i<letters.length;i++){
        if(gameTileKey(letters[i])!==gameTileKey(cell.letter))continue;
        for(const direction of ['across','down']){
          const r=cell.r-(direction==='down'?i:0),c=cell.c-(direction==='across'?i:0);
          consider(evaluateAiPlacement(state,item.word,r,c,direction),item);
        }
      }
    }
  }
  return top;
}
function consumePlacementTiles(rack,placements){for(const p of placements){const idx=rack.findIndex(t=>gameTileKey(t.letter)===gameTileKey(p.letter));if(idx>=0)rack.splice(idx,1);}}
function commitScrabbleMove(state,move,owner){for(const p of move.placements||state.pending){state.board[p.r][p.c]={letter:p.letter,owner};}state.pending=[];}
function renderScrabbleBoardGame(){
  const playNative=document.getElementById('scrabbleDirection')?.value==='native';
  const language=playNative?currentNativeLanguage:currentStudyLanguage;
  const corpus=corpusWords(language);
  if(corpus.list.length<20){showWordGameEmpty(`Save more ${languageName(language)} subtitle tracks or vocabulary to build a usable Scrabble word corpus.`);return false;}
  const state={
    mode:'tiles',language,playNative,corpus,board:emptyScrabbleBoard(),pending:[],userRack:[],aiRack:[],bag:makeScrabbleBag(corpus),tileSeq:1,
    direction:'across',cursor:{r:SCRABBLE_CENTER,c:SCRABBLE_CENTER},turnStart:{r:SCRABBLE_CENTER,c:SCRABBLE_CENTER},
    scores:{user:0,ai:0},round:1,maxRounds:10,history:[],done:false,busy:false,discardMode:false,discardSelected:new Set()
  };
  refillScrabbleRack(state,'userRack',true);refillScrabbleRack(state,'aiRack',false);wordGameState=state;
  const root=wordGameBoard();root.classList.add('scrabble-mode');
  async function translateNativeScrabbleWord(word) {
    if (!state.playNative) return;
    const token = Symbol('word-translation');
    state.lastTranslation = { word, text:'', pending:true, token, saved:false };
    render();
    try {
      const response = await chrome.runtime.sendMessage({ type:'opensub-vocab-translate',
        text:word, sourceLanguage:state.language, targetLanguage:currentStudyLanguage });
      if (state.lastTranslation?.token !== token) return;
      state.lastTranslation.text = response?.ok ? String(response.text || '').trim() : '';
      state.lastTranslation.pending = false;
      state.lastTranslation.error = response?.ok ? '' : 'Translation unavailable';
    } catch (_) {
      if (state.lastTranslation?.token !== token) return;
      state.lastTranslation.pending = false;
      state.lastTranslation.error = 'Translation unavailable';
    }
    render();
  }
  function appendTranslationPanel() {
    const latest=state.lastTranslation;
    if (!state.playNative || !latest) return;
    const panel=document.createElement('div');panel.className='scrabble-word-translation';
    const line=document.createElement('span');
    line.textContent=latest.pending ? `Translating ${latest.word}…`
      : latest.text ? `${latest.word} (${languageName(state.language)}) → ${latest.text} (${languageName(currentStudyLanguage)})`
        : `${latest.word} · ${latest.error || 'Translation unavailable'}`;
    panel.appendChild(line);
    if(latest.text){
      const save=document.createElement('button');save.type='button';save.className='secondary';
      save.textContent=latest.saved?'Saved to shared bank':'Save word to vocabulary';save.disabled=latest.saved;
      save.onclick=async()=>{
        save.disabled=true;
        try { await saveWordleGuessVocabulary(latest.word,latest.text,save);latest.saved=true; }
        catch (error) { save.disabled=false;setWordGameFeedback(`Could not save word: ${error?.message||error}`,'wrong'); }
      };
      panel.appendChild(save);
    }
    root.appendChild(panel);
  }
  function pendingTileIds(){return new Set(state.pending.map(p=>p.tileId));}
  function clearDiscard(){state.discardMode=false;state.discardSelected.clear();}
  function feedbackText(){return document.getElementById('wordGameFeedback')?.textContent||'';}
  function clearPending(){state.pending=[];state.cursor={...state.turnStart};setWordGameFeedback('');render();}
  function cursorAfter(r,c,dir){
    const dr=dir==='down'?1:0,dc=dir==='across'?1:0;let rr=r,cc=c;
    for(let i=0;i<SCRABBLE_SIZE;i++){
      rr+=dr;cc+=dc;if(!scrabbleInBounds(rr,cc))return {r:rr,c:cc};
      if(!state.board[rr][cc]&&!state.pending.some(p=>p.r===rr&&p.c===cc))return {r:rr,c:cc};
    }
    return {r:rr,c:cc};
  }
  function setDirection(dir){
    if(dir!=='across'&&dir!=='down')return;
    if(state.pending.length>1&&dir!==state.direction){setWordGameFeedback('Direction is locked after the second pending tile. Clear or play this word to change it.','wrong');return;}
    state.direction=dir;
    if(state.pending.length===1){const p=state.pending[0];state.cursor=cursorAfter(p.r,p.c,dir);}
    else if(!state.pending.length)state.cursor={...state.turnStart};
    setWordGameFeedback('');render();
  }
  function nextCursor(){state.cursor=cursorAfter(state.cursor.r,state.cursor.c,state.direction);}
  function backspace(){
    if(state.busy||state.discardMode)return;
    const last=state.pending.pop();
    if(last){state.cursor={r:last.r,c:last.c};setWordGameFeedback('');render();}
  }
  function setCursor(r,c){
    if(state.done||state.busy||state.discardMode)return;
    const last=state.pending[state.pending.length-1];
    if(last){
      if(last.r===r&&last.c===c){backspace();return;}
      setWordGameFeedback('Finish or clear the current word before choosing a different starting square.','wrong');return;
    }
    if(!scrabbleBoardHasTiles(state.board)&&(r!==SCRABBLE_CENTER||c!==SCRABBLE_CENTER)){
      setWordGameFeedback('The first move must start on the center ★ square.','wrong');return;
    }
    state.turnStart={r,c};state.cursor={r,c};setWordGameFeedback('');render();
  }
  function placeFromRack(tile){
    if(state.done||state.busy)return;
    if(state.discardMode){
      if(state.discardSelected.has(tile.id))state.discardSelected.delete(tile.id);else state.discardSelected.add(tile.id);
      setWordGameFeedback(state.discardSelected.size?`${state.discardSelected.size} tile${state.discardSelected.size===1?'':'s'} selected to discard.`:'Choose one or more tiles to discard.');render();return;
    }
    let {r,c}=state.cursor;
    if(!scrabbleInBounds(r,c)){setWordGameFeedback('Choose another starting square.','wrong');return;}
    if(state.board[r][c]){nextCursor();({r,c}=state.cursor);}
    if(!scrabbleInBounds(r,c)){setWordGameFeedback('There is no open square in that direction.','wrong');return;}
    if(state.pending.some(p=>p.r===r&&p.c===c)){setWordGameFeedback('That square already has a pending tile.','wrong');return;}
    state.pending.push({r,c,letter:tile.letter,tileId:tile.id});nextCursor();setWordGameFeedback('');render();
  }
  function placeTyped(ch){
    if(state.discardMode)return;
    const used=pendingTileIds();
    const tile=state.userRack.find(t=>!used.has(t.id)&&gameTileKey(t.letter)===gameTileKey(ch));
    if(!tile){setWordGameFeedback(`You do not have “${String(ch).toUpperCase()}” on your rack.`,'wrong');return;}
    placeFromRack(tile);
  }
  async function chooseAiMove(){
    const candidates=rankedAiScrabbleMoves(state,8);if(!candidates.length)return null;
    const wordResults=new Map(),allWords=[],seen=new Set();
    for(const move of candidates)for(const word of move.words||[move.mainWord,...(move.crossWords||[])]){const key=gameWordKey(word);if(!key||seen.has(key))continue;seen.add(key);allWords.push(word);}
    await Promise.all(allWords.map(async word=>wordResults.set(gameWordKey(word),await dictionaryAcceptsWord(word,state.language))));
    let degraded=null;
    for(const move of candidates){
      const words=move.words||[move.mainWord,...(move.crossWords||[])];
      const results=words.map(word=>({word,result:wordResults.get(gameWordKey(word))}));
      if(results.some(x=>x.result?.available&&!x.result.known))continue;
      if(results.every(x=>x.result?.available&&x.result.known))return move;
      if(!degraded&&words.every(word=>state.corpus.map.has(gameWordKey(word))))degraded=move;
    }
    return degraded;
  }
  async function aiTurn(){
    if(state.done)return;
    state.busy=true;clearDiscard();setWordGameFeedback('OpenSub is checking dictionary-valid moves…');render();
    await new Promise(r=>setTimeout(r,60));
    let move=null;try{move=await chooseAiMove();}catch(_){move=rankedAiScrabbleMoves(state,1)[0]||null;}
    if(move){consumePlacementTiles(state.aiRack,move.placements);commitScrabbleMove(state,move,'ai');state.scores.ai+=move.score;state.history.push(`OpenSub: ${move.mainWord} +${move.score}`);refillScrabbleRack(state,'aiRack',false);setWordGameFeedback(`OpenSub played ${move.mainWord} for ${move.score}.`,'');}
    else{for(const t of state.aiRack.splice(0))state.bag.push(t.letter);refillScrabbleRack(state,'aiRack',false);state.history.push('OpenSub: passed / refreshed rack');setWordGameFeedback('OpenSub could not find a dictionary-valid move and passed.','');}
    state.round++;if(state.round>state.maxRounds||(!state.bag.length&&(!state.userRack.length||!state.aiRack.length)))state.done=true;
    state.cursor={r:SCRABBLE_CENTER,c:SCRABBLE_CENTER};state.turnStart={...state.cursor};state.busy=false;render();
  }
  async function submit(){
    if(state.done||state.busy||state.discardMode)return;
    const check=validatePendingScrabble(state);if(!check.ok){setWordGameFeedback(check.error,'wrong');render();return;}
    const pendingSignature=state.pending.map(p=>`${p.tileId}:${p.r},${p.c}`).join('|');
    state.busy=true;setWordGameFeedback(`Checking ${check.words.length} formed word${check.words.length===1?'':'s'} in the dictionary…`);render();
    let dict;try{dict=await validateScrabbleDictionaryWords(check.words,state);}catch(error){dict={ok:false,error:`Dictionary check failed: ${error?.message||error}`};}
    if(pendingSignature!==state.pending.map(p=>`${p.tileId}:${p.r},${p.c}`).join('|')){state.busy=false;render();return;}
    if(!dict.ok){state.busy=false;setWordGameFeedback(dict.error,'wrong');render();return;}
    const placements=[...state.pending];consumePlacementTiles(state.userRack,placements);commitScrabbleMove(state,{placements},'user');state.scores.user+=check.score;
    state.history.push(`You: ${check.mainWord} +${check.score}`);
    const vocab=corpus.vocabByNorm.get(gameWordKey(check.mainWord));if(vocab)await recordGameResult(vocab,true);
    if (state.playNative) void translateNativeScrabbleWord(check.mainWord);
    refillScrabbleRack(state,'userRack',true);state.busy=true;state.turnStart={r:SCRABBLE_CENTER,c:SCRABBLE_CENTER};state.cursor={...state.turnStart};
    setWordGameFeedback(`✓ ${check.words.join(' + ')} · ${check.score} points${dict.degraded?' · verified from saved corpus while dictionary was offline':''}.`,'correct');render();
    setTimeout(aiTurn,500);
  }
  async function passTurn(){
    if(state.busy)return;if(state.pending.length){setWordGameFeedback('Clear your pending tiles before passing.','wrong');render();return;}
    clearDiscard();state.busy=true;state.history.push('You: pass');render();setTimeout(aiTurn,220);
  }
  function beginOrConfirmDiscard(){
    if(state.busy)return;
    if(state.pending.length){setWordGameFeedback('Clear your pending word before discarding rack tiles.','wrong');render();return;}
    if(!state.discardMode){if(!state.bag.length){setWordGameFeedback('There are no tiles left in the bag to draw.','wrong');render();return;}state.discardMode=true;state.discardSelected.clear();setWordGameFeedback('Select rack tiles to discard, then press “Discard selected & pass”.');render();return;}
    const ids=[...state.discardSelected];if(!ids.length){setWordGameFeedback('Select at least one rack tile to discard.','wrong');render();return;}if(ids.length>state.bag.length){setWordGameFeedback(`Only ${state.bag.length} replacement tile${state.bag.length===1?' is':'s are'} left in the bag.`,'wrong');render();return;}
    const discarded=[];state.userRack=state.userRack.filter(tile=>{if(!state.discardSelected.has(tile.id))return true;discarded.push(tile.letter);return false;});
    while(state.userRack.length<7&&state.bag.length){const letter=drawBagTile(state,'');if(letter)state.userRack.push({id:`userRack-${state.tileSeq++}`,letter});}
    state.bag.push(...discarded);state.bag=shuffleArray(state.bag);state.history.push(`You: discarded ${discarded.length} tile${discarded.length===1?'':'s'} and passed`);
    clearDiscard();state.busy=true;setWordGameFeedback(`Discarded ${discarded.length} tile${discarded.length===1?'':'s'}; your turn is passed.`);render();setTimeout(aiTurn,220);
  }
  function cancelDiscard(){clearDiscard();setWordGameFeedback('Discard cancelled.');render();}
  function handleBoardKey(e){
    if(e.key==='Backspace'){e.preventDefault();backspace();return;}
    if(e.key==='Enter'){e.preventDefault();submit();return;}
    if(e.key==='ArrowLeft'||e.key==='ArrowRight'||e.key==='1'||e.key==='-'){e.preventDefault();setDirection('across');return;}
    if(e.key==='ArrowUp'||e.key==='ArrowDown'||e.key==='2'||e.key==='='){e.preventDefault();setDirection('down');return;}
    if(e.key.length===1&&/\p{L}/u.test(e.key)){e.preventDefault();placeTyped(e.key);}
  }
  function render(){
    root.replaceChildren();root.classList.add('scrabble-mode');
    const title=document.createElement('div');title.className='wordgame-title scrabble-title';title.textContent=`${languageName(state.language)} Scrabble`;
    const help=document.createElement('div');help.className='wordgame-help scrabble-help';help.textContent='Click a start square, choose Across/Down, then type or use the rack. One pending tile can still change direction; the second locks it.';
    if(state.done){const final=document.createElement('div');final.className='tile-final-score';final.textContent=`${state.scores.user>=state.scores.ai?'You win!':'OpenSub wins'} · You ${state.scores.user} — ${state.scores.ai} OpenSub`;const hist=document.createElement('div');hist.className='scrabble-history';hist.textContent=state.history.join(' · ');root.append(title,final,hist);appendTranslationPanel();return;}

    const grid=document.createElement('div');grid.className='scrabble-board-grid';grid.tabIndex=0;grid.setAttribute('aria-label','Scrabble board. Click a square and type letters from your rack.');
    const pmap=new Map(state.pending.map(p=>[scrabbleKey(p.r,p.c),p]));
    for(let r=0;r<SCRABBLE_SIZE;r++)for(let c=0;c<SCRABBLE_SIZE;c++){
      const cell=document.createElement('button');cell.type='button';const bonus=scrabbleBonus(r,c),locked=state.board[r][c],pending=pmap.get(scrabbleKey(r,c));
      const firstLocked=!scrabbleBoardHasTiles(state.board)&&!state.pending.length&&(r!==SCRABBLE_CENTER||c!==SCRABBLE_CENTER);
      cell.className=`scrabble-board-cell ${bonus} ${locked?'locked':''} ${pending?'pending':''} ${(state.cursor.r===r&&state.cursor.c===c)?'cursor':''} ${firstLocked?'first-move-disabled':''}`.trim();
      cell.dataset.r=r;cell.dataset.c=c;cell.disabled=state.busy;
      const letter=pending?.letter||locked?.letter||'';
      if(letter){const l=document.createElement('span');l.className='scrabble-board-letter';l.textContent=letter.toLocaleUpperCase();cell.appendChild(l);}else{const label=document.createElement('span');label.className='scrabble-bonus-label';label.textContent=bonus==='tw'?'3W':bonus==='dw'?(r===7&&c===7?'★':'2W'):bonus==='tl'?'3L':bonus==='dl'?'2L':'';cell.appendChild(label);}
      cell.onclick=()=>setCursor(r,c);grid.appendChild(cell);
    }
    grid.onkeydown=handleBoardKey;

    const consoleEl=document.createElement('div');consoleEl.className='scrabble-bottom-console';
    const row1=document.createElement('div');row1.className='scrabble-console-row scrabble-rack-row';
    const meta=document.createElement('div');meta.className='scrabble-bottom-score';meta.textContent=`R${Math.min(state.round,state.maxRounds)}/${state.maxRounds} · You ${state.scores.user} — ${state.scores.ai} OpenSub · ${state.bag.length} left`;
    const rack=document.createElement('div');rack.className='tile-rack';const used=pendingTileIds(),lastPending=state.pending[state.pending.length-1];
    for(const tile of state.userRack){
      const b=document.createElement('button');b.type='button';const isUsed=used.has(tile.id),isLast=isUsed&&lastPending?.tileId===tile.id,isDiscard=state.discardSelected.has(tile.id);
      b.className=`scrabble-tile ${isUsed?'selected':''} ${isDiscard?'discard-selected':''}`.trim();b.disabled=state.busy||(isUsed&&!isLast);b.textContent=tile.letter.toLocaleUpperCase();
      b.title=isLast?'Click again to return this last tile to your rack':state.discardMode?'Select/unselect this tile for discard':'';b.onclick=()=>{if(isLast&&!state.discardMode)backspace();else placeFromRack(tile);};rack.appendChild(b);
    }
    row1.append(meta,rack);

    const row2=document.createElement('div');row2.className='scrabble-console-row scrabble-control-row';
    const directions=document.createElement('div');directions.className='scrabble-direction scrabble-direction-bottom';
    for(const dir of ['across','down']){const b=document.createElement('button');b.className=`secondary ${state.direction===dir?'selected':''}`;b.disabled=state.busy||(state.pending.length>1&&state.direction!==dir);b.textContent=dir==='across'?'→ Across 1/−':'↓ Down 2/=';b.onclick=()=>setDirection(dir);directions.appendChild(b);}
    const actions=document.createElement('div');actions.className='tile-actions scrabble-actions';
    const play=document.createElement('button');play.className='primary';play.textContent=state.busy?'Checking…':'Play';play.disabled=state.busy||state.discardMode;play.onclick=submit;
    const clear=document.createElement('button');clear.className='secondary';clear.textContent='Clear';clear.disabled=state.busy||state.discardMode||!state.pending.length;clear.onclick=clearPending;
    const shuffle=document.createElement('button');shuffle.className='secondary';shuffle.textContent='Shuffle';shuffle.disabled=state.busy||state.discardMode||state.pending.length>0;shuffle.onclick=()=>{state.userRack=shuffleArray(state.userRack);render();};
    const discard=document.createElement('button');discard.className=state.discardMode?'primary':'secondary';discard.textContent=state.discardMode?'Discard + pass':'Discard';discard.disabled=state.busy;discard.onclick=beginOrConfirmDiscard;
    const pass=document.createElement('button');pass.className='ghost';pass.textContent='Pass';pass.disabled=state.busy||state.discardMode;pass.onclick=passTurn;
    const restart=document.createElement('button');restart.className='ghost';restart.textContent='New';restart.disabled=state.busy;restart.onclick=startWordGame;
    actions.append(play,clear,shuffle,discard,pass,restart);
    if(state.discardMode){const cancel=document.createElement('button');cancel.className='ghost';cancel.textContent='Cancel';cancel.disabled=state.busy;cancel.onclick=cancelDiscard;actions.appendChild(cancel);}
    const inline=document.createElement('div');inline.id='scrabbleInlineFeedback';inline.className=`scrabble-inline-feedback ${document.getElementById('wordGameFeedback')?.classList.contains('wrong')?'wrong':document.getElementById('wordGameFeedback')?.classList.contains('correct')?'correct':''}`;inline.textContent=feedbackText()||'Ready';
    row2.append(directions,actions,inline);
    consoleEl.append(row1,row2);
    root.append(title,help,grid,consoleEl);
    appendTranslationPanel();
    setTimeout(()=>grid.focus(),0);
  }
  render();return true;
}

function renderTileDuel(){ return renderScrabbleBoardGame(); }

function showWordGameEmpty(message){const empty=document.getElementById('wordGameEmpty');empty.textContent=message;empty.classList.remove('hidden');wordGameBoard().classList.add('hidden');}
function updateWordGameLanguageControls() {
  const mode = document.getElementById('wordGameMode')?.value;
  const study=playableWordGameLanguage(currentStudyLanguage);
  const native=playableWordGameLanguage(currentNativeLanguage);
  const any=study||native;
  const both=study&&native;
  for(const id of ['wordleDirection','crosswordDirection','scrabbleDirection']){
    const selector=document.getElementById(id);
    if(!selector)continue;
    for(const option of selector.options)option.disabled=option.value==='study'?!study:!native;
    if((selector.value==='study'&&!study)||(selector.value==='native'&&!native))selector.value=study?'study':(native?'native':'');
    selector.disabled=!both;
  }
  document.getElementById('wordGameLanguageWrap')?.classList.toggle('hidden', mode!=='wordle'||!both);
  document.getElementById('crosswordLanguageWrap')?.classList.toggle('hidden', mode!=='crossword'||!both);
  document.getElementById('scrabbleLanguageWrap')?.classList.toggle('hidden', mode!=='tiles'||!both);
  const modeSelect=document.getElementById('wordGameMode');
  if(modeSelect){modeSelect.disabled=!any;for(const option of modeSelect.options)option.disabled=!any;}
  const gamesTab=document.getElementById('gamesTab');
  if(gamesTab){gamesTab.disabled=!any;gamesTab.title=any?'':'Word games require a supported letter-by-letter alphabet in at least one language.';}
  const next=document.getElementById('newWordGame');if(next)next.disabled=!any;
  const summary=document.getElementById('wordGameSummary');
  if(summary)summary.textContent=!any
    ? 'Wordle, Crossword and Scrabble are unavailable for this pair: neither language has a supported letter-by-letter board alphabet.'
    : both
      ? `Play using ${languageName(currentStudyLanguage)} or ${languageName(currentNativeLanguage)} letters. Games use each language’s actual alphabet, including accented letters.`
      : `Games use ${languageName(study?currentStudyLanguage:currentNativeLanguage)} letters only. ${languageName(study?currentNativeLanguage:currentStudyLanguage)} remains available for clues and translations.`;
  return any;
}
function startWordGame(){wordGameEpoch++;setWordGameFeedback('');document.getElementById('wordGameEmpty').classList.add('hidden');const board=wordGameBoard();board.classList.remove('hidden','scrabble-mode');const mode=document.getElementById('wordGameMode').value;const playable=updateWordGameLanguageControls();document.getElementById('newWordGame')?.parentElement?.classList.toggle('hidden',mode==='tiles');if(!playable){board.replaceChildren();showWordGameEmpty('Neither language uses a currently supported letter-by-letter board alphabet. Vocabulary and other learning exercises still work.');return;}let ok=false;try{if(mode==='wordle')ok=renderWordle();else if(mode==='crossword')ok=renderCrossword();else ok=renderTileDuel();}catch(error){showWordGameEmpty(`Could not start game: ${error?.message||error}`);ok=false;}if(!ok&&!document.getElementById('wordGameEmpty').textContent)showWordGameEmpty('Not enough compatible saved vocabulary for this game yet.');}

function setTab(name) {
  const quiz=name==='quiz', exercises=name==='exercises', games=name==='games', context=name==='context', words=name==='words';
  document.getElementById('quizPanel').classList.toggle('hidden',!quiz);
  document.getElementById('exercisesPanel').classList.toggle('hidden',!exercises);
  document.getElementById('gamesPanel').classList.toggle('hidden',!games);
  document.getElementById('contextPanel').classList.toggle('hidden',!context);
  document.getElementById('wordsPanel').classList.toggle('hidden',!words);
  document.getElementById('quizTab').classList.toggle('selected',quiz);
  document.getElementById('exercisesTab').classList.toggle('selected',exercises);
  document.getElementById('gamesTab').classList.toggle('selected',games);
  document.getElementById('contextTab').classList.toggle('selected',context);
  document.getElementById('wordsTab').classList.toggle('selected',words);
  if(quiz)nextQuestion(); else if(exercises)startGameRound(); else if(games)startWordGame(); else if(context){refreshContextPairs();updateContextButton();} else renderWords();
}

/* ---------------- Events ---------------- */

async function refreshOfflineDictionaryStatus() {
  const status = document.getElementById('offlineDictionaryStatus');
  if (!status || typeof OpenSubDictionary === 'undefined') return;
  const index = await OpenSubDictionary.localIndex();
  const pairs = Object.keys(index?.pairs || {});
  const active = `${baseLanguage(currentStudyLanguage)}-${baseLanguage(currentNativeLanguage)}`;
  const available = pairs.includes(active);
  status.textContent = `${pairs.length} bilingual dictionary packs installed. ${available
    ? `${languageName(currentStudyLanguage)} → ${languageName(currentNativeLanguage)} is covered.`
    : 'No bundled dictionary for this direction yet; Chrome translation and optional user-imported dictionaries remain available.'}`;
}

document.getElementById('importOfflineDictionary').addEventListener('click', async () => {
  const control = document.getElementById('offlineDictionaryFile');
  const status = document.getElementById('offlineDictionaryImportStatus');
  const button = document.getElementById('importOfflineDictionary');
  const file = control.files?.[0];
  if (!file) { status.textContent = 'Choose a UTF-8 TSV dictionary file first.'; return; }
  if (file.size > 12_000_000) { status.textContent = 'Dictionary file exceeds the 12 MB import limit.'; return; }
  button.disabled = true;
  status.textContent = 'Importing into local dictionary storage…';
  try {
    const result = await OpenSubDictionary.importTsv(await file.text(), currentStudyLanguage, currentNativeLanguage);
    status.textContent = `${result.words.toLocaleString()} entries imported for ${languageName(currentStudyLanguage)} → ${languageName(currentNativeLanguage)}. Available immediately on video pages.`;
    control.value = '';
  } catch (error) {
    status.textContent = `Import failed: ${error?.message || error}`;
  } finally { button.disabled = false; }
});

document.getElementById('studyLanguage').addEventListener('change', async e => {
  currentStudyLanguage = baseLanguage(e.target.value);
  refreshLanguageSelectors();
  await saveLearningSettings();
  refreshLanguageScopedViews();
  refreshVoiceLanguageOptions({ preferStudy: true });
  void refreshOfflineDictionaryStatus();
});
document.getElementById('nativeLanguage').addEventListener('change', async e => {
  currentNativeLanguage = baseLanguage(e.target.value);
  learningSettings.nativeLanguageConfirmed = true;
  refreshLanguageSelectors();
  await saveLearningSettings();
  refreshLanguageScopedViews();
  void refreshOfflineDictionaryStatus();
});
document.getElementById('confirmNativeLanguage').addEventListener('click', async () => {
  currentNativeLanguage = baseLanguage(document.getElementById('nativeSetupChoice').value) || currentNativeLanguage;
  learningSettings.nativeLanguageConfirmed = true;
  refreshLanguageSelectors();
  await saveLearningSettings();
  const dialog = document.getElementById('nativeLanguageSetup');
  if (dialog.open && typeof dialog.close === 'function') dialog.close();
  else dialog.removeAttribute('open');
  refreshLanguageScopedViews();
  refreshVoiceLanguageOptions({ preferStudy: true });
});

document.getElementById('quizTab').addEventListener('click', () => setTab('quiz'));
document.getElementById('exercisesTab').addEventListener('click', () => setTab('exercises'));
document.getElementById('gamesTab').addEventListener('click', () => setTab('games'));
document.getElementById('wordGameMode').addEventListener('change', () => { updateWordGameLanguageControls(); startWordGame(); });
document.getElementById('newWordGame').addEventListener('click', startWordGame);
document.getElementById('wordleDirection').addEventListener('change', async () => { await saveLearningSettings(); startWordGame(); });
document.getElementById('crosswordDirection').addEventListener('change', async () => { await saveLearningSettings(); startWordGame(); });
document.getElementById('scrabbleDirection').addEventListener('change', async () => { await saveLearningSettings(); startWordGame(); });
document.getElementById('contextTab').addEventListener('click', () => setTab('context'));
document.getElementById('wordsTab').addEventListener('click', () => setTab('words'));
document.getElementById('quizDirection').addEventListener('change', () => { void saveLearningSettings(); nextQuestion(); });
document.getElementById('gameMode').addEventListener('change', () => { void refreshLearningCapabilities(); gameCorrect = 0; gameAnswered = 0; updateGameScore(); startGameRound(); });
document.getElementById('gameDirection').addEventListener('change', async () => { await saveLearningSettings(); void refreshLearningCapabilities(); gameCorrect = 0; gameAnswered = 0; updateGameScore(); startGameRound(); });
document.getElementById('gameSentenceSource').addEventListener('change', async e => { learningSettings.gameSentenceSource = e.target.value; await saveLearningSettings(); void refreshLearningCapabilities(); gameCorrect = 0; gameAnswered = 0; updateGameScore(); startGameRound(); });
document.getElementById('gameContinue').addEventListener('click', startGameRound);
document.getElementById('newGameRound').addEventListener('click', startGameRound);
document.getElementById('quizForm').addEventListener('submit', e => { e.preventDefault(); gradeAnswer(); });
document.getElementById('nextQuestion').addEventListener('click', nextQuestion);
document.getElementById('skipQuestion').addEventListener('click', nextQuestion);
document.getElementById('wordSort').addEventListener('change', renderWords);
document.getElementById('wordFilter').addEventListener('input', renderWords);
document.getElementById('openLibrary').addEventListener('click', () => location.assign(chrome.runtime.getURL('library.html')));
document.getElementById('openBackups').addEventListener('click', () => location.assign(chrome.runtime.getURL('backups.html')));
document.getElementById('openCommunity').addEventListener('click', () => location.assign(chrome.runtime.getURL('community-settings.html')));

document.getElementById('voiceLanguage').addEventListener('change', refreshVoiceOptions);
document.getElementById('voiceName').addEventListener('change', async e => {
  const language = baseLanguage(document.getElementById('voiceLanguage').value || currentStudyLanguage || '');
  voiceSettings.voices = voiceSettings.voices && typeof voiceSettings.voices === 'object' ? voiceSettings.voices : {};
  if (e.target.value) voiceSettings.voices[language] = e.target.value;
  else delete voiceSettings.voices[language];
  await saveVoiceSettings();
  refreshVoiceOptions();
});
document.getElementById('voiceRate').addEventListener('change', async e => {
  voiceSettings.rate = clampSpeechRate(e.target.value);
  syncRateControls(voiceSettings.rate);
  await saveVoiceSettings();
});
document.getElementById('previewVoice').addEventListener('click', () => {
  const language = document.getElementById('voiceLanguage').value || currentStudyLanguage || 'en';
  speakText(previewPhrase(language), language);
});
document.addEventListener('pointerdown', event => {
  const details = document.getElementById('voiceSettingsDetails');
  if (details?.open && !details.contains(event.target)) details.open = false;
});
document.addEventListener('keydown', event => {
  if (event.key !== 'Escape') return;
  const details = document.getElementById('voiceSettingsDetails');
  if (details?.open) details.open = false;
});

document.getElementById('speakQuizPrompt').addEventListener('click', () => {
  if (currentQuestion) speakText(currentQuestion.prompt, currentQuestion.promptLanguage);
});
document.getElementById('contextMode').addEventListener('change', () => { updateContextButton(); void refreshLearningCapabilities(); });
document.getElementById('saveContextWord').addEventListener('click', () => saveCurrentLookupWord().catch(error => setContextStatus(error?.message || String(error))));
document.getElementById('readingProfile').addEventListener('change', () => {
  if (document.getElementById('contextMode').value === 'reading') setContextStatus('Reading-level vocabulary profile changed. Load reading passage to search again.');
});
document.getElementById('readingSource').addEventListener('change', () => {
  if (document.getElementById('contextMode').value === 'reading') setContextStatus('Reading source changed. Load reading passage to search again.');
});
document.getElementById('contextScope').addEventListener('change', () => {
  const pair = activeContextPair();
  if (!pair) return;
  const scope = document.getElementById('contextScope').value;
  if (scope === 'none') {
    setContextStatus('Reading-level mode will not require target study words; the saved vocabulary profile is used only to rank reading material near your level.');
    return;
  }
  const count = scopeWordCount(pairEntries(pair).length, scope);
  setContextStatus(`${scope[0].toUpperCase() + scope.slice(1)} practice will prioritize ${count} saved word${count === 1 ? '' : 's'} from this pair.`);
});
document.getElementById('generateContext').addEventListener('click', runContextPractice);
document.getElementById('speakContext').addEventListener('click', () => speakText(currentContextText, currentContextLanguage));
document.getElementById('stopSpeech').addEventListener('click', stopSpeech);
document.getElementById('speakChallengeWord').addEventListener('click', () => {
  const e = contextEntries.find(item => item.id === activeContextWordId);
  const word = document.getElementById('challengeWord').textContent || '';
  speakText(e?.original || word, e?.sourceLanguage || currentContextLanguage);
});
document.getElementById('contextAnswerForm').addEventListener('submit', e => {
  e.preventDefault();
  gradeContextAnswer();
});

chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== 'local') return;
  if (changes[VOCAB_KEY]) {
    vocabulary = changes[VOCAB_KEY].newValue || {};
    corpusWordCache.clear();
    refreshLanguageSelectors();
    renderWords();
    updateCount();
    refreshContextPairs();
    void refreshLearningCapabilities();
  }
  if (changes[LIBRARY_KEY]) {
    subtitleLibrary = changes[LIBRARY_KEY].newValue || {};
    corpusWordCache.clear();
    refreshLanguageSelectors();
    void refreshLearningCapabilities();
  }
  if (changes[EXAMPLES_KEY]) {
    minedSubtitleExamples = changes[EXAMPLES_KEY].newValue?.examples || {};
    renderWords();
    void refreshLearningCapabilities();
  }
  if (changes[LEARNING_SETTINGS_KEY]) {
    learningSettings = changes[LEARNING_SETTINGS_KEY].newValue || {};
  }
  if (changes[VOICE_SETTINGS_KEY]) {
    voiceSettings = changes[VOICE_SETTINGS_KEY].newValue || { rate: 0.9, voices: {} };
    voiceSettings.rate = clampSpeechRate(voiceSettings.rate || 0.9);
    voiceSettings.voices = voiceSettings.voices && typeof voiceSettings.voices === 'object' ? voiceSettings.voices : {};
    syncRateControls(voiceSettings.rate);
    refreshVoiceOptions();
  }
});

chrome.storage.local.get([VOCAB_KEY, LIBRARY_KEY, EXAMPLES_KEY, LEARNING_SETTINGS_KEY, VOICE_SETTINGS_KEY]).then(async data => {
  vocabulary = data[VOCAB_KEY] || {};
  subtitleLibrary = data[LIBRARY_KEY] || {};
  minedSubtitleExamples = data[EXAMPLES_KEY]?.examples || {};
  learningSettings = data[LEARNING_SETTINGS_KEY] || {};
  voiceSettings = data[VOICE_SETTINGS_KEY] || { rate: 0.9, voices: {} };
  voiceSettings.rate = clampSpeechRate(voiceSettings.rate || 0.9);
  voiceSettings.voices = voiceSettings.voices && typeof voiceSettings.voices === 'object' ? voiceSettings.voices : {};
  syncRateControls(voiceSettings.rate);
  currentStudyLanguage = baseLanguage(learningSettings.studyLanguage || '');
  currentNativeLanguage = baseLanguage(learningSettings.nativeLanguage || '');
  const gameSourceSelect = document.getElementById('gameSentenceSource');
  if (gameSourceSelect) gameSourceSelect.value = learningSettings.gameSentenceSource === 'subtitles' ? 'subtitles' : 'ai';
  document.getElementById('quizDirection').value = ['original','translation','random'].includes(learningSettings.quizDirection) ? learningSettings.quizDirection : 'original';
  document.getElementById('gameDirection').value = learningSettings.gameDirection === 'native' ? 'native' : 'study';
  document.getElementById('wordleDirection').value = learningSettings.wordleDirection === 'native' ? 'native' : 'study';
  document.getElementById('crosswordDirection').value = learningSettings.crosswordDirection === 'native' ? 'native' : 'study';
  document.getElementById('scrabbleDirection').value = learningSettings.scrabbleDirection === 'native' ? 'native' : 'study';
  refreshLanguageSelectors({ infer: !currentStudyLanguage || !currentNativeLanguage });
  // Resume any incomplete expansion after Chrome or extension restarts.
  requestPermanentDictionaryExpansion();
  void refreshOfflineDictionaryStatus();
  updateWordGameLanguageControls();
  offerNativeLanguageSetup();
  await loadChromeVoices();
  refreshVoiceLanguageOptions({ preferStudy: true });
  updateCount();
  renderWords();
  updateScore();
  updateGameScore();
  refreshContextPairs();
  updateContextButton();
  void refreshLearningCapabilities();
  // Backfill examples from previously saved subtitle tracks. The service worker
  // debounces this locally; no subtitle is sent to a website or AI service.
  chrome.runtime.sendMessage({ type:'opensub-learning-index-request' }).catch(() => {});
  nextQuestion();
});
