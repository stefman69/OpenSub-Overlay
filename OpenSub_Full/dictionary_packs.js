/* Independent offline bilingual lexicon.  No user words or subtitle text leave Chrome. */
'use strict';

const OpenSubDictionary = (() => {
  // Shard files are loaded on demand; bound retained parsed JSON even as the
  // bundled dictionary network grows. Other languages remain on disk.
  const MAX_SHARD_CACHE = 40;
  const PERSONAL_DB = 'OpenSubPersonalDictionaryV1';
  // FreeDict's inflected German article entries are incomplete in some shards
  // (notably "den", whose exported row contains only who/whom). Keep these
  // genuine article senses available for subtitle-context ranking. The same
  // grammar-sense table can be extended per language pair without special
  // cases in the caption UI or the network translator.
  const GRAMMAR_SENSES = {
    'de-en': {
      der: ['the'], die: ['the'], das: ['the'],
      den: ['the'], dem: ['the'], des: ['the'],
      // FreeDict/Ding has "yours" for inflected dein/deine but frequently
      // omits the attributive determiner "your" altogether. Keep both senses;
      // the subtitle context decides whether the word precedes a noun.
      dein: ['your'], deine: ['your'], deinen: ['your'],
      deinem: ['your'], deiner: ['your'], deines: ['your'],
      mein: ['my'], meine: ['my'], meinen: ['my'],
      meinem: ['my'], meiner: ['my'], meines: ['my'],
      // Irregular forms frequently have no DIRECT headword in bilingual
      // shards. An unrelated dictionary row such as sind -> his must never
      // override a reviewed inflection. These are surface forms, not newly
      // invented publisher votes; all ordinary senses remain available.
      bin: ['am'], bist: ['are'], ist: ['is'], sind: ['are'], seid: ['are'],
      war: ['was'], waren: ['were'], wart: ['were'],
      hat: ['has'], habe: ['have'], hast: ['have'], habt: ['have'],
      hatte: ['had'], hatten: ['had'],
      // Case-sensitive subtitles routinely contain an object pronoun in a
      // preceding clause ("Entschuldigt, ich ..." / "Excuse me, I ...").
      // Keep the subject form as the grammatical headword; let a clause-
      // scoped subtitle choose whether a different inflection is needed.
      ich: ['I']
    }
  };
  // FreeDict's export is an unranked list of senses, not a frequency dictionary.
  // Keep a small, auditable set of high-confidence core meanings ahead of
  // unusual senses. Only promote an entry if it actually occurs in the pack.
  const COMMON_CORE = {
    'de-en': { von:'from', gut:'good', das:'that', den:'the',
      klasse:'class', danke:'thanks', warte:'wait',
      gabe:'gift', wirklich:'really', verstehen:'understand', teil:'part',
      // These are common lexical/grammatical senses already in FreeDict.
      // FreeDict's original sense order is NOT a word-frequency ranking:
      // e.g. spielt starts with "gambles" and müssen with "want".
      nicht:'not', sind:'are', ist:'is', hat:'has',
      spielen:'play', spiele:'play', spielst:'play', spielt:'play',
      muss:'must', musst:'must', müsst:'must', müssen:'must',
      musste:'must', mussten:'must', müsste:'must', müssten:'must' }
  };
  // The bundled FreeDict wirklich entry omits its everyday adverb sense
  // "really" entirely. Add only reviewed omissions; retain all original
  // dictionary senses as alternatives, including very and actual.
  const REVIEWED_MISSING_SENSES = { 'de-en': { wirklich:'really' } };
  // Common irregular German modal forms are frequently missing as separate
  // headwords even when their infinitives have good dictionary translations.
  // Recover the lemma locally before falling back to Chrome Translator.
  const GERMAN_IRREGULAR_LEMMAS = {
    will:'wollen', willst:'wollen', wollt:'wollen', wollte:'wollen',
    wolltest:'wollen', wollten:'wollen', wolltet:'wollen',
    kann:'können', kannst:'können', könnt:'können', konnte:'können',
    konntest:'können', konnten:'können', könnten:'können', könnte:'können',
    muss:'müssen', musst:'müssen', müsst:'müssen', musste:'müssen',
    mussten:'müssen', müsste:'müssen', müssten:'müssen',
    darf:'dürfen', darfst:'dürfen', dürft:'dürfen', durfte:'dürfen',
    durften:'dürfen', dürfte:'dürfen', dürften:'dürfen',
    soll:'sollen', sollst:'sollen', sollt:'sollen', sollte:'sollen',
    sollten:'sollen',
    bin:'sein', bist:'sein', ist:'sein', sind:'sein', seid:'sein',
    war:'sein', wart:'sein', waren:'sein',
    hat:'haben', habe:'haben', hast:'haben', habt:'haben',
    hatte:'haben', hatten:'haben',
    mag:'mögen', magst:'mögen', möchte:'mögen', möchtest:'mögen',
    möchten:'mögen', möchtet:'mögen',
    weiß:'wissen', weisst:'wissen', weißt:'wissen', wusste:'wissen', wussten:'wissen',
    lässt:'lassen', laesst:'lassen', ließ:'lassen', ließen:'lassen',
    komm:'kommen', komme:'kommen', kommt:'kommen', kommst:'kommen'
  };
  function prioritizeCore(results, pair, original, sourceWordIndex = null) {
    // Do not turn capitalized German nouns (Gut = estate, Warte = lookout)
    // into their lowercase adjective/verb meanings. Sentence-initial words
    // are ambiguous and still receive the normal common-core preference.
    if (sourceWordIndex !== 0 && /^[A-ZÄÖÜ]/u.test(String(original || '')) &&
        ['gut','warte'].includes(normalize(original))) return results;
    const preferred = COMMON_CORE[pair]?.[normalize(original)];
    if (preferred) {
      const at = results.findIndex(item => normalize(item.text) === preferred);
      if (at > 0) results.unshift(results.splice(at, 1)[0]);
      else if (at < 0 && REVIEWED_MISSING_SENSES[pair]?.[normalize(original)] === preferred) {
        results.unshift({text:preferred, label:'Reviewed core meaning',
          dictionaryEvidence:'reviewed-lexical-core', dictionaryLemma:''});
      }
      if (results[0] && normalize(results[0].text) === preferred)
        results[0].reviewedCore = true;
    }
    return results;
  }
  const shardCache = new Map();
  const pivotCache = new Map();
  const semanticIndexJobs = new Map();
  // CacheStorage belongs to the extension origin. With its existing
  // unlimitedStorage permission, Chrome exempts these files from eviction.
  // Store the *uncompressed* original JSON on disk for every selected pair;
  // parsed objects remain bounded by MAX_SHARD_CACHE in JavaScript memory.
  const EXPANDED_CACHE_NAME = 'opensub-full-v21-lossless-expanded-shards';
  const expandedPairJobs = new Map();
  let expandedCacheJob = null;
  let indexJob = null;
  let personalDbJob = null;

  function code(value) {
    const normalized = String(value || '').replace(/_/g, '-').trim().toLowerCase();
    if (/^zh-(?:hant|tw|hk|mo)(?:-|$)/.test(normalized)) return 'zh-Hant';
    return normalized.split('-')[0];
  }
  function normalize(value) {
    return String(value || '').normalize('NFKC').trim().toLowerCase().replace(/[’‘]/g, "'");
  }
  function shardFor(key, count) {
    let hash = 2166136261;
    for (let i = 0; i < key.length; i++) {
      hash = Math.imul(hash ^ key.charCodeAt(i), 16777619) >>> 0;
    }
    return hash % count;
  }
  function localIndex() {
    if (!indexJob) {
      indexJob = (async () => {
        // A transient failure while an extension is reloaded must not poison
        // the cached index forever (and make every word appear untranslated).
        for (let attempt = 0; attempt < 2; attempt++) {
          try {
            const response = await fetch(chrome.runtime.getURL('dictionary-packs/index.json'));
            if (!response.ok) continue;
            const data = await response.json();
            if (data?.pairs) return data;
          } catch (_) {}
        }
        return null;
      })().then(value => {
        if (!value) indexJob = null;
        return value || { pairs: {} };
      });
    }
    return indexJob;
  }
  // Cache.put rejects chrome-extension: URLs. These synthetic HTTPS keys are
  // storage identifiers only, and are never fetched from the network.
  function uncompressedShardKey(pair, shard) {
    return `https://opensub-dictionary-cache.invalid/v21/${encodeURIComponent(pair)}/${shard}.json`;
  }
  function completedPairKey(pair) {
    return `https://opensub-dictionary-cache.invalid/v21/${encodeURIComponent(pair)}/_complete.json`;
  }
  async function expandedCache() {
    if (typeof caches === 'undefined') return null;
    if (!expandedCacheJob) expandedCacheJob = caches.open(EXPANDED_CACHE_NAME).catch(() => {
      expandedCacheJob = null;
      return null;
    });
    return expandedCacheJob;
  }
  async function getExpandedShard(cache, key) {
    if (!cache) return null;
    try {
      const saved = await cache.match(key);
      if (saved) return await saved.json();
    } catch (_) {
      // A corrupt saved copy must not break the bundled dictionary fallback.
      try { await cache.delete(key); } catch (_) {}
    }
    return null;
  }
  async function unpackCompressedShard(pair, shard) {
    const response = await fetch(chrome.runtime.getURL(`dictionary-packs/${pair}/${shard}.json.gz`));
    if (!response.ok || !response.body) throw new Error(`Missing compressed dictionary shard ${pair}/${shard}`);
    return response.body.pipeThrough(new DecompressionStream('gzip'));
  }
  async function saveExpandedShard(cache, key, originalJsonText) {
    if (!cache) return;
    await cache.put(key, new Response(originalJsonText,
      {headers:{'Content-Type':'application/json;charset=utf-8'}}));
  }
  async function expandPairToPermanentStorage(pair, metadata) {
    if (expandedPairJobs.has(pair)) return expandedPairJobs.get(pair);
    const job = (async () => {
      const cache = await expandedCache();
      if (!cache) return {pair, persisted:false, reason:'cache-unavailable'};
      if (await cache.match(completedPairKey(pair))) return {pair, persisted:true, alreadyExpanded:true};
      for (let shard = 0; shard < metadata.shards; shard++) {
        const key = uncompressedShardKey(pair, shard);
        if (await cache.match(key)) continue;
        // Stream decompression directly to disk without parsing the unused
        // entries into RAM. This survives browser restarts and updates.
        const decoded = await unpackCompressedShard(pair, shard);
        await cache.put(key, new Response(decoded,
          {headers:{'Content-Type':'application/json;charset=utf-8'}}));
      }
      await cache.put(completedPairKey(pair), new Response(JSON.stringify({pair, shards:metadata.shards})));
      return {pair, persisted:true, alreadyExpanded:false};
    })().finally(() => expandedPairJobs.delete(pair));
    expandedPairJobs.set(pair, job);
    return job;
  }
  async function keepLanguagePairUnpacked(studyLanguage, nativeLanguage) {
    const index = await localIndex();
    const source = code(studyLanguage), target = code(nativeLanguage);
    if (!source || !target || source === target) return {expanded:[]};
    const selected = new Set();
    for (const [start, end] of [[source,target],[target,source]]) {
      const direct = `${start}-${end}`;
      if (index.pairs[direct]) selected.add(direct);

    }
    const expanded = [];
    for (const pair of selected) expanded.push(await expandPairToPermanentStorage(pair, index.pairs[pair]));
    return {expanded};
  }
  const activePairExpansionStarted = new Set();
  function scheduleActivePairExpansion(source, target) {
    const pair = `${source}-${target}`;
    if (activePairExpansionStarted.has(pair)) return;
    activePairExpansionStarted.add(pair);
    Promise.resolve().then(() => keepLanguagePairUnpacked(source, target))
      .catch(() => activePairExpansionStarted.delete(pair));
  }
  async function loadShard(pair, shard, revision = '', persist = true) {
    const id = `${revision}:${pair}:${shard}`;
    if (shardCache.has(id)) {
      const cached = shardCache.get(id);
      shardCache.delete(id);
      shardCache.set(id, cached);
      return cached;
    }
    let loaded = false;
    const promise = (async () => {
      for (let attempt = 0; attempt < 2; attempt++) {
        try {
          if (pair.startsWith('superdictionary/')) {
            // Installed V20 graph is PLAIN JSON, not compressed or expanded into
            // CacheStorage. The packaged extension itself owns the 107 MB lexicon.
            const raw = await fetch(chrome.runtime.getURL(`dictionary-packs/${pair}/${shard}.json`));
            if (raw.ok) { loaded = true; return await raw.json(); }
            // Read-only compatibility with a V19 graph used by older tests.
            const old = await unpackCompressedShard(pair, shard);
            loaded = true;
            return JSON.parse(await new Response(old).text());
          }
          if (!persist) {
            // Runtime bridge pivots are read from their original compressed
            // packs into bounded memory only; do not leave every intermediary
            // language's uncompressed shards on disk.
            const decoded = await unpackCompressedShard(pair, shard);
            loaded = true;
            return JSON.parse(await new Response(decoded).text());
          }
          const cache = await expandedCache();
          const key = uncompressedShardKey(revision ? `${pair}/${revision}` : pair, shard);
          const persisted = await getExpandedShard(cache, key);
          if (persisted) { loaded = true; return persisted; }
          const decoded = await unpackCompressedShard(pair, shard);
          const originalText = await new Response(decoded).text();
          const parsed = JSON.parse(originalText);
          try { await saveExpandedShard(cache, key, originalText); } catch (_) {}
          loaded = true;
          return parsed;
        } catch (_) {}
      }
      return {};
    })();
    shardCache.set(id, promise);
    // Failed shard reads are retryable on the next lookup instead of being
    // cached as empty until unrelated word searches evict them.
    promise.then(() => {
      if (!loaded && shardCache.get(id) === promise) shardCache.delete(id);
    });
    while (shardCache.size > MAX_SHARD_CACHE) shardCache.delete(shardCache.keys().next().value);
    return promise;
  }
  // Optional licensed lexical resources. A missing sidecar is a valid V16
  // installation; no network requests or personal word uploads are performed.
  function semanticIndex(provider) {
    if (!semanticIndexJobs.has(provider)) {
      semanticIndexJobs.set(provider, (async () => {
        try {
          const response = await fetch(chrome.runtime.getURL(`dictionary-packs/semantic/${provider}/index.json`));
          if (!response.ok) return null;
          const value = await response.json();
          return value?.formatVersion === 1 && value?.languages && Number.isInteger(value.conceptShards)
            ? value : null;
        } catch (_) { return null; }
      })());
    }
    return semanticIndexJobs.get(provider);
  }
  async function semanticLookup(original, sourceLanguage, targetLanguage, forms) {
    const output = [];
    for (const provider of ['omw','panlex']) {
      const meta = await semanticIndex(provider);
      const source = meta?.languages?.[sourceLanguage];
      if (!source?.shards || !meta.languages[targetLanguage]) continue;
      const ids = new Map();
      const revision = String(meta.buildId || '1');
      for (const word of forms.slice(0, 5)) {
        const lex = await loadShard(`semantic/${provider}/lex/${sourceLanguage}`,
          shardFor(word, source.shards), revision);
        for (const [concept, lexicon] of (lex[word] || []).slice(0, 20)) {
          if (ids.size >= 12) break;
          if (!ids.has(concept)) ids.set(concept, lexicon);
        }
        if (ids.size >= 12) break;
      }
      const concepts = await Promise.all([...ids].map(async ([concept, pub]) => {
        const index = shardFor(concept, meta.conceptShards);
        const shard = await loadShard(`semantic/${provider}/concepts`,index,revision);
        return {concept, pub, senses:shard[concept]?.[targetLanguage] || []};
      }));
      const seen = new Set();
      for (const entry of concepts) {
        for (const [text,targetPub] of entry.senses.slice(0,8)) {
          const clean = String(text || '').trim();
          const key = normalize(clean);
          if (!key || !validSemanticSense(clean) || key === normalize(original) || seen.has(key)) continue;
          seen.add(key);
          // Human wordnets are one concept-level lexical signal, regardless
          // of how many wordnets contributed the same synset. PanLex is an
          // aggregator, not a new independent dictionary without source audit.
          output.push({text:clean,
            label: provider === 'omw' ? 'Open Multilingual Wordnet' : 'PanLex attestation',
            dictionaryEvidence: provider === 'omw' ? 'omw-synset' : 'panlex-aggregate',
            dictionarySourceFamily: provider === 'omw' ? 'omw-wordnet' : 'panlex-aggregate',
            dictionarySourceId: `${entry.pub}|${targetPub}`,
            dictionaryLemma: '', semanticConcept:entry.concept});
          if (seen.size >= 22) break;
        }
        if (seen.size >= 22) break;
      }
    }
    return output;
  }
  function validSemanticSense(value) {
    return value.length <= 80 && value.split(/\s+/).length <= 5 && !/[<>\x00-\x1f]/.test(value);
  }

  // Standalone uncompressed backbone: immutable phase-1 reciprocal and
  // phase-2 certified links, independent of runtime source dictionary files.
  // Phase-3 fallback is bounded and cached; none of these links constitutes
  // a new independent human dictionary publisher. No user data is uploaded.
  const MESH_CACHE_PREFIX = 'https://opensub-dictionary-cache.invalid/superdict/v20/';
  const meshReadJobs = new Map();
  let meshIndexJob = null;
  function meshIndex() {
    if (!meshIndexJob) meshIndexJob = (async () => {
      try {
        const response = await fetch(chrome.runtime.getURL('dictionary-packs/superdictionary/direct/index.json'));
        if (!response.ok) return null;
        const value = await response.json();
        if (value?.formatVersion !== 1 || value?.graphKind !== 'reciprocal-attested-lexical-mesh' ||
            !Number.isInteger(value.shards) || value.shards < 1 || value.shards > 128 ||
            !value.languages || !value.buildId) return null;
        return value;
      } catch (_) { return null; }
    })();
    return meshIndexJob;
  }
  function meshCacheKey(buildId, source, word, kind) {
    return `${MESH_CACHE_PREFIX}${encodeURIComponent(buildId)}/${encodeURIComponent(source)}/${encodeURIComponent(word)}/${kind}`;
  }
  async function readMeshCache(key) {
    try {
      const cache = await expandedCache();
      const found = await cache?.match(key);
      return found ? await found.json() : null;
    } catch (_) { return null; }
  }
  async function writeMeshCache(key, value) {
    try {
      const cache = await expandedCache();
      if (cache) await cache.put(key, new Response(JSON.stringify(value),
        {headers:{'Content-Type':'application/json;charset=utf-8'}}));
    } catch (_) { /* disk cache is optional; graph still works in-memory */ }
  }
  async function meshVerifiedLinks(language, word, meta) {
    if (!meta.languages[language]) return [];
    const shard = await loadShard(`superdictionary/direct/lex/${language}`, shardFor(word,meta.shards),String(meta.buildId));
    return Array.isArray(shard[word]) ? shard[word] : [];
  }
  // Lightweight reverse-cue verifier: read only the immutable phase-1
  // backbone shard. Do not unpack language pairs, traverse pivot graphs,
  // or launch the normal multi-bridge fallback for every subtitle token.
  async function backboneDirectLookup(original, sourceLanguage, targetLanguage) {
    const from=code(sourceLanguage),to=code(targetLanguage);
    const meta=await meshIndex();
    if (!meta?.languages?.[from] || !meta.languages[to] || from===to) return [];
    const found=[],seen=new Set();
    for (const form of variants(original,from).slice(0,3)) {
      for (const edge of await meshVerifiedLinks(from,form,meta)) {
        if (!Array.isArray(edge) || edge[0]!==to ||
            !lexicalMeshWord(edge[1]) || !(Number(edge[2])>0)) continue;
        const key=normalize(edge[1]);
        if (seen.has(key)) continue;
        seen.add(key);
        found.push({text:edge[1],dictionaryEvidence:'superdictionary-reciprocal',
          meshDirect:true,meshFamilyMask:Number(edge[2])});
      }
      if (found.length) break;
    }
    return found.slice(0,12);
  }
  // Read PRECOMPUTED two-pivot links from a distinct self-contained dictionary.
  // These shard lookups never open the original bundled bilingual dictionaries.
  let superInferenceIndexJob = null;
  function superInferenceIndex(directMeta) {
    if (!superInferenceIndexJob) superInferenceIndexJob = (async () => {
      try {
        const response = await fetch(chrome.runtime.getURL('dictionary-packs/superdictionary/inferred/index.json'));
        if (!response.ok) return null;
        const value = await response.json();
        if (value?.kind !== 'opensub-superdictionary' || value.stage !== 2 ||
            value.seedBuildId !== directMeta.buildId || !value.languages ||
            !Number.isInteger(value.shards) || value.shards < 1 || value.shards > 128)
          return null;
        return value;
      } catch (_) { return null; }
    })();
    return superInferenceIndexJob;
  }
  async function precomputedSuperLookup(source, word, target, directMeta) {
    const superMeta = await superInferenceIndex(directMeta);
    if (!superMeta?.languages?.[source]) return [];
    const shard = await loadShard(`superdictionary/inferred/lex/${source}`,
      shardFor(word, superMeta.shards), `v19-super-${superMeta.seedBuildId}`);
    const rows = shard?.[word];
    if (!Array.isArray(rows)) return [];
    return rows.filter(row => Array.isArray(row) && row.length >= 5 &&
      row[0] === target && typeof row[1] === 'string' && lexicalMeshWord(row[1]) &&
      Number(row[2]) >= 2 && meshFamilyCount(row[3]) >= 2).slice(0,10)
      .map(row => ({text:row[1],label:'Offline super-dictionary',
        dictionaryEvidence:'verified-mesh-bridge',dictionarySourceFamily:'mesh-derived',
        dictionaryLemma:'', meshPhase:2, meshAgreement:row[2],
        meshFamilyMask:row[3],meshPivotLanguages:row[4],
        meshPrecomputed:true}));
  }
  function meshFamilyCount(mask) {
    let n = 0;
    for (const bit of [1,2,4,8,16]) if ((mask & bit) !== 0) n++;
    return n;
  }
  // Original language-pair graph routes are searched in parallel but bounded.
  // Only a candidate backed by TWO distinct pivot languages and at least TWO
  // underlying source families can become a certified derived meaning.
  // The two sources are *NOT* automatically independent publishers of the
  // inferred final translation, so this never increments lexicalSources.
  async function meshCandidateRoutes(source, word, target, meta, hub = []) {
    const direct = (await meshVerifiedLinks(source,word,meta))
      .filter(edge => Array.isArray(edge) && edge.length >= 4 &&
        edge[0] !== source && edge[0] !== target && lexicalMeshWord(edge[1]));
    const chosen = [], perLanguage = new Map();
    for (const edge of direct) {
      const count = perLanguage.get(edge[0]) || 0;
      if (count >= 2 || chosen.length >= 36) continue;
      perLanguage.set(edge[0],count+1);
      chosen.push({mid:edge[0],text:edge[1],mask:Number(edge[2])||0,firstPivot:edge[0],phase:1,ancestry:[edge[0]]});
    }
    // Only confirmed TWO-hop entries can seed phase three, preventing an
    // unbounded feedback loop in which a guessed edge proves itself.
    for (const edge of hub) {
      if (chosen.length >= 48) break;
      if (edge?.phase !== 2 || edge.target === target || edge.target === source ||
          !lexicalMeshWord(edge.text) || !(Number(edge.mask) > 0)) continue;
      chosen.push({mid:edge.target,text:edge.text,mask:edge.mask,phase:2,
        ancestry:Array.isArray(edge.pivots) ? edge.pivots : []});
    }
    const paths = await Promise.all(chosen.map(async item => {
      const links = (await meshVerifiedLinks(item.mid,item.text,meta))
        .filter(link => link[0] === target && lexicalMeshWord(link[1])).slice(0,6);
      return links.map(link => ({text:link[1],mid:item.mid,phase:item.phase+1,
        families:item.mask | (Number(link[2])||0),
        ancestry:[...new Set([...item.ancestry,item.mid])].sort(),
        rank:Number(link[3])||0}));
    }));
    const merged = new Map();
    for (const p of paths.flat()) {
      const key=normalize(p.text);
      if (!key || !lexicalMeshWord(key)) continue;
      if (!merged.has(key)) merged.set(key,[]);
      const pathsForWord=merged.get(key);
      if (!pathsForWord.some(old => old.mid === p.mid && old.phase === p.phase))
        pathsForWord.push(p);
    }
    const out=[];
    for (const [text, routes] of merged) {
      const phase2 = routes.filter(route => route.phase === 2);
      const distinct2 = new Set(phase2.map(route => route.mid));
      const union2 = phase2.reduce((mask,r)=>mask|r.families,0);
      let accepted = null;
      if (distinct2.size >= 2 && meshFamilyCount(union2) >= 2) {
        accepted = {phase:2,routes:phase2,mask:union2};
      } else {
        const phase3 = routes.filter(route => route.phase === 3);
        const union3=phase3.reduce((mask,r)=>mask|r.families,0);
        const independentWitnesses = phase3.some((r,i)=>phase3.slice(i+1).some(s =>
          r.mid !== s.mid && !r.ancestry.some(x=>s.ancestry.includes(x))));
        if (independentWitnesses && meshFamilyCount(union3)>=2)
          accepted={phase:3,routes:phase3,mask:union3};
      }
      if (!accepted) continue;
      out.push({text,phase:accepted.phase,mask:accepted.mask,
        pivots:[...new Set(accepted.routes.flatMap(r=>r.ancestry))].sort(),
        agreement:[...new Set(accepted.routes.map(r=>r.mid))].length});
    }
    return out.sort((a,b)=>a.phase-b.phase || b.agreement-a.agreement ||
      meshFamilyCount(b.mask)-meshFamilyCount(a.mask) || a.text.localeCompare(b.text)).slice(0,12);
  }
  function lexicalMeshWord(value) {
    const s=String(value||'');
    return s.length > 0 && s.length <= 52 && s.split(/\s+/).length <= 3 &&
      /^[\p{L}\p{M}]+(?:[ '-][\p{L}\p{M}]+)*$/u.test(s);
  }
  async function meshLookup(original,source,target,forms,runtimeRescue = true) {
    const meta=await meshIndex();
    if (!meta?.languages?.[source] || !meta.languages[target] || source===target) return [];
    const originalWord=normalize(forms[0] || original);
    if (!lexicalMeshWord(originalWord)) return [];
    // The standalone dictionary includes BOTH its directly reciprocal links
    // and its materialized stage-two inferred links. Neither needs original
    // dictionary packs at query time. The reciprocal link's original family
    // mask is metadata, NOT an additional independent publisher vote.
    const standalone=[], seenStandalone=new Set();
    for (const form of forms.slice(0,3)) {
      const normalized=normalize(form);
      for (const edge of await meshVerifiedLinks(source,normalized,meta)) {
        if (!Array.isArray(edge) || edge[0]!==target ||
            !lexicalMeshWord(edge[1]) || !(Number(edge[2])>0)) continue;
        const key=normalize(edge[1]);
        if (seenStandalone.has(key)) continue;
        seenStandalone.add(key);
        standalone.push({text:edge[1],label:'Offline super-dictionary',
          dictionaryEvidence:'superdictionary-reciprocal',
          dictionarySourceFamily:'mesh-derived',dictionaryLemma:'',
          meshPhase:1,meshDirect:true,meshFamilyMask:Number(edge[2]),
          meshAgreement:1});
        if (standalone.length>=10) break;
      }
      for (const item of await precomputedSuperLookup(source,normalized,target,meta)) {
        const key=normalize(item.text);
        if (seenStandalone.has(key)) continue;
        seenStandalone.add(key);standalone.push(item);
      }
      if (standalone.length) break;
    }
    if (!runtimeRescue || standalone.length >= 3 || standalone.some(item => item.meshPrecomputed)) return standalone;
    // Rare uncached phase-three rescue still traverses ONLY the standalone
    // reciprocal graph, not the original source dictionaries.
    const jobKey=`${meta.buildId}/${source}/${originalWord}/${target}`;
    if (meshReadJobs.has(jobKey)) return meshReadJobs.get(jobKey);
    const work=(async()=>{
      const savedKey=meshCacheKey(meta.buildId,source,originalWord,target);
      const hubKey=meshCacheKey(meta.buildId,source,originalWord,'hub');
      const cached=await readMeshCache(savedKey);
      // Cache positives; re-evaluate negative results to allow later phases
      // to benefit from newly verified cached connections.
      let confirmed=Array.isArray(cached) && cached.length ? cached : null;
      const hub=await readMeshCache(hubKey);
      if (!confirmed) {
        for (const form of forms.slice(0,3)) {
          confirmed=await meshCandidateRoutes(source,normalize(form),target,meta,Array.isArray(hub)?hub:[]);
          if (confirmed.length) break;
        }
        if (confirmed?.length) {
          await writeMeshCache(savedKey,confirmed);
          const entries=Array.isArray(hub)?hub.filter(x=>x.target!==target):[];
          entries.push(...confirmed.filter(x=>x.phase===2).slice(0,4).map(x=>({
            target,text:x.text,phase:x.phase,mask:x.mask,pivots:x.pivots})));
          // Persist only phase-two, source-traceable seeds: no chain reaction.
          await writeMeshCache(hubKey,entries.slice(-48));
        }
      }
      const seen = new Set(standalone.map(item => normalize(item.text)));
      return [...standalone, ...(confirmed||[]).filter(item => !seen.has(normalize(item.text)))
        .map(item=>({text:item.text, label:'Offline super-dictionary · verified bridge',
        dictionaryEvidence:'verified-mesh-bridge', dictionarySourceFamily:'mesh-derived',
        dictionaryLemma:'', meshPhase:item.phase, meshAgreement:item.agreement,
        meshFamilyMask:item.mask, meshPivotLanguages:item.pivots}))];
    })();
    meshReadJobs.set(jobKey,work);
    while(meshReadJobs.size>96)meshReadJobs.delete(meshReadJobs.keys().next().value);
    work.catch(()=>{if(meshReadJobs.get(jobKey)===work)meshReadJobs.delete(jobKey);});
    return work;
  }

  function variants(original, language) {
    const word = normalize(original);
    const forms = [word];
    const add = text => { if ((text.length >= 3 || (language === 'ko' && /^[가-힣]+$/u.test(text))) &&
      !forms.includes(text)) forms.push(text); };
    // Korean grammatical particles are attached to words without spaces.
    // Only strip common standalone josa, never arbitrary Hangul endings.
    // Keep the original surface first, so exact dictionary entries still win.
    if (language === 'ko' && /^[가-힣]{2,}$/u.test(word)) {
      for (const suffix of ['에서','에게','으로','까지','부터','처럼','밖에','마다',
        '은','는','이','가','을','를','에','의','로','와','과','도','만']) {
        if (word.endsWith(suffix) && word.length > suffix.length) add(word.slice(0,-suffix.length));
      }
    }
    if (language === 'de' && word.length >= 5) {
      if (word.endsWith('er')) add(word.slice(0, -2));
      if (word.endsWith('e')) { add(word + 'n'); add(word + 'en'); }
      if (word.endsWith('st')) { add(word.slice(0, -2) + 'en'); add(word.slice(0, -2) + 'n'); }
      if (word.endsWith('t')) add(word.slice(0, -1) + 'en');
      for (const suffix of ['est','em','es','en']) {
        if (word.endsWith(suffix)) add(word.slice(0, -suffix.length));
      }
      // German attributive adjectives have -e/-en/-er/-em/-es endings.
      // Recover the bare adjective only as a secondary lexical *lemma*;
      // never count it as a separate dictionary publisher.
      for (const suffix of ['en','er','em','es','e']) {
        if (word.endsWith(suffix) && word.length - suffix.length >= 6)
          add(word.slice(0,-suffix.length));
      }
    }
    if (language === 'de' && GERMAN_IRREGULAR_LEMMAS[word])
      add(GERMAN_IRREGULAR_LEMMAS[word]);
    if (language === 'en' && word.length >= 5) {
      if (word.endsWith('ies')) add(word.slice(0, -3) + 'y');
      if (word.endsWith('ing')) { add(word.slice(0, -3)); add(word.slice(0, -3) + 'e'); }
      if (word.endsWith('ed')) { add(word.slice(0, -2)); add(word.slice(0, -1)); }
      if (word.endsWith('es')) add(word.slice(0, -2));
      if (word.endsWith('s')) add(word.slice(0, -1));
    }
    // Irregular forms must not be truncated by speculative suffix stripping.
    return forms.slice(0, 10);
  }
  // Use a SMALL, morphologically defensible lemma set for the online
  // reference fallback when packaged direct shards are absent. Arbitrary
  // guessed stems may appear as offline alternatives, but must not trigger
  // extra network requests or be reported as verified inflection links.
  function trustedLemmaVariants(original, language) {
    const word=normalize(original), output=[];
    const add=lemma=>{if (lemma && lemma!==word && !output.includes(lemma)) output.push(lemma);};
    if (language === 'de') {
      if (GERMAN_IRREGULAR_LEMMAS[word]) add(GERMAN_IRREGULAR_LEMMAS[word]);
      if (word.length >= 5 && word.endsWith('t')) add(word.slice(0,-1)+'en');
      if (word.length >= 8) {
        for (const ending of ['en','er','em','es','e'])
          if (word.endsWith(ending) && word.length-ending.length >= 6)
            add(word.slice(0,-ending.length));
      }
    }
    if (language === 'en') {
      if (word.length >= 5 && word.endsWith('ies')) add(word.slice(0,-3)+'y');
      if (word.length >= 5 && word.endsWith('ing')) {
        add(word.slice(0,-3)); add(word.slice(0,-3)+'e');
      }
    }
    return output.slice(0,3);
  }
  function personalDB() {
    if (personalDbJob) return personalDbJob;
    personalDbJob = new Promise(resolve => {
      if (typeof indexedDB === 'undefined') { resolve(null); return; }
      try {
        const request = indexedDB.open(PERSONAL_DB, 1);
        request.onupgradeneeded = () => request.result.createObjectStore('words');
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => resolve(null);
        request.onblocked = () => resolve(null);
      } catch (_) { resolve(null); }
    });
    return personalDbJob;
  }
  async function personalLookup(pair, forms) {
    const db = await personalDB();
    if (!db) return [];
    return new Promise(resolve => {
      try {
        const store = db.transaction('words', 'readonly').objectStore('words');
        const values = [];
        let pending = forms.length;
        for (const form of forms) {
          const request = store.get(`${pair}\u0000${form}`);
          request.onsuccess = () => {
            values.push(...(request.result || []).map(text => ({text, form})));
            if (--pending === 0) resolve(values);
          };
          request.onerror = () => { if (--pending === 0) resolve(values); };
        }
      } catch (_) { resolve([]); }
    });
  }
  async function importTsv(text, sourceLanguage, targetLanguage) {
    if (typeof text !== 'string' || text.length > 12_000_000)
      throw new Error('Choose a UTF-8 TSV dictionary of at most 12 MB.');
    const pair = `${code(sourceLanguage)}-${code(targetLanguage)}`;
    if (pair.startsWith('-') || pair.endsWith('-') || code(sourceLanguage) === code(targetLanguage))
      throw new Error('Choose two different languages before importing.');
    const db = await personalDB();
    if (!db) throw new Error('Local dictionary storage is unavailable in this browser.');
    const rows = new Map();
    for (const line of text.split(/\r?\n/)) {
      if (!line || line.startsWith('#')) continue;
      const split = line.indexOf('\t');
      if (split === -1) continue;
      const left = line.slice(0,split).trim(), right = line.slice(split+1).trim();
      const word = normalize(left);
      if (!word || word.length > 64 || !right || right.length > 600) continue;
      if (['word','source','original'].includes(word)) continue;
      const existing = rows.get(word) || [];
      for (const sense of right.split(/\s*;\s*|\s*\|\s*/).map(s => s.trim())) {
        if (sense && sense.length <= 80 && !existing.some(value => normalize(value) === normalize(sense))) {
          if (existing.length < 16) existing.push(sense);
        }
      }
      if (existing.length) rows.set(word, existing);
      if (rows.size > 100000) throw new Error('Dictionary exceeds the 100,000-word import limit.');
    }
    if (!rows.size) throw new Error('No word and translation pairs found. Use TAB-separated lines.');
    const records = [...rows.entries()];
    for (let start = 0; start < records.length; start += 1000) {
      const chunk = records.slice(start, start + 1000);
      await new Promise((resolve, reject) => {
        try {
          const transaction = db.transaction('words','readwrite');
          const store = transaction.objectStore('words');
          for (const [word, senses] of chunk) store.put(senses, `${pair}\u0000${word}`);
          transaction.oncomplete = () => resolve();
          transaction.onerror = () => reject(new Error('Could not save the dictionary locally.'));
          transaction.onabort = () => reject(new Error('Dictionary import was interrupted.'));
        } catch (error) { reject(error); }
      });
    }
    return { pair, words: rows.size };
  }
  // Preserve the first genuine dictionary meanings while ensuring another
  // upstream publisher isn't hidden behind dozens of extended senses from
  // the first source (a real issue in de-en headwords such as "durcheinander").
  // Only lexical publishers are mixed here; a reverse-derived gloss and a
  // self-imported entry are NEVER promoted into an independent publisher.
  function sensePublisherFamily(item) {
    const evidence = String(item?.dictionaryEvidence || '').toLowerCase();
    const source = String(item?.dictionarySourceFamily || '').toLowerCase();
    if (/wikdict|wiktionary|kaikki|dbnary/.test(evidence + source)) return 'wiktionary';
    if (/apertium/.test(evidence + source)) return 'apertium';
    if (/cedict/.test(evidence + source)) return 'cedict';
    if (/omw-synset|omw-wordnet/.test(evidence + source)) return 'omw';
    if (/panlex|verified-mesh-bridge|superdictionary-reciprocal|mesh-derived/.test(evidence + source)) return 'derived';
    if (/freedict/.test(evidence + source)) return 'freedict';
    if (/personal|reviewed|grammar/.test(evidence)) return 'manual';
    if (/reverse-derived|bridge|pivot/.test(evidence + source)) return 'derived';
    return 'offline';
  }
  function balancedDictionarySenses(results, limit = 64) {
    if (results.length <= 12) return results.slice(0, limit);
    const first = results.slice(0, 12);
    // Reserve the next six result slots for precomputed super-dictionary
    // witnesses, so large primary dictionary lists cannot starve the graph.
    const superWitness = results.slice(12).filter(item =>
      ['superdictionary-reciprocal','verified-mesh-bridge'].includes(item.dictionaryEvidence)).slice(0, 6);
    const selected = new Set(superWitness);
    const firstFamilies = new Set(first.map(sensePublisherFamily));
    const otherFamily = [], meshDerived = [], rest = [];
    for (const item of results.slice(12)) {
      if (selected.has(item)) continue;
      const family = sensePublisherFamily(item);
      if (!firstFamilies.has(family) && family !== 'derived' && family !== 'manual')
        otherFamily.push(item);
      else if (item.dictionaryEvidence === 'verified-mesh-bridge')
        meshDerived.push(item);
      else rest.push(item);
    }
    // Reserve a few slots for genuinely route-confirmed alternatives in very
    // long primary dictionaries. Fast lookup doesn't pass includeMesh; deep
    // dictionary selection does, but never sacrifices the original first 12.
    return [...first, ...superWitness, ...otherFamily.slice(0, 16), ...meshDerived.slice(0, 6),
      ...rest, ...otherFamily.slice(16), ...meshDerived.slice(6)].slice(0, limit);
  }
  async function lookup(original, sourceLanguage, targetLanguage, sourceWordIndex = null, allowBridge = true, includeMesh = false) {
    const source = code(sourceLanguage), target = code(targetLanguage);
    if (!source || !target || source === target) return [];
    const pair = `${source}-${target}`;
    const forms = variants(original, source);
    // The uncompressed super-dictionary is the first source consulted in both
    // quick and deep lookups; runtime graph traversal is reserved for a sparse
    // deep check. A cached graph route never pretends to be an independent
    // publisher, and direct dictionary senses can still correct its guesses.
    const [superPrimary, index, personal] = await Promise.all([
      allowBridge ? meshLookup(original,source,target,forms,false) : Promise.resolve([]),
      localIndex(), personalLookup(pair, forms)
    ]);
    const metadata = index?.pairs?.[pair];
    // Only the ACTUALLY selected language pair is expanded on disk. Internal
    // pivot lookups pass allowBridge=false, and must never unpack dozens of
    // unrelated packs while searching for one Turkish/Korean translation.
    if (allowBridge && (metadata || index?.pairs?.[`${target}-${source}`]))
      scheduleActivePairExpansion(source,target);
    const results = [];
    const seen = new Set();
    for (const item of personal) {
      const key = normalize(item.text);
      if (seen.has(key) || key === normalize(original)) continue;
      seen.add(key);
      results.push({text:item.text, label:'Your offline dictionary',
        dictionaryEvidence:'personal-dictionary', dictionaryLemma:item.form === forms[0] ? '' : item.form});
    }
    for (const meaning of (GRAMMAR_SENSES[pair]?.[forms[0]] || [])) {
      const key = normalize(meaning);
      if (seen.has(key)) continue;
      seen.add(key);
      results.push({text:meaning, label:['the'].includes(meaning)
        ? 'Offline grammar · definite article' : ['my','your'].includes(meaning)
        ? 'Offline grammar · possessive determiner' : 'Offline grammar · verified verb inflection',
        dictionaryEvidence:'grammar-lexicon', dictionaryLemma:''});
    }
    if (!metadata || !Number.isInteger(metadata.shards)) {
      // Super-dictionary supplies the first candidate for missing direct pairs.
      // Preserve independent personal/grammar entries ahead of derived material.
      results.push(...superPrimary);
      for (const item of superPrimary) seen.add(normalize(item.text));
      // A human-aligned wordnet is stronger than a multi-hop dictionary guess,
      // but remains lower priority than an attested direct dictionary.
      if (allowBridge) {
        for (const candidate of await semanticLookup(original, source, target, forms)) {
          const key = normalize(candidate.text);
          if (!key || seen.has(key)) continue;
          seen.add(key); results.push(candidate);
        }
      }
      if (allowBridge && includeMesh && superPrimary.length < 3) {
        for (const candidate of await meshLookup(original,source,target,forms,true)) {
          const key=normalize(candidate.text);
          if (key && key !== normalize(original) && !seen.has(key)) {
            seen.add(key);results.push(candidate);
          }
        }
      }
      if (allowBridge && (!results.length || (includeMesh &&
          !results.some(item => ['freedict','wiktionary','apertium','cedict','omw']
            .includes(sensePublisherFamily(item)))))) {
        let bridged = await multiBridge(original, source, target, sourceWordIndex, index);
        if (includeMesh && bridged.length) bridged = await verifySparseBridgeReciprocal(
          original,source,target,bridged,index);
        for (const candidate of bridged) {
          const key = normalize(candidate.text);
          if (!key || key === normalize(original)) continue;
          // Preserve a graph/direct entry for the SAME sense separately so
          // consensus can see the reverse cycle without inflating publishers.
          if (seen.has(key) && !candidate.bridgeBackConfirmed) continue;
          seen.add(key);
          results.push(candidate);
          if (results.length >= 26) break;
        }
      }
      return balancedDictionarySenses(prioritizeCore(results, pair, original, sourceWordIndex));
    }
    const preferredCase = String(original || '').charAt(0) === String(original || '').charAt(0).toUpperCase()
      && sourceWordIndex !== 0 ? 'upper' : 'lower';
    for (let i = 0; i < forms.length; i++) {
      const form = forms[i];
      const shard = await loadShard(pair, shardFor(form, metadata.shards), '', allowBridge);
      const row = shard[form];
      if (!row) continue;
      // Existing direct dictionaries always win. Additional licensed lexical
      // sources are stored separately to preserve rankings and attribution.
      const groups = preferredCase === 'upper'
        ? ['upper','lower','wikdictUpper','wikdictLower','kaikkiUpper','kaikkiLower']
        : ['lower','upper','wikdictLower','wikdictUpper','kaikkiLower','kaikkiUpper'];
      for (const kind of groups) {
        // Prioritize lexical meanings over long compounds/glosses, but preserve
        // dictionary ordering among candidates with the same word count.
        const senses = (row[kind] || []).map((text, rank) => ({text, rank}))
          .sort((a, b) => a.text.split(/\s+/).length - b.text.split(/\s+/).length || a.rank - b.rank)
          .slice(0, 48);
        for (const {text:meaning} of senses) {
          const key = normalize(meaning);
          if (!key || seen.has(key) || key === normalize(original)) continue;
          seen.add(key);
          const supplementalWikdict = kind.startsWith('wikdict');
          const supplementalKaikki = kind.startsWith('kaikki');
          const added = supplementalWikdict || supplementalKaikki;
          const wikdict = supplementalWikdict || (!added && metadata.sourceFamily === 'wiktionary-dbnary');
          const apertium = !added && metadata.sourceFamily === 'apertium-bidix';
          const kaikki = supplementalKaikki || (!added && metadata.sourceFamily === 'wiktionary-english-gloss');
          const cedict = !added && metadata.sourceFamily === 'cc-cedict-traditional';
          const reversed = supplementalKaikki ? (pair.startsWith('en-')) :
            (!supplementalWikdict && Boolean(metadata.derivedFrom));
          results.push({ text: meaning,
            label: reversed ? `Offline reverse-derived · ${metadata.derivedFrom || pair} (provisional)` :
              (i ? `Offline ${wikdict ? 'WikDict' : apertium ? 'Apertium' : kaikki ? 'Wiktionary gloss' : cedict ? 'CC-CEDICT' : 'dictionary'} · ${form}` :
                (wikdict ? 'Offline WikDict' : apertium ? 'Offline Apertium' :
                  kaikki ? 'Offline Wiktionary gloss (provisional)' : cedict ? 'Offline CC-CEDICT' : 'Offline dictionary')),
            dictionaryEvidence: reversed ? 'reverse-derived-local' :
              (wikdict ? 'wikdict-local' : apertium ? 'apertium-local' :
                kaikki ? 'wiktionary-gloss-local' : cedict ? 'cc-cedict-local' : 'freedict-local'),
            dictionarySourceFamily:supplementalWikdict ? 'wiktionary-dbnary' :
              supplementalKaikki ? 'wiktionary-english-gloss' : metadata.sourceFamily || 'freedict',
            dictionaryLemma:i ? form : '',
            dictionaryFormKind:i ? 'lemma' : 'surface' });
          // Do not return before consulting the supplemental lexical families.
          // Main dictionaries can have >22 meanings for one headword.
        }
      }
      // Finish every source family for this surface form, then cap total work.
      if (results.length >= 192) break;
    }
    // Sparse WikDict packs frequently lack an inflected surface form. Try
    // genuine other-language routes only if this direct lookup found no sense;
    // never displace working FreeDict or WikDict direct results with pivots.
    if (!results.length && allowBridge) {
      const bridged = await multiBridge(original, source, target, sourceWordIndex, index, true);
      for (const candidate of bridged) {
        const normalized = normalize(candidate.text);
        if (normalized && normalized !== normalize(original) && !seen.has(normalized)) {
          seen.add(normalized);
          results.push(candidate);
        }
        if (results.length >= 20) break;
      }
    }
    // Preserve the original FreeDict/WikDict order. Supplemental OMW/PanLex
    // meanings follow, including equal strings so the consensus layer can
    // recognize corroboration by distinct publishers. Never count 2 synsets
    // or 2 PanLex intermediaries as distinct dictionary publishers.
    if (allowBridge) {
      for (const candidate of await semanticLookup(original, source, target, forms)) {
        if (!normalize(candidate.text) || normalize(candidate.text) === normalize(original)) continue;
        results.push(candidate);
      }
      // Attach the already-read super-dictionary to every lookup. A separate
      // candidate with the same text retains its graph provenance, allowing
      // consensus to see corroboration without creating another publisher.
      results.push(...superPrimary);
      if (includeMesh && superPrimary.length < 3 &&
          new Set(results.map(sensePublisherFamily).filter(x=>
          !['derived','manual'].includes(x))).size < 2) {
        const known = new Set(superPrimary.map(item => normalize(item.text)));
        results.push(...(await meshLookup(original,source,target,forms,true))
          .filter(item => !known.has(normalize(item.text))));
      }
    }
    return balancedDictionarySenses(prioritizeCore(results, pair, original, sourceWordIndex));
  }

  const LANGUAGE_NAMES = {ar:'Arabic',ca:'Catalan',cs:'Czech',de:'German',en:'English',
    es:'Spanish',fi:'Finnish',fr:'French',hi:'Hindi',hr:'Croatian',hu:'Hungarian',
    it:'Italian',ja:'Japanese',nl:'Dutch',pl:'Polish',pt:'Portuguese',
    ru:'Russian',sv:'Swedish',tr:'Turkish',zh:'Chinese',
    bg:'Bulgarian',da:'Danish',el:'Greek',ga:'Irish',id:'Indonesian',
    ku:'Kurdish',la:'Latin',lt:'Lithuanian',mg:'Malagasy',no:'Norwegian',
    bn:'Bengali',he:'Hebrew',kn:'Kannada',ko:'Korean',mr:'Marathi',
    ro:'Romanian',sk:'Slovak',sl:'Slovenian',ta:'Tamil',te:'Telugu',
    th:'Thai',uk:'Ukrainian',vi:'Vietnamese','zh-Hant':'Chinese (Traditional)'};
  // All *directed* edges come from installed offline dictionaries. Prefer
  // two-hop routes; a three-hop route is allowed only if no two-hop route
  // exists, and its result is explicitly provisional. This is lexicon graph
  // traversal, not a cloud translation service.
  function bridgeRoutes(index, sourceLanguage, targetLanguage, ignoreDirect = false) {
    const source = code(sourceLanguage), target = code(targetLanguage);
    const pairs = index?.pairs || {};
    if (!source || !target || source === target ||
        (!ignoreDirect && pairs[`${source}-${target}`])) return [];
    const neighbors = language => Object.keys(pairs)
      .filter(pair => pair.startsWith(`${language}-`))
      .map(pair => pair.slice(language.length+1));
    const first = neighbors(source);
    const two = first.filter(mid => mid !== target && !!pairs[`${mid}-${target}`])
      .map(mid => [source,mid,target]);
    const routeStrength = route => {
      const links = route.slice(1).map((lang,i) => pairs[`${route[i]}-${lang}`]);
      const narrowest = Math.min(...links.map(link => Number(link?.words) || 0));
      const derived = links.some(link => link?.derivedFrom);
      const gloss = links.some(link => link?.sourceFamily === 'wiktionary-english-gloss');
      // English is a useful pivot, but a much richer non-English pair wins.
      return narrowest * (derived ? .68 : 1) * (gloss ? .9 : 1) *
        (route.includes('en') ? 1.12 : 1);
    };
    const stronger = (a,b) => routeStrength(b) - routeStrength(a) ||
      a.join('-').localeCompare(b.join('-'));
    if (two.length) return two.sort(stronger).slice(0,4);
    const three = [];
    for (const mid of first) {
      if (mid === target) continue;
      for (const last of neighbors(mid)) {
        if (last === source || last === target || last === mid || !pairs[`${last}-${target}`]) continue;
        three.push([source,mid,last,target]);
      }
    }
    return three.sort(stronger).slice(0,3);
  }

  // A shared, bounded graph lookup uses distinct routes to corroborate the
  // final sense, but does not pretend route agreement is independent evidence
  // from another publisher. German-English and every other direct pack bypass
  // this entirely. Only simple lexical senses may enter intermediate hops.
  async function verifySparseBridgeReciprocal(word,source,target,entries,index) {
    // A single English pivot is often polysemous (Turkish su -> Korean 수
    // versus 물). Accept reverse B->A via the *same offline dictionary network*
    // as correlated evidence, NOT an independent source. Bound the work to
    // six highest-ranked lexical candidates; normal dictionaries bypass it.
    const lexicalForms = new Set(variants(word,source).map(normalize));
    const checks = await Promise.all(entries.slice(0,8).map(async candidate => {
      if (!candidate?.text || !lexicalMeshWord(candidate.text)) return false;
      const reverse = await multiBridge(candidate.text,target,source,null,index).catch(()=>[]);
      return reverse.slice(0,20).some(item => lexicalForms.has(normalize(item.text)));
    }));
    return entries.map((item,i) => ({...item,bridgeBackConfirmed:Boolean(checks[i])}))
      .sort((a,b) => Number(b.bridgeBackConfirmed)-Number(a.bridgeBackConfirmed));
  }
  async function multiBridge(original, source, target, sourceWordIndex, index, ignoreDirect = false) {
    const routes = bridgeRoutes(index,source,target,ignoreDirect);
    if (!routes.length) return [];
    const cacheKey = `${source}>${target}>${normalize(original)}>${sourceWordIndex ?? -1}`;
    if (pivotCache.has(cacheKey)) return pivotCache.get(cacheKey);
    const job = (async () => {
      const lexical = text => /^[\p{L}\p{M}]+(?:['’][\p{L}\p{M}]+)?$/u.test(String(text || '').trim());
      const simple = items => items.filter(item => lexical(item.text) && item.text.length <= 36);
      const paths = await Promise.all(routes.map(async route => {
        let values = [{text:original,merit:1,trace:[]}];
        for (let step=0; step<route.length-1; step++) {
          const next = (await Promise.all(values.map(async candidate => {
            const senses = simple(await lookup(candidate.text,route[step],route[step+1],
              step === 0 ? sourceWordIndex : null,false))
              .slice(0,step === 0 ? (route.length === 3 ? 6 : 3) : 5);
            return senses.map((item,rank) => ({text:item.text,
              merit:candidate.merit/(1+rank*(step === 0 ? .75 : .55)),
              trace:step === route.length-2 ? candidate.trace : [...candidate.trace,item.text]}));
          }))).flat();
          values = next.sort((a,b)=>b.merit-a.merit).slice(0,route.length===3?30:12);
          if (!values.length) break;
        }
        return {route,values};
      }));
      const candidates = new Map();
      for (const path of paths) {
        const routeKey=path.route.join('>');
        for (const sense of path.values) {
          const value = sense.text;
          const key = normalize(value);
          if (!key || key === normalize(original) || value.length > 72 ||
              value.trim().split(/\s+/).length > 3) continue;
          if (!candidates.has(key)) candidates.set(key, {text:value,
            merit:0, paths:0, bridgeAgreement:0, routes:new Set(),
            trace:sense.trace, bestMerit:0});
          const item = candidates.get(key);
          item.paths++;
          // Each path contributes at most one vote per target meaning even if
          // several intermediate synonyms happen to produce that same word.
          if (!item.routes.has(routeKey)) {
            item.routes.add(routeKey);
            item.bridgeAgreement++;
            item.merit += sense.merit;
          } else if (sense.merit > (item.routeMerits?.get(routeKey) || 0)) {
            item.merit += sense.merit - (item.routeMerits?.get(routeKey) || 0);
          }
          if (!item.routeMerits) item.routeMerits=new Map();
          item.routeMerits.set(routeKey,Math.max(sense.merit,item.routeMerits.get(routeKey)||0));
          if (sense.merit > item.bestMerit) {
            item.bestMerit = sense.merit;
            item.trace = sense.trace;
          }
        }
      }
      return [...candidates.values()]
        .sort((a,b) => b.bridgeAgreement-a.bridgeAgreement || b.merit-a.merit ||
          a.text.length-b.text.length)
        .slice(0, 20).map(item => ({text:item.text,
          label:`Offline dictionary · via ${[...new Set([...item.routes].flatMap(path =>
            path.split('>').slice(1,-1)))].map(lang=>LANGUAGE_NAMES[lang]||lang).join(' / ')} (${item.trace.join(' → ')}${routes[0].length===4?' · 3 hops':''})`,
          dictionaryEvidence:routes.length===1 && routes[0].length===3 && routes[0][1]==='en'
            ? 'freedict-english-pivot' : 'freedict-multibridge',
          dictionaryLemma:'', pivotPaths:item.paths, bridgeAgreement:item.bridgeAgreement,
          bridgeLanguages:[...new Set([...item.routes].flatMap(path=>path.split('>').slice(1,-1)))],
          viaEnglish:item.trace[0] || ''}));
    })();
    pivotCache.set(cacheKey, job);
    while (pivotCache.size > 160) pivotCache.delete(pivotCache.keys().next().value);
    job.catch(() => { if (pivotCache.get(cacheKey) === job) pivotCache.delete(cacheKey); });
    return job;
  }

  return { lookup, localIndex, backboneDirectLookup, normalize, shardFor, variants,
    trustedLemmaVariants, importTsv, bridgeRoutes,
    keepLanguagePairUnpacked };
})();

// Service workers need the same small-shard dictionary without creating an
// offscreen document. Export it explicitly for classic-worker importScripts.
if (typeof globalThis !== 'undefined') globalThis.OpenSubDictionary = OpenSubDictionary;
