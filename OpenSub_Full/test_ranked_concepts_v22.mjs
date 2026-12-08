import {readFileSync,existsSync} from 'node:fs';
import {join,dirname} from 'node:path';
import {fileURLToPath} from 'node:url';
import {runInNewContext} from 'node:vm';
import test from 'node:test';
import assert from 'node:assert/strict';

const here=dirname(fileURLToPath(import.meta.url));
const script=readFileSync(join(here,'dictionary_packs.js'),'utf8');
const root=join(here,'dictionary-packs');
const meta=JSON.parse(readFileSync(join(root,'superdictionary/concept/index.json')));

function setup() {
  const reads=[];
  const fetch=async url=>{
    const rel=new URL(String(url)).pathname.slice('/dictionary-packs/'.length);
    const file=join(root,rel);reads.push(rel);
    return existsSync(file)?new Response(readFileSync(file)):new Response('',{status:404});
  };
  const sandbox={chrome:{runtime:{getURL:p=>`https://extension.invalid/${p}`}},
    fetch,Response,TextDecoder,Uint8Array,Promise,Map,Set,console};
  return {api:runInNewContext(script+'\nOpenSubDictionary',sandbox),reads};
}

test('V22 concept index is physical plain JSON with 40 language roots and no new publisher votes',()=>{
  assert.equal(meta.formatVersion,1);
  assert.equal(Object.keys(meta.languages).length,40);
  assert.equal(meta.independentPublisherVotes,0);
  assert.ok(meta.languages.ko.words>25000);
  assert.ok(meta.languages.tr.words>17000);
});

test('Turkish su resolves Korean 물 first, never homonymous 수',async()=>{
  const f=setup();const result=await f.api.lookup('su','tr','ko',0,true,false);
  assert.ok(result.length,JSON.stringify(f.reads));
  assert.equal(result[0].text,'물',JSON.stringify(result.slice(0,6)));
  assert.equal(result[0].conceptEnglishGloss,'water');
  assert.equal(result[0].dictionaryEvidence,'ranked-concept-bridge');
  assert.ok(!f.reads.some(path=>path.endsWith('.json.gz')),'no runtime compressed pair dictionary opened');
});

test('Korean 물 resolves Turkish su first in the reverse direction',async()=>{
  const f=setup();const result=await f.api.lookup('물','ko','tr',0,true,false);
  assert.ok(result.length,JSON.stringify(f.reads));
  assert.equal(result[0].text,'su',JSON.stringify(result.slice(0,6)));
  assert.equal(result[0].conceptEnglishGloss,'water');
});

test('ambiguous Korean 수 does not acquire a high-ranked Turkish water meaning',async()=>{
  const f=setup();const result=await f.api.lookup('수','ko','tr',0,true,false);
  assert.notEqual(result[0]?.text,'su');
});

test('recursive pivot lookups cannot re-enter concept bridges',async()=>{
  const f=setup();const result=await f.api.lookup('su','tr','ko',0,false,false);
  assert.equal(result.length,0);
});

test('concept files are complete for each indexed language',()=>{
  for (const language of Object.keys(meta.languages)) {
    for (const folder of ['lex','gloss']) {
      for (let i=0;i<meta.shards;i++) {
        assert.ok(existsSync(join(root,'superdictionary/concept',folder,language,`${i}.json`)),
          `${language}/${folder}/${i}.json`);
      }
    }
  }
});
