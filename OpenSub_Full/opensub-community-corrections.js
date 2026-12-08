/* OpenSub Full community correction transport. Extension service-worker only. */
(function (scope) {
  'use strict';
  const K = Object.freeze({
    enabled:'opensubCommunityCorrectionsEnabledV1',
    decision:'opensubCommunityCorrectionsChoiceV1',
    endpoint:'opensubCommunityWorkerUrlV1',
    id:'opensubCommunityCorrectionInstallIdV1',
    promotions:'opensubCommunityPromotedMeaningsV1',
    moderatorId:'opensubCommunityModeratorIdV1',
    moderatorPairs:'opensubCommunityModeratorPairsV1'
  });
  // Fixed public service endpoint; private admin credentials are NEVER bundled.
  const DEFAULT_ENDPOINT = 'https://opensub-corrections.opensubfixes.workers.dev';
  const storage = chrome.storage.local;
  const read = keys => storage.get(keys);
  const write = values => storage.set(values);
  const remove = keys => storage.remove(keys);
  const validEndpoint = value => {
    if (typeof value !== 'string') return '';
    try {
      const u = new URL(value.trim());
      if (u.protocol !== 'https:' || !/^[a-z0-9-]+(?:\.[a-z0-9-]+)*\.workers\.dev$/i.test(u.hostname) ||
          u.username || u.password || u.port || (u.pathname !== '/' && u.pathname !== '') || u.search || u.hash) return '';
      return u.origin;
    } catch (_) { return ''; }
  };
  const token = () => Array.from(crypto.getRandomValues(new Uint8Array(16)), b=>b.toString(16).padStart(2,'0')).join('');
  const normalized = value => String(value ?? '').normalize('NFC').trim().replace(/\s+/gu, ' ');
  const ADMIN_ID_RE = /^[A-Za-z0-9_-]{32,128}$/;
  const languageKey = (source,target) => normalized(source).toLowerCase()+'>'+normalized(target).toLowerCase();
  function safeAssignments(rows) {
    if(!Array.isArray(rows)||rows.length>100)throw Error('Invalid moderator permissions response');
    return rows.map(row=>{
      const sourceLanguage=normalized(row?.sourceLanguage).toLowerCase();
      const targetLanguage=normalized(row?.targetLanguage).toLowerCase();
      const permission=normalized(row?.permission);
      if(!/^[a-z]{2,3}(?:-[a-z0-9]{2,8})?$/i.test(sourceLanguage)||
         !/^[a-z]{2,3}(?:-[a-z0-9]{2,8})?$/i.test(targetLanguage)||
         sourceLanguage===targetLanguage||!['Authoritative','Review only'].includes(permission))
        throw Error('Invalid moderator permissions response');
      return {sourceLanguage,targetLanguage,permission};
    });
  }
  async function moderatorStatus() {
    const d=await read([K.moderatorId,K.moderatorPairs]);
    return {hasId:Boolean(d[K.moderatorId]),assignments:safeAssignments(d[K.moderatorPairs]||[])};
  }
  async function validateModeratorAdminId(adminId) {
    const state=await status();
    if(!state.enabled)throw Error('Enable community corrections before activating moderator access');
    if(typeof adminId!=='string'||!ADMIN_ID_RE.test(adminId))
      throw Error('Admin ID must be a unique 32–128 character code from the OpenSub owner');
    let response;
    try{response=await fetch(DEFAULT_ENDPOINT+'/v1/moderators/validate',{
      method:'POST',headers:{'content-type':'application/json'},cache:'no-store',
      body:JSON.stringify({adminId})
    });}catch(_){throw Error('Unable to reach the moderator verification service');}
    if(!response.ok)throw Error('Moderator verification failed (HTTP '+response.status+')');
    const body=await response.json().catch(()=>null);
    if(!body?.ok||!body.valid)throw Error('Admin ID is invalid, revoked, or not assigned to a language pair');
    const assignments=safeAssignments(body.assignments);
    if(!assignments.length)throw Error('Admin ID has no active language-pair assignments');
    await write({[K.moderatorId]:adminId,[K.moderatorPairs]:assignments});
    return {valid:true,assignments}; // Never echo the secret ID back to the settings page.
  }
  async function removeModeratorAdminId() {
    await remove([K.moderatorId,K.moderatorPairs]);
    return {removed:true,hasId:false,assignments:[]};
  }
  function compact(c) {
    if (!c || typeof c !== 'object' || Array.isArray(c)) throw Error('Invalid correction');
    const x = {
      sourceLanguage: normalized(c.sourceLanguage).toLowerCase(),
      targetLanguage: normalized(c.targetLanguage).toLowerCase(),
      word: normalized(c.word), meaning: normalized(c.meaning),
      correctionType: c.correctionType
    };
    if (!/^[a-z]{2,3}(?:-[a-z0-9]{2,8})?$/i.test(x.sourceLanguage) ||
        !/^[a-z]{2,3}(?:-[a-z0-9]{2,8})?$/i.test(x.targetLanguage) ||
        x.sourceLanguage === x.targetLanguage) throw Error('Select valid different languages before contributing');
    if (!['default','context'].includes(x.correctionType)) throw Error('Choose a correction category');
    if (!x.word || x.word.length > 90 || !x.meaning || x.meaning.length > 140 ||
        /[\u0000-\u001f\u007f]/u.test(x.word+x.meaning)) throw Error('Invalid word or meaning');
    if (x.word.toLowerCase() === x.meaning.toLowerCase()) throw Error('The proposed meaning matches the original');
    return x; // Strict allowlist: no URLs, sentences, context, videos, vocabulary collection.
  }
  async function status() {
    const d = await read([K.enabled,K.decision]);
    // Migrate without resetting explicit choices in earlier releases:
    // true = opted in, false = user opted out, absent = undecided.
    const decision = d[K.enabled] === true ? 'opted_in' :
      (d[K.decision] === 'opted_out' || d[K.enabled] === false ? 'opted_out' : 'undecided');
    // No request is made merely by opening the settings or looking up a word.
    return {enabled:d[K.enabled] === true,decision,configured:true,endpoint:DEFAULT_ENDPOINT};
  }
  async function configure(endpoint) {
    // Backwards-compatible message for older settings pages; never allow a
    // different destination to receive word corrections.
    if (validEndpoint(endpoint) !== DEFAULT_ENDPOINT) throw Error('This OpenSub release has a fixed community server address');
    return status();
  }
  async function enable() {
    await write({[K.enabled]:true,[K.decision]:'opted_in'});
    return status();
  }
  async function disable(deleteRemote=false) {
    const d=await read([K.id,K.endpoint]);
    await write({[K.enabled]:false,[K.decision]:'opted_out'}); // persist opt-out before any network request
    // Revoking consent also clears local moderator credentials and cached roles.
    // The Sheet's server-side role assignments remain under the owner's control.
    await remove([K.promotions,K.moderatorId,K.moderatorPairs]);
    if (!deleteRemote) return {disabled:true,deleted:false};
    if (!d[K.id]) return {disabled:true,deleted:true};
    // Migrate safely: a previous build may have accepted another configured
    // destination. Attempt deletion there too rather than orphaning old votes.
    const oldEndpoint=validEndpoint(d[K.endpoint]);
    const endpoints=[DEFAULT_ENDPOINT];
    if (oldEndpoint && oldEndpoint !== DEFAULT_ENDPOINT) endpoints.push(oldEndpoint);
    for (const endpoint of endpoints) {
      let response;
      try {
        response=await fetch(endpoint+'/v1/my-votes',{
          method:'DELETE',headers:{'content-type':'application/json'},cache:'no-store',
          body:JSON.stringify({installationId:d[K.id]})
        });
      } catch (_) {throw Error('Could not reach the correction service to delete contributions. Participation is off; retry while online.');}
      if (!response.ok) throw Error('Vote deletion failed (HTTP '+response.status+'). Participation is off; retry deletion.');
      const body=await response.json().catch(()=>({}));
      if (!body.deleted) throw Error('Vote deletion was not confirmed by the service. Retry.');
    }
    await remove([K.id,K.endpoint]);
    return {disabled:true,deleted:true};
  }
  const PROMOTION_TTL=6*60*60*1000;
  const promotionRefreshes=new Set();
  async function refreshPromotions(source,target) {
    const key=source+'>'+target;
    if(promotionRefreshes.has(key)) return;
    promotionRefreshes.add(key);
    try {
      const ac=new AbortController();
      const timeout=setTimeout(()=>ac.abort(),3500);
      let response;
      try {response=await fetch(DEFAULT_ENDPOINT+'/v1/promotions?source='+encodeURIComponent(source)+'&target='+encodeURIComponent(target),
        {method:'GET',cache:'no-store',signal:ac.signal});} finally {clearTimeout(timeout);}
      if(!response.ok)throw Error('promotion sync HTTP '+response.status);
      const result=await response.json();
      if(!result?.ok||!Array.isArray(result.rows)||result.rows.length>4000)throw Error('invalid promotions response');
      const words={};
      for(const r of result.rows){
        if(typeof r.word!=='string'||typeof r.meaning!=='string'||r.word.length>90||r.meaning.length>140)continue;
        words[normalized(r.word).toLocaleLowerCase('und')]=r.meaning;
      }
      const stored=await read([K.promotions]);
      const cache=stored[K.promotions]||{};
      cache[key]={at:Date.now(),words};
      // Bound the persistent cache: only the newest sixteen language directions.
      const keys=Object.keys(cache).sort((a,b)=>(cache[b]?.at||0)-(cache[a]?.at||0));
      for(const excess of keys.slice(16))delete cache[excess];
      await write({[K.promotions]:cache});
    } catch(e){ /* Offline use continues unaffected; try on a later lookup. */ }
    finally{promotionRefreshes.delete(key);}
  }
  async function getPromotion(word,sourceLanguage,targetLanguage){
    const source=normalized(sourceLanguage).toLowerCase(),target=normalized(targetLanguage).toLowerCase();
    if(!/^[a-z]{2,3}(?:-[a-z0-9]{2,8})?$/i.test(source)||
       !/^[a-z]{2,3}(?:-[a-z0-9]{2,8})?$/i.test(target)||source===target)return '';
    const data=await read([K.enabled,K.promotions]);
    if(!data[K.enabled])return ''; // No network or promotions without explicit opt-in.
    const key=source+'>'+target,entry=data[K.promotions]?.[key];
    if(!entry||Date.now()-entry.at>PROMOTION_TTL){
      // Refresh in background; never block word lookup on a server request.
      refreshPromotions(source,target).catch(()=>{});
    }
    // Once a cached promotion expires, use it until fresh results arrive; this
    // preserves offline operation after a restart while corrections refresh.
    return typeof entry?.words?.[normalized(word).toLocaleLowerCase('und')]==='string'
      ? entry.words[normalized(word).toLocaleLowerCase('und')] : '';
  }
  async function contribute(correction) {
    const c=compact(correction);
    const d=await read([K.enabled,K.id,K.moderatorId,K.moderatorPairs]);
    if (!d[K.enabled]) throw Error('Community contributions are disabled in OpenSub settings');
    const endpoint=DEFAULT_ENDPOINT;
    const installationId=d[K.id]||token();
    if (!d[K.id]) await write({[K.id]:installationId});
    const permission=(d[K.moderatorPairs]||[]).find(row=>
      languageKey(row.sourceLanguage,row.targetLanguage)===languageKey(c.sourceLanguage,c.targetLanguage))?.permission;
    const authoritative=c.correctionType==='default'&&permission==='Authoritative'&&
      typeof d[K.moderatorId]==='string'&&ADMIN_ID_RE.test(d[K.moderatorId]);
    const path=authoritative?'/v1/moderators/corrections':'/v1/corrections';
    // Every authoritative submission includes the code for a fresh server-side
    // scope check. Cached roles are only a UI hint, never an authorization.
    const payload=authoritative?{...c,installationId,adminId:d[K.moderatorId]}:{...c,installationId};
    let response;
    try {response=await fetch(endpoint+path,{
      method:'POST',headers:{'content-type':'application/json'},cache:'no-store',
      body:JSON.stringify(payload)
    });} catch (_) {throw Error('Network unavailable; your correction was not submitted');}
    if (!response.ok) throw Error(response.status===429?'Daily contribution limit reached':'Correction service returned HTTP '+response.status);
    const result=await response.json().catch(()=>({}));
    if (!result.ok || !result.accepted) throw Error('Correction was not accepted by the server');
    return {submitted:true,duplicate:Boolean(result.duplicate),locked:Boolean(result.locked),
      authoritative:Boolean(result.authoritative),
      firstVoteOnly:true,matchingVotes:Number.isInteger(result.matchingVotes)?result.matchingVotes:null};
  }
  scope.OpenSubCommunityCorrections = Object.freeze({status,configure,enable,disable,contribute,getPromotion,
    moderatorStatus,validateModeratorAdminId,removeModeratorAdminId});
})(globalThis);
