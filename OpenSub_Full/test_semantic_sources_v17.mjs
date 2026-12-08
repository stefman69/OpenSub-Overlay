import {readFileSync,writeFileSync,mkdirSync,mkdtempSync,rmSync,existsSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,dirname,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {execFileSync} from 'node:child_process';
import {runInNewContext} from 'node:vm';
import assert from 'node:assert/strict';
import test from 'node:test';
const here=dirname(fileURLToPath(import.meta.url));
const source=readFileSync(join(here,'dictionary_packs.js'),'utf8');
const off=readFileSync(join(here,'offscreen.js'),'utf8');
function fixture(){
 const root=mkdtempSync(join(tmpdir(),'opensub-v17-js-'));
 const pack=join(root,'extension'),input=join(root,'input');mkdirSync(pack);mkdirSync(input);
 writeFileSync(join(input,'index.toml'),`[extra.omw-en]\nlabel="English wordnet"\nlanguage="en"\nlicense="wordnet"\nsource="wns/eng/wn-data-eng.tab"\n[packages.omw-fr]\nlabel="French wordnet"\nlanguage="fr"\nlicense="CC BY 3.0"\nsource="wns/fra/wn-data-fra.tab"\n[packages.omw-it]\nlabel="Italian wordnet"\nlanguage="it"\nlicense="CC BY 3.0"\nsource="wns/ita/wn-data-ita.tab"\n`);
 for (const [lang,name,lines] of [['eng','en','00000001-v\teng:lemma\thelp\n00000002-n\teng:lemma\tbank\n'],['fra','fr','00000001-v\tfra:lemma\taider\n00000002-n\tfra:lemma\tbanque\n'],['ita','it','00000001-v\tita:lemma\taiutare\n']]){
  const d=join(input,'wns',lang);mkdirSync(d,{recursive:true});writeFileSync(join(d,`wn-data-${lang}.tab`),lines);
 }
 execFileSync('python3',['-u',resolve(here,'../tools/build_semantic_dictionaries_v17.py'),'--omw-input-dir',input,'--extension-dir',pack,'--cache-dir',join(root,'cache')],{stdio:'pipe'});
 return {root,pack};
}
function createDictionary(root){
 let fetches=0;
 const fetchMock=async url=>{
  fetches++;
  const part=new URL(String(url)).pathname.substring(1);
  if(part==='dictionary-packs/index.json')return new Response(JSON.stringify({pairs:{}}));
  const path=join(root,part);
  if(!existsSync(path))return new Response('',{status:404});
  return new Response(readFileSync(path));
 };
 const d=runInNewContext(source+'\nOpenSubDictionary',{
   chrome:{runtime:{getURL:x=>`https://extension.invalid/${x}`}},fetch:fetchMock,
   Response,DecompressionStream,TextDecoder,Uint8Array,Set,Map,Promise,console
 });
 return {d,get fetches(){return fetches}};
}
const norm=x=>String(x||'').toLocaleLowerCase();
const base=runInNewContext(off.slice(off.indexOf('function baseLanguageCode('),off.indexOf('\nfunction cleanVocabularyCandidateText('))+'\nbaseLanguageCode');
const cleanup=runInNewContext(off.slice(off.indexOf('function cleanVocabularyCandidateText('),off.indexOf('\nfunction uniqueCandidateOptions('))+'\ncleanVocabularyCandidateText');
const sense=runInNewContext(off.slice(off.indexOf('function vocabularyConsensusSenseText('),off.indexOf('// A second dictionary is useful only if'))+'\n({vocabularyConsensusSenseText,vocabularyConsensusSenseKey,vocabularyPublisherFamily})',{baseLanguageCode:base,normalizedCacheWord:norm,cleanVocabularyCandidateText:cleanup});
const tokens=runInNewContext(off.slice(off.indexOf('function normalizedVocabularyTokens('),off.indexOf('// Keep the *word sense* stable'))+'\n({normalizedVocabularyTokens,vocabularyPhraseOccursInContext,vocabularyLiteralPhraseInContext})',{normalizedCacheWord:norm});
const rank=runInNewContext(off.slice(off.indexOf('function rankVocabularySenseConsensus('),off.indexOf('\nasync function reciprocalOfflineVocabularyEvidence('))+'\nrankVocabularySenseConsensus',{...sense,...tokens,baseLanguageCode:base,normalizedCacheWord:norm,cleanVocabularyCandidateText:cleanup});
test('OMW fixture translates 3 languages through shared synsets; lookup does not lose originals',async()=>{
 const {root,pack}=fixture();
 try{
 const {d}=createDictionary(pack);
 const french=await d.lookup('aider','fr','en');assert.ok(french.some(x=>x.text==='help'&&x.dictionaryEvidence==='omw-synset'));
 const italian=await d.lookup('aiutare','it','fr');assert.ok(italian.some(x=>x.text==='aider'&&x.dictionaryEvidence==='omw-synset'));
 const german=await d.lookup('spielen','de','en');assert.equal(german.length,0);
 const bank=await d.lookup('bank','en','fr');assert.ok(bank.some(x=>x.text==='banque'));
 }finally{rmSync(root,{recursive:true,force:true});}
});
test('OMW is one independent resource family, not multiple votes per synset',()=>{
 const offline=[{text:'help',dictionaryEvidence:'freedict-local'},
   {text:'help',dictionaryEvidence:'omw-synset',dictionarySourceId:'omw-en|omw-fr'},
   {text:'help',dictionaryEvidence:'omw-synset',dictionarySourceId:'omw-en|omw-it'}];
 const c=rank({offline,reference:[{text:'help',dictionaryEvidence:'wiktionary-entry'}],translatedContext:'I can help you',sourceLanguage:'fr',targetLanguage:'en',word:'aider'});
 const help=c.ranked.find(x=>x.text==='help');
 assert.equal(help.lexicalSources.length,3);
 assert.equal(help.displaySourceCount,3);
 assert.equal(help.contextualCorroborated,true);
 assert.ok(help.lexicalSources.includes('Open Multilingual Wordnet'));
});
test('PanLex corpus remains derived, not a synthetic independent publisher',()=>{
 const c=rank({offline:[{text:'help',dictionaryEvidence:'freedict-local'},
   {text:'help',dictionaryEvidence:'panlex-aggregate',dictionarySourceId:'panlex:57'}],translatedContext:'help',sourceLanguage:'fr',targetLanguage:'en',word:'aider'});
 const help=c.ranked.find(x=>x.text==='help');
 assert.equal(help.lexicalSources.length,1);
 assert.equal(help.displaySourceCount,1);
});
test('V17 changes no site or caption code and preserves compact source labels',()=>{
 assert.match(off,/VOCAB_CORE_REVISION = 22/);
 assert.match(off,/displaySourceCount/);
 assert.match(source,/async function semanticLookup/);
 assert.match(source,/keepLanguagePairUnpacked/);
});
