import {readFileSync,existsSync,mkdtempSync,writeFileSync,mkdirSync,rmSync} from 'node:fs';
import {join,dirname} from 'node:path';import {tmpdir} from 'node:os';import {fileURLToPath} from 'node:url';
import {runInNewContext} from 'node:vm';import {gzipSync} from 'node:zlib';
import test from 'node:test';import assert from 'node:assert/strict';
const here=dirname(fileURLToPath(import.meta.url));
const script=readFileSync(join(here,'dictionary_packs.js'),'utf8');
const setup=()=>{
 const root=mkdtempSync(join(tmpdir(),'opensub-v20-standalone-'));const dict=join(root,'dictionary-packs');
 const make=(p,value)=>{mkdirSync(dirname(join(dict,p)),{recursive:true});writeFileSync(join(dict,p),typeof value==='string'||Buffer.isBuffer(value)?value:JSON.stringify(value));};
 const direct={formatVersion:1,graphKind:'reciprocal-attested-lexical-mesh',buildId:'fixtureV20',shards:1,
  languages:{de:{words:1},en:{words:1},es:{words:1},fr:{words:1}}};
 const inferred={kind:'opensub-superdictionary',stage:2,seedBuildId:'fixtureV20',shards:1,
  stage2Certified:true,languages:{de:{words:1}}};
 make('superdictionary/direct/index.json',direct);
 make('superdictionary/inferred/index.json',inferred);
 make('superdictionary/direct/lex/de/0.json',{haus:[['en','house',1,0]]});
 make('superdictionary/inferred/lex/de/0.json',{haus:[['es','casa',2,3,['en','fr']]]});
 let reads=[],puts=[];const store=new Map();
 const fetch=async url=>{const rel=new URL(String(url)).pathname.slice(1);reads.push(rel);const path=join(root,rel);
  return existsSync(path)?new Response(readFileSync(path)):new Response('',{status:404});};
 const caches={open:async()=>({match:async k=>store.get(String(k))?.clone()||null,
 put:async(k,v)=>{puts.push(String(k));store.set(String(k),v.clone());}})};
 const sandbox={chrome:{runtime:{getURL:p=>`https://extension.invalid/${p}`}},fetch,caches,
  Response,DecompressionStream,TextDecoder,Uint8Array,Promise,Map,Set,console};
 const api=runInNewContext(script+'\nOpenSubDictionary',sandbox);
 return {root,dict,api,make,reads,puts};
};
test('physically uncompressed V20 superdictionary works with NO original language-pair index',async()=>{
 const f=setup();try{
  const direct=await f.api.lookup('haus','de','en',null,true,true);
  assert.ok(direct.some(x=>x.text==='house'&&x.meshDirect));
  const inferred=await f.api.lookup('haus','de','es',null,true,true);
  assert.ok(inferred.some(x=>x.text==='casa'&&x.meshPrecomputed===true));
  assert.ok(f.reads.some(x=>x.endsWith('/0.json')));
  assert.equal(f.reads.some(x=>x.includes('superdictionary')&&x.endsWith('.json.gz')),false,
   'no secondary .gz reads for correctly installed backbone');
 }finally{rmSync(f.root,{force:true,recursive:true});}
});
test('intermediate pivot dictionaries remain compressed; active pair gets persistent uncompressed cache',async()=>{
 const f=setup();try{
  f.make('index.json',{pairs:{'de-en':{shards:1,sourceFamily:'freedict',words:1},'en-de':{shards:1,sourceFamily:'freedict',words:1}}});
  f.make('de-en/0.json.gz',gzipSync(JSON.stringify({haus:{lower:['house']}})));
  f.make('en-de/0.json.gz',gzipSync(JSON.stringify({house:{lower:['haus']}})));
  const pivot=await f.api.lookup('haus','de','en',null,false,false);
  assert.ok(pivot.some(x=>x.text==='house'));
  assert.equal(f.puts.length,0,'internal bridge lookup never writes expanded shards');
  const foreground=await f.api.lookup('haus','de','en',null,true,false);
  assert.ok(foreground.some(x=>x.text==='house'));
  await f.api.keepLanguagePairUnpacked('de','en');
  assert.ok(f.puts.some(x=>x.includes('de-en')),'active pair persisted');
  assert.ok(f.puts.some(x=>x.includes('en-de')),'reverse active pair persisted');
 }finally{rmSync(f.root,{force:true,recursive:true});}
});
