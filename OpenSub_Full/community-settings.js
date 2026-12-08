"use strict";
const consent=document.getElementById('consent');
const endpoint=document.getElementById('endpoint');
const erase=document.getElementById('erase');
const statusLine=document.getElementById('status');
const moderatorId=document.getElementById('moderatorId');
const verifyModerator=document.getElementById('verifyModerator');
const removeModerator=document.getElementById('removeModerator');
const moderatorStatusLine=document.getElementById('moderatorStatus');
let busy=false;
const call=async(type,extra={})=>{
  const result=await chrome.runtime.sendMessage({type,...extra});
  if (!result?.ok) throw Error(result?.error||'No response from OpenSub');
  return result;
};
function setBusy(v){
  busy=v;
  consent.disabled=v;erase.disabled=v;
  moderatorId.disabled=v;verifyModerator.disabled=v;removeModerator.disabled=v;
}
async function refreshModerator(){
  const {state}=await call('opensub-community-admin-status');
  if(!state?.hasId){
    moderatorStatusLine.textContent='No moderator ID verified on this device.';
    removeModerator.disabled=true;
    return;
  }
  removeModerator.disabled=busy;
  moderatorStatusLine.textContent='Verified moderator access on this device:\n'+
    (state.assignments||[]).map(row=>
      `${row.sourceLanguage.toUpperCase()} → ${row.targetLanguage.toUpperCase()}: ${row.permission}`).join('\n')+
    '\nPermissions are checked again by Cloudflare on every authoritative correction.';
}
async function refresh(){
  const r=await call('opensub-community-status');
  const x=r.state;
  consent.checked=x.enabled;
  consent.disabled=busy||!x.configured;
  endpoint.value=x.endpoint||'https://opensub-corrections.opensubfixes.workers.dev';
  endpoint.readOnly=true;
  await refreshModerator();
}
consent.addEventListener('change',async()=>{
  if(busy)return;
  setBusy(true);
  try{
    if(consent.checked) {await call('opensub-community-enable');statusLine.textContent='Enabled. Only your deliberate correction submissions leave your browser.';}
    else {await call('opensub-community-disable');statusLine.textContent='Disabled. Previously submitted votes remain until you choose deletion.';}
  }catch(e){statusLine.textContent='Error: '+e.message;}
  finally{setBusy(false);await refresh().catch(e=>{statusLine.textContent=e.message;});}
});
erase.addEventListener('click',async()=>{
  if(busy||!confirm('Disable participation and delete this installation’s previously submitted corrections?'))return;
  setBusy(true);
  try{await call('opensub-community-disable',{deleteRemote:true});statusLine.textContent='Participation disabled. Remote vote deletion confirmed.';}
  catch(e){statusLine.textContent='Deletion needs attention: '+e.message;}
  finally{setBusy(false);await refresh().catch(e=>{statusLine.textContent=e.message;});}
});
verifyModerator.addEventListener('click',async()=>{
  if(busy)return;
  const value=moderatorId.value.trim();
  if(!/^[A-Za-z0-9_-]{32,128}$/.test(value)){
    moderatorStatusLine.textContent='Enter an Admin ID containing 32–128 letters, digits, _ or -.';
    return;
  }
  setBusy(true);
  moderatorStatusLine.textContent='Verifying the ID and assigned language pairs with Cloudflare…';
  try{
    const result=await call('opensub-community-admin-validate',{adminId:value});
    if(!result.state?.valid)throw Error('The server did not confirm moderator access');
    moderatorId.value='';
    moderatorStatusLine.textContent='Admin ID accepted. Permissions saved for this browser.';
    await refreshModerator();
  }catch(e){
    moderatorStatusLine.textContent='Could not verify Admin ID: '+e.message+
      '\nNo new moderator permissions were saved.';
  }finally{setBusy(false);}
});
removeModerator.addEventListener('click',async()=>{
  if(busy)return;
  setBusy(true);
  try{
    await call('opensub-community-admin-remove');
    moderatorId.value='';
    moderatorStatusLine.textContent='Moderator access removed from this browser.';
  }catch(e){moderatorStatusLine.textContent='Removal failed: '+e.message;}
  finally{setBusy(false);await refreshModerator().catch(()=>{});}
});
refresh().catch(e=>statusLine.textContent='Unable to load settings: '+e.message);
