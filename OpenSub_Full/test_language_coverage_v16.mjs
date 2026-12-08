import {readFileSync} from 'node:fs';
import assert from 'node:assert/strict';
import test from 'node:test';
import {runInNewContext} from 'node:vm';
const src=readFileSync(new URL('./offscreen.js',import.meta.url),'utf8');
const norm=x=>String(x||'').trim().toLocaleLowerCase();
const base=runInNewContext(src.slice(src.indexOf('function baseLanguageCode('),src.indexOf('\nfunction cleanVocabularyCandidateText('))+'\nbaseLanguageCode');
const cleanup=runInNewContext(src.slice(src.indexOf('function cleanVocabularyCandidateText('),src.indexOf('\nfunction uniqueCandidateOptions('))+'\ncleanVocabularyCandidateText');
const dictionarySource=src.slice(src.indexOf('function vocabularyConsensusSenseText('),src.indexOf('// A second dictionary is useful only if'));
const sense=runInNewContext(dictionarySource+'\n({vocabularyConsensusSenseText,vocabularyConsensusSenseKey,vocabularyPublisherFamily})',{baseLanguageCode:base,normalizedCacheWord:norm,cleanVocabularyCandidateText:cleanup});
const tokens=runInNewContext(src.slice(src.indexOf('function normalizedVocabularyTokens('),src.indexOf('// Keep the *word sense* stable'))+'\n({normalizedVocabularyTokens,vocabularyPhraseOccursInContext,vocabularyLiteralPhraseInContext})',{normalizedCacheWord:norm});
const rank=runInNewContext(src.slice(src.indexOf('function rankVocabularySenseConsensus('),src.indexOf('\nasync function reciprocalOfflineVocabularyEvidence('))+'\nrankVocabularySenseConsensus',{...sense,...tokens,baseLanguageCode:base,normalizedCacheWord:norm,cleanVocabularyCandidateText:cleanup});
const registry=runInNewContext(src.slice(src.indexOf('const WIKTIONARY_LANGUAGE_NAMES ='),src.indexOf('const wiktionaryVocabularyCache',src.indexOf('const WIKTIONARY_LANGUAGE_NAMES =')))+'\nWIKTIONARY_LANGUAGE_NAMES');
function mk(text,dictionaryEvidence='freedict-local'){return {text,dictionaryEvidence};}

const browserLanguages=['ar','bg','bn','cs','da','de','el','en','es','fi','fr','he','hi','hr','hu','id','it','ja','kn','ko','lt','mr','nl','no','pl','pt','ro','ru','sk','sl','sv','ta','te','th','tr','uk','vi','zh','zh-Hant'];
test('all 39 selectable language codes have correct Wiktionary section labels',()=>{
 assert.equal(browserLanguages.length,39);
 for (const language of browserLanguages) assert.ok(registry[language],`missing ${language}`);
 assert.equal(registry.sl,'Slovene');assert.equal(registry['zh-Hant'],'Chinese');
});
test('Traditional Chinese keeps its different direct pack and cache identity',()=>{
 assert.equal(base('zh-Hant'),'zh-Hant');assert.equal(base('zh-TW'),'zh-Hant');
 assert.equal(base('zh-HK'),'zh-Hant');assert.equal(base('zh-Hans'),'zh');
 assert.equal(base('zh'),'zh');assert.equal(base('pt-BR'),'pt');
});
test('Apertium and CC-CEDICT remain distinct independent publishers',()=>{
 assert.equal(sense.vocabularyPublisherFamily(mk('help','apertium-local')),'apertium');
 assert.equal(sense.vocabularyPublisherFamily(mk('help','cc-cedict-local')),'cedict');
 const a=rank({offline:[mk('help','apertium-local')],reference:[mk('help','wiktionary-entry')],reciprocal:[{text:'help',rank:1}],translatedContext:'We help you',sourceLanguage:'ta',targetLanguage:'en',word:'உதவி'});
 const item=a.ranked.find(x=>x.text==='help');
 assert.equal(item.lexicalSources.length,2);
 assert.equal(item.displaySourceCount,3);
 assert.equal(item.contextualCorroborated,true);
});
const start=src.indexOf('const VOCABULARY_BRIDGE_PIVOTS =');
const end=src.indexOf('\nasync function calculateContextualVocabularyOptions(',start);
function buildBridge(dictionary, extra={}){
 return runInNewContext(src.slice(start,end)+'\n({rankedVocabularyBridgePivots,supplementalOfflineVocabularyBridges})',{
 baseLanguageCode:base,normalizedCacheWord:norm,lexicalSingleWord:w=>/^[a-z]+$/i.test(w),
 OpenSubDictionary:dictionary,vocabularyBridgeCache:new Map(),
 vocabularyPublisherFamily:sense.vocabularyPublisherFamily,
 vocabularyConsensusSenseText:sense.vocabularyConsensusSenseText,
 vocabularyConsensusSenseKey:sense.vocabularyConsensusSenseKey,
 vocabularyPhraseOccursInContext:tokens.vocabularyPhraseOccursInContext,
 normalizedVocabularyTokens:tokens.normalizedVocabularyTokens,
 cleanVocabularyCandidateText:cleanup,WIKTIONARY_LANGUAGE_NAMES:registry,
 wiktionaryVocabularyCandidates:async()=>[],...extra
 });
}
function pairIndex(sizeList){const pairs={};for(const [a,pivot,dst,n] of sizeList){pairs[`${a}-${pivot}`]={words:n};pairs[`${pivot}-${dst}`]={words:n};}return {pairs};}
test('strongest four local bridge paths are chosen by real measured dictionary coverage',async()=>{
 const index=pairIndex([['pt','en','de',90000],['pt','fr','de',20000],['pt','es','de',18000],['pt','it','de',12000],['pt','nl','de',100],['pt','ro','de',75000]]);
 const calls=[];
 const dictionary={localIndex:async()=>index,lookup:async(word,from,to,index,allowBridge)=>{
  calls.push({word,from,to,allowBridge});return from==='pt'?[{text:'aid'}]:[{text:'hilfe'}];
 }};
 const bridge=buildBridge(dictionary);
 const chosen=bridge.rankedVocabularyBridgePivots(index.pairs,'pt','de').slice(0,4);
 assert.deepEqual([...chosen],['en','ro','fr','es']);
 const result=await bridge.supplementalOfflineVocabularyBridges('ajuda','pt','de',[],[],'hilfe',[]);
 assert.equal(result.attempted,4);assert.equal(result.entries.length,4);
 assert.deepEqual(Array.from(result.routes,x=>x.pivot),['en','ro','fr','es']);
 assert.ok(calls.every(call=>call.allowBridge===false),'an intermediate route cannot silently recurse into 3+ hop translations');
});
test('provisional reverse-derived dictionaries rank lower than trusted direct lexical routes',()=>{
 const index=pairIndex([['pt','en','de',15000],['pt','fr','de',15000]]);
 index.pairs['pt-en'].derivedFrom='en-pt';
 const bridge=buildBridge({});
 assert.equal(bridge.rankedVocabularyBridgePivots(index.pairs,'pt','de')[0],'fr');
});
test('English Wiktionary fallback runs after four unconfirmed local paths',async()=>{
 const idx=pairIndex([['pt','en','de',30000],['pt','fr','de',25000],['pt','es','de',15000],['pt','it','de',10000]]);
 let wikiLookups=0;
 const dictionary={localIndex:async()=>idx,lookup:async(word,from,to,i,allowBridge)=>{
  if(from==='pt')return [{text:'wrong'}];
  if(from==='en' && word==='help') return [{text:'Hilfe'}];
  return [{text:'road'}];
 }};
 const bridge=buildBridge(dictionary,{wiktionaryVocabularyCandidates:async()=>{wikiLookups++;return [{text:'to help'}];}});
 const result=await bridge.supplementalOfflineVocabularyBridges('ajuda','pt','de',[],[],'Wir brauchen Hilfe',[]);
 assert.equal(result.attempted,5);assert.equal(wikiLookups,1);
 assert.equal(result.routes.at(-1).pivot,'wiktionary-en');
 assert.equal(result.entries[0].text,'Hilfe');
 assert.equal(result.entries[0].dictionarySourceFamily,'bridge-derived');
});
test('source counting never promotes a set of correlated bridges to 3 publishers',()=>{
 const result=rank({offline:[mk('baseline')],reference:[],bridge:['en','fr','es','it'].map(bridgeVia=>({text:'new',bridgeVia,confirmed:true})),translatedContext:'new',sourceLanguage:'pt',targetLanguage:'de',word:'word'});
 assert.equal(result.ranked.find(x=>x.text==='new').displaySourceCount,1);
 assert.equal(result.standardText,'baseline');
});

test('supplemental WikDict is not starved by 24 FreeDict senses in the bundled loader',async()=>{
 const script=readFileSync(new URL('./dictionary_packs.js',import.meta.url),'utf8');
 const direct=Array.from({length:25},(_,i)=>`meaning-${i+1}`);
 const rows={wort:{lower:direct,upper:[],wikdictLower:['example','translation'],wikdictUpper:[],kaikkiLower:[],kaikkiUpper:[]}};
 const gz=(await import('node:zlib')).gzipSync(Buffer.from(JSON.stringify(rows)));
 const index={pairs:{'de-en':{words:1,shards:1,provider:'FreeDict',sourceFamily:'freedict',supplements:[{provider:'WikDict'}]}}};
 const fetchMock=async(url)=>{
  if(String(url).includes('index.json'))return new Response(JSON.stringify(index));
  if(String(url).includes('de-en/0.json.gz'))return new Response(gz);
  throw new Error('unexpected URL '+url);
 };
 const dict=runInNewContext(script+'\nOpenSubDictionary',{
  chrome:{runtime:{getURL:x=>`https://extension.invalid/${x}`}},fetch:fetchMock,
  Response,DecompressionStream,TextDecoder,Uint8Array,Set,Map,Promise,console,
  // No IndexedDB, CacheStorage, or service-worker runtime needed here.
 });
 const found=await dict.lookup('wort','de','en',0);
 assert.equal(found[0].text,'meaning-1','primary dictionary unchanged');
 assert.ok(found.some(x=>x.text==='example' && x.dictionaryEvidence==='wikdict-local'),'secondary dictionary must be returned');
 assert.ok(found.some(x=>x.text==='translation' && x.dictionaryEvidence==='wikdict-local'));
 assert.ok(found.length>=27 && found.length<=64,'source-balanced bounded candidate list');
 assert.ok(found.indexOf(found.find(x=>x.text==='example'))<17,'secondary lexicon is examined by 64-candidate consensus');
});

test('pivot-derived FreeDict cannot impersonate an independent direct dictionary',()=>{
 assert.equal(sense.vocabularyPublisherFamily(mk('help','freedict-english-pivot')),'bridge');
 assert.equal(sense.vocabularyPublisherFamily(mk('help','freedict-multibridge')),'bridge');
 assert.equal(sense.vocabularyPublisherFamily(mk('help','reverse-derived-local')),'bridge');
 const r=rank({offline:[mk('unrelated','freedict-multibridge')],reference:[],bridge:[],translatedContext:'related',sourceLanguage:'pt',targetLanguage:'de',word:'word'});
 assert.equal(r.ranked[0].lexicalSources.length,1);
 assert.equal(r.ranked[0].lexicalSources[0],'Offline dictionary bridge (derived)');
});
