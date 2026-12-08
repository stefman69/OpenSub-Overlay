(() => {
  'use strict';

  // Extension UI only. Never inject into video pages: subtitles, study material, user words,
  // filenames and imported data are not UI chrome and must retain their original language.
  const uiLocale = String(chrome.i18n?.getUILanguage?.() || navigator.language || 'en').replace(/_/g, '-');
  const targetLanguage = uiLocale.toLowerCase().split('-')[0];
  document.documentElement.lang = uiLocale;
  if (targetLanguage === 'en') return;

  // Immediate offline labels while Chrome's own Translator model initializes. A complete
  // UI is translated incrementally and cached on-device when the requested model exists.
  const common = {
    'Subtitle source': { de:'Untertitelquelle', es:'Fuente de subtítulos', fr:'Source des sous-titres', it:'Fonte sottotitoli', pt:'Fonte das legendas', ru:'Источник субтитров', ja:'字幕ソース', zh:'字幕来源' },
    'Find on page': { de:'Auf der Seite suchen', es:'Buscar en la página', fr:'Rechercher sur la page', it:'Trova nella pagina', pt:'Encontrar na página', ru:'Найти на странице', ja:'ページ内で検索', zh:'在页面中查找' },
    'Live captions': { de:'Live-Untertitel', es:'Subtítulos en vivo', fr:'Sous-titres en direct', it:'Sottotitoli in diretta', pt:'Legendas ao vivo', ru:'Субтитры в реальном времени', ja:'ライブ字幕', zh:'实时字幕' },
    'Upload Subs': { de:'Untertitel hochladen', es:'Subir subtítulos', fr:'Importer des sous-titres', it:'Carica sottotitoli', pt:'Enviar legendas', ru:'Загрузить субтитры', ja:'字幕をアップロード', zh:'上传字幕' },
    'Subtitle Library': { de:'Untertitelbibliothek', es:'Biblioteca de subtítulos', fr:'Bibliothèque de sous-titres', it:'Libreria sottotitoli', pt:'Biblioteca de legendas', ru:'Библиотека субтитров', ja:'字幕ライブラリ', zh:'字幕库' },
    'Open subtitle library': { de:'Untertitelbibliothek öffnen', es:'Abrir biblioteca de subtítulos', fr:'Ouvrir la bibliothèque de sous-titres', it:'Apri la libreria sottotitoli', pt:'Abrir biblioteca de legendas', ru:'Открыть библиотеку субтитров', ja:'字幕ライブラリを開く', zh:'打开字幕库' },
    'Open language practice': { de:'Sprachübungen öffnen', es:'Abrir práctica de idiomas', fr:'Ouvrir les exercices de langues', it:'Apri gli esercizi di lingua', pt:'Abrir prática de idiomas', ru:'Открыть языковую практику', ja:'語学練習を開く', zh:'打开语言练习' },
    'Manage Backups': { de:'Backups verwalten', es:'Gestionar copias de seguridad', fr:'Gérer les sauvegardes', it:'Gestisci backup', pt:'Gerenciar backups', ru:'Управление резервными копиями', ja:'バックアップ管理', zh:'管理备份' },
    'Refresh detection': { de:'Erkennung aktualisieren', es:'Actualizar detección', fr:'Actualiser la détection', it:'Aggiorna rilevamento', pt:'Atualizar detecção', ru:'Обновить обнаружение', ja:'検出を更新', zh:'刷新检测' },
    'Translate & overlay': { de:'Übersetzen und einblenden', es:'Traducir y superponer', fr:'Traduire et superposer', it:'Traduci e sovrapponi', pt:'Traduzir e sobrepor', ru:'Перевести и наложить', ja:'翻訳して重ねて表示', zh:'翻译并叠加' },
    'Not detected': { de:'Nicht erkannt', es:'No detectado', fr:'Non détecté', it:'Non rilevato', pt:'Não detectado', ru:'Не обнаружено', ja:'未検出', zh:'未检测到' },
    'Single': { de:'Einzeln', es:'Individual', fr:'Un seul', it:'Singolo', pt:'Único', ru:'Один файл', ja:'単一', zh:'单个' },
    'Batch': { de:'Stapel', es:'Lote', fr:'Lot', it:'Gruppo', pt:'Lote', ru:'Пакет', ja:'一括', zh:'批量' },
    'Auto-run': { de:'Automatisch starten', es:'Inicio automático', fr:'Démarrage automatique', it:'Avvio automatico', pt:'Início automático', ru:'Автозапуск', ja:'自動実行', zh:'自动运行' },
    'On': { de:'Ein', es:'Activado', fr:'Activé', it:'Attivo', pt:'Ligado', ru:'Вкл.', ja:'オン', zh:'开启' },
    'Off': { de:'Aus', es:'Desactivado', fr:'Désactivé', it:'Disattivo', pt:'Desligado', ru:'Выкл.', ja:'オフ', zh:'关闭' },
    'Flashcards': { de:'Karteikarten', es:'Tarjetas', fr:'Cartes mémoire', it:'Schede', pt:'Cartões', ru:'Карточки', ja:'単語カード', zh:'单词卡' },
    'Exercises': { de:'Übungen', es:'Ejercicios', fr:'Exercices', it:'Esercizi', pt:'Exercícios', ru:'Упражнения', ja:'練習問題', zh:'练习' },
    'Games': { de:'Spiele', es:'Juegos', fr:'Jeux', it:'Giochi', pt:'Jogos', ru:'Игры', ja:'ゲーム', zh:'游戏' },
    'Saved words': { de:'Gespeicherte Wörter', es:'Palabras guardadas', fr:'Mots enregistrés', it:'Parole salvate', pt:'Palavras salvas', ru:'Сохранённые слова', ja:'保存した単語', zh:'已保存的词汇' },
    'Voice settings': { de:'Spracheinstellungen', es:'Ajustes de voz', fr:'Paramètres vocaux', it:'Impostazioni vocali', pt:'Configurações de voz', ru:'Настройки голоса', ja:'音声設定', zh:'语音设置' },
    'Learning language': { de:'Lernsprache', es:'Idioma de aprendizaje', fr:'Langue étudiée', it:'Lingua di studio', pt:'Idioma de aprendizado', ru:'Изучаемый язык', ja:'学習言語', zh:'学习语言' },
    'Native / translation language': { de:'Muttersprache / Übersetzung', es:'Idioma nativo / de traducción', fr:'Langue maternelle / traduction', it:'Lingua madre / traduzione', pt:'Idioma nativo / tradução', ru:'Родной язык / перевод', ja:'母語・翻訳先言語', zh:'母语／翻译语言' },
    'Remove': { de:'Entfernen', es:'Eliminar', fr:'Supprimer', it:'Rimuovi', pt:'Remover', ru:'Удалить', ja:'削除', zh:'移除' },
    'Enable': { de:'Aktivieren', es:'Activar', fr:'Activer', it:'Attiva', pt:'Ativar', ru:'Включить', ja:'有効にする', zh:'启用' },
    'Disable': { de:'Deaktivieren', es:'Desactivar', fr:'Désactiver', it:'Disattiva', pt:'Desativar', ru:'Отключить', ja:'無効にする', zh:'禁用' },
    'Next': { de:'Weiter', es:'Siguiente', fr:'Suivant', it:'Avanti', pt:'Próximo', ru:'Далее', ja:'次へ', zh:'下一步' },
    'Back': { de:'Zurück', es:'Volver', fr:'Retour', it:'Indietro', pt:'Voltar', ru:'Назад', ja:'戻る', zh:'返回' },
    'My native language': { de:'Meine Muttersprache', es:'Mi lengua materna', fr:'Ma langue maternelle', it:'La mia lingua madre', pt:'Minha língua materna', ru:'Мой родной язык', ja:'母語', zh:'我的母语' }
    ,'Which language is your native language?': { de:'Was ist deine Muttersprache?', es:'¿Cuál es tu lengua materna?', fr:'Quelle est votre langue maternelle ?', it:'Qual è la tua lingua madre?', pt:'Qual é a sua língua materna?', ru:'Какой у вас родной язык?', ja:'母語は何ですか？', zh:'您的母语是什么？' }
    ,'Start language practice': { de:'Sprachtraining starten', es:'Empezar a practicar', fr:'Commencer les exercices', it:'Inizia a esercitarti', pt:'Começar a praticar', ru:'Начать практику', ja:'学習を始める', zh:'开始语言练习' }
    ,'Exercise language': { de:'Übungssprache', es:'Idioma de los ejercicios', fr:'Langue des exercices', it:'Lingua degli esercizi', pt:'Idioma dos exercícios', ru:'Язык упражнений', ja:'練習言語', zh:'练习语言' }
    ,'Practice in learning language': { de:'In der Lernsprache üben', es:'Practicar en el idioma estudiado', fr:'Pratiquer dans la langue étudiée', it:'Esercitati nella lingua studiata', pt:'Praticar no idioma estudado', ru:'Практика на изучаемом языке', ja:'学習言語で練習', zh:'用学习语言练习' }
    ,'Practice in native language': { de:'In der Muttersprache üben', es:'Practicar en lengua materna', fr:'Pratiquer dans la langue maternelle', it:'Esercitati nella lingua madre', pt:'Praticar no idioma nativo', ru:'Практика на родном языке', ja:'母語で練習', zh:'用母语练习' }
    ,'Wordle language': { de:'Wordle-Sprache', es:'Idioma de Wordle', fr:'Langue du Wordle', it:'Lingua di Wordle', pt:'Idioma do Wordle', ru:'Язык Wordle', ja:'Wordleの言語', zh:'Wordle 语言' }
    ,'Guess native-language words': { de:'Wörter der Muttersprache raten', es:'Adivinar palabras en lengua materna', fr:'Deviner des mots de la langue maternelle', it:'Indovina parole nella lingua madre', pt:'Adivinhar palavras no idioma nativo', ru:'Угадывать слова на родном языке', ja:'母語の単語を推測', zh:'猜母语单词' }
    ,'Guess learning-language words': { de:'Wörter der Lernsprache raten', es:'Adivinar palabras del idioma estudiado', fr:'Deviner des mots de la langue étudiée', it:'Indovina parole nella lingua studiata', pt:'Adivinhar palavras no idioma estudado', ru:'Угадывать слова на изучаемом языке', ja:'学習言語の単語を推測', zh:'猜学习语言的单词' }
    ,'Scrabble language': { de:'Scrabble-Sprache', es:'Idioma de Scrabble', fr:'Langue du Scrabble', it:'Lingua di Scrabble', pt:'Idioma do Scrabble', ru:'Язык Scrabble', ja:'スクラブルの言語', zh:'拼字游戏语言' }
    ,'Play in learning language': { de:'In der Lernsprache spielen', es:'Jugar en el idioma estudiado', fr:'Jouer dans la langue étudiée', it:'Gioca nella lingua studiata', pt:'Jogar no idioma estudado', ru:'Играть на изучаемом языке', ja:'学習言語で遊ぶ', zh:'用学习语言玩' }
    ,'Play in native language · translate words': { de:'In der Muttersprache spielen · Wörter übersetzen', es:'Jugar en lengua materna · traducir palabras', fr:'Jouer dans la langue maternelle · traduire les mots', it:'Gioca nella lingua madre · traduci le parole', pt:'Jogar no idioma nativo · traduzir palavras', ru:'Играть на родном языке · переводить слова', ja:'母語で遊ぶ・単語を翻訳', zh:'用母语玩 · 翻译单词' }
  };

  const storageKey = `openSubUiTranslationsV1_${targetLanguage}`;
  const translated = new Map();
  const originalByNode = new WeakMap();
  const attributeState = new WeakMap();
  const waiting = new Map();
  let translator = null;
  let translatorStarting = false;
  let modelStatus = 'unknown';
  let workerActive = false;
  let storageTimer = 0;
  let observer = null;
  const maxCached = 1600;
  const maxPhrase = 900;
  const maxQueued = 1000;
  const ignored = [
    'script','style','textarea','pre','code','svg','canvas','[contenteditable]',
    '[data-no-ui-translate]', '#pageTitle', '#pageUrl', '#list .entry h2',
    '#list .entry .url', '#wordList', '#quizPrompt', '#quizContext',
    '#quizResult .correct-answer', '#gameCorrectAnswer', '#gameCorrectDetail',
    '#contextPassage', '#contextWords', '#contextTitle', '#contextSourceType',
    '#contextLookup', '#contextTranslationChoices', '#contextAnswerResult',
    '#challengeWord', '#challengeTranslation', '#readingCandidates .reading-candidate-title',
    '#readingCandidates .reading-candidate-meta', '#subtitleExamples .example-source',
    '#subtitleExamples .example-meta', '#wordGameBoard .wordle-guess-translation',
    '.wordoriginal','.translations','.wordcontext',
    '.example-translation','.example-word-label','.translation-choice-value',
    '.game-tile','.game-prompt','.game-translation','.builder-picked',
    '.match-option','.wordle-grid','.wordle-history','.wordle-reveal',
    '.crossword-grid','.crossword-clue','.scrabble-tile','.scrabble-history',
    '.tile-rack','.game-bank','.reading-content','.reading-text',
    '.scrabble-board-letter', '.scrabble-bonus-label',
    '.scrabble-word-translation span',
    '#detectedSubtitle option', '#openSubResults .opensubresulttitle'
  ].join(',');

  function offline(phrase) { return common[phrase]?.[targetLanguage] || ''; }

  function isInterfaceText(el, phrase) {
    if (!el || !phrase || phrase.length > maxPhrase || !/[\p{L}]/u.test(phrase)) return false;
    if (/^(?:https?:|chrome-extension:|[\w.+-]+@[\w.-]+\.)/i.test(phrase)) return false;
    // Resource titles and local filenames must remain verbatim, even when surrounded by UI text.
    if (/\.(?:srt|vtt|ttml|dfxp|ass|ssa|sub|zip|json)\b/i.test(phrase)) return false;
    if (el.closest?.(ignored)) return false;
    if (el.closest?.('.brandtitle, .brandaccent, .brand, .site-title')) return false;
    const select = el.closest?.('select');
    if (select && /^(?:sourceLanguage|targetLanguage|openSubLanguage|studyLanguage|nativeLanguage|voiceLanguage|voiceName)$/.test(select.id)) return false;
    if (el.closest?.('.wordle-row,.wordle-cell,.crossword-number,.scrabble-cell')) return false;
    // Don't send arbitrary one-word study answers to the UI translator.
    if (!/\s/u.test(phrase) && !offline(phrase) && !el.closest?.('button,label,summary,option,h1,h2,h3,nav,header,footer')) return false;
    return true;
  }

  function cleanPhrase(raw) { return String(raw || '').replace(/\s+/g, ' ').trim(); }
  function cacheValue(text) { return offline(text) || translated.get(text) || ''; }

  function queue(phrase, apply) {
    const already = cacheValue(phrase);
    if (already) { apply(already); return; }
    if (waiting.size >= maxQueued && !waiting.has(phrase)) return;
    const list = waiting.get(phrase) || [];
    if (list.length < 30) list.push(apply);
    waiting.set(phrase, list);
    if (translator) void drain();
  }

  function translateTextNode(node) {
    if (node.nodeType !== Node.TEXT_NODE) return;
    const raw = node.nodeValue || '';
    const old = originalByNode.get(node);
    if (old && raw === old.rendered) return;
    const phrase = cleanPhrase(raw);
    if (!isInterfaceText(node.parentElement, phrase)) return;
    const prefix = raw.match(/^\s*/)?.[0] || '';
    const suffix = raw.match(/\s*$/)?.[0] || '';
    originalByNode.set(node, { source: raw, rendered: raw });
    queue(phrase, result => {
      if (!node.isConnected || node.nodeValue !== raw) return;
      const value = `${prefix}${result}${suffix}`;
      originalByNode.set(node, { source: raw, rendered: value });
      node.nodeValue = value;
    });
  }

  function translateAttribute(el, name) {
    if (!el?.hasAttribute(name) || el.closest?.(ignored)) return;
    const raw = el.getAttribute(name) || '';
    let saved = attributeState.get(el);
    if (saved?.[name]?.rendered === raw) return;
    if (!saved) saved = {};
    saved[name] = { source: raw, rendered: raw };
    attributeState.set(el, saved);
    const phrase = cleanPhrase(raw);
    if (!isInterfaceText(el, phrase)) return;
    queue(phrase, result => {
      if (!el.isConnected || el.getAttribute(name) !== raw) return;
      saved[name] = { source: raw, rendered: result };
      el.setAttribute(name, result);
    });
  }

  function scan(root = document.body) {
    if (!root) return;
    if (root.nodeType === Node.TEXT_NODE) { translateTextNode(root); return; }
    if (root.nodeType !== Node.ELEMENT_NODE && root.nodeType !== Node.DOCUMENT_NODE) return;
    if (root.nodeType === Node.ELEMENT_NODE && root.matches?.(ignored)) return;
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    let node;
    while ((node = walker.nextNode())) translateTextNode(node);
    const elements = root.nodeType === Node.ELEMENT_NODE ? [root, ...root.querySelectorAll('[placeholder],[aria-label],[title]')]
      : [...root.querySelectorAll('[placeholder],[aria-label],[title]')];
    for (const el of elements) for (const name of ['placeholder','aria-label','title']) translateAttribute(el, name);
  }

  function persist() {
    if (storageTimer) return;
    storageTimer = setTimeout(() => {
      storageTimer = 0;
      const pairs = [...translated].slice(-maxCached);
      chrome.storage?.local?.set({ [storageKey]: Object.fromEntries(pairs) })?.catch(() => {});
    }, 2500);
  }

  async function drain() {
    if (workerActive || !translator) return;
    workerActive = true;
    try {
      while (waiting.size && translator) {
        const [phrase, callbacks] = waiting.entries().next().value;
        waiting.delete(phrase);
        try {
          const result = cleanPhrase(await translator.translate(phrase));
          if (result && result !== phrase) {
            translated.set(phrase, result);
            for (const apply of callbacks) try { apply(result); } catch (_) {}
            persist();
          }
        } catch (_) {
          // Translation is strictly presentational: UI interaction and subtitle functions
          // must never be interrupted by unsupported language pairs or model failures.
        }
      }
    } finally { workerActive = false; }
  }

  async function startTranslator({ userActivated = false } = {}) {
    if (translatorStarting || translator) return;
    if (!('Translator' in self)) { modelStatus = 'unavailable'; return; }
    translatorStarting = true;
    try {
      const pair = { sourceLanguage: 'en', targetLanguage };
      const status = await Translator.availability(pair);
      modelStatus = status || 'unavailable';
      if (status === 'unavailable' || (!userActivated && status !== 'available')) return;
      translator = await Translator.create(pair);
      modelStatus = 'available';
      document.getElementById('opensub-ui-locale-setup')?.remove();
      void drain();
    } catch (_) { modelStatus = 'unavailable'; }
    finally { translatorStarting = false; updateSetup(); }
  }

  function updateSetup() {
    if (translator || modelStatus === 'available' || modelStatus === 'unknown' || modelStatus === 'unavailable') return;
    let button = document.getElementById('opensub-ui-locale-setup');
    if (!button) {
      button = document.createElement('button');
      button.id = 'opensub-ui-locale-setup';
      button.type = 'button';
      button.style.cssText = 'position:fixed;inset:auto 10px 10px auto;z-index:2147483647;max-width:240px;padding:9px 12px;background:#981e28;color:#fff;border:1px solid #fff5;border-radius:6px;font:12px/1.3 sans-serif;cursor:pointer;box-shadow:0 4px 16px #0007';
      button.addEventListener('click', async () => {
        // First activation is a real user gesture, as required to download a language model.
        button.disabled = true;
        button.textContent = 'Preparing local UI translation…';
        await startTranslator({ userActivated: true });
        button.disabled = false;
        if (!translator) button.textContent = 'UI translation unavailable — English fallback';
      });
      document.body.appendChild(button);
    }
    button.textContent = `Translate OpenSub UI → ${uiLocale} (one-time Chrome language pack)`;
  }

  async function initialize() {
    try {
      const data = await chrome.storage?.local?.get(storageKey);
      const previous = data?.[storageKey] || {};
      for (const [phrase, result] of Object.entries(previous).slice(-maxCached)) {
        if (phrase.length <= maxPhrase && typeof result === 'string') translated.set(phrase, result);
      }
    } catch (_) {}
    scan();
    observer = new MutationObserver(records => {
      for (const record of records) {
        if (record.type === 'characterData') translateTextNode(record.target);
        else if (record.type === 'attributes') translateAttribute(record.target, record.attributeName);
        else for (const node of record.addedNodes) scan(node);
      }
    });
    observer.observe(document.body, { subtree: true, childList: true, characterData: true,
      attributes: true, attributeFilter: ['placeholder','aria-label','title'] });
    await startTranslator();
    updateSetup();
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', () => void initialize(), { once: true });
  else void initialize();
})();
