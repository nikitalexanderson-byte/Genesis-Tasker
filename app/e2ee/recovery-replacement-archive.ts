import {BACKUP_MAX_FILE,backupBase64,backupJson,openBackup,sealBackup,type BackupPayload} from '../backup-format.ts';
import {validateContentArchivePayload} from './content-archive.ts';
import {decodeE2eeBytes,encodeE2eeBytes} from './envelope.ts';
import {assertTechnical,exactKeys,retainE2eeSecret} from './keys.ts';
import type {RecoveryArchiveEvidence} from './directory.ts';
import type {E2eeScopeClient} from './scope-client.ts';

const partSize=32*1024*1024;
const encoder=new TextEncoder(),decoder=new TextDecoder('utf-8',{fatal:true});
const invalid=():never=>{throw new Error('E2EE_ORIGINAL_CUSTODY_UNAVAILABLE');};
async function hash(bytes:Uint8Array){return encodeE2eeBytes(new Uint8Array(await crypto.subtle.digest('SHA-256',new Uint8Array(bytes))));}
type ArchivedHistory={sourceId:string;sourceHash:string;replacementId:string;replacementHash:string;encrypted:string};

/** Prepare and verify a portable encrypted copy before the owner confirms the
 * recovery change. The caller collects authenticated historical content. */
export async function sealReplacementHistory(payload:BackupPayload,nextSecret:Uint8Array,current:()=>void):Promise<ArchivedHistory>{
 const secret=retainE2eeSecret(nextSecret);
 try{
  const content=await validateContentArchivePayload(structuredClone(payload));current();
  const clear=encoder.encode(JSON.stringify(content));
  const sourceHash=await hash(clear).finally(()=>clear.fill(0));current();
  const password=backupBase64(secret),encrypted=await sealBackup(content,password);current();
  await validateContentArchivePayload(await openBackup(encrypted,password,sourceHash));current();
  const replacementHash=await hash(encoder.encode(encrypted));current();
  return{sourceId:`history:${content.backupId}`,sourceHash,replacementId:`recovery-archive:${crypto.randomUUID()}`,replacementHash,encrypted};
 }finally{secret.fill(0);}
}

/** Writes only encrypted archive parts. The signed replacement event is the
 * point at which the manifest becomes discoverable by a recovered device. */
export async function storeReplacementHistory(client:E2eeScopeClient,input:ArchivedHistory,current:()=>void):Promise<RecoveryArchiveEvidence>{
 const {sourceId,sourceHash,replacementId,replacementHash,encrypted}=input;
 assertTechnical(sourceId);assertTechnical(replacementId);
 const encoded=encoder.encode(encrypted);
 if(!encoded.length||encoded.length>BACKUP_MAX_FILE||await hash(encoded)!==replacementHash)invalid();current();
 const parts=[];
 async function store(id:string,value:Uint8Array){
  const job=await client.localJob('attachment',id);current();
  if(!job){await client.prepare('attachment',id,value,0,undefined,replacementId);current();}
  else{
   if(job.originId!==replacementId||job.expectedRevision!==0)invalid();
   const draft=await client.readDraft('attachment',id);current();
   try{if(!draft||draft.length!==value.length||await hash(draft)!==await hash(value))invalid();}finally{draft?.fill(0);}
  }
  if(!job?.complete){await client.flush('attachment',id,replacementId);current();}
  const saved=await client.read('attachment',id);current();
  try{if(!saved||saved.revision!==1||await hash(saved.bytes)!==await hash(value))return invalid();}
  finally{saved?.bytes.fill(0);}
  return client.verifiedPayloadHash('attachment',id,1);
 }
 for(let offset=0;offset<encoded.length;offset+=partSize){
  const id:string=`${replacementId}:${parts.length}`,value=encoded.subarray(offset,offset+partSize);
  const partHash=await hash(value);current();
  const payloadHash=await store(id,value);current();
  parts.push({id,size:value.length,sha256:partHash,payloadHash});
 }
 const manifest=encoder.encode(JSON.stringify({protocol:1,size:encoded.length,sha256:replacementHash,parts}));
 const contentManifestHash=await store(replacementId,manifest);current();
 return{sourceId,sourceHash,replacementId,replacementHash,contentManifestHash};
}

export async function openReplacementHistory(client:E2eeScopeClient,evidence:RecoveryArchiveEvidence,secretBytes:Uint8Array,current:()=>void){
 const reference={...evidence},secret=retainE2eeSecret(secretBytes);
 let file:Uint8Array|undefined;
 try{
  assertTechnical(reference.replacementId);decodeE2eeBytes(reference.contentManifestHash,32);decodeE2eeBytes(reference.replacementHash,32);
  const result=await client.read('attachment',reference.replacementId,{revision:1,payloadHash:reference.contentManifestHash});current();
  if(!result)return invalid();
  const manifest=(()=>{try{return backupJson(decoder.decode(result.bytes),8192);}finally{result.bytes.fill(0);}})();
  exactKeys(manifest,['protocol','size','sha256','parts']);
  const {size,parts}=manifest;
  if(manifest.protocol!==1||typeof size!=='number'||!Number.isSafeInteger(size)||size<1||size>BACKUP_MAX_FILE||
   manifest.sha256!==reference.replacementHash||!Array.isArray(parts)||parts.length!==Math.ceil(size/partSize))return invalid();
  file=new Uint8Array(size);let offset=0;
  for(const [index,part] of parts.entries()){
   exactKeys(part,['id','size','sha256','payloadHash']);
   const id=`${reference.replacementId}:${index}`;
   if(part.id!==id||part.size!==Math.min(partSize,file.length-offset)||typeof part.payloadHash!=='string')return invalid();
   const chunk=await client.read('attachment',id,{revision:1,payloadHash:part.payloadHash});current();if(!chunk)return invalid();
   try{if(chunk.bytes.length!==part.size||await hash(chunk.bytes)!==part.sha256)invalid();file.set(chunk.bytes,offset);offset+=chunk.bytes.length;}
   finally{chunk.bytes.fill(0);}
  }
  if(offset!==file.length||await hash(file)!==reference.replacementHash)invalid();current();
  const payload=await validateContentArchivePayload(await openBackup(decoder.decode(file),backupBase64(secret),reference.sourceHash));current();
  return payload;
 }finally{secret.fill(0);file?.fill(0);}
}
