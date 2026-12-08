"use strict";
// Add the REAL store URL only once the Full edition is actually published.
const FULL_EDITION_STORE_URL = '';
const manifest = chrome.runtime.getManifest();
const params = new URLSearchParams(location.search);
const reason = params.get('reason') || 'update';
const previous = params.get('from') || '';
document.getElementById('reasonLabel').textContent = reason === 'install' ? 'Welcome to OpenSub Lite' : 'OpenSub Lite updated';
document.getElementById('versionLabel').textContent = manifest.version_name || `v${manifest.version}`;
document.getElementById('headline').textContent = reason === 'install'
  ? 'Your subtitle overlay extension is ready.'
  : `Updated${previous ? ` from v${previous}` : ''}. Your saved subtitles and settings are preserved.`;
if (/^https:\/\/chromewebstore\.google\.com\/detail\/[a-z0-9_-]+/i.test(FULL_EDITION_STORE_URL)) {
  const a = document.getElementById('fullEditionLink');
  a.href = FULL_EDITION_STORE_URL;
  a.classList.remove('hidden');
  document.getElementById('fullEditionStatus').textContent = 'You can install the separate Full edition using the link below.';
}
const go = name => chrome.tabs.create({ url:chrome.runtime.getURL(name) });
document.getElementById('topLibrary').addEventListener('click',()=>go('library.html'));
document.getElementById('topBackups').addEventListener('click',()=>go('backups.html'));
document.getElementById('openBackups').addEventListener('click',()=>go('backups.html'));
document.getElementById('checkUpdate').addEventListener('click',async()=>{
  const button=document.getElementById('checkUpdate'),status=document.getElementById('updateStatus');
  button.disabled=true;status.textContent='Checking Chrome Web Store…';
  try {
    const result=await chrome.runtime.requestUpdateCheck();
    status.textContent=result?.status==='update_available' ? `Chrome has downloaded update ${result.version||''}.`
      : result?.status==='throttled' ? 'Chrome recently checked for an update.' : 'No newer store update reported.';
  } catch(error) {status.textContent=`Update check unavailable for this installation: ${error?.message||error}`;}
  finally {button.disabled=false;}
});
