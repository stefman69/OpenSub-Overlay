import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import test from 'node:test';
import assert from 'node:assert/strict';
const engine = readFileSync(new URL('./offscreen.js', import.meta.url),'utf8');
const panel = readFileSync(new URL('./content.js', import.meta.url),'utf8');
const norm = v=>String(v||'').trim().normalize('NFKC').toLocaleLowerCase();
const baseLanguageCode = v => String(v||'').split('-')[0].toLowerCase();
const cleanVocabularyCandidateText = v=>String(v||'').trim();
const vocabularyTranslationIsSourceEcho = (w,t,s,d)=>s!==d&&norm(w)===norm(t);
function evaluateSlice(src, beginning, ending, name, scope={}) {
 const a=src.indexOf(beginning), b=src.indexOf(ending,a+beginning.length);
 assert.ok(a>=0&&b>a,`${name} boundaries`);
 return runInNewContext(`${src.slice(a,b)}\n${name}`,{...scope,normalizedCacheWord:norm,baseLanguageCode,cleanVocabularyCandidateText,
  vocabularyTranslationIsSourceEcho, setTimeout, clearTimeout, Date, console});
}
const functions=runInNewContext(`${engine.slice(engine.indexOf('function normalizedVocabularyTokens(value)'),engine.indexOf('// A second dictionary is useful only if'))}\n({normalizedVocabularyTokens,vocabularyLiteralPhraseInContext,vocabularyPhraseOccursInContext,vocabularyPhraseOccurrences,vocabularySubtitleSurface,vocabularyCompoundSpellingMatch})`,{normalizedCacheWord:norm});
const ctx={...functions,baseLanguageCode,normalizedCacheWord:norm,cleanVocabularyCandidateText};
const neighborStart='async function forwardCueNeighborOwnsSense(';
const neighborEnd='// A target-language word appearing in a translated subtitle is not proof that';
const helper=(dictionary)=>evaluateSlice(engine,neighborStart,neighborEnd,'forwardCueNeighborOwnsSense',{
 ...ctx,OpenSubDictionary:dictionary,
});
const mockDictionary={
 async lookup(word,from,to){
   if(norm(word)==='handy')return [{text:'mobile'},{text:'cellphone'},{text:'cell phone'}];
   if(norm(word)==='am')return [{text:'phone'}];
   if(norm(word)==='helfen')return [{text:'help'},{text:'assist'}];
   return [];
 }
};
test('cellphone matches cell phone in translated subtitle with actual source spelling preserved',()=>{
 assert.equal(functions.vocabularyLiteralPhraseInContext('cellphone','too long on my cell phone'),true);
 assert.equal(functions.vocabularyLiteralPhraseInContext('cell phone','too long on my cellphone'),true);
 assert.equal(functions.vocabularySubtitleSurface('cellphone','too long on my cell phone'),'cell phone');
 assert.equal(functions.vocabularySubtitleSurface('cell phone','too long on my cellphone'),'cellphone');
 assert.deepEqual(Array.from(functions.vocabularyPhraseOccurrences('cellphone','too long on my cell phone')),[4]);
});
test('compound equivalence never merges short function words or arbitrary neighboring words',()=>{
 assert.equal(functions.vocabularyLiteralPhraseInContext('at the','they are atthe door'),false);
 assert.equal(functions.vocabularyLiteralPhraseInContext('am','I am on the phone'),true);
 assert.equal(functions.vocabularyLiteralPhraseInContext('cell phone','mobile phone'),false);
 assert.equal(functions.vocabularyLiteralPhraseInContext('cellphone','my cell phones'),false);
});
test('German am cannot claim English phone when neighboring Handy supplies cell phone',async()=>{
 const fn=helper(mockDictionary);
 assert.equal(await fn('phone','am','de','en','Zu lange am Handy',2),true);
 assert.equal(await fn('at the','am','de','en','Zu lange am Handy',2),false);
 assert.equal(await fn('help','helfen','de','en','Wir werden dir helfen',3),false);
});
test('same-language-pair test works in other directions and languages',async()=>{
 const dictionary={async lookup(word){return norm(word)==='portable'?[{text:'mobile phone'}]:[];}};
 const fn=helper(dictionary);
 assert.equal(await fn('phone','à','fr','en','Aller à portable',1),true);
 assert.equal(await fn('at the','à','fr','en','Aller à portable',1),false);
});
test('actual quick translator discards neighbor-owned phone and offers standalone translation',async()=>{
 const mock={...ctx,OpenSubDictionary:mockDictionary,
  getContextWord:async()=>null,cachedWordTranslation:async()=>'',
  translateWithRecovery:async(word)=>norm(word)==='am'?'at the':'help',
  rememberWordTranslation:async()=>{},translatorValidatedVocabularyAlternatives:async()=>[],
  wiktionaryVocabularyCandidates:async()=>[],lexicalSingleWord:v=>!!v,
  loadPhraseGrammarCatalogV21:async()=>[],phraseGrammarMatchV21:()=>null,
  ...{forwardCueNeighborOwnsSense:helper(mockDictionary)}};
 const fn=evaluateSlice(engine,'async function directVocabularyTranslation(message)', '\nfunction ', 'directVocabularyTranslation',mock);
 const result=await fn({text:'am',sourceLanguage:'de',targetLanguage:'en',
   sourceContext:'Zu lange am Handy',translatedContext:'too long on my cell phone',sourceWordIndex:2});
 assert.equal(result.text,'at the');
 assert.equal(result.standardText??'','');
});
test('popup does not resurrect vetoed quick meaning as primary dictionary',()=>{
 const choose=evaluateSlice(panel,'  function dictionaryFirstVocabularyChoice(', '  function mergePanelTranslationOptions(', 'dictionaryFirstVocabularyChoice',{
  cleanVocabularyTranslationText:cleanVocabularyCandidateText});
 const r=choose({bestText:'at the',standardText:'',dictionaryCandidates:[],excludedNeighborMeanings:['phone']},{standardText:'phone',dictionaryCandidates:[{text:'phone'}]});
 assert.equal(r.selected,'at the');
 assert.equal(r.dictionaryMeanings.length,0);
});
test('independent Wiktionary check reports actual verification status',async()=>{
 const fn=evaluateSlice(engine,'async function checkedWiktionaryVocabularyCandidates(', '\nfunction subtitleContextAlignmentScore(', 'checkedWiktionaryVocabularyCandidates',{
  WIKTIONARY_LANGUAGE_NAMES:{de:'German'},wiktionaryVocabularyCandidates:async()=>[{text:'help'}]});
 assert.equal((await fn('helfen','de','en')).status,'verified');
 assert.equal((await fn('aider','fr','es')).status,'unsupported-language-pair');
});
test('debug export records last 24 completed lookups with reference status and preserves local cache safety',()=>{
 assert.match(panel,/vocabularyLookupHistory: vocabularyLookupHistory\.slice\(-24\)/);
 assert.match(panel,/referenceCheck: response\.referenceCheck \|\| null/);
 assert.match(engine,/CONTEXT_WORD_CACHE_KEY = 'openSubContextWordCacheV2'/);
 assert.match(engine,/VOCAB_CORE_REVISION = 22/);
});
