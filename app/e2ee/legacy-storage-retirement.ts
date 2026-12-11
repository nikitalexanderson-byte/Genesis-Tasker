import {E2eeDeviceDocument} from './device-document.ts';
import type {UnlockedWebDevice} from './device-vault.ts';
import {exactKeys,assertTechnical} from './keys.ts';
import {encodeE2eeBytes} from './envelope.ts';

export const LEGACY_STORAGE_INDEX='legacy-storage-retirement-v1';
export const LEGACY_STORAGE_ORIGINAL_PREFIX='legacy-storage-original:';
export const LEGACY_STORAGE_CAPTURE_PREFIX='legacy-storage-capture:';
type Capture={format:'genesis-legacy-storage-capture-v1';ownerId:string;scopeId:string;migrationId:string;entries:{id:string;live:boolean}[]};
type Original={format:'genesis-legacy-storage-original-v1';ownerId:string;store:'localStorage';key:string;raw:string;execution:'history-only'};
type Index={format:'genesis-legacy-storage-retirement-v1';ownerId:string;entries:{key:string;originals:string[];retiredBy:string|null}[]};
type ReadStorage=Pick<Storage,'length'|'key'|'getItem'>;
const encoder=new TextEncoder(),MAX_KEYS=10000,MAX_RAW=64*1024*1024,MAX_TOTAL=512*1024*1024;
const captures=new Map<string,LegacyStorageRetirement>();
function invalid():never{throw new Error('E2EE_LEGACY_STORAGE_CORRUPT');}
export function validateLegacyStorageCapture(input:unknown,ownerId:string,documentId:string):Capture{
 exactKeys(input,['format','ownerId','scopeId','migrationId','entries']);
 assertTechnical(input.scopeId);assertTechnical(input.migrationId);
 if(input.format!=='genesis-legacy-storage-capture-v1'||input.ownerId!==ownerId||documentId!==LEGACY_STORAGE_CAPTURE_PREFIX+input.migrationId
    ||!Array.isArray(input.entries)||input.entries.length>MAX_KEYS)invalid();
 const ids=new Set<string>();
 for(const entry of input.entries){
  exactKeys(entry,['id','live']);
  if(typeof entry.id!=='string'||!/^legacy-storage-original:[A-Za-z0-9_-]{43}$/.test(entry.id)||typeof entry.live!=='boolean'||ids.has(entry.id))invalid();
  ids.add(entry.id);
 }
 return input as Capture;
}
export function validateLegacyStorageOriginal(input:unknown,ownerId:string):Original{
 exactKeys(input,['format','ownerId','store','key','raw','execution']);
 if(input.format!=='genesis-legacy-storage-original-v1'||input.ownerId!==ownerId||input.store!=='localStorage'||input.execution!=='history-only'
  ||typeof input.key!=='string'||!input.key||input.key.length>4096||typeof input.raw!=='string'||input.raw.length>MAX_RAW)invalid();
 return input as Original;
}
export function validateLegacyStorageIndex(input:unknown,ownerId:string):Index{
 exactKeys(input,['format','ownerId','entries']);
 if(input.format!=='genesis-legacy-storage-retirement-v1'||input.ownerId!==ownerId||!Array.isArray(input.entries)||input.entries.length>MAX_KEYS)invalid();
 const keys=new Set<string>(),ids=new Set<string>();
 for(const row of input.entries){exactKeys(row,['key','originals','retiredBy']);if(row.retiredBy!==null)assertTechnical(row.retiredBy);
  if(typeof row.key!=='string'||!row.key||row.key.length>4096||keys.has(row.key)||!Array.isArray(row.originals)||!row.originals.length)invalid();keys.add(row.key);
  for(const id of row.originals){if(typeof id!=='string'||!/^legacy-storage-original:[A-Za-z0-9_-]{43}$/.test(id)||ids.has(id)||ids.size>=MAX_KEYS)invalid();ids.add(id);}
 }
 return input as Index;
}
export async function legacyStorageOriginalId(value:Original){
 const bytes=encoder.encode(JSON.stringify(value));try{return LEGACY_STORAGE_ORIGINAL_PREFIX+encodeE2eeBytes(new Uint8Array(await crypto.subtle.digest('SHA-256',bytes)));}finally{bytes.fill(0);}
}
/** This port is available only to the current migration's owner-bound readers.
 * Normal product reads never regain access to legacy values or commands. */
export function migrationSourceStorage(ownerId:string):ReadStorage{
 const capture=captures.get(ownerId);return capture?capture.storage:localStorage;
}
/** Later shared transfers open only the key already sealed by the owner's
 * migration. Ordinary storage cannot supply a replacement for that key. */
export function retiredMigrationWorkspaceKey(ownerId:string,scopeId:string):string|null{
 return captures.get(ownerId)?.workspaceKey(scopeId)??null;
}
export class LegacyStorageRetirement{
 #closed=false;#index:Index;#serial:number|null=null;#captured=new Map<string,{raw:string;live:string|null}>();#previous=new Map<string,string>();#removed=new Set<string>();
 readonly storage:ReadStorage;
 private constructor(readonly device:UnlockedWebDevice,private readonly physical:Storage,private readonly current:()=>void,private readonly scopeId:string){
  assertTechnical(scopeId);
  this.#index={format:'genesis-legacy-storage-retirement-v1',ownerId:device.ownerId,entries:[]};
  const keys=()=>this.#keys();
  this.storage={get length(){return keys().length;},key:index=>keys()[index]??null,getItem:key=>this.#read(key)};
 }
 #check(){if(this.#closed)throw new Error('E2EE_UNLOCK_REQUIRED');this.current();this.device.requireOpen();}
 workspaceKey(scopeId:string){
  this.#check();
  if(scopeId!==this.scopeId)throw new Error('E2EE_SCOPE_BINDING_MISMATCH');
  const raw=this.#previous.get(`genesis-workspace-device-key-v2:${this.device.ownerId}`);
  if(raw===undefined)return null;
  if(raw.length>256)invalid();
  let value:unknown;
  try{value=JSON.parse(raw);}catch{invalid();}
  exactKeys(value,['key','recoveryCode']);
  if(typeof value.key!=='string'||!/^[A-Za-z0-9+/]{43}=$/.test(value.key))invalid();
  return value.key;
 }
 #keys(){this.#check();const keys=new Set(this.#previous.keys());for(let index=0;index<this.physical.length;index++){const key=this.physical.key(index);if(key!==null)keys.add(key);}return [...keys];}
 #read(key:string){
  this.#check();const live=this.physical.getItem(key),raw=live??this.#previous.get(key)??null;
  // The ordinary profile needs its existing validated public projection, not
  // deletion. retainEncryptedUserCache handles it separately before commit.
  if(raw!==null&&key!=='genesis-last-user-v2'){
   const prior=this.#captured.get(key);if(prior&&prior.raw!==raw)throw new Error('E2EE_SOURCE_CHANGED');
   if(!prior){if(this.#captured.size>=MAX_KEYS)throw new Error('E2EE_SOURCE_TOO_LARGE');this.#captured.set(key,{raw,live});}
  }
  return raw;
 }
 static async open(device:UnlockedWebDevice,physical:Storage,current:()=>void,bind=true,scopeId='retirement:resume'){
  current();device.requireOpen();if(bind&&captures.has(device.ownerId))throw new Error('E2EE_MIGRATION_BUSY');
  const value=new LegacyStorageRetirement(device,physical,current,scopeId);
  try{
   const saved=await value.#document().load();value.#check();
   if(saved){value.#index=saved.value;value.#serial=saved.serial;let size=0;
    for(const row of saved.value.entries){
     const id=row.originals.at(-1)!,original=await value.#original(id).load();value.#check();
     if(!original||original.value.key!==row.key||await legacyStorageOriginalId(original.value)!==id)invalid();value.#check();
     size+=encoder.encode(original.value.raw).length;if(size>MAX_TOTAL)throw new Error('E2EE_SOURCE_TOO_LARGE');
     // A cancelled scope restored its originals to the ordinary store. Its
     // history must not resurrect a subsequently removed or replaced value.
     if(row.retiredBy!==null)value.#previous.set(row.key,original.value.raw);
    }
   }
   if(bind)captures.set(device.ownerId,value);return value;
  }catch(error){value.close();throw error;}
 }
 #document(){return new E2eeDeviceDocument(this.device,LEGACY_STORAGE_INDEX,input=>validateLegacyStorageIndex(input,this.device.ownerId),()=>this.#check());}
 #original(id:string){assertTechnical(id);return new E2eeDeviceDocument(this.device,id,input=>validateLegacyStorageOriginal(input,this.device.ownerId),()=>this.#check());}
 #captureDocument(migrationId:string){
  assertTechnical(migrationId);const id=LEGACY_STORAGE_CAPTURE_PREFIX+migrationId;
  return new E2eeDeviceDocument(this.device,id,input=>validateLegacyStorageCapture(input,this.device.ownerId,id),()=>this.#check());
 }
 async #sealOriginal(key:string,raw:string){
  const original:Original={format:'genesis-legacy-storage-original-v1',ownerId:this.device.ownerId,store:'localStorage',key,raw,execution:'history-only'};
  const id=await legacyStorageOriginalId(original);this.#check();
  const document=this.#original(id);let saved=await document.load();this.#check();
  if(!saved){await document.save(original,null);this.#check();saved=await document.load();this.#check();}
  if(!saved||saved.value.key!==key||saved.value.raw!==raw||await legacyStorageOriginalId(saved.value)!==id)invalid();
  this.#check();return id;
 }
 /** Publish exact reader inputs before their stage or reconciliation can become reusable. */
 async sealCapture(migrationId:string){
  this.#check();const document=this.#captureDocument(migrationId),prior=await document.load();this.#check();
  const entries:Capture['entries']=[];let size=0;
  for(const [key,source] of this.#captured){
   size+=encoder.encode(source.raw).length;if(size>MAX_TOTAL)throw new Error('E2EE_SOURCE_TOO_LARGE');
   entries.push({id:await this.#sealOriginal(key,source.raw),live:source.live!==null});
  }
  const value:Capture={format:'genesis-legacy-storage-capture-v1',ownerId:this.device.ownerId,scopeId:this.scopeId,migrationId,entries};
  if(prior){
   const byId=new Map(entries.map(row=>[row.id,row.live]));
   if(prior.value.scopeId!==this.scopeId||prior.value.entries.some(row=>byId.get(row.id)!==row.live))throw new Error('E2EE_SOURCE_CHANGED');
   if(prior.value.entries.length===entries.length)return;
  }
  const saved=await document.save(value,prior?.serial??null);this.#check();
  const checked=await document.load();this.#check();
  if(!checked||checked.serial!==saved.serial||JSON.stringify(checked.value)!==JSON.stringify(value))invalid();
 }
 /** Rehydrate only the committed attempt's exact reads, never enumerate live values for deletion. */
 async resumeCapture(migrationId:string,complete=false){
  this.#check();const saved=await this.#captureDocument(migrationId).load();this.#check();
  if(!saved)throw new Error('E2EE_SOURCE_HISTORY_REVIEW_REQUIRED');
  if(saved.value.scopeId!==this.scopeId)throw new Error('E2EE_SCOPE_BINDING_MISMATCH');
  let size=0;const keys=new Set<string>();
  for(const entry of saved.value.entries){
   const doc=await this.#original(entry.id).load();this.#check();
   if(!doc||await legacyStorageOriginalId(doc.value)!==entry.id)invalid();this.#check();
   const {key,raw}=doc.value,prior=this.#captured.get(key);
   const removed=entry.live&&this.physical.getItem(key)===null&&this.#previous.get(key)===raw&&this.#index.entries.some(row=>row.key===key&&row.retiredBy===this.scopeId);
   if(keys.has(key)||prior&&(prior.raw!==raw||prior.live!==(entry.live?raw:null)&&!(removed&&prior.live===null)))throw new Error('E2EE_SOURCE_CHANGED');
   keys.add(key);size+=encoder.encode(raw).length;if(size>MAX_TOTAL)throw new Error('E2EE_SOURCE_TOO_LARGE');
   this.#captured.set(key,{raw,live:entry.live?raw:null});
   if(removed)this.#removed.add(key);
  }
  if(complete&&keys.size!==this.#captured.size)throw new Error('E2EE_SOURCE_CHANGED');
 }
 async retireAttempt(migrationId:string){
  await this.resumeCapture(migrationId,true);this.#check();await this.retire();
 }
 /** All bytes and the complete index are independently read back before the
  * first synchronous compare-and-remove. A crash leaves the sealed sources.
  * A changed live value refuses retirement and is never discarded. */
 async retire(){
  this.#check();let size=0;const index=structuredClone(this.#index);
  for(const [key,source]of this.#captured){
   this.#check();size+=encoder.encode(source.raw).length;if(size>MAX_TOTAL)throw new Error('E2EE_SOURCE_TOO_LARGE');
   const actual=this.physical.getItem(key);
   if(actual!==source.live&&!(actual===null&&this.#removed.has(key)))throw new Error('E2EE_SOURCE_CHANGED');
   const id=await this.#sealOriginal(key,source.raw);this.#check();
   let row=index.entries.find(row=>row.key===key);if(!row){row={key,originals:[],retiredBy:null};index.entries.push(row);}
   if(!row.originals.includes(id))row.originals.push(id);
   if(source.live!==null&&row.retiredBy===null)row.retiredBy=this.scopeId;
  }
  index.entries.sort((left,right)=>left.key<right.key?-1:left.key>right.key?1:0);validateLegacyStorageIndex(index,this.device.ownerId);
  if(this.#serial===null||JSON.stringify(index)!==JSON.stringify(this.#index)){
   const saved=await this.#document().save(index,this.#serial);this.#check();const checked=await this.#document().load();this.#check();
   if(!checked||checked.serial!==saved.serial||JSON.stringify(checked.value)!==JSON.stringify(index))invalid();this.#index=checked.value;this.#serial=checked.serial;
  }
  for(const [key,source]of this.#captured){this.#check();const actual=this.physical.getItem(key);
   if(actual!==source.live&&!(actual===null&&this.#removed.has(key)))throw new Error('E2EE_SOURCE_CHANGED');
  }
  for(const [key,source]of this.#captured){this.#check();const actual=this.physical.getItem(key);
   if(actual!==source.live&&!(actual===null&&this.#removed.has(key)))throw new Error('E2EE_SOURCE_CHANGED');
   this.#previous.set(key,source.raw);
   if(actual!==null){this.physical.removeItem(key);if(this.physical.getItem(key)!==null)throw new Error('E2EE_STORAGE_UNAVAILABLE');this.#removed.add(key);}
  }
 }
 /** Resume only a previously sealed retirement; no new live content is assumed
  * to have participated in the completed migration. */
 async finishPrepared(){
  this.#check();if(this.#serial===null)return;
  for(const row of this.#index.entries.filter(row=>row.retiredBy!==null)){const key=row.key,raw=this.#previous.get(key)!;const live=this.physical.getItem(key);if(live!==null&&live!==raw)throw new Error('E2EE_SOURCE_CHANGED');this.#captured.set(key,{raw,live});}
  await this.retire();this.#check();
 }
 /** Called only after a verified signed cancellation, while the legacy fence
  * is still held. Restore only this uncommitted scope's exact removed copies. */
 async restoreCancelled(){
  this.#check();const rows=this.#index.entries.filter(row=>row.retiredBy===this.scopeId);
  for(const row of rows)if(!this.#previous.has(row.key))invalid();
  for(const row of rows){
   this.#check();const raw=this.#previous.get(row.key)!;
   if(this.physical.getItem(row.key)===null){
    this.physical.setItem(row.key,raw);
    if(this.physical.getItem(row.key)!==raw)throw new Error('E2EE_STORAGE_UNAVAILABLE');
   }
  }
  if(rows.length){const index=structuredClone(this.#index);for(const row of index.entries)if(row.retiredBy===this.scopeId)row.retiredBy=null;
   const saved=await this.#document().save(index,this.#serial);this.#check();const checked=await this.#document().load();this.#check();
   if(!checked||checked.serial!==saved.serial||JSON.stringify(checked.value)!==JSON.stringify(index))invalid();this.#index=checked.value;this.#serial=checked.serial;
   for(const row of rows){this.#previous.delete(row.key);this.#captured.delete(row.key);this.#removed.delete(row.key);}
  }
 }
 close(){if(this.#closed)return;this.#closed=true;if(captures.get(this.device.ownerId)===this)captures.delete(this.device.ownerId);this.#captured.clear();this.#previous.clear();this.#removed.clear();}
}
export async function finishPreparedLegacyStorageRetirement(device:UnlockedWebDevice,current:()=>void){
 if(typeof localStorage==='undefined')return;
 const retirement=await LegacyStorageRetirement.open(device,localStorage,current,false);
 try{await retirement.finishPrepared();current();}finally{retirement.close();}
}
