import type {SignedE2eeCommand} from './commands.ts';
import {MAX_E2EE_DIRECTORY_BYTES, type DirectoryCheckpoint} from './directory.ts';
import {encodeE2eeBytes} from './envelope.ts';
import {assertTechnical, exactKeys, type PublicDeviceKeys} from './keys.ts';
import type {LocalWrite, UnlockedE2eeVault} from './storage.ts';

const blockBytes=512*1024;
const encoder=new TextEncoder(),decoder=new TextDecoder('utf-8',{fatal:true});
type Vault=Pick<UnlockedE2eeVault,'read'>;
type DirectoryIndex={ownerId:string;pin:PublicDeviceKeys;checkpoint:DirectoryCheckpoint;scopeId:string;eventBytes:number;events?:SignedE2eeCommand[]};
const invalid=():never=>{throw new Error('E2EE_CORRUPT_CHECKPOINT');};

export async function savedDirectoryId(scopeId:string){
 assertTechnical(scopeId);
 return 'directory-'+encodeE2eeBytes(new Uint8Array(await crypto.subtle.digest('SHA-256',encoder.encode(scopeId))));
}

export function directoryRecordIndex(value:unknown):DirectoryIndex{
 if(!value||typeof value!=='object')return invalid();
 if('format' in value){
  exactKeys(value,['format','ownerId','scopeId','pin','checkpoint','eventBytes']);
  if(value.format!==2||typeof value.eventBytes!=='number'||!Number.isSafeInteger(value.eventBytes)||value.eventBytes<1||value.eventBytes>MAX_E2EE_DIRECTORY_BYTES)invalid();
  assertTechnical(value.scopeId);assertTechnical(value.ownerId);
  return value as unknown as DirectoryIndex;
 }
 exactKeys(value,['ownerId','pin','checkpoint','events']);
 const events=value.events;
 if(!Array.isArray(events)||!events[0]?.command)return invalid();
 assertTechnical(value.ownerId);const scopeId=events[0].command.scopeId;assertTechnical(scopeId);
 return {...value,scopeId,eventBytes:0} as DirectoryIndex;
}

function partId(id:string,index:number){return `directorydata:${id.slice('directory-'.length)}:${index}`;}

export async function savedDirectoryEvents(vault:Vault,id:string,record:DirectoryIndex):Promise<SignedE2eeCommand[]>{
 if(record.events)return record.events;
 const bytes=new Uint8Array(record.eventBytes);
 try{
  for(let offset=0;offset<bytes.length;offset+=blockBytes){
   const part=await vault.read('key-check',partId(id,offset/blockBytes));
   if(!part)return invalid();
   try{
    if(part.value.length!==Math.min(blockBytes,bytes.length-offset))invalid();
    bytes.set(part.value,offset);
   }finally{part.value.fill(0);}
  }
  return JSON.parse(decoder.decode(bytes)) as SignedE2eeCommand[];
 }finally{bytes.fill(0);}
}

export async function persistSavedDirectory(vault:Pick<UnlockedE2eeVault,'read'|'write'>,id:string,
 record:Omit<DirectoryIndex,'eventBytes'|'events'>,events:SignedE2eeCommand[],previous:{serial:number;value:Uint8Array}|null,
 oldIndex:DirectoryIndex|undefined){
 const eventBytes=encoder.encode(JSON.stringify(events));
 const paged=eventBytes.length>=blockBytes;
 const {ownerId,scopeId,pin,checkpoint}=record;
 const header=encoder.encode(JSON.stringify(paged?{format:2,ownerId,scopeId,pin,checkpoint,eventBytes:eventBytes.length}:
  {ownerId,pin,checkpoint,events}));
 const matches=(a:Uint8Array,b:Uint8Array)=>a.length===b.length&&a.every((byte,index)=>byte===b[index]);
 const changes:LocalWrite[]=[];
 try{
  if(eventBytes.length>MAX_E2EE_DIRECTORY_BYTES)invalid();
  if(previous&&matches(previous.value,header)){
   const actual=await vault.read('key-check',id);
   try{if(!actual||actual.serial!==previous.serial||!matches(actual.value,previous.value))throw new Error('E2EE_LOCAL_CONFLICT');}
   finally{actual?.value.fill(0);}
   return;
  }
  const nextCount=paged?Math.ceil(eventBytes.length/blockBytes):0;
  const previousCount=Math.ceil((oldIndex?.eventBytes??0)/blockBytes);
  if(nextCount<previousCount)invalid();
  for(let index=0;index<nextCount;index++){
   const objectId=partId(id,index),prior=await vault.read('key-check',objectId);
   const value=eventBytes.subarray(index*blockBytes,(index+1)*blockBytes);
   try{
    if((index<previousCount)!==Boolean(prior))throw new Error('E2EE_LOCAL_CONFLICT');
    if(!prior||!matches(value,prior.value))changes.push({domain:'key-check',objectId,value,expected:prior?.serial??null});
   }finally{prior?.value.fill(0);}
  }
  await vault.write([...changes,{domain:'key-check',objectId:id,value:header,expected:previous?.serial??null}]);
 }finally{eventBytes.fill(0);header.fill(0);}
}
