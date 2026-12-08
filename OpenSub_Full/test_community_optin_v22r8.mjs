import assert from 'node:assert/strict';
import test from 'node:test';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';

const content = readFileSync(new URL('./content.js', import.meta.url), 'utf8');
const first = content.indexOf('    const consentCards = [');
const last = content.indexOf('    const eligibleCorrection = () => {',first);
assert.ok(first >= 0 && last > first,'actual consent change handlers are available');
const consentCode = content.slice(first,last) + '\n({chooseCommunityParticipation})';

function fakeConsent(responseFor, timeout=(callback)=>callback(), configured=true) {
  const events = [];
  const listeners = new Map();
  const style=()=>({values:new Map(),setProperty(name,value){this.values.set(name,value)},
    getPropertyValue(name){return this.values.get(name)||''}});
  const label=()=>({style:style(),children:[],appendChild(child){this.children.push(child)}});
  const checkbox = name => ({checked:false,disabled:false,label:label(),
    closest(selector){assert.equal(selector,'label');return this.label},
    addEventListener(type,handler){listeners.set(name+':'+type,handler)}});
  const optInCheckbox=checkbox('in'),optOutCheckbox=checkbox('out');
  const classes = () => ({hidden:false,add(name){if(name==='hidden')this.hidden=true},
    remove(name){if(name==='hidden')this.hidden=false},toggle(name,add){if(name==='hidden')this.hidden=add}});
  const intro={classList:classes()};
  const communityActions={classList:classes()};
  const state={textContent:'',classList:classes()};
  const optInMessage={textContent:''};
  const panel={isConnected:true,_opensubCommunityEnabled:false,
    _opensubCommunityDecision:'undecided',_opensubCommunityOfferDismissed:false,
    _opensubCommunityConfigured:configured,
    updated:0,_opensubUpdateContribute(){this.updated++},
    querySelector(selector){assert.equal(selector,'.opensub-vocab-state');return state}};
  const safeRuntimeSendMessage=async message=>{
    events.push(message.type);
    return await responseFor(message.type,message);
  };
  const consent=runInNewContext(consentCode,{
    panel,optInCheckbox,optOutCheckbox,optInMessage,intro,communityActions,
    safeRuntimeSendMessage,setTimeout:timeout,
    document:{createElement(){return {style:style(),textContent:'',
      setAttribute(){}}}}
  });
  return {consent,events,checkboxes:{optInCheckbox,optOutCheckbox},
    panel,intro,communityActions,state,optInMessage,listeners};
}

test('opt-in accepts successful enable action without requiring a separate status payload',async()=>{
  const mock=fakeConsent(type=>{
    assert.equal(type,'opensub-community-enable');
    return {ok:true,enabled:true};
  });
  await mock.consent.chooseCommunityParticipation('opted_in');
  assert.deepEqual(mock.events,['opensub-community-enable']);
  assert.equal(mock.panel._opensubCommunityEnabled,true);
  assert.equal(mock.panel._opensubCommunityDecision,'opted_in');
  assert.equal(mock.intro.classList.hidden,true);
  assert.equal(mock.checkboxes.optInCheckbox.checked,true);
  assert.equal(mock.checkboxes.optInCheckbox.disabled,false);
  assert.equal(mock.checkboxes.optOutCheckbox.checked,false);
  assert.equal(mock.communityActions.classList.hidden,false);
  assert.equal(mock.checkboxes.optInCheckbox.label.style.getPropertyValue('border-color'),'#ff5966');
  assert.equal(mock.checkboxes.optInCheckbox.label.children[0].textContent,'✓ Selected');
  assert.equal(mock.checkboxes.optInCheckbox.label.children[0].style.getPropertyValue('display'),'inline-flex');
  assert.match(mock.state.textContent,/Opted in/);
  assert.equal(mock.panel.updated,1);
});

test('opt-in works with state-bearing acknowledgements as well',async()=>{
  const mock=fakeConsent(type=>{
    assert.equal(type,'opensub-community-enable');return {ok:true,state:{enabled:true}};
  });
  await mock.consent.chooseCommunityParticipation('opted_in');
  assert.equal(mock.panel._opensubCommunityEnabled,true);
  assert.equal(mock.intro.classList.hidden,true);
});

test('a first-time Yes configures the real Worker endpoint before enabling',async()=>{
  const mock=fakeConsent((type,message)=>{
    if(type==='opensub-community-configure'){
      assert.equal(message.endpoint,'https://opensub-corrections.opensubfixes.workers.dev');
      return {ok:true,state:{configured:true,enabled:false}};
    }
    assert.equal(type,'opensub-community-enable');
    return {ok:true,state:{configured:true,enabled:true}};
  },undefined,false);
  await mock.consent.chooseCommunityParticipation('opted_in');
  assert.deepEqual(mock.events,['opensub-community-configure','opensub-community-enable']);
  assert.equal(mock.panel._opensubCommunityConfigured,true);
  assert.equal(mock.panel._opensubCommunityEnabled,true);
  assert.equal(mock.intro.classList.hidden,true);
});

test('failed configuration does not fake opt-in or attempt enable',async()=>{
  const mock=fakeConsent(type=>{
    assert.equal(type,'opensub-community-configure');
    return {ok:false,error:'Unable to save community URL'};
  },undefined,false);
  await mock.consent.chooseCommunityParticipation('opted_in');
  assert.deepEqual(mock.events,['opensub-community-configure']);
  assert.equal(mock.panel._opensubCommunityEnabled,false);
  assert.equal(mock.intro.classList.hidden,false);
  assert.match(mock.optInMessage.textContent,/Unable to save community URL/);
});

test('rejected opt-in stays visible and unchecked instead of claiming participation',async()=>{
  const mock=fakeConsent(type=>{
    assert.equal(type,'opensub-community-enable');return {ok:false,error:'Storage failed'};
  });
  await mock.consent.chooseCommunityParticipation('opted_in');
  assert.equal(mock.panel._opensubCommunityEnabled,false);
  assert.equal(mock.panel._opensubCommunityDecision,'undecided');
  assert.equal(mock.intro.classList.hidden,false);
  assert.equal(mock.checkboxes.optInCheckbox.checked,false);
  assert.equal(mock.checkboxes.optInCheckbox.label.children[0].style.getPropertyValue('display'),'none');
  assert.match(mock.optInMessage.textContent,/Could not save choice/);
});

test('explicit backend enabled:false is never treated as a successful opt-in',async()=>{
  const mock=fakeConsent(()=>({ok:true,state:{enabled:false}}));
  await mock.consent.chooseCommunityParticipation('opted_in');
  assert.equal(mock.panel._opensubCommunityEnabled,false);
  assert.equal(mock.intro.classList.hidden,false);
  assert.equal(mock.checkboxes.optInCheckbox.checked,false);
});

test('opt-out remains on its existing one-request confirmation path',async()=>{
  const mock=fakeConsent(type=>{
    assert.equal(type,'opensub-community-disable');
    return {ok:true,disabled:true};
  });
  await mock.consent.chooseCommunityParticipation('opted_out');
  assert.deepEqual(mock.events,['opensub-community-disable']);
  assert.equal(mock.panel._opensubCommunityDecision,'opted_out');
  assert.equal(mock.panel._opensubCommunityEnabled,false);
  assert.equal(mock.intro.classList.hidden,true);
  assert.equal(mock.checkboxes.optOutCheckbox.checked,true);
});

test('simultaneous checkbox clicks cannot race two preference writes',async()=>{
  let release;
  const pending=new Promise(resolve=>release=resolve);
  const mock=fakeConsent(async type=>{assert.equal(type,'opensub-community-enable');return await pending});
  const first=mock.consent.chooseCommunityParticipation('opted_in');
  await mock.consent.chooseCommunityParticipation('opted_out');
  assert.deepEqual(mock.events,['opensub-community-enable']);
  release({ok:true,state:{enabled:true}});
  await first;
  assert.deepEqual(mock.events,['opensub-community-enable']);
  assert.equal(mock.panel._opensubCommunityDecision,'opted_in');
});

test('selected card remains visibly checked until the 850ms confirmation pause finishes',async()=>{
  let finishPause=null;
  const delays=[];
  const mock=fakeConsent(()=>({ok:true,state:{enabled:true}}), (callback,ms)=>{
    delays.push(ms);finishPause=callback;
  });
  const pending=mock.consent.chooseCommunityParticipation('opted_in');
  assert.equal(mock.checkboxes.optInCheckbox.checked,true);
  assert.equal(mock.checkboxes.optInCheckbox.label.children[0].style.getPropertyValue('display'),'inline-flex');
  assert.equal(mock.intro.classList.hidden,false);
  await new Promise(resolve=>setImmediate(resolve));
  assert.ok(finishPause);
  assert.ok(delays[0]>0 && delays[0]<=850);
  assert.equal(mock.intro.classList.hidden,false);
  finishPause();
  await pending;
  assert.equal(mock.intro.classList.hidden,true);
});

test('failed opt-in also holds its visible check before displaying an error',async()=>{
  let finishPause=null;
  const mock=fakeConsent(()=>({ok:false,error:'Not ready'}),(callback)=>{finishPause=callback});
  const pending=mock.consent.chooseCommunityParticipation('opted_in');
  await new Promise(resolve=>setImmediate(resolve));
  assert.ok(finishPause);
  assert.equal(mock.checkboxes.optInCheckbox.checked,true);
  assert.equal(mock.checkboxes.optInCheckbox.label.children[0].style.getPropertyValue('display'),'inline-flex');
  assert.equal(mock.intro.classList.hidden,false);
  finishPause();
  await pending;
  assert.equal(mock.checkboxes.optInCheckbox.checked,false);
  assert.match(mock.optInMessage.textContent,/Not ready/);
});

test('choosing an alternate requests consent even if the dictionary lacks standardMeaning',()=>{
  assert.match(content,/panel\._opensubAlternateChoiceMade\s*=\s*true/);
  assert.match(content,/panel\._opensubCorrectionEligible\?\.\(\) \|\| panel\._opensubAlternateChoiceMade/);
  assert.match(content,/panel\._opensubLookupUserEdited = false;\s*panel\._opensubAlternateChoiceMade = false;/);
});
