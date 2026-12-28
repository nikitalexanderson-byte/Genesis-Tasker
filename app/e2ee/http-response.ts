import {parseE2eeTransportJson} from './transport-json.ts';
import type {E2eeHttpBodyObservation} from './http-observation.ts';
import {MAX_E2EE_DIRECTORY_BYTES,MAX_E2EE_DIRECTORY_EVENTS} from './directory.ts';

const prefix='/e2ee/v1/',routes=new Set(['status','bootstrap','command','enrollment-bootstrap','enrollment-command','read','challenge','directory','source','membership-state','membership-preview','membership',
 'recovery-replace','membership-graph','membership-atomic-begin','membership-atomic-page','membership-atomic-status','membership-atomic-cancel','membership-atomic-seal',
 'membership-atomic-commit','membership-atomic-receipt','membership-atomic-receipt-page','membership-atomic-preview']);
const drivePrefix='/private-drive/v1/',driveRoutes=new Set(['status','connect','web-connect','authorize','disconnect','prepare','commit','list','download']);
/** An older API cannot accidentally accept these operations with its session-age policy. */
export function e2eeWirePath(path:string,body:unknown){
 if(path==='/bootstrap')return '/enrollment-bootstrap';
 const action=(body as {command?:{action?:unknown}}|undefined)?.command?.action;
 return path==='/command'&&(action==='migration-start'||action==='resource-create-prepare')?'/enrollment-command':path;
}
/** Same route budgets as native E2eeTransportProtocol, before JSON parsing. */
export function isE2eeResponsePath(path:string){return path.startsWith(prefix)&&routes.has(path.slice(prefix.length))||path.startsWith(drivePrefix)&&driveRoutes.has(path.slice(drivePrefix.length));}
export function e2eeResponseLimit(path:string,status:number){
 if(!isE2eeResponsePath(path))throw new Error('E2EE_ROUTE_FORBIDDEN');
 if(status<200||status>=300)return 8192;
 if(path.startsWith(drivePrefix))return path===drivePrefix+'download'?25*1024*1024:path===drivePrefix+'list'?512*1024:16384;
 if(path===prefix+'recovery-replace')return 2*1024*1024;
 return path===prefix+'directory'?32*1024*1024:path===prefix+'read'?16*1024*1024:path===prefix+'command'?8*1024*1024:
  ['membership-preview','membership-graph','membership-atomic-preview','membership-atomic-receipt-page'].some(route=>path===prefix+route)?4*1024*1024:256*1024;
}
/** Same bounded technical-code grammar as native E2eeTransportProtocol. Raw
 * error bodies and arbitrary private strings are never exception payloads. */
export function e2eeHttpErrorCode(status:number,payload:Record<string,unknown>|null){
 const value=payload?.error;return status>=400&&status<=599&&typeof value==='string'&&/^(?:E2EE|DRIVE)_[A-Z_]{1,80}$/.test(value)?value:null;
}

/** Reassembles transport pages for the existing signed-directory verifier. */
export async function collectE2eeDirectory<T>(
 first:T,scopeId:string,
 fetchPage:(offset:number,revision:number,checkpointHash:string)=>Promise<T>
):Promise<T>{
 type Page={scopeId:unknown;directoryRevision:unknown;checkpointHash:unknown;events:unknown;directoryPage?:{offset:unknown;nextOffset:unknown}};
 const head=first as Page;
 if(head?.directoryPage===undefined)return first;
 const revision=head.directoryRevision,checkpointHash=head.checkpointHash;
 const invalid=()=>new Error('E2EE_DIRECTORY_CONFLICT');
 if(typeof revision!=='number'||!Number.isSafeInteger(revision)||revision<1||revision>MAX_E2EE_DIRECTORY_EVENTS
    ||typeof checkpointHash!=='string'||!/^[A-Za-z0-9_-]{43}$/.test(checkpointHash))throw invalid();
 const events:unknown[]=[];
 let bytes=1;
 let page=head;
 const encoder=new TextEncoder();
 for(;;){
   if(page.scopeId!==scopeId||page.directoryRevision!==revision||page.checkpointHash!==checkpointHash
      ||page.directoryPage?.offset!==events.length||!Array.isArray(page.events)||page.events.length<1
      ||page.events.length>64||events.length+page.events.length>revision)throw invalid();
   bytes+=encoder.encode(JSON.stringify(page.events)).byteLength-1;
   if(bytes>MAX_E2EE_DIRECTORY_BYTES)throw new Error('E2EE_RESPONSE_TOO_LARGE');
   events.push(...page.events);
   const next=page.directoryPage.nextOffset;
   if(events.length===revision){
     if(next!==null)throw invalid();
     const complete={...head,events};
     delete complete.directoryPage;
     return complete as T;
   }
   if(next!==events.length)throw invalid();
   page=await fetchPage(next,revision,checkpointHash) as Page;
 }
}
/** Consumes only bounded UTF8 JSON from the existing authenticated fetch.
 * This does not authenticate envelope content or certify remote completeness.
 * No response snippet is included in errors. Parsed values/immutable strings
 * remain caller-owned; wiping consumed wire buffers is not string zeroization. */
export async function readE2eeJsonResponse(response:Response,path:string,assertCurrent:()=>void,observation?:E2eeHttpBodyObservation):Promise<Record<string,unknown>|null>{
 const limit=e2eeResponseLimit(path,response.status),reader=response.body?.getReader(),parts:string[]=[];let tail='',eof=false;
 const invalid=():never=>{throw new Error('E2EE_INVALID_RESPONSE');};
 try{
  assertCurrent();
  if(observation){await observation.begin(Object.freeze({path,status:response.status,contentType:response.headers.get('Content-Type'),contentLength:response.headers.get('Content-Length')}));assertCurrent();}
  const declared=response.headers.get('Content-Length');
  if(declared&&/^\d+$/.test(declared)&&Number(declared)>limit){if(!response.ok)return null;throw new Error('E2EE_RESPONSE_TOO_LARGE');}
  if(response.headers.get('Content-Type')?.split(';')[0].trim().toLowerCase()!=='application/json'){if(!response.ok)return null;invalid();}
  if(!reader){if(!response.ok)return null;return invalid();}
  const decoder=new TextDecoder('utf-8',{fatal:true});let size=0;
  const append=(value:string)=>{tail+=value;if(tail.length>=65536){parts.push(tail);tail='';}};
  for(;;){
   assertCurrent();const next=await reader.read();
   try{
    assertCurrent();if(next.done){eof=true;break;}
    if(!(next.value instanceof Uint8Array)||next.value.length===0)invalid();size+=next.value.length;
    if(size>limit){if(!response.ok)return null;throw new Error('E2EE_RESPONSE_TOO_LARGE');}
    if(observation)for(let at=0;at<next.value.length;at+=65536){
     const loan=next.value.slice(at,at+65536);
     try{await observation.append(loan);assertCurrent();}finally{loan.fill(0);}
    }
    try{append(decoder.decode(next.value,{stream:true}));}catch{if(!response.ok)return null;invalid();}
   }finally{if(next.value instanceof Uint8Array)next.value.fill(0);}
  }
  if(observation){await observation.finish();assertCurrent();}
  try{append(decoder.decode());}catch{if(!response.ok)return null;invalid();}
  parts.push(tail);tail='';assertCurrent();let value:unknown;
  try{value=parseE2eeTransportJson(parts.join(''));}catch{if(!response.ok)return null;return invalid();}
  assertCurrent();if(!value||typeof value!=='object'||Array.isArray(value)){if(!response.ok)return null;invalid();}
  return value as Record<string,unknown>;
 }finally{
  parts.fill('');tail='';
  try{observation?.close();}finally{if(reader){try{if(!eof)await reader.cancel();}catch{/* Preserve the original read/actor error. */}finally{reader.releaseLock();}}}
 }
}
