"use strict";
const LIBRARY_KEY='openSubLibrary';
const VOCAB_KEY='openSubVocabulary';
const BACKUP_SETTINGS_KEY='openSubBackupSettings';
const BACKUP_STATE_KEYS=['openSubLibrary','openSubVocabulary','openSubGlobal','openSubSiteTiming','openSubPlutoBindings','openSubRollingBindings','openSubLearningSettings','openSubVoiceSettings'];
const BACKUP_DB_NAME='opensub-device-backup';
const BACKUP_DB_STORE='handles';
const BACKUP_HANDLE_KEY='backup-directory';
const BACKUP_FILENAME='OpenSub-Overlay-auto-backup.json';
let backupSettings={autoBackupEnabled:false,lastBackupAt:'',lastBackupReason:'',lastBackupError:'',folderName:''};

function openPage(name){location.assign(chrome.runtime.getURL(name));}
document.getElementById('openLibrary').addEventListener('click',()=>openPage('library.html'));
document.getElementById('openPractice').addEventListener('click',()=>openPage('vocab.html'));
document.getElementById('openCommunity').addEventListener('click',()=>openPage('community-settings.html'));

function openBackupDb(){return new Promise((resolve,reject)=>{const req=indexedDB.open(BACKUP_DB_NAME,1);req.onupgradeneeded=()=>{if(!req.result.objectStoreNames.contains(BACKUP_DB_STORE))req.result.createObjectStore(BACKUP_DB_STORE);};req.onsuccess=()=>resolve(req.result);req.onerror=()=>reject(req.error);});}
async function backupHandleGet(){const db=await openBackupDb();return new Promise((resolve,reject)=>{const tx=db.transaction(BACKUP_DB_STORE,'readonly');const req=tx.objectStore(BACKUP_DB_STORE).get(BACKUP_HANDLE_KEY);req.onsuccess=()=>resolve(req.result||null);req.onerror=()=>reject(req.error);tx.oncomplete=()=>db.close();});}
async function backupHandleSet(handle){const db=await openBackupDb();await new Promise((resolve,reject)=>{const tx=db.transaction(BACKUP_DB_STORE,'readwrite');tx.objectStore(BACKUP_DB_STORE).put(handle,BACKUP_HANDLE_KEY);tx.oncomplete=resolve;tx.onerror=()=>reject(tx.error);});db.close();}
async function folderPermission(handle,request=false){if(!handle)return false;try{if((await handle.queryPermission({mode:'readwrite'}))==='granted')return true;if(request&&(await handle.requestPermission({mode:'readwrite'}))==='granted')return true;}catch(_){}return false;}
async function openSubBackupFolderFromRoot(root,{create=true}={}){if(!root)return null;if(String(root.name||'').trim().toLowerCase()==='opensub overlay')return root;return root.getDirectoryHandle('OpenSub Overlay',{create});}
async function chooseBackupLocation(){
  if(!window.showDirectoryPicker)throw new Error('This Chrome build does not expose folder access here. Use Export backup instead.');
  // Chrome requires one user gesture to grant filesystem access. Starting in Documents means
  // the user can simply choose Documents; OpenSub creates the child folder automatically.
  const root=await window.showDirectoryPicker({id:'opensub-device-backup',startIn:'documents',mode:'readwrite'});
  const folder=await openSubBackupFolderFromRoot(root,{create:true});
  await backupHandleSet(folder);
  backupSettings.folderName=folder.name||'OpenSub Overlay';
  backupSettings.lastBackupError='';
  await chrome.storage.local.set({[BACKUP_SETTINGS_KEY]:backupSettings});
  return folder;
}

function makeBackupPayload(data){return{format:'opensub-overlay-backup',backupVersion:4,extensionVersion:chrome.runtime.getManifest().version,exportedAt:new Date().toISOString(),data,library:data[LIBRARY_KEY]||{},vocabulary:data[VOCAB_KEY]||{}};}
async function restorePayload(payload){const restored=payload?.data&&typeof payload.data==='object'?Object.fromEntries(BACKUP_STATE_KEYS.filter(k=>Object.prototype.hasOwnProperty.call(payload.data,k)).map(k=>[k,payload.data[k]])):{[LIBRARY_KEY]:payload?.library||{},[VOCAB_KEY]:payload?.vocabulary||{}};if(!restored[LIBRARY_KEY]&&!restored[VOCAB_KEY])throw new Error('Invalid OpenSub backup.');await chrome.storage.local.set(restored);}
function downloadText(text,name){const blob=new Blob([text],{type:'application/json;charset=utf-8'});const url=URL.createObjectURL(blob);const a=document.createElement('a');a.href=url;a.download=name;a.click();setTimeout(()=>URL.revokeObjectURL(url),1500);}
async function restoreFromFolder(){let folder=await backupHandleGet();if(!folder||!await folderPermission(folder,true))folder=await chooseBackupLocation();let fileHandle;try{fileHandle=await folder.getFileHandle(BACKUP_FILENAME);}catch(_){throw new Error(`No ${BACKUP_FILENAME} was found in ${folder.name}.`);}const file=await fileHandle.getFile();const payload=JSON.parse(await file.text());const when=new Date(payload.exportedAt||file.lastModified).toLocaleString();if(!confirm(`Restore OpenSub backup from ${when}? Current OpenSub data will be replaced.`))return false;await restorePayload(payload);return true;}
function formatBackupTime(value){const ms=Date.parse(String(value||''));return Number.isFinite(ms)?`Last backup: ${new Date(ms).toLocaleString()}`:'No automatic backup yet.';}

async function refreshBackupStatus(){
  const local=await chrome.storage.local.get(BACKUP_SETTINGS_KEY);backupSettings={...backupSettings,...(local[BACKUP_SETTINGS_KEY]||{})};
  const handle=await backupHandleGet().catch(()=>null);const permitted=handle?await folderPermission(handle,false):false;
  const folder=document.getElementById('backupFolder');
  folder.textContent=handle?`Backup folder: ${handle.name}${permitted?'':' · Chrome needs this folder re-authorized'}`:'No backup location selected. Enable backups and choose Documents; OpenSub creates its own subfolder automatically.';
  const status=document.getElementById('backupStatus');status.classList.toggle('error',Boolean(backupSettings.lastBackupError));status.textContent=backupSettings.lastBackupError?`${formatBackupTime(backupSettings.lastBackupAt)} · ${backupSettings.lastBackupError}`:`${formatBackupTime(backupSettings.lastBackupAt)}${backupSettings.autoBackupEnabled?' · Automatic backup enabled.':' · Automatic backup off.'}`;
  document.getElementById('enableBackups').textContent=backupSettings.autoBackupEnabled?'Disable backups':'Enable backups';
}

async function enableBackups(){
  if(backupSettings.autoBackupEnabled){backupSettings.autoBackupEnabled=false;await chrome.storage.local.set({[BACKUP_SETTINGS_KEY]:backupSettings});await refreshBackupStatus();return;}
  let folder=await backupHandleGet();
  if(!folder||!await folderPermission(folder,true))folder=await chooseBackupLocation();
  backupSettings.autoBackupEnabled=true;backupSettings.folderName=folder.name||'OpenSub Overlay';backupSettings.lastBackupError='';
  await chrome.storage.local.set({[BACKUP_SETTINGS_KEY]:backupSettings});
  const result=await chrome.runtime.sendMessage({type:'opensub-backup-now',reason:'auto-backup-enabled'});
  if(!result?.ok)throw new Error(result?.error||'Initial backup failed.');
  await refreshBackupStatus();
}

document.getElementById('enableBackups').addEventListener('click',async()=>{const b=document.getElementById('enableBackups');b.disabled=true;try{await enableBackups();}catch(error){if(error?.name!=='AbortError')alert(`Could not enable backups: ${error.message}`);}finally{b.disabled=false;await refreshBackupStatus();}});
document.getElementById('changeBackupFolder').addEventListener('click',async()=>{try{await chooseBackupLocation();await refreshBackupStatus();}catch(error){if(error?.name!=='AbortError')alert(`Could not choose backup location: ${error.message}`);}});
document.getElementById('backupNow').addEventListener('click',async()=>{const b=document.getElementById('backupNow');b.disabled=true;b.textContent='Backing up…';try{let h=await backupHandleGet();if(!h||!await folderPermission(h,true))h=await chooseBackupLocation();const r=await chrome.runtime.sendMessage({type:'opensub-backup-now',reason:'manual'});if(!r?.ok)throw new Error(r?.error||'Backup failed.');}catch(error){if(error?.name!=='AbortError')alert(`Backup failed: ${error.message}`);}finally{b.disabled=false;b.textContent='Back up now';await refreshBackupStatus();}});
document.getElementById('restoreFolderBackup').addEventListener('click',async()=>{try{if(await restoreFromFolder()){await refreshBackupStatus();document.getElementById('manualStatus').textContent='Device backup restored.';}}catch(error){if(error?.name!=='AbortError')document.getElementById('manualStatus').textContent=`Restore failed: ${error.message}`;}});
document.getElementById('exportBackup').addEventListener('click',async()=>{const data=await chrome.storage.local.get(BACKUP_STATE_KEYS);downloadText(JSON.stringify(makeBackupPayload(data),null,2),'OpenSub-Overlay-backup.json');document.getElementById('manualStatus').textContent='Manual backup exported.';});
document.getElementById('importBackup').addEventListener('change',async e=>{const file=e.target.files?.[0];if(!file)return;const status=document.getElementById('manualStatus');status.textContent='Importing backup…';try{await restorePayload(JSON.parse(await file.text()));status.textContent='Backup imported. OpenSub will use the restored subtitles, words, progress, and settings immediately.';}catch(error){status.textContent=`Could not import backup: ${error.message}`;}finally{e.target.value='';}});

refreshBackupStatus();
