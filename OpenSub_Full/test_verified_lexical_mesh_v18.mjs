import {readFileSync,writeFileSync,mkdirSync,mkdtempSync,rmSync,existsSync} from 'node:fs';
import {gzipSync} from 'node:zlib';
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
const fixturePairs={
 'de-en':['freedict',{haus:['house','castle']}],
 'en-de':['freedict',{house:['haus']}],
 'de-fr':['freedict',{haus:['maison']}],
 'fr-de':['freedict',{maison:['haus']}],
 'en-es':['wiktionary',{house:['casa']}],
 'es-en':['wiktionary',{casa:['house']}],
 'fr-es':['wiktionary',{maison:['casa']}],
 'es-fr':['wiktionary',{casa:['maison']}],
 'es-pt':['wiktionary',{casa:['lar']}],
 'pt-es':['wiktionary',{lar:['casa']}],
 'it-pt':['freedict',{casa:['lar']}],
 'pt-it':['freedict',{lar:['casa']}]
};
function fixture(){
 const root=mkdtempSync(join(tmpdir(),'opensub-mesh-v18-'));
 const base=join(root,'extension'),dict=join(base,'dictionary-packs');mkdirSync(dict,{recursive:true});
 const pairs={};
 for(const [pair,[family,words]] of Object.entries(fixturePairs)){
  pairs[pair]={shards:1,provider:family==='wiktionary'?'WikDict':'FreeDict',sourceFamily:family==='wiktionary'?'wiktionary-dbnary':'freedict'};
  const folder=join(dict,pair);mkdirSync(folder);
  writeFileSync(join(folder,'0.json.gz'),gzipSync(JSON.stringify(Object.fromEntries(Object.entries(words).map(([k,v])=>[k,{lower:v}])))));
 }
 writeFileSync(join(dict,'index.json'),JSON.stringify({pairs}));
 execFileSync('python3',['-u',resolve(here,'../tools/build_offline_lexical_mesh_v19.py'),'--dictionary-root',base,'--output',join(dict,'superdictionary','direct'),'--max-pairs','12'],{stdio:'pipe'});
 execFileSync('python3',['-u',resolve(here,'../tools/build_superdictionary_v19.py'),'--mesh',join(dict,'superdictionary','direct'),'--out',join(dict,'superdictionary','inferred')],{stdio:'pipe'});
 return {root,base};
}
function dictionary(base,{cache=false}={}){
 let fetches=0;
 const storage=new Map();
 const caches={open:async()=>({match:async k=>storage.get(String(k))?.clone(),put:async(k,v)=>storage.set(String(k),v.clone()),delete:async k=>storage.delete(String(k))})};
 const fetch=async url=>{
  fetches++;const rel=new URL(String(url)).pathname.substring(1);const path=join(base,rel);
  if(!existsSync(path))return new Response('',{status:404});
  return new Response(readFileSync(path));
 };
 const ctx={chrome:{runtime:{getURL:x=>`https://extension.invalid/${x}`}},fetch,Response,DecompressionStream,TextDecoder,Uint8Array,Set,Map,Promise,console,...(cache?{caches}:{})};
 const d=runInNewContext(source+'\nOpenSubDictionary',ctx);
 return {d,storage,get fetches(){return fetches}};
}
test('V18 offline mesh learns a cross-language word from two independent pivot languages',async()=>{
 const {root,base}=fixture();try{
  const {d}=dictionary(base);
  const output=await d.lookup('haus','de','es',null,true,true);
  const casa=output.find(x=>x.text==='casa'&&x.dictionaryEvidence==='verified-mesh-bridge');
  assert.ok(casa,JSON.stringify(output));
  assert.equal(casa.meshPhase,2);
  assert.equal(casa.meshAgreement,2);
  assert.ok(casa.meshPivotLanguages.includes('en')&&casa.meshPivotLanguages.includes('fr'));
  assert.equal(output.some(x=>x.text==='castle'),false);
 }finally{rmSync(root,{recursive:true,force:true});}
});
test('V18 derived route never counts as a third independent publisher',()=>{
 assert.match(off,/verified-mesh-bridge/);
 assert.match(off,/VOCAB_CORE_REVISION = 22/);
 const start=off.slice(off.indexOf('function vocabularyPublisherFamily('),off.indexOf('// A second dictionary is useful only if'));
 const family=runInNewContext(start+'\nvocabularyPublisherFamily');
 assert.equal(family({dictionaryEvidence:'verified-mesh-bridge',dictionarySourceFamily:'mesh-derived'}),'bridge');
});
test('V19 standalone superdictionary uses precompiled shard and avoids dynamic cache',async()=>{
 const {root,base}=fixture();try{
  const {d,storage}=dictionary(base,{cache:true});
  const result=await d.lookup('haus','de','es',null,true,true);
  const casa=result.find(x=>x.text==='casa'&&x.dictionaryEvidence==='verified-mesh-bridge');
  assert.ok(casa,JSON.stringify(result));
  assert.equal(casa.meshPrecomputed,true);
  assert.equal(casa.meshAgreement,2);
  assert.ok(![...storage.keys()].some(x=>x.includes('superdictionary%2Finferred%2Flex%2Fde')),
    'The super-dictionary is physically unpacked; there is no second compressed cache copy');
  assert.ok(![...storage.keys()].some(x=>x.includes('/superdict/v20/')&&x.endsWith('/hub')));
 }finally{rmSync(root,{recursive:true,force:true});}
});
test('V19 superdictionary works without ANY original bilingual dictionary packs at runtime',async()=>{
 const {root,base}=fixture();try{
  const original=join(base,'dictionary-packs');
  for(const name of Object.keys(fixturePairs))rmSync(join(original,name),{force:true,recursive:true});
  rmSync(join(original,'index.json'));
  const {d}=dictionary(base);
  const results=await d.lookup('haus','de','es',null,true,true);
  assert.ok(results.some(x=>x.text==='casa'&&x.meshPrecomputed===true),JSON.stringify(results));
 }finally{rmSync(root,{recursive:true,force:true});}
});
test('V19 materialized direct reciprocal meanings survive deletion of their original sources',async()=>{
 const {root,base}=fixture();try{
  const original=join(base,'dictionary-packs');
  for(const name of Object.keys(fixturePairs))rmSync(join(original,name),{force:true,recursive:true});
  rmSync(join(original,'index.json'));
  const {d}=dictionary(base);
  const results=await d.lookup('haus','de','en',null,true,true);
  const house=results.find(x=>x.text==='house'&&x.dictionaryEvidence==='superdictionary-reciprocal');
  assert.ok(house,JSON.stringify(results));
  assert.equal(house.meshDirect,true);
  const family=runInNewContext(off.slice(off.indexOf('function vocabularyPublisherFamily('),off.indexOf('// A second dictionary is useful only if'))+'\nvocabularyPublisherFamily');
  assert.equal(family(house),'bridge');
 }finally{rmSync(root,{recursive:true,force:true});}
});
test('V18 disallows graph when single route, one source family or data missing',async()=>{
 const {root,base}=fixture();try{
  const {d}=dictionary(base);
  assert.equal((await d.lookup('haus','de','it',null,true,true)).some(x=>x.dictionaryEvidence==='verified-mesh-bridge'),false);
  assert.equal((await d.lookup('house','en','es',null,true,true)).some(x=>x.dictionaryEvidence==='verified-mesh-bridge'),false);
 }finally{rmSync(root,{recursive:true,force:true});}
});

test('V18 phase three reuses earlier cached confirmed links but never exceeds three source hops',async()=>{
 const {root,base}=fixture();try{
  const {d,storage}=dictionary(base,{cache:true});
  const index=await d.localIndex(); // base packs index
  const meta=JSON.parse(readFileSync(join(base,'dictionary-packs/superdictionary/direct/index.json'),'utf8'));
  const hub=`https://opensub-dictionary-cache.invalid/superdict/v20/${meta.buildId}/de/haus/hub`;
  storage.set(hub,new Response(JSON.stringify([
    {target:'es',text:'casa',phase:2,mask:3,pivots:['en','fr']},
    {target:'it',text:'casa',phase:2,mask:3,pivots:['nl','sv']}
  ])));
  const output=await d.lookup('haus','de','pt',null,true,true);
  const entry=output.find(x=>x.text==='lar'&&x.dictionaryEvidence==='verified-mesh-bridge');
  assert.ok(entry,JSON.stringify(output));
  assert.equal(entry.meshPhase,3);
  assert.equal(entry.meshAgreement,2);
  const storable=JSON.parse(await storage.get(`https://opensub-dictionary-cache.invalid/superdict/v20/${meta.buildId}/de/haus/pt`).clone().text());
  assert.ok(storable.some(x=>x.phase===3&&x.text==='lar'));
  // A phase-three edge does not become a phase-two seed on the next lookup.
  const savedHub=JSON.parse(await storage.get(hub).clone().text());
  assert.equal(savedHub.some(x=>x.target==='pt'),false);
 }finally{rmSync(root,{recursive:true,force:true});}
});

test('V18 quick/background lookup does not run expensive graph traversal',async()=>{
 const {root,base}=fixture();try{
  const calls=[];
  const fetch=async url=>{
    const rel=new URL(String(url)).pathname.substring(1);calls.push(rel);
    const p=join(base,rel);
    return existsSync(p)?new Response(readFileSync(p)):new Response('',{status:404});
  };
  const d=runInNewContext(source+'\nOpenSubDictionary',{
   chrome:{runtime:{getURL:x=>`https://extension.invalid/${x}`}},fetch,
   Response,DecompressionStream,TextDecoder,Uint8Array,Promise,Map,Set,console
  });
  await d.lookup('haus','de','es',null,true,false);
  assert.ok(!calls.some(x=>x.includes('/mesh/')),calls.join('\n'));
 }finally{rmSync(root,{recursive:true,force:true});}
});

test('V18 combines OMW semantic concepts and separate certified mesh candidates without changing primary sense',async()=>{
 const {root,base}=fixture();try{
  const input=join(root,'wordnet');mkdirSync(input);
  writeFileSync(join(input,'index.toml'),`[extra.omw-en]\nlabel="English Wordnet"\nlanguage="en"\nlicense="wordnet"\n[packages.omw-de]\nlabel="German Wordnet"\nlanguage="de"\nlicense="CC BY 3.0"\nsource="wns/deu/wn-data-deu.tab"\n`);
  for(const [iso,word] of [['eng','house'],['deu','haus']]){
    const folder=join(input,'wns',iso);mkdirSync(folder,{recursive:true});
    writeFileSync(join(folder,`wn-data-${iso}.tab`),`00000001-n\t${iso}:lemma\t${word}\n`);
  }
  execFileSync('python3',['-u',resolve(here,'../tools/build_semantic_dictionaries_v17.py'),
    '--extension-dir',base,'--cache-dir',join(root,'omw-cache'),'--omw-input-dir',input],{stdio:'pipe'});
  const {d}=dictionary(base);
  const quick=await d.lookup('haus','de','en');
  const deep=await d.lookup('haus','de','en',null,true,true);
  assert.equal(deep[0].text,quick[0].text);
  assert.ok(deep.some(x=>x.dictionaryEvidence==='omw-synset'&&x.text==='house'));
 }finally{rmSync(root,{recursive:true,force:true});}
});
