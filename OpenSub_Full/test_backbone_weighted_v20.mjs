import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';
import {join,dirname} from 'node:path';
import {fileURLToPath} from 'node:url';
import test from 'node:test';
import assert from 'node:assert/strict';
const here=dirname(fileURLToPath(import.meta.url));
const engine=readFileSync(join(here,'offscreen.js'),'utf8');
const popup=readFileSync(join(here,'content.js'),'utf8');
const norm=t=>String(t||'').trim().normalize('NFKC').toLocaleLowerCase();
const tokens=t=>norm(t).match(/[\p{L}\p{M}]+/gu)||[];
const occurs=(value,ctx)=>{
 const a=tokens(value),b=tokens(ctx);
 return Boolean(a.length&&b.some((_,i)=>a.every((x,j)=>x===b[i+j])));
};
const context={console,normalizedCacheWord:norm,normalizedVocabularyTokens:tokens,
 cleanVocabularyCandidateText:t=>String(t||'').replace(/^\(([^()]+)\)$/u,'$1').trim(),
 cleanVocabularyTranslationText:t=>String(t||'').replace(/^\(([^()]+)\)$/u,'$1').trim(),
 vocabularyLiteralPhraseInContext:occurs,vocabularyPhraseOccursInContext:occurs,
 baseLanguageCode:t=>String(t||'').split('-')[0].toLowerCase()};
const helpers=engine.slice(engine.indexOf('function vocabularyConsensusSenseText('),engine.indexOf('// A second dictionary is useful only if'));
Object.assign(context,runInNewContext(helpers+'\n({vocabularyConsensusSenseText,vocabularyConsensusSenseKey,vocabularyPublisherFamily})',context));
const rank=runInNewContext(engine.slice(engine.indexOf('function rankVocabularySenseConsensus('),engine.indexOf('\nasync function reciprocalOfflineVocabularyEvidence('))+'\nrankVocabularySenseConsensus',context);
const choose=runInNewContext(popup.slice(popup.indexOf('  function dictionaryFirstVocabularyChoice('),popup.indexOf('  function mergePanelTranslationOptions('))+'\ndictionaryFirstVocabularyChoice',context);
const direct=(text,via='freedict-local')=>({text,dictionaryEvidence:via});
const inferred=(text,agreement=3)=>({text,dictionaryEvidence:'verified-mesh-bridge',meshPhase:2,meshPrecomputed:true,meshAgreement:agreement,meshFamilyMask:3});
const reciprocal=text=>({text,dictionaryEvidence:'superdictionary-reciprocal',meshPhase:1,meshDirect:true,meshAgreement:1,meshFamilyMask:1});
const bridge=(text,via='en')=>({text,bridgeVia:via,confirmed:true});
test('TR->KO: certified backbone + a direct dictionary + Korean subtitle can correct weak first gloss',()=>{
 const result=rank({offline:[direct('물건'),direct('물'),inferred('물')],bridge:[bridge('물','en'),bridge('물','fr')],
   translatedContext:'물을 주세요'.replace('물을','물'),sourceLanguage:'tr',targetLanguage:'ko',word:'su'});
 assert.equal(result.standardText,'물');
 const winner=result.ranked.find(x=>x.text==='물');
 assert.equal(winner.directPublisherCount,1);assert.equal(winner.lexicalSources.length,1);
 assert.ok(winner.backboneCertified);assert.ok(winner.backboneContextFallback);
 assert.equal(winner.displaySourceCount,1);
});
test('KO->TR: certified backbone fills thin direction even without any bundled direct source',()=>{
 const result=rank({offline:[inferred('su')],bridge:[bridge('su','en'),bridge('su','ja')],
   translatedContext:'Bana su ver',sourceLanguage:'ko',targetLanguage:'tr',word:'물'});
 assert.equal(result.standardText,'su');
 const w=result.ranked.find(x=>x.text==='su');
 assert.equal(w.lexicalSources.length,0);
 assert.equal(w.displaySourceCount,0);
 assert.equal(w.backboneCertified,true);assert.equal(w.contextualCorroborated,true);
});
test('when two independent direct dictionaries agree, incompatible super link never wins by added publisher weight',()=>{
 const result=rank({offline:[direct('help'),direct('befriend'),inferred('befriend')],reference:[direct('help','wiktionary-entry')],
  translatedContext:'They help me',sourceLanguage:'de',targetLanguage:'en',word:'helfen'});
 assert.equal(result.standardText,'help');
 assert.equal(result.standardLexicalSources.length,2);
 assert.equal(result.ranked.find(x=>x.text==='befriend').lexicalSources.length,1);
});
test('one graph meaning repeated by 12 route witnesses is still not twelve sources',()=>{
 const result=rank({offline:[reciprocal('water'),inferred('water'),inferred('water',15),inferred('water',20)],
  bridge:['en','es','de','fr','it','pt','nl','ja','pl','sv','ru','hi'].map(v=>bridge('water',v)),
  translatedContext:'water',sourceLanguage:'tr',targetLanguage:'en',word:'su'});
 const w=result.ranked.find(x=>x.text==='water');
 assert.equal(w.displaySourceCount,0);
 assert.equal(w.lexicalSources.length,0);
 assert.ok(w.backboneAgreement>=2);
});
test('graph without corroboration cannot overturn first direct dictionary entry',()=>{
 const result=rank({offline:[direct('help'),direct('befriend'),inferred('befriend')],
  translatedContext:'nothing matched',sourceLanguage:'de',targetLanguage:'en',word:'helfen'});
 assert.equal(result.standardText,'help');
});
test('popup may select certified graph + context when there is no direct-publisher source',()=>{
 const result=choose({standardText:'su',dictionaryCandidates:[{text:'madde'}],consensusCandidates:[
   {text:'su',subtitle:true,contextualCorroborated:true,backboneCertified:true,backboneContextFallback:true,lexicalSources:[]}
 ]});
 assert.equal(result.selected,'su');
});
test('promoted community meaning remains above graph and all dictionary results',()=>{
 const result=choose({communityPromoted:true,standardText:'approved translation',
  dictionaryCandidates:[{text:'ordinary meaning'}],consensusCandidates:[
   {text:'approved translation',subtitle:false,contextualCorroborated:false,lexicalSources:[]}
 ]});
 assert.equal(result.selected,'approved translation');
});
test('Turkish su -> Korean 물 is preferred when reverse bridge cycle and subtitle 물을 agree',()=>{
 const off=engine.slice(engine.indexOf('function normalizedVocabularyTokens('),engine.indexOf('// Keep the *word sense* stable across dictionary writing conventions'));
 const actualContext={...context,normalizeAnswer:norm};
 const lex=runInNewContext(off+'\n({vocabularyKoreanParticleMatch,vocabularyLiteralPhraseInContext,vocabularyPhraseOccursInContext})',actualContext);
 assert.equal(lex.vocabularyLiteralPhraseInContext('물','물을 주세요'),true);
 assert.equal(lex.vocabularyPhraseOccursInContext('물','물을 주세요'),true);
 assert.equal(lex.vocabularyLiteralPhraseInContext('수','물을 주세요'),false);
 assert.equal(lex.vocabularyLiteralPhraseInContext('물','선물'),false);
 const ctx={...context,vocabularyLiteralPhraseInContext:lex.vocabularyLiteralPhraseInContext,
   vocabularyPhraseOccursInContext:lex.vocabularyPhraseOccursInContext};
 const localRank=runInNewContext(engine.slice(engine.indexOf('function rankVocabularySenseConsensus('),engine.indexOf('\nasync function reciprocalOfflineVocabularyEvidence('))+'\nrankVocabularySenseConsensus',ctx);
 const pivot=(text,confirmed=false)=>({text,dictionaryEvidence:'freedict-english-pivot',bridgeBackConfirmed:confirmed});
 const result=localRank({offline:[pivot('물',true),pivot('수')],translatedContext:'물을 주세요',
  sourceLanguage:'tr',targetLanguage:'ko',word:'su'});
 assert.equal(result.standardText,'물');
 assert.equal(result.standardLexicalSources.length,1,'one correlated bridge is not additional dictionaries');
 assert.equal(result.ranked.find(x=>x.text==='물').bridgeCycleConfirmed,true);
});
test('Korean josa forms are resolved to dictionary lemmas, no short-word substring alias',()=>{
 const dict=readFileSync(join(here,'dictionary_packs.js'),'utf8');
 const forms=runInNewContext(dict.slice(dict.indexOf('  function variants('),dict.indexOf('  function personalDB('))+'\nvariants',
  {normalize:norm,GERMAN_IRREGULAR_LEMMAS:{}});
 assert.ok(forms('물을','ko').includes('물'));
 assert.ok(forms('집은','ko').includes('집'));
 assert.ok(forms('물','ko').includes('물'));
 assert.equal(forms('안녕하세요','ko').includes('안녕'),false,'do not invent arbitrary inflection rules');
});
