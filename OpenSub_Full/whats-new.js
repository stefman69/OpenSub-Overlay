"use strict";
const BACKUP_STATE_KEYS=['openSubLibrary','openSubVocabulary','openSubGlobal','openSubSiteTiming','openSubPlutoBindings','openSubRollingBindings','openSubLearningSettings','openSubVoiceSettings'];
const BACKUP_SETTINGS_KEY='openSubBackupSettings';
const BACKUP_DB_NAME='opensub-device-backup',BACKUP_DB_STORE='handles',BACKUP_HANDLE_KEY='backup-directory',BACKUP_FILENAME='OpenSub-Overlay-auto-backup.json';
const manifest=chrome.runtime.getManifest();
const params=new URLSearchParams(location.search),reason=params.get('reason')||'update',from=params.get('from')||'';
document.getElementById('versionLabel').textContent=manifest.version_name||'1.0';
document.getElementById('reasonLabel').textContent=reason==='install'?'Welcome to OpenSub Overlay':'OpenSub Overlay updated';
document.getElementById('headline').textContent=reason==='install'?'Your subtitle and language-learning workspace is ready.':`Updated${from?` from v${from}`:''}. Your saved extension data is kept in place.`;
const openPage=name=>location.assign(chrome.runtime.getURL(name));
document.getElementById('topLibrary').addEventListener('click',()=>openPage('library.html'));
document.getElementById('topPractice').addEventListener('click',()=>openPage('vocab.html'));
document.getElementById('topBackups').addEventListener('click',()=>openPage('backups.html'));
document.getElementById('openBackups').addEventListener('click',()=>openPage('backups.html'));
function openBackupDb(){return new Promise((resolve,reject)=>{const req=indexedDB.open(BACKUP_DB_NAME,1);req.onupgradeneeded=()=>{if(!req.result.objectStoreNames.contains(BACKUP_DB_STORE))req.result.createObjectStore(BACKUP_DB_STORE)};req.onsuccess=()=>resolve(req.result);req.onerror=()=>reject(req.error);});}
async function saveHandle(h){const db=await openBackupDb();await new Promise((resolve,reject)=>{const tx=db.transaction(BACKUP_DB_STORE,'readwrite');tx.objectStore(BACKUP_DB_STORE).put(h,BACKUP_HANDLE_KEY);tx.oncomplete=resolve;tx.onerror=()=>reject(tx.error)});db.close();}
async function loadHandle(){const db=await openBackupDb();return new Promise((resolve,reject)=>{const tx=db.transaction(BACKUP_DB_STORE,'readonly');const req=tx.objectStore(BACKUP_DB_STORE).get(BACKUP_HANDLE_KEY);req.onsuccess=()=>resolve(req.result||null);req.onerror=()=>reject(req.error);tx.oncomplete=()=>db.close();});}
async function handlePermission(handle){try{return (await handle.queryPermission({mode:'readwrite'}))==='granted';}catch(_){return false;}}

async function restorePayload(payload){const restored=payload?.data&&typeof payload.data==='object'?Object.fromEntries(BACKUP_STATE_KEYS.filter(k=>Object.prototype.hasOwnProperty.call(payload.data,k)).map(k=>[k,payload.data[k]])):{openSubLibrary:payload?.library||{},openSubVocabulary:payload?.vocabulary||{}};if(!restored.openSubLibrary&&!restored.openSubVocabulary)throw new Error('Invalid OpenSub backup.');await chrome.storage.local.set(restored);}
async function findBackupInFolder(){if(!window.showDirectoryPicker)throw new Error('Folder scanning is unavailable in this Chrome build. Use Restore backup file instead.');const picked=await window.showDirectoryPicker({startIn:'documents',mode:'readwrite'});const candidates=[picked];if(String(picked.name||'').toLowerCase()!=='opensub overlay'){try{candidates.unshift(await picked.getDirectoryHandle('OpenSub Overlay',{create:false}));}catch(_){}}
  let folder=null,fileHandle=null;for(const dir of candidates){try{fileHandle=await dir.getFileHandle(BACKUP_FILENAME);folder=dir;break;}catch(_){}}if(!fileHandle)throw new Error(`No ${BACKUP_FILENAME} was found in the selected folder or its OpenSub Overlay subfolder.`);const file=await fileHandle.getFile();const payload=JSON.parse(await file.text());const when=new Date(payload.exportedAt||file.lastModified).toLocaleString();if(!confirm(`OpenSub found a backup from ${when}. Restore it now?`))return;await restorePayload(payload);await saveHandle(folder);const current=(await chrome.storage.local.get(BACKUP_SETTINGS_KEY))[BACKUP_SETTINGS_KEY]||{};await chrome.storage.local.set({[BACKUP_SETTINGS_KEY]:{...current,autoBackupEnabled:true,folderName:folder.name||'OpenSub Overlay',lastBackupError:''}});document.getElementById('restoreStatus').textContent='Backup restored and this folder is now used for automatic device backup.';}
async function tryAutoRestoreAuthorizedBackup(){
  if(reason!=='install') return;
  const status=document.getElementById('restoreStatus');
  try{
    const local=await chrome.storage.local.get(['openSubLibrary','openSubVocabulary']);
    const hasLocal=Object.keys(local.openSubLibrary||{}).length||Object.keys(local.openSubVocabulary||{}).length;
    if(hasLocal) return;
    const handle=await loadHandle();
    if(!handle||!await handlePermission(handle)) return;
    let fileHandle;try{fileHandle=await handle.getFileHandle(BACKUP_FILENAME);}catch(_){return;}
    const file=await fileHandle.getFile();const payload=JSON.parse(await file.text());
    await restorePayload(payload);
    status.textContent=`Restored your previously authorized device backup automatically (${new Date(payload.exportedAt||file.lastModified).toLocaleString()}).`;
  }catch(error){status.textContent=`An authorized backup was found but could not be restored automatically: ${error?.message||error}`;}
}
tryAutoRestoreAuthorizedBackup();

document.getElementById('findBackupFolder').addEventListener('click',async()=>{const s=document.getElementById('restoreStatus');s.textContent='Choose Documents, OpenSub Overlay, or the folder containing your backup…';try{await findBackupInFolder();}catch(error){if(error?.name==='AbortError')s.textContent='Backup search cancelled.';else s.textContent=`Restore failed: ${error?.message||error}`;}});
document.getElementById('restoreBackup').addEventListener('change',async event=>{const file=event.target.files?.[0];if(!file)return;const status=document.getElementById('restoreStatus');status.textContent='Restoring backup…';try{await restorePayload(JSON.parse(await file.text()));status.textContent='Backup restored. OpenSub will use the restored subtitles, words, progress, and settings immediately.';}catch(error){status.textContent=`Restore failed: ${error?.message||error}`;}finally{event.target.value='';}});
document.getElementById('checkUpdate').addEventListener('click',async()=>{const button=document.getElementById('checkUpdate'),status=document.getElementById('updateStatus');button.disabled=true;status.textContent='Checking Chrome’s extension update service…';try{const result=await chrome.runtime.requestUpdateCheck();if(result?.status==='update_available')status.textContent=`Update ${result.version||''} downloaded. Chrome will install it when the extension goes idle.`;else if(result?.status==='throttled')status.textContent='Chrome recently checked already; the update service throttled this request.';else status.textContent='No newer Chrome Web Store version is currently available.';}catch(error){status.textContent=`Update check unavailable: ${error?.message||error}. Unpacked development builds must be updated manually.`;}finally{button.disabled=false;}});
