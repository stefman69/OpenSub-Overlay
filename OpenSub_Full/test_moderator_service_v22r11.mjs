import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';

const code=readFileSync(new URL('./opensub-community-corrections.js',import.meta.url),'utf8');
const panelCode=readFileSync(new URL('./content.js',import.meta.url),'utf8');
const adminId='admin_'+('a'.repeat(46));
function fixture(){
  const state={},requests=[];
  const chrome={storage:{local:{
    get:async keys=>Object.fromEntries(keys.map(key=>[key,state[key]])),
    set:async value=>Object.assign(state,value),
    remove:async keys=>keys.forEach(key=>delete state[key])
  }}};
  const fetch=async(url,options)=>{
    requests.push({url,body:options.body?JSON.parse(options.body):null});
    if(url.endsWith('/v1/moderators/validate'))return {ok:true,
      json:async()=>({ok:true,valid:true,assignments:[
        {sourceLanguage:'de',targetLanguage:'en',permission:'Authoritative'},
        {sourceLanguage:'fr',targetLanguage:'en',permission:'Review only'}]})};
    return {ok:true,json:async()=>({ok:true,accepted:true,authoritative:url.endsWith('/v1/moderators/corrections')})};
  };
  const sandbox={chrome,fetch,URL,Date,setTimeout,clearTimeout,
    crypto:{getRandomValues:bytes=>bytes.fill(1)}};
  sandbox.globalThis=sandbox;
  runInNewContext(code,sandbox);
  return {api:sandbox.OpenSubCommunityCorrections,state,requests};
}
const correction=(sourceLanguage='de',targetLanguage='en',correctionType='default')=>({
  sourceLanguage,targetLanguage,word:'sind',meaning:'are',correctionType
});
test('only opted-in users can validate a server-authorized admin ID',async()=>{
  const {api,requests,state}=fixture();
  await assert.rejects(()=>api.validateModeratorAdminId(adminId),/Enable community/);
  assert.equal(requests.length,0);
  await api.enable();
  const r=await api.validateModeratorAdminId(adminId);
  assert.equal(r.valid,true);
  assert.equal(r.assignments.length,2);
  assert.equal(requests[0].body.adminId,adminId);
  assert.equal((await api.moderatorStatus()).hasId,true);
  assert.ok(Object.values(state).includes(adminId));
});
test('authoritative correction is only attempted for an assigned default language direction',async()=>{
  const {api,requests}=fixture();await api.enable();await api.validateModeratorAdminId(adminId);
  let result=await api.contribute(correction());
  assert.equal(result.authoritative,true);
  assert.match(requests.at(-1).url,/\/v1\/moderators\/corrections$/);
  assert.equal(requests.at(-1).body.adminId,adminId);
  result=await api.contribute(correction('en','de'));
  assert.equal(result.authoritative,false);
  assert.match(requests.at(-1).url,/\/v1\/corrections$/);
  assert.equal('adminId' in requests.at(-1).body,false);
  await api.contribute(correction('fr','en'));
  assert.match(requests.at(-1).url,/\/v1\/corrections$/);
  await api.contribute(correction('de','en','context'));
  assert.match(requests.at(-1).url,/\/v1\/corrections$/);
});
test('opt out removes the moderator secret, assignments and network permission',async()=>{
  const {api,state,requests}=fixture();await api.enable();await api.validateModeratorAdminId(adminId);
  await api.disable();
  assert.equal((await api.moderatorStatus()).hasId,false);
  assert.equal(Object.values(state).includes(adminId),false);
  await assert.rejects(()=>api.contribute(correction()),/disabled/);
  assert.equal(requests.length,1);
});
test('the Save word status distinguishes an authoritative override from a community vote',()=>{
  assert.match(panelCode,/authoritative moderator correction applied to this language pair/);
  assert.match(panelCode,/authoritative:Boolean\(response\.authoritative\)/);
});
