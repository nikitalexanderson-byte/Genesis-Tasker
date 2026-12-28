import { MAX_CATALOGUE_HEADS } from './catalogue-limits.ts';
import { canonicalE2eeValue, e2eeCommandHash, signE2eeCommand, snapshotE2eeValue,verifyE2eeCommand, type SignedE2eeCommand, type WireValue } from './commands.ts';
import { contentSigningKey, MAX_E2EE_ROTATION_RECIPIENTS, MAX_E2EE_ROTATION_REVOCATIONS, MAX_E2EE_ROTATION_ROSTER, signingPublicKey, type VerifiedDirectory } from './directory.ts';
import { E2EE_SUITE, E2EE_DOMAINS, decodeE2eeBytes,encodeE2eeBytes, openE2eeEnvelope, sealE2eeEnvelope, validateE2eeEnvelope, verifyE2eeEnvelope, type E2eeContext, type E2eeEnvelope } from './envelope.ts';
import { E2EE_CHUNK_BYTES, E2EE_MAX_FILE_BYTES, envelopePayloadHash, objectManifestHash, openE2eeFile, sealE2eeFile } from './files.ts';
import { assertTechnical, exactKeys, freshSecret, openRoot, sealRoot, forwardRoot, type PublicDeviceKeys } from './keys.ts';
import {verifyDeviceAccessRequest,deviceAccessFingerprint,type DeviceAccessRequest} from './device-access-contract.ts';
import { UnlockedWebDevice } from './device-vault.ts';
import type { LocalWrite } from './storage.ts';
import {validatePrivateProjectSelection,validatePrivateProjectTopology,type PrivateProjectSelection} from './project-create-contract.ts';
import {productMutation,type ProductMutation} from './product-contract.ts';
import {MEMBERSHIP_TEMPLATE_PACKET_PREFIX,membershipAtomicDigest,membershipAtomicStagingPayload,membershipTemplateConsentPayload,membershipTemplatePublicationPayload,membershipTemplateRotationHash,validateMembershipTemplateReplacement,type MembershipAtomicStagingAction} from './membership-atomic-contract.ts';
import type {TemplateRekeyPreview} from './membership-atomic-preview.ts';
import {membershipAtomicApplyPayload,type MembershipAtomicApplyAction} from './membership-atomic-receipts.ts';
import {requirePrivateProductMutation} from './product-mutation-fence.ts';
import {retryE2eeRead} from './read-rate-retry.ts';
import {decodeProtectedTemplatePayload,openProtectedTemplateAudit,openProtectedTemplateRecord,prepareProtectedTemplateRekeyFile,
  protectedTemplateFileReference,protectedTemplateReference,verifyProtectedTemplateRekeyFiles} from './protected-template-record.ts';

export interface ScopeTransport {
  directory(scopeId:string):Promise<{events:SignedE2eeCommand[]}>;
  command(packet:SignedE2eeCommand):Promise<Record<string,WireValue>>;
  read(packet:SignedE2eeCommand):Promise<{resourceId?:string;topology?:unknown;envelopes?:E2eeEnvelope[];objects?:{domain:string;objectId:string;revision:number;payloadHash:string}[];
    receipt?:{payloadHash:string;result:Record<string,WireValue>}|null;manifestHash?:string;objectCount?:number;context?:unknown;history?:unknown;bootstrap?:unknown;part?:unknown;bootstrapProofHash?:string;entities?:unknown[];heads?:unknown[];proofs?:unknown[];proposals?:unknown[];attestations?:unknown[];pages?:unknown[];checkpointHash:string;directoryRevision:number}>;
}

export type ReviewedDeviceRole={deviceId:string;role:'owner'|'writer'|'commenter'|'reader'|null};
type PlanItem={recordId:string;hash:string;expected:number};
type ScopeDomain = E2eeContext['domain'];
type ScopeRead = {bytes:Uint8Array;filename:string;mediaType:string;revision:number};
type EnvelopeReader = (domain:ScopeDomain, objectId:string)=>Promise<E2eeEnvelope|null>;
type UploadJob={protocol:1;scopeId:string;domain:E2eeContext['domain'];objectId:string;generation:number;cryptoEpoch:number;keyId:string;
  expected:number;size:number;metadata:{filename:string;mediaType:string};originId:string|null;draftId:string;draftParts:number;plan:PlanItem[];uploaded:number;pending:SignedE2eeCommand|null;cancelling:SignedE2eeCommand|null;complete:boolean};
const encoder=new TextEncoder(),decoder=new TextDecoder('utf-8',{fatal:true});
async function hash(value:string){return encodeE2eeBytes(new Uint8Array(await crypto.subtle.digest('SHA-256',encoder.encode(value))));}
function epochKey(directory:Pick<VerifiedDirectory,'cryptoEpoch'|'securityEpoch'|'keyId'|'generation'>){return `${directory.cryptoEpoch}:${directory.securityEpoch}:${directory.keyId}:${directory.generation}`;}

/** Durable normal-operation channel, separate from the migration state machine.
 * A save is acknowledged locally only after its draft, ciphertext and retry plan
 * commit atomically. Network retries never manufacture replacement empty content. */
export class E2eeScopeClient {
  #device:UnlockedWebDevice;#owner:string;#scopeId:string;#pin:PublicDeviceKeys;#transport:ScopeTransport;#current:()=>void;
  #directory:VerifiedDirectory|null=null;#history=new Map<string,VerifiedDirectory>();#roots=new Map<string,CryptoKey>();
  #sealedCache=new Map<string,Map<string,{revision:number;payloadHash:string}>>();
  #refreshed=false;
  #refreshing:Promise<VerifiedDirectory>|null=null;#lifecycle=0;
  #directoryFrames=new Map<number,VerifiedDirectory>();
  constructor(device:UnlockedWebDevice,ownerId:string,scopeId:string,pin:PublicDeviceKeys,transport:ScopeTransport,current:()=>void=()=>device.requireOpen()){
    assertTechnical(ownerId);assertTechnical(scopeId);this.#device=device;this.#owner=ownerId;this.#scopeId=scopeId;
    this.#pin=snapshotE2eeValue(pin);this.#transport=transport;this.#current=current;
  }
  assertBinding(device:object,scopeId:string){if(device!==this.#device||scopeId!==this.#scopeId)throw new Error('E2EE_SCOPE_BINDING_MISMATCH');}
  #open(){this.#current();this.#device.requireOpen();if(!this.#directory)throw new Error('E2EE_DIRECTORY_REQUIRED');return this.#directory;}
  async refresh():Promise<VerifiedDirectory> {
    this.#current();this.#device.requireOpen();if(this.#refreshing)return structuredClone(await this.#refreshing);
    const pending=this.#refresh();this.#refreshing=pending;
    try{return structuredClone(await pending);}finally{if(this.#refreshing===pending)this.#refreshing=null;}
  }
  async #waitForRefresh(){const pending=this.#refreshing;if(pending)await pending;this.#device.requireOpen();}
  async #refresh():Promise<VerifiedDirectory> {
    const lifecycle=this.#lifecycle;
    const current=()=>{this.#current();this.#device.requireOpen();if(this.#lifecycle!==lifecycle)throw new Error('E2EE_UNLOCK_REQUIRED');};
    this.#refreshed=false;
    current();const response=await retryE2eeRead(()=>this.#transport.directory(this.#scopeId),current);current();
    const frames=new Map<string,VerifiedDirectory>(),revisions=new Map<number,VerifiedDirectory>();
    const directory=await this.#device.rememberDirectory(this.#scopeId,this.#pin,response.events,this.#owner,frame=>{frames.set(epochKey(frame),frame);revisions.set(frame.checkpoint.revision,frame);});
    current();await this.#installDirectory(directory,frames,current);current();
    this.#directoryFrames=revisions;this.#refreshed=true;
    try{await this.#loadSealedHeads(true);current();}catch(error){this.#refreshed=false;throw error;}
    return structuredClone(directory);
  }
  /** Explicit offline unlock. No network fallback is performed after a failed refresh. */
  async hydrateOffline():Promise<VerifiedDirectory> {
    this.#current();
    if(this.#refreshing)throw new Error('E2EE_REFRESH_REQUIRED');
    this.#refreshed=false;this.#device.requireOpen();const frames=new Map<string,VerifiedDirectory>(),revisions=new Map<number,VerifiedDirectory>();
    const directory=await this.#device.savedDirectory(this.#scopeId,frame=>{frames.set(epochKey(frame),frame);revisions.set(frame.checkpoint.revision,frame);});
    if(!directory)throw new Error('E2EE_DIRECTORY_REQUIRED');
    await this.#installDirectory(directory,frames);this.#directoryFrames=revisions;await this.#loadSealedHeads(false);return structuredClone(directory);
  }
  async #installDirectory(directory:VerifiedDirectory,frames:Map<string,VerifiedDirectory>,current:()=>void=()=>this.#device.requireOpen()) {
    const origin=directory.recoveryOrigin??directory.recoveryKit.authority;
    if(directory.ownerId!==this.#owner||origin.signingKey!==this.#pin.signingKey
      ||origin.receivingKey!==this.#pin.receivingKey)throw new Error('E2EE_AUTHORITY_CHANGED');
    const device=directory.devices.get(this.#device.deviceId);
    if(!device||device.revoked||device.userId!==this.#device.ownerId)throw new Error('E2EE_REVOKED_DEVICE');
    current();
    // The same signed checkpoint must not invalidate a reader holding the
    // verified directory while another component refreshes that scope.
    if(this.#directory?.checkpoint.hash===directory.checkpoint.hash&&this.#directory.checkpoint.revision===directory.checkpoint.revision)return;
    const roots=new Map<string,CryptoKey>(),keys=this.#device.keys();
    for(const grant of [...device.historyCapsules,{cryptoEpoch:directory.cryptoEpoch,keyId:directory.keyId,capsule:device.capsule}]) {
      roots.set(grant.keyId,await openRoot(grant.capsule,keys.receiving.privateKey,{ownerId:this.#owner,scopeId:this.#scopeId,
        cryptoEpoch:grant.cryptoEpoch,keyId:grant.keyId,recipientId:device.deviceId}));
    }
    current();this.#directory=directory;this.#history=frames;this.#roots=roots;
  }
  async #id(domain:E2eeContext['domain'],objectId:string){assertTechnical(objectId);return hash(`${this.#scopeId}\0${domain}\0${objectId}`);}
  async #knownPrefix(generation:number){return `confirmed:${await hash(this.#scopeId)}:${generation}:`;}
  async #confirmed(envelope:E2eeEnvelope):Promise<LocalWrite|null>{
    const context=envelope.context,directory=this.#open();
    if(context.scopeId!==this.#scopeId||context.ownerId!==this.#owner||context.dataGeneration!==directory.generation)throw new Error('E2EE_CONTEXT_MISMATCH');
    const objectId=(await this.#knownPrefix(directory.generation))+await this.#id(context.domain,context.objectId),prior=await this.#device.vault.read('key-check',objectId);
    const head={scopeId:this.#scopeId,generation:directory.generation,domain:context.domain,objectId:context.objectId,revision:context.revision,payloadHash:await envelopePayloadHash(envelope)};
    try{
      if(prior){const old=JSON.parse(decoder.decode(prior.value));exactKeys(old,['scopeId','generation','domain','objectId','revision','payloadHash']);
        if(old.scopeId!==head.scopeId||old.generation!==head.generation||old.domain!==head.domain||old.objectId!==head.objectId||typeof old.revision!=='number'||!Number.isSafeInteger(old.revision)||old.revision<1)throw new Error('E2EE_CORRUPT_CHECKPOINT');
        decodeE2eeBytes(old.payloadHash,32);
        if(old.revision>head.revision||old.revision===head.revision&&old.payloadHash!==head.payloadHash)throw new Error('E2EE_REMOTE_ROLLBACK');
        if(old.revision===head.revision)return null;
      }
      return{domain:'key-check',objectId,value:encoder.encode(JSON.stringify(head)),expected:prior?.serial??null};
    }finally{prior?.value.fill(0);}
  }
  /** Includes confirmed chunks and objects added after the last signed retired
   * manifest. A server cannot omit a newer locally observed object during rekey.
   * Per-object CAS avoids a shared mutable index losing concurrent additions. */
  async #assertKnownHeads(objects:{domain:string;objectId:string;revision:number;payloadHash:string}[],requireSettled=true){
    const directory=this.#open(),prefix=await this.#knownPrefix(directory.generation),byId=new Map<string,typeof objects[number]>();
    for(const row of objects){const id=prefix+await this.#id(row.domain as E2eeContext['domain'],row.objectId);if(byId.has(id))throw new Error('E2EE_MANIFEST_MISMATCH');byId.set(id,row);}
    const ids=await this.#device.vault.listLocal('key-check',prefix);this.#device.requireOpen();
    for(const id of ids){const saved=await this.#device.vault.read('key-check',id);if(!saved)throw new Error('E2EE_CORRUPT_CHECKPOINT');
      try{const old=JSON.parse(decoder.decode(saved.value));exactKeys(old,['scopeId','generation','domain','objectId','revision','payloadHash']);
        if(old.scopeId!==this.#scopeId||old.generation!==directory.generation||typeof old.revision!=='number'||!Number.isSafeInteger(old.revision)||old.revision<1||id!==prefix+await this.#id(old.domain as E2eeContext['domain'],String(old.objectId)))throw new Error('E2EE_CORRUPT_CHECKPOINT');
        decodeE2eeBytes(old.payloadHash,32);const head=byId.get(id);if(!head||head.revision<old.revision||head.revision===old.revision&&head.payloadHash!==old.payloadHash)throw new Error('E2EE_REMOTE_ROLLBACK');
      }finally{saved.value.fill(0);}
    }
    // Adopt the durable pre-index writer history too. This is necessary for
    // candidate devices created before confirmed-head records were introduced.
    for(const id of await this.#device.vault.listLocal('outbox','job:')){const record=await this.#device.vault.read('outbox',id);if(!record)throw new Error('E2EE_CORRUPT_OUTBOX');
      try{const job=JSON.parse(decoder.decode(record.value)) as UploadJob;if(job.scopeId!==this.#scopeId||job.generation!==directory.generation)continue;
        if(!job.complete){if(requireSettled)throw new Error('E2EE_PENDING_SAVE_REQUIRED');continue;}
        for(const item of job.plan){const bytes=await this.#device.vault.read('outbox',item.recordId);if(!bytes)throw new Error('E2EE_CORRUPT_OUTBOX');
          try{const envelope=validateE2eeEnvelope(JSON.parse(decoder.decode(bytes.value))),head=byId.get(prefix+await this.#id(envelope.context.domain,envelope.context.objectId));
            if(await envelopePayloadHash(envelope)!==item.hash||!head||head.revision<envelope.context.revision||head.revision===envelope.context.revision&&head.payloadHash!==item.hash)throw new Error('E2EE_REMOTE_ROLLBACK');
          }finally{bytes.value.fill(0);}
        }
      }finally{record.value.fill(0);}
    }
    this.#device.requireOpen();if(this.#open()!==directory)throw new Error('E2EE_DIRECTORY_CONFLICT');
  }
  async #packet(action:string,payload:Record<string,WireValue>,operationId=crypto.randomUUID()) {
    const directory=this.#open();return signE2eeCommand({protocol:1,ownerId:this.#owner,scopeId:this.#scopeId,deviceId:this.#device.deviceId,action,
      expectedRevision:directory.checkpoint.revision,checkpointHash:directory.checkpoint.hash,securityEpoch:directory.securityEpoch,operationId,payload},this.#device.keys().signing.privateKey);
  }
  async #readPacket(action:string,payload:Record<string,WireValue>,insideRefresh=false) {
    if(!insideRefresh)await this.#waitForRefresh();
    if(!this.#refreshed)throw new Error('E2EE_REFRESH_REQUIRED');
    const lifecycle=this.#lifecycle,directory=this.#open(),packet=snapshotE2eeValue(await this.#packet(action,payload));
    const current=()=>{this.#current();this.#device.requireOpen();if(this.#lifecycle!==lifecycle)throw new Error('E2EE_UNLOCK_REQUIRED');
      if(this.#open()!==directory||!this.#refreshed&&!this.#refreshing)throw new Error('E2EE_DIRECTORY_CONFLICT');};
    const read=this.#transport.read.bind(this.#transport);
    const response=await retryE2eeRead(()=>read(packet),current);current();
    if(response.checkpointHash!==packet.command.checkpointHash||response.directoryRevision!==packet.command.expectedRevision)throw new Error('E2EE_DIRECTORY_CONFLICT');return response;
  }
  async #loadJob(id:string) {
    const record=await this.#device.vault.read('outbox',`job:${id}`);if(!record)return null;
    try {
      const job=JSON.parse(decoder.decode(record.value)) as UploadJob;
      job.originId??=null;
      if(job.protocol!==1||job.scopeId!==this.#scopeId||!Array.isArray(job.plan)||job.plan.length<1||job.plan.length>258
        ||!Number.isSafeInteger(job.uploaded)||job.uploaded<0||job.uploaded>job.plan.length||typeof job.complete!=='boolean'
        ||!Number.isSafeInteger(job.size)||job.size<0||job.size>E2EE_MAX_FILE_BYTES
        ||!job.metadata||typeof job.metadata.filename!=='string'||job.metadata.filename.length>512||typeof job.metadata.mediaType!=='string'||job.metadata.mediaType.length>128
        ||!Number.isSafeInteger(job.draftParts)||job.draftParts!==Math.ceil(job.size/E2EE_CHUNK_BYTES))throw new Error('E2EE_CORRUPT_OUTBOX');
      return {job,serial:record.serial};
    }finally{record.value.fill(0);}
  }
  async #saveJob(id:string,job:UploadJob,serial:number|null,changes:LocalWrite[]=[],expectedDirectory?:VerifiedDirectory) {
    const current=()=>{
      this.#device.requireOpen();
      requirePrivateProductMutation(this.#device.ownerId);
      if(expectedDirectory&&(!this.#refreshed||this.#open()!==expectedDirectory))throw new Error('E2EE_DIRECTORY_CONFLICT');
    };
    current();
    const bytes=encoder.encode(JSON.stringify(job));try{await this.#device.vault.write([...changes,{domain:'outbox',objectId:`job:${id}`,value:bytes,expected:serial}],current);}
    finally{bytes.fill(0);}return(serial??0)+1;
  }
  async localJob(domain:E2eeContext['domain'],objectId:string):Promise<{originId:string|null;expectedRevision:number;complete:boolean}|null> {
    this.#device.requireOpen();const loaded=await this.#loadJob(await this.#id(domain,objectId));
    return loaded?{originId:loaded.job.originId,expectedRevision:loaded.job.expected,complete:loaded.job.complete}:null;
  }
  async assertVerifiedRevision(domain:E2eeContext['domain'],objectId:string,revision:number){
    await this.verifiedPayloadHash(domain,objectId,revision);
  }
  async verifiedPayloadHash(domain:E2eeContext['domain'],objectId:string,revision:number){
    this.#device.requireOpen();const floor=await this.#device.vault.read('key-check',`floor:${await this.#id(domain,objectId)}`);
    try{
      const verified=floor?JSON.parse(decoder.decode(floor.value)):null;
      if(verified?.revision!==revision)throw new Error('E2EE_VERIFIED_REMOTE_REQUIRED');
      decodeE2eeBytes(verified.hash,32);this.#device.requireOpen();return verified.hash as string;
    }
    finally{floor?.value.fill(0);}
  }
  async prepare(domain:E2eeContext['domain'],objectId:string,source:Uint8Array,expectedRevision:number,metadata={filename:'',mediaType:'application/json'},originId:string|null=null):Promise<void> {
    if(originId!==null)assertTechnical(originId);
    return this.#prepare(domain,objectId,source,expectedRevision,metadata,undefined,originId);
  }
  async #prepare(domain:E2eeContext['domain'],objectId:string,source:Uint8Array,expectedRevision:number,metadata:{filename:string;mediaType:string},replacement?:{serial:number;job:UploadJob;originId?:string},originId:string|null=null,expectedDirectory?:VerifiedDirectory):Promise<void> {
    const directory=this.#open();if(directory.state!=='active')throw new Error('E2EE_NOT_ACTIVE');
    if(expectedDirectory&&directory!==expectedDirectory)throw new Error('E2EE_DIRECTORY_CONFLICT');
    if(!Number.isSafeInteger(expectedRevision)||expectedRevision<0||expectedRevision>=Number.MAX_SAFE_INTEGER)throw new Error('E2EE_INVALID_REVISION');
    if(source.length>E2EE_MAX_FILE_BYTES||domain==='shared-comment'&&(source.length>65536||expectedRevision!==0))throw new Error('E2EE_FILE_TOO_LARGE');
    // Snapshot caller bytes before the first await. Local acceptance never relies on a background promise.
    const bytes=new Uint8Array(source),changes:LocalWrite[]=[];
    metadata={filename:metadata.filename,mediaType:metadata.mediaType};
    try {
      await this.#device.ensureDurableKeys();const id=await this.#id(domain,objectId),previous=await this.#loadJob(id);
      const signedFloor=(await this.#sealedHeads())?.get(`${domain}\0${objectId}`);
      const savedFloor=await this.#device.vault.read('key-check',`floor:${id}`);
      try {
        const localFloor=savedFloor?JSON.parse(decoder.decode(savedFloor.value)) as {revision:number}:null;
        if(expectedRevision<Math.max(signedFloor?.revision??0,localFloor?.revision??0))throw new Error('E2EE_OBJECT_CONFLICT');
      }finally{savedFloor?.value.fill(0);}
      if(replacement) {
        if(!previous||previous.serial!==replacement.serial||previous.job.draftId!==replacement.job.draftId||previous.job.pending||previous.job.cancelling)throw new Error('E2EE_LOCAL_CONFLICT');
        changes.push({domain:'local-snapshot',objectId:`${replacement.job.draftId}:rebase:${crypto.randomUUID()}`,value:encoder.encode(JSON.stringify(replacement.job)),expected:null});
      } else if(previous){
        if(!previous.job.complete)throw new Error('E2EE_PENDING_SAVE_REQUIRED');
        // Completing a new save must not orphan the only ownership manifest
        // for the preceding ciphertext/draft. Keep its exact raw job as history.
        const raw=await this.#device.vault.read('outbox',`job:${id}`);
        try{if(!raw||raw.serial!==previous.serial)throw new Error('E2EE_LOCAL_CONFLICT');
          changes.push({domain:'local-snapshot',objectId:`${previous.job.draftId}:completed:${crypto.randomUUID()}`,value:new Uint8Array(raw.value),expected:null});
        }finally{raw?.value.fill(0);}
      }
      const root=this.#roots.get(directory.keyId);if(!root)throw new Error('E2EE_KEY_UNAVAILABLE');
      const context:E2eeContext={cryptoProtocol:1,suite:E2EE_SUITE,ownerId:this.#owner,scopeId:this.#scopeId,domain,objectId,schemaVersion:1,
        dataGeneration:directory.generation,writerProtocol:9,cryptoEpoch:directory.cryptoEpoch,securityEpoch:directory.securityEpoch,revision:expectedRevision+1,
        keyId:directory.keyId,deviceId:this.#device.deviceId,operationId:crypto.randomUUID()};
      await contentSigningKey(directory,context);
      const sealed=domain==='shared-comment'?{chunks:[],manifest:await sealE2eeEnvelope(root,this.#device.keys().signing.privateKey,context,bytes)}
        :await sealE2eeFile(root,this.#device.keys().signing.privateKey,context,bytes,metadata);
      const draftId=crypto.randomUUID(),draftParts=Math.ceil(bytes.length/E2EE_CHUNK_BYTES),plan:PlanItem[]=[];
      for(let part=0;part<draftParts;part++)changes.push({domain:'draft',objectId:`${draftId}:${part}`,value:bytes.slice(part*E2EE_CHUNK_BYTES,(part+1)*E2EE_CHUNK_BYTES),expected:null});
      for(const envelope of [...sealed.chunks,sealed.manifest]) {
        const recordId=`${draftId}:cipher:${plan.length}`;changes.push({domain:'outbox',objectId:recordId,value:encoder.encode(JSON.stringify(envelope)),expected:null});
        plan.push({recordId,hash:await envelopePayloadHash(envelope),expected:envelope===sealed.manifest?expectedRevision:0});
      }
      const job:UploadJob={protocol:1,scopeId:this.#scopeId,domain,objectId,generation:directory.generation,cryptoEpoch:directory.cryptoEpoch,keyId:directory.keyId,
        expected:expectedRevision,size:bytes.length,metadata,originId:replacement?.originId??replacement?.job.originId??originId,draftId,draftParts,plan,uploaded:0,pending:null,cancelling:null,complete:false};
      await this.#saveJob(id,job,previous?.serial??null,changes,expectedDirectory);
    }finally{bytes.fill(0);changes.forEach(change=>change.value.fill(0));}
  }
  async readDraft(domain:E2eeContext['domain'],objectId:string):Promise<Uint8Array<ArrayBuffer>|null> {
    this.#device.requireOpen();const state=await this.#loadJob(await this.#id(domain,objectId));if(!state)return null;
    const bytes=new Uint8Array(state.job.size);let offset=0;
    try {
      for(let part=0;part<state.job.draftParts;part++) {
        const row=await this.#device.vault.read('draft',`${state.job.draftId}:${part}`);if(!row)throw new Error('E2EE_CORRUPT_OUTBOX');
        try{if(row.value.length!==Math.min(E2EE_CHUNK_BYTES,bytes.length-offset))throw new Error('E2EE_CORRUPT_OUTBOX');bytes.set(row.value,offset);offset+=row.value.length;}finally{row.value.fill(0);}
      }
      this.#device.requireOpen();return bytes;
    }catch(error){bytes.fill(0);throw error;}
  }
  async flush(domain:E2eeContext['domain'],objectId:string,originId?:string):Promise<number> {
    return this.#flush(domain,objectId,originId);
  }
  async #flush(domain:E2eeContext['domain'],objectId:string,originId?:string,expectedDirectory?:VerifiedDirectory):Promise<number> {
    await this.#waitForRefresh();
    if(!this.#refreshed)throw new Error('E2EE_REFRESH_REQUIRED');
    const directory=this.#open();
    const requireCurrent=()=>{
      this.#device.requireOpen();
      if(expectedDirectory&&(!this.#refreshed||this.#open()!==expectedDirectory))throw new Error('E2EE_DIRECTORY_CONFLICT');
    };
    requireCurrent();
    const id=await this.#id(domain,objectId),loaded=await this.#loadJob(id);if(!loaded)throw new Error('E2EE_PENDING_SAVE_REQUIRED');
    requireCurrent();
    const {job}=loaded;let serial=loaded.serial;
    if(originId!==undefined&&job.originId!==originId)throw new Error('E2EE_PENDING_EDITOR_MISMATCH');
    if(job.complete)return job.expected+1;
    if(job.cancelling)throw new Error('E2EE_DRAFT_REBASE_REQUIRED');
    if(job.generation!==directory.generation||job.cryptoEpoch!==directory.cryptoEpoch||job.keyId!==directory.keyId)throw new Error('E2EE_DRAFT_REBASE_REQUIRED');
    while(job.uploaded<job.plan.length) {
      const item=job.plan[job.uploaded],record=await this.#device.vault.read('outbox',item.recordId);if(!record)throw new Error('E2EE_CORRUPT_OUTBOX');
      let envelope:E2eeEnvelope;
      try{envelope=validateE2eeEnvelope(JSON.parse(decoder.decode(record.value)));if(await envelopePayloadHash(envelope)!==item.hash)throw new Error('E2EE_CORRUPT_OUTBOX');}finally{record.value.fill(0);}
      requireCurrent();
      if(!job.pending) {job.pending=await this.#packet('put',{envelope:envelope as unknown as WireValue,expectedObjectRevision:item.expected,migrationId:null,fence:0},envelope.context.operationId);serial=await this.#saveJob(id,job,serial,[],expectedDirectory);}
      let result:Record<string,WireValue>;
      const pending=job.pending;
      if(pending.command.expectedRevision!==directory.checkpoint.revision||pending.command.checkpointHash!==directory.checkpoint.hash) {
        // A directory change can race a lost response. Query the old identity before
        // replacing a packet; a committed operation must never acquire a new hash.
        const lookup=await this.#readPacket('receipt',{operationId:pending.command.operationId,payloadHash:await e2eeCommandHash(pending.command)});
        if(lookup.receipt) {
          if(lookup.receipt.payloadHash!==await e2eeCommandHash(pending.command))throw new Error('E2EE_INVALID_RECEIPT');result=lookup.receipt.result;
        } else {
          requireCurrent();
          job.pending=await this.#packet('put',pending.command.payload,pending.command.operationId);serial=await this.#saveJob(id,job,serial,[],expectedDirectory);
          requireCurrent();result=await this.#transport.command(job.pending);
        }
      } else {requireCurrent();result=await this.#transport.command(pending);}
      serial=await this.#acknowledge(id,job,serial,result);
    }
    return job.expected+1;
  }
  /** Read-only recovery of a previously sent immutable packet. A GET/list must
   * never upload an unconfirmed draft merely to discover a lost response. */
  async recoverReceipt(domain:E2eeContext['domain'],objectId:string):Promise<{originId:string;revision:number}|null>{
    await this.#waitForRefresh();
    if(!this.#refreshed)throw new Error('E2EE_REFRESH_REQUIRED');this.#open();const id=await this.#id(domain,objectId),loaded=await this.#loadJob(id);
    if(!loaded||!loaded.job.originId)return null;const {job}=loaded;
    if(!job.complete&&job.pending&&!job.cancelling){
      const hash=await e2eeCommandHash(job.pending.command),lookup=await this.#readPacket('receipt',{operationId:job.pending.command.operationId,payloadHash:hash});
      if(lookup.receipt){if(lookup.receipt.payloadHash!==hash)throw new Error('E2EE_INVALID_RECEIPT');if(lookup.receipt.result.cancelled!==true)await this.#acknowledge(id,job,loaded.serial,lookup.receipt.result);}
    }
    return job.complete&&job.originId!==null?{originId:job.originId,revision:job.expected+1}:null;
  }
  async #acknowledge(id:string,job:UploadJob,serial:number,result:Record<string,WireValue>) {
      this.#device.requireOpen();const pending=job.pending,item=job.plan[job.uploaded];if(!pending||!item)throw new Error('E2EE_CORRUPT_OUTBOX');
      const envelope=validateE2eeEnvelope(pending.command.payload.envelope);
      if(await envelopePayloadHash(envelope)!==item.hash||result.revision!==envelope.context.revision||result.payloadHash!==item.hash||result.generation!==job.generation)throw new Error('E2EE_INVALID_RECEIPT');
      job.uploaded++;job.pending=null;job.complete=job.uploaded===job.plan.length;
      const confirmed:LocalWrite[]=[];
      const observed=await this.#confirmed(envelope);if(observed)confirmed.push(observed);
      if(job.complete) {
        const floor=await this.#device.vault.read('key-check',`floor:${id}`);let previous:{revision:number;hash:string}|null=null;
        try{if(floor)previous=JSON.parse(decoder.decode(floor.value));}finally{floor?.value.fill(0);}
        if(previous?.revision===envelope.context.revision&&previous.hash!==item.hash)throw new Error('E2EE_REMOTE_ROLLBACK');
        if(!previous||previous.revision<envelope.context.revision) {
          const value=encoder.encode(JSON.stringify({revision:envelope.context.revision,hash:item.hash}));
          confirmed.push({domain:'key-check',objectId:`floor:${id}`,value,expected:floor?.serial??null});
        }
      }
      try{serial=await this.#saveJob(id,job,serial,confirmed);}finally{confirmed.forEach(change=>change.value.fill(0));}
      return serial;
  }
  /** Resolves the old request under a server writer lock before replacing its
   * ciphertext. Every old draft/job remains encrypted locally for recovery. */
  async rebase(domain:E2eeContext['domain'],objectId:string,expectedRevision:number,metadata?:{filename:string;mediaType:string},originId?:string):Promise<'rebased'|'already-confirmed'> {
    return this.#rebase(domain,objectId,expectedRevision,metadata,originId);
  }
  async replaceReviewed(domain:E2eeContext['domain'],objectId:string,source:Uint8Array,expectedRevision:number,originId:string,metadata:{filename:string;mediaType:string}){
    assertTechnical(originId);const bytes=new Uint8Array(source);
    try{return await this.#rebase(domain,objectId,expectedRevision,metadata,undefined,{bytes,originId});}finally{bytes.fill(0);}
  }
  async #rebase(domain:E2eeContext['domain'],objectId:string,expectedRevision:number,metadata?:{filename:string;mediaType:string},originId?:string,replacement?:{bytes:Uint8Array;originId:string}):Promise<'rebased'|'already-confirmed'> {
    await this.#waitForRefresh();
    if(!this.#refreshed)throw new Error('E2EE_REFRESH_REQUIRED');
    this.#open();const id=await this.#id(domain,objectId),loaded=await this.#loadJob(id);
    if(!loaded){if(!replacement)throw new Error('E2EE_PENDING_SAVE_REQUIRED');await this.prepare(domain,objectId,replacement.bytes,expectedRevision,metadata,replacement.originId);return'rebased';}
    const {job}=loaded;let serial=loaded.serial;
    if(originId!==undefined&&job.originId!==originId)throw new Error('E2EE_PENDING_EDITOR_MISMATCH');
    if(job.complete&&!replacement)return 'already-confirmed';
    if(job.pending) {
      if(!job.cancelling) {
        const value=encoder.encode(JSON.stringify(job));
        job.cancelling=await this.#packet('cancel-put',{original:job.pending as unknown as WireValue});
        try{serial=await this.#saveJob(id,job,serial,[{domain:'local-snapshot',objectId:`${job.draftId}:cancel:${crypto.randomUUID()}`,value,expected:null}]);}finally{value.fill(0);}
      }
      let result:Record<string,WireValue>|undefined;
      if(job.cancelling.command.checkpointHash!==this.#open().checkpoint.hash) {
        const old=job.cancelling;const lookup=await this.#readPacket('receipt',{operationId:old.command.operationId,payloadHash:await e2eeCommandHash(old.command)});
        if(lookup.receipt)result=lookup.receipt.result;
        else {job.cancelling=await this.#packet('cancel-put',old.command.payload,old.command.operationId);serial=await this.#saveJob(id,job,serial);}
      }
      if(!result){this.#device.requireOpen();result=await this.#transport.command(job.cancelling);}
      this.#device.requireOpen();const receipt=result.operationReceipt;
      if(!receipt||typeof receipt!=='object'||Array.isArray(receipt)||receipt.payloadHash!==await e2eeCommandHash(job.pending.command)
        ||!receipt.result||typeof receipt.result!=='object'||Array.isArray(receipt.result))throw new Error('E2EE_INVALID_RECEIPT');
      job.cancelling=null;
      if(receipt.result.cancelled===true){job.pending=null;serial=await this.#saveJob(id,job,serial);}
      else serial=await this.#acknowledge(id,job,serial,receipt.result);
      if(job.complete&&!replacement)return 'already-confirmed';
    }
    if(replacement&&job.complete&&job.expected+1>expectedRevision)throw new Error('E2EE_CONFLICT_REVIEW_STALE');
    const bytes=replacement?new Uint8Array(replacement.bytes):await this.readDraft(domain,objectId);if(!bytes)throw new Error('E2EE_CORRUPT_OUTBOX');
    try{await this.#prepare(domain,objectId,bytes,expectedRevision,metadata??job.metadata,{job,serial,...(replacement?{originId:replacement.originId}:{})});return 'rebased';}finally{bytes.fill(0);}
  }
  async #getEnvelope(domain:E2eeContext['domain'],objectId:string) {
    const response=await this.#readPacket('get',{domain,objectId});
    if(!response.envelopes||response.envelopes.length>1)throw new Error('E2EE_INVALID_RESPONSE');
    return response.envelopes.length?validateE2eeEnvelope(response.envelopes[0]):null;
  }
  async #loadSealedHeads(allowNetwork:boolean) {
    const sealed=this.#open().sealedHeads;if(!sealed)return null;
    let heads=this.#sealedCache.get(sealed.hash);
    if(!heads) {
      const objects:{domain:string;objectId:string;revision:number;payloadHash:string}[]=[];
      const paged=sealed.count>10000,pageSize=paged?256:Math.max(1,sealed.count);
      const missing:number[]=[];
      for(let page=0;page<Math.max(1,Math.ceil(sealed.count/pageSize));page++){
        const key=`heads:${sealed.hash}`+(paged?`:${page}`:'');
        const record=await this.#device.vault.read('key-check',key);
        let rows:typeof objects|undefined;
        if(record){try{rows=JSON.parse(decoder.decode(record.value));}finally{record.value.fill(0);}}
        else{
          if(!allowNetwork)throw new Error('E2EE_SEALED_HEADS_REQUIRED');
          const query:Record<string,WireValue>={cryptoEpoch:sealed.cryptoEpoch};
          if(paged)query.page=page;
          rows=(await this.#readPacket('sealed-heads',query,true)).objects;
          missing.push(page);
        }
        if(!Array.isArray(rows)||rows.length!==Math.min(pageSize,sealed.count-objects.length))throw new Error('E2EE_MANIFEST_MISMATCH');
        objects.push(...rows);
      }
      if(!Array.isArray(objects)||objects.length!==sealed.count||await objectManifestHash(objects)!==sealed.hash)throw new Error('E2EE_MANIFEST_MISMATCH');
      for(const page of missing){
        const key=`heads:${sealed.hash}`+(paged?`:${page}`:'');
        const bytes=encoder.encode(JSON.stringify(objects.slice(page*pageSize,(page+1)*pageSize)));
        try{await this.#device.vault.write([{domain:'key-check',objectId:key,value:bytes,expected:null}]);}finally{bytes.fill(0);}
      }
      heads=new Map(objects.map(item=>[`${item.domain}\0${item.objectId}`,{revision:item.revision,payloadHash:item.payloadHash}]));this.#sealedCache.set(sealed.hash,heads);
    }
    return heads;
  }
  async #sealedHeads(){return this.#loadSealedHeads(false);}
  async #historicalHead(envelope:E2eeEnvelope) {
    const current=this.#open(),context=envelope.context;
    const head=(await this.#sealedHeads())?.get(`${context.domain}\0${context.objectId}`);
    const payloadHash=await envelopePayloadHash(envelope);
    if(head&&(context.revision<head.revision||context.revision===head.revision&&payloadHash!==head.payloadHash))throw new Error('E2EE_REMOTE_ROLLBACK');
    if(context.cryptoEpoch===current.cryptoEpoch)return;
    const sealed=current.sealedHeads;if(!sealed||context.cryptoEpoch>sealed.cryptoEpoch)throw new Error('E2EE_UNSEALED_HISTORY');
    if(!head||head.revision!==context.revision||head.payloadHash!==payloadHash)throw new Error('E2EE_UNSEALED_HISTORY');
  }
  async #rememberRead(id:string,envelope:E2eeEnvelope,chunks:E2eeEnvelope[],payloadHash:string){
    // Concurrent readers can observe the same authenticated version. Keep an
    // identical checkpoint stable, and recheck every floor after a CAS race;
    // retrying never authorizes an older version or repeats a remote request.
    for(let attempt=0;attempt<4;attempt++){
      this.#device.requireOpen();const floorRecord=await this.#device.vault.read('key-check',`floor:${id}`),writes:LocalWrite[]=[];
      try{
        const floor=floorRecord?JSON.parse(decoder.decode(floorRecord.value)) as {revision:number;hash:string}:null;
        if(floor){exactKeys(floor,['revision','hash']);
          if(!Number.isSafeInteger(floor.revision)||floor.revision<1)throw new Error('E2EE_CORRUPT_CHECKPOINT');decodeE2eeBytes(floor.hash,32);
          if(floor.revision>envelope.context.revision||floor.revision===envelope.context.revision&&floor.hash!==payloadHash)throw new Error('E2EE_REMOTE_ROLLBACK');
        }
        if(!floor||floor.revision<envelope.context.revision)writes.push({domain:'key-check',objectId:`floor:${id}`,
          value:encoder.encode(JSON.stringify({revision:envelope.context.revision,hash:payloadHash})),expected:floorRecord?.serial??null});
        for(const record of [...chunks,envelope]){const observed=await this.#confirmed(record);if(observed)writes.push(observed);}
        if(writes.length)await this.#device.vault.write(writes);
        this.#device.requireOpen();return;
      }catch(error){if(!(error instanceof Error)||error.message!=='E2EE_LOCAL_CONFLICT'||attempt===3)throw error;}
      finally{floorRecord?.value.fill(0);writes.forEach(write=>write.value.fill(0));}
    }
  }
  async read(domain:ScopeDomain,objectId:string,expected?:{revision:number;payloadHash:string;currentGeneration?:boolean}):Promise<ScopeRead|null> {
    return this.#read(domain,objectId,expected,this.#getEnvelope.bind(this));
  }
  async #read(domain:ScopeDomain,objectId:string,expected:{revision:number;payloadHash:string;currentGeneration?:boolean}|undefined,
    getEnvelope:EnvelopeReader):Promise<ScopeRead|null> {
    await this.#waitForRefresh();
    this.#open();const id=await this.#id(domain,objectId),floorRecord=await this.#device.vault.read('key-check',`floor:${id}`);
    let floor:{revision:number;hash:string}|null=null;
    try{if(floorRecord)floor=JSON.parse(decoder.decode(floorRecord.value));}finally{floorRecord?.value.fill(0);}
    const envelope=await getEnvelope(domain,objectId);
    if(!envelope){if(floor||(await this.#sealedHeads())?.has(`${domain}\0${objectId}`))throw new Error('E2EE_REMOTE_ROLLBACK');return null;}
    const context=envelope.context,directory=this.#history.get(epochKey({cryptoEpoch:context.cryptoEpoch,securityEpoch:context.securityEpoch,keyId:context.keyId,generation:context.dataGeneration}));
    if(!directory||context.ownerId!==this.#owner||context.scopeId!==this.#scopeId||context.domain!==domain||context.objectId!==objectId)throw new Error('E2EE_CONTEXT_MISMATCH');
    const payloadHash=await envelopePayloadHash(envelope);
    if(expected&&(context.revision!==expected.revision||payloadHash!==expected.payloadHash||
      expected.currentGeneration&&context.dataGeneration!==this.#open().generation))throw new Error('E2EE_MANIFEST_MISMATCH');
    if(floor&&(context.revision<floor.revision||context.revision===floor.revision&&payloadHash!==floor.hash))throw new Error('E2EE_REMOTE_ROLLBACK');
    const root=this.#roots.get(context.keyId);if(!root)throw new Error('E2EE_KEY_UNAVAILABLE');
    await this.#historicalHead(envelope);
    const signer=await contentSigningKey(directory,context);
    const chunks:E2eeEnvelope[]=[];
    const opened=domain==='shared-comment'?{bytes:await openE2eeEnvelope(root,signer,context,envelope),filename:'',mediaType:'application/json'}
      :await openE2eeFile(root,signer,context,envelope,async chunkId=>{const chunk=await getEnvelope('attachment',chunkId);if(!chunk)throw new Error('E2EE_CORRUPT_FILE');await this.#historicalHead(chunk);chunks.push(chunk);return chunk;});
    try{await this.#rememberRead(id,envelope,chunks,payloadHash);return{...opened,revision:context.revision};}
    catch(error){opened.bytes.fill(0);throw error;}
  }
  /** Reuse bounded signed pages while opening the original migrated documents.
   * Individual reads still verify floors, signing keys, envelopes and chunks. */
  async withPagedOriginalReads<T>(domains:readonly ScopeDomain[],open:(read:(domain:ScopeDomain,id:string)=>Promise<ScopeRead|null>)=>Promise<T>):Promise<T> {
    await this.#waitForRefresh();
    const directory=this.#open(), lifecycle=this.#lifecycle;
    const heads=await this.#sealedHeads();
    if(!heads)return open(this.read.bind(this));
    const current=()=>{
      const live=this.#open();
      if(this.#lifecycle!==lifecycle||!this.#refreshed||live.checkpoint.hash!==directory.checkpoint.hash
        ||live.checkpoint.revision!==directory.checkpoint.revision||live.generation!==directory.generation)throw new Error('E2EE_DIRECTORY_CONFLICT');
    };
    const cache=new Map<string,E2eeEnvelope>();
    let bytes=0, rows=0;
    try{
      scan: for(const domain of domains){
        let after='';
        for(;;){
          current();
          const page=(await this.#readPacket('read',{domain,after,limit:50})).envelopes;
          current();
          if(!Array.isArray(page)||page.length>50)throw new Error('E2EE_INVALID_RESPONSE');
          if(page.length===0)break;
          rows+=page.length;
          if(rows>heads.size)break scan;
          for(const raw of page){
            const envelope=validateE2eeEnvelope(raw),context=envelope.context;
            if(context.ownerId!==this.#owner||context.scopeId!==this.#scopeId||context.dataGeneration!==directory.generation
              ||context.domain!==domain||context.objectId<=after)throw new Error('E2EE_INVALID_RESPONSE');
            after=context.objectId;
            const key=`${domain}\0${after}`,head=heads.get(key);
            if(!head||head.revision!==context.revision)continue;
            bytes+=JSON.stringify(envelope).length*2;
            if(bytes>64*1024*1024)break scan;
            cache.set(key,envelope);
          }
        }
      }
      const get:EnvelopeReader=async(domain,id)=>{
        current();
        return cache.get(`${domain}\0${id}`)??this.#getEnvelope(domain,id);
      };
      const result=await open((domain,id)=>this.#read(domain,id,undefined,get));
      current();
      return result;
    }finally{cache.clear();}
  }
  async assertObjectReference(domain:E2eeContext['domain'],objectId:string,revision:number,payloadHash:unknown){
    const directory=this.#open(),envelope=await this.#getEnvelope(domain,objectId);this.#device.requireOpen();
    if(!envelope||envelope.context.ownerId!==this.#owner||envelope.context.scopeId!==this.#scopeId||envelope.context.dataGeneration!==directory.generation
      ||envelope.context.domain!==domain||envelope.context.objectId!==objectId||envelope.context.revision!==revision
      ||typeof payloadHash!=='string'||await envelopePayloadHash(envelope)!==payloadHash)throw new Error('E2EE_OBJECT_REFERENCE_MISMATCH');
    this.#device.requireOpen();
  }
  /** Business intent is durable independently of a checkpoint-bound transport
   * packet. Renewal never changes the intended mutation or replays an import. */
  async executeService(action:'product-commit'|'product-approve'|'stoicheion-grant'|'advice-issue'|'product-bootstrap-start'|'product-bootstrap-stage'|'product-bootstrap-complete'|'resource-create-prepare'|'resource-create-resolve'|'shared-invitations-issue'|'shared-invitation-revoke'|'shared-invitation-respond',payload:Record<string,WireValue>,intentId:string){
    assertTechnical(intentId);const held=snapshotE2eeValue({...payload,intentId}),id=`service:${await hash(`${action}\0${intentId}`)}`;
    for(let attempt=0;attempt<2;attempt++){
      const directory=this.#open(),prior=await this.#device.vault.read('outbox',id);this.#device.requireOpen();let packet:SignedE2eeCommand;
      try{
        let old:SignedE2eeCommand|undefined;if(prior){old=JSON.parse(decoder.decode(prior.value));const command=old!.command;
          const actual=canonicalE2eeValue(command.payload),expected=canonicalE2eeValue(held);
          if(command?.action!==action||command.ownerId!==this.#owner||command.scopeId!==this.#scopeId||command.deviceId!==this.#device.deviceId
            ||actual.length!==expected.length||actual.some((byte,index)=>byte!==expected[index]))throw new Error('E2EE_CORRUPT_OUTBOX');}
        const current=old?.command.expectedRevision===directory.checkpoint.revision&&old.command.securityEpoch===directory.securityEpoch&&old.command.checkpointHash===directory.checkpoint.hash;
        packet=current?old!:await this.#packet(action,held);
        if(!current){const bytes=encoder.encode(JSON.stringify(packet));try{await this.#device.vault.write([
          ...(prior?[{domain:'local-snapshot' as const,objectId:`${id}:attempt:${prior.serial}`,value:prior.value,expected:null}]:[]),
          {domain:'outbox',objectId:id,value:bytes,expected:prior?.serial??null}]);}finally{bytes.fill(0);}}
        this.#device.requireOpen();const result=await this.#transport.command(packet);this.#device.requireOpen();return result;
      }catch(error){if(attempt!==0||!(error instanceof Error)||!['E2EE_STALE_EPOCH','E2EE_DIRECTORY_CONFLICT','E2EE_CHECKPOINT_MISMATCH'].includes(error.message))throw error;}
      finally{prior?.value.fill(0);}
      await this.refresh();this.#device.requireOpen();
    }throw new Error('E2EE_DIRECTORY_CONFLICT');
  }
  /** Catalogue completeness is checked against protected observations and the
   * signed migration/retirement floors. A fresh device still cannot prove that
   * an otherwise malicious server disclosed all previously unseen objects. */
  async contentHeads(){
    await this.#waitForRefresh();
    const directory=this.#open();if(!this.#refreshed||!['active','retirement'].includes(directory.state))throw new Error('E2EE_REFRESH_REQUIRED');
    const objects:{domain:string;objectId:string;revision:number;payloadHash:string}[]=[];let manifestHash:string|null=null,count=-1;
    do{const response=await this.#readPacket('content-heads',{offset:objects.length,manifestHash});this.#device.requireOpen();
      if(!Number.isSafeInteger(response.objectCount)||Number(response.objectCount)<0||Number(response.objectCount)>MAX_CATALOGUE_HEADS||!Array.isArray(response.objects)||response.objects.length>50||typeof response.manifestHash!=='string')throw new Error('E2EE_MANIFEST_MISMATCH');
      decodeE2eeBytes(response.manifestHash,32);if(manifestHash!==null&&(manifestHash!==response.manifestHash||count!==response.objectCount))throw new Error('E2EE_MANIFEST_MISMATCH');
      manifestHash=response.manifestHash;count=response.objectCount!;
      for(const row of response.objects){exactKeys(row,['domain','objectId','revision','payloadHash']);assertTechnical(row.objectId);decodeE2eeBytes(row.payloadHash,32);
        if(!E2EE_DOMAINS.includes(row.domain as E2eeContext['domain'])||!Number.isSafeInteger(row.revision)||row.revision<1)throw new Error('E2EE_MANIFEST_MISMATCH');objects.push({...row});}
      if(objects.length>count||response.objects.length===0&&objects.length<count)throw new Error('E2EE_MANIFEST_MISMATCH');
    }while(objects.length<count);
    if(await objectManifestHash(objects)!==manifestHash)throw new Error('E2EE_MANIFEST_MISMATCH');await this.#assertKnownHeads(objects,false);
    const floors=await this.#sealedHeads(),byId=new Map(objects.map(row=>[`${row.domain}\0${row.objectId}`,row]));
    for(const [id,floor]of floors??[]){const row=byId.get(id);if(!row||row.revision<floor.revision||row.revision===floor.revision&&row.payloadHash!==floor.payloadHash)throw new Error('E2EE_REMOTE_ROLLBACK');}
    this.#device.requireOpen();if(this.#open()!==directory)throw new Error('E2EE_DIRECTORY_CONFLICT');return{objects,manifestHash:manifestHash!,objectCount:count};
  }
  async readProductIndex(after='',limit=50){if(after)assertTechnical(after);if(!Number.isSafeInteger(limit)||limit<1||limit>50)throw new Error('E2EE_INVALID_LIMIT');
    return this.#readPacket('product-index',{after,limit});}
  async readStoicheionState():Promise<unknown>{return this.#readPacket('stoicheion-state',{protocol:1});}
  async readBootstrapState(afterPart=-1){if(!Number.isInteger(afterPart)||afterPart< -1||afterPart>4095)throw new Error('E2EE_INVALID_LIMIT');return this.#readPacket('product-bootstrap-state',{afterPart:afterPart===-1?null:afterPart});}
  async readProductContext(){return this.#readPacket('product-context',{protocol:1});}
  async readProductTemplateAccess(){return this.#readPacket('product-context',{protocol:2});}
  #templateSourceIds(value:unknown,templateId:string,projectId:string,spaceId:string):string[] {
    exactKeys(value,['templateId','projectId','spaceId','sourceProjectIds']);
    if(value.templateId!==templateId||value.projectId!==projectId||value.spaceId!==spaceId)
      throw new Error('E2EE_SCOPE_BINDING_MISMATCH');
    if(!Array.isArray(value.sourceProjectIds)||value.sourceProjectIds.length>50)
      throw new Error('E2EE_SHARED_DOMAIN_INVALID');
    const sources=value.sourceProjectIds.map(id=>{assertTechnical(id);return id;});
    if(sources.some((id,index)=>index>0&&sources[index-1]>=id))throw new Error('E2EE_SHARED_DOMAIN_INVALID');
    return sources;
  }
  async readProductTemplateSources(templateId:string,projectId:string,spaceId:string):Promise<string[]> {
    assertTechnical(templateId);assertTechnical(projectId);assertTechnical(spaceId);
    await this.#waitForRefresh();
    const directory=this.#open();
    if(directory.kind!=='project'||directory.resourceId!==projectId)throw new Error('E2EE_SCOPE_BINDING_MISMATCH');
    const response=await this.#readPacket('product-context',{protocol:3,templateId});
    exactKeys(response,['templateSources','checkpointHash','directoryRevision']);
    if(this.#open()!==directory)throw new Error('E2EE_DIRECTORY_CONFLICT');
    return this.#templateSourceIds(response.templateSources,templateId,projectId,spaceId);
  }
  async openProductProtectedTemplates(entries:readonly {templateId:string;revision:number;record:unknown;eventId?:string}[],projectId:string,spaceId:string) {
    assertTechnical(projectId);assertTechnical(spaceId);
    if(!entries.length||entries.length>10000)throw new Error('E2EE_SHARED_DOMAIN_INVALID');
    const requests=entries.map(({templateId,revision,record,eventId})=>{
      assertTechnical(templateId);
      if(eventId!==undefined)assertTechnical(eventId);
      if(!Number.isSafeInteger(revision)||revision<1)throw new Error('E2EE_PROTECTED_TEMPLATE_INVALID');
      const reference=protectedTemplateReference(record);
      if((reference.revision??1)!==revision)throw new Error('E2EE_TEMPLATE_SOURCE_CONTEXT_MISMATCH');
      return{templateId,revision,reference,eventId};
    });
    if(new Set(requests.map(({templateId,eventId})=>templateId+'\0'+(eventId??''))).size!==entries.length)
      throw new Error('E2EE_SHARED_DOMAIN_INVALID');
    const templateIds=[...new Set(requests.map(({templateId})=>templateId))];
    await this.#waitForRefresh();
    const directory=this.#open();
    if(directory.kind!=='project'||directory.resourceId!==projectId)throw new Error('E2EE_SCOPE_BINDING_MISMATCH');
    const requireCurrent=()=>{
      if(this.#open()!==directory)throw new Error('E2EE_DIRECTORY_CONFLICT');
    };
    const lineage=new Map<string,string[]>();
    for(let offset=0;offset<templateIds.length;offset+=500){
      requireCurrent();
      const batch=templateIds.slice(offset,offset+500);
      const response=await this.#readPacket('product-context',{protocol:4,templateIds:batch});
      exactKeys(response,['templateSources','checkpointHash','directoryRevision']);
      const sources=response.templateSources;
      if(!Array.isArray(sources)||sources.length!==batch.length)throw new Error('E2EE_SHARED_DOMAIN_INVALID');
      for(const [index,id] of batch.entries()){
        const ids=this.#templateSourceIds(sources[index],id,projectId,spaceId);
        if(!ids.some(sourceId=>sourceId!==projectId))throw new Error('E2EE_TEMPLATE_SOURCE_CONTEXT_MISMATCH');
        lineage.set(id,ids);
      }
    }
    const opened=[];
    for (const {templateId,revision,reference,eventId} of requests) {
      requireCurrent();
      const sourceProjectIds=lineage.get(templateId);
      if(!sourceProjectIds)throw new Error('E2EE_TEMPLATE_SOURCE_CONTEXT_MISMATCH');
      try{
        const published=eventId===undefined?null:await this.#latestTemplateAuditPublication(templateId,eventId,reference,requireCurrent);
        const effective=published?.reference??reference;
        opened.push(await this.#openProtectedTemplate(templateId,projectId,spaceId,published?(effective.revision??1):revision,
          effective,sourceProjectIds,directory,requireCurrent,eventId,published?.upload?.payloadHash));
      }catch(error){
        if(eventId===undefined||!(error instanceof Error)||error.message!=='E2EE_TEMPLATE_KEY_UNAVAILABLE')throw error;
        opened.push(null);
      }
    }
    requireCurrent();
    return opened;
  }
  async #openProtectedTemplate(templateId:string,projectId:string,spaceId:string,revision:number,reference:ReturnType<typeof protectedTemplateReference>,
      sourceProjectIds:string[],directory:VerifiedDirectory,requireCurrent:()=>void,eventId?:string,publicationHash?:string) {
    const file=await this.read('shared-project',reference.objectId,publicationHash?{revision:1,payloadHash:publicationHash,currentGeneration:true}:undefined);
    if(!file)throw new Error('E2EE_PRIVATE_FILE_UNAVAILABLE');
    let record:unknown;
    try {
      requireCurrent();
      record=await decodeProtectedTemplatePayload(reference,file);
    } finally { file.bytes.fill(0); }
    requireCurrent();
    exactKeys(record,['format','lineage','capsules','manifest','chunks']);
    const {context}=validateE2eeEnvelope(record.manifest);
    if(context.ownerId!==directory.ownerId||context.dataGeneration!==directory.generation||
      context.securityEpoch>directory.securityEpoch||context.revision!==revision)
      throw new Error('E2EE_TEMPLATE_SOURCE_CONTEXT_MISMATCH');
    const writer=directory.devices.get(context.deviceId);
    if(!writer)throw new Error('E2EE_UNTRUSTED_DEVICE');
    const signer=await signingPublicKey(writer.signingKey);
    requireCurrent();
    const input={lineage:{templateId,projectId,spaceId,sourceProjectIds},context,record,
      deviceId:this.#device.deviceId,receivingKey:this.#device.keys().receiving.privateKey,signer,requireCurrent};
    return eventId===undefined?openProtectedTemplateRecord(input):openProtectedTemplateAudit({...input,eventId});
  }
  async readTransitionCandidates(){return this.#readPacket('resource-transition-candidates',{protocol:1});}
  /** Routing proposal only. The UI must separately obtain explicit consent,
   * and the creation journal must independently verify its pinned anchors. */
  async readProjectCreationPreview(resourceId:string,input:PrivateProjectSelection){
    assertTechnical(resourceId);const selected=validatePrivateProjectSelection(input);
    const response=await this.#readPacket('project-create-preview',{resourceId,topology:selected as unknown as WireValue});
    exactKeys(response,['resourceId','topology','checkpointHash','directoryRevision']);if(response.resourceId!==resourceId)throw new Error('E2EE_SCOPE_BINDING_MISMATCH');
    const topology=validatePrivateProjectTopology(response.topology,this.#device.ownerId);
    const actual=Object.fromEntries((Object.keys(selected) as (keyof PrivateProjectSelection)[]).map(key=>[key,topology[key]]));
    const left=canonicalE2eeValue(selected as unknown as WireValue),right=canonicalE2eeValue(actual as WireValue);
    try{if(left.length!==right.length||left.some((byte,at)=>byte!==right[at]))throw new Error('E2EE_PROJECT_TOPOLOGY_CHANGED');}finally{left.fill(0);right.fill(0);}
    this.#device.requireOpen();return topology;
  }
  async readSharedInvitationPage(after='',limit=50){if(after)assertTechnical(after);if(!Number.isSafeInteger(limit)||limit<1||limit>50)throw new Error('E2EE_INVALID_LIMIT');return this.#readPacket('shared-invitations-page',{after,limit});}
  async readSharedInvitationResponse(id:string){assertTechnical(id);return this.#readPacket('shared-invitation-response-state',{id});}
  async readPendingInvitationPage(after='',limit=50){if(after)assertTechnical(after);if(!Number.isSafeInteger(limit)||limit<1||limit>50)throw new Error('E2EE_INVALID_LIMIT');return this.#readPacket('shared-invitation-pending',{after,limit});}
  async readInvitationState(ids:string[]){if(ids.length>20||new Set(ids).size!==ids.length)throw new Error('E2EE_INVALID_LIMIT');for(const id of ids)assertTechnical(id);return this.#readPacket('shared-invitation-state',{ids});}
  async sharedReadHistory(){const result=await this.#readPacket('shared-read-history',{protocol:1});exactKeys(result,['history','checkpointHash','directoryRevision']);return result.history;}
  async readProductHistory(entityId:string,before:number,limit=5){assertTechnical(entityId);if(!Number.isSafeInteger(before)||before<1||!Number.isInteger(limit)||limit<1||limit>10)throw new Error('E2EE_INVALID_LIMIT');return this.#readPacket('product-history',{entityId,before,limit});}
  async readAdvicePolicy():Promise<unknown>{return this.#readPacket('advice-policy',{protocol:1});}
  async #originalMigrationHeads(){
    this.#open();const frame=[...this.#directoryFrames.values()].find(frame=>frame.state==='active'&&frame.sealedHeads?.cryptoEpoch===0),sealed=frame?.sealedHeads;
    if(!sealed)throw new Error('E2EE_MIGRATION_PROOF_REQUIRED');
    const objects:{domain:string;objectId:string;revision:number;payloadHash:string}[]=[];
    const paged=sealed.count>10000,pageSize=paged?256:Math.max(1,sealed.count);
    for(let page=0;page<Math.max(1,Math.ceil(sealed.count/pageSize));page++){
      const payload:Record<string,WireValue>={cryptoEpoch:0};if(paged)payload.page=page;
      const rows=(await this.#readPacket('sealed-heads',payload)).objects;
      this.#device.requireOpen();
      if(!Array.isArray(rows)||rows.length!==Math.min(pageSize,sealed.count-objects.length))throw new Error('E2EE_MANIFEST_MISMATCH');
      objects.push(...rows);
    }
    if(await objectManifestHash(objects)!==sealed.hash)throw new Error('E2EE_MANIFEST_MISMATCH');
    this.#device.requireOpen();return{sealed,objects};
  }
  async originalMigrationManifest(){
    const {sealed}=await this.#originalMigrationHeads();return{manifestHash:sealed.hash,objectCount:sealed.count};
  }
  async readMigrationOriginal(domain:E2eeContext['domain'],objectId:string){
    const {objects}=await this.#originalMigrationHeads();
    const reference=objects.find(row=>row.domain===domain&&row.objectId===objectId);if(!reference||reference.revision!==1)throw new Error('E2EE_PRIVATE_SEED_REQUIRED');
    const opened=await this.read(domain,objectId,reference);if(!opened)throw new Error('E2EE_PRIVATE_SEED_REQUIRED');return opened;
  }
  async authorizeMembership(intentId:string,changeHash:string){
    await this.#waitForRefresh();
    assertTechnical(intentId);decodeE2eeBytes(changeHash,32);const directory=this.#open(),own=directory.devices.get(this.#device.deviceId);
    if(!this.#refreshed||directory.kind!=='personal'||directory.ownerId!==this.#device.ownerId||directory.state!=='active'||own?.role!=='owner'||own.revoked)throw new Error('E2EE_OWNER_REQUIRED');
    return this.#packet('membership-authorize',{intentId,changeHash});
  }
  async authorizeMembershipAtomic(action:MembershipAtomicStagingAction,input:Record<string,WireValue>){
    const payload=membershipAtomicStagingPayload(action,input);
    await this.#waitForRefresh();
    const directory=this.#open(),own=directory.devices.get(this.#device.deviceId);
    if(!this.#refreshed||directory.kind!=='personal'||directory.ownerId!==this.#device.ownerId||directory.state!=='active'||own?.role!=='owner'||own.revoked)throw new Error('E2EE_OWNER_REQUIRED');
    return this.#packet(action,payload);
  }
  /** Detached owner consent. Only the membership transaction can apply it. */
  async prepareMembershipTemplateConsent(input:unknown,expected:TemplateRekeyPreview['directories'][number],displayedFingerprint:string){
    const payload=membershipTemplateConsentPayload(input);
    if(payload.reviewFingerprint!==displayedFingerprint)throw new Error('E2EE_MEMBERSHIP_FINGERPRINT_REQUIRED');
    const anchor=snapshotE2eeValue(expected);
    await this.#waitForRefresh();
    const directory=this.#membershipTemplateDirectory(anchor);
    return this.#preparedTemplatePacket('membership-template-owner-consent',payload,directory);
  }
  /** Sign the exact template or audit replacement under the library owner's directory. */
  async prepareMembershipTemplatePublication(input:unknown,replacement:unknown,expected:TemplateRekeyPreview['directories'][number],displayedFingerprint:string){
    const {intentId,planHash,reviewFingerprint}=membershipTemplateConsentPayload(input);
    if(reviewFingerprint!==displayedFingerprint)throw new Error('E2EE_MEMBERSHIP_FINGERPRINT_REQUIRED');
    const {proof,upload,operation,publication}=validateMembershipTemplateReplacement(snapshotE2eeValue(replacement));
    const anchor=snapshotE2eeValue(expected);
    if(publication||upload.scopeId!==anchor.scopeId)throw new Error('E2EE_MEMBERSHIP_REVIEW_MISMATCH');
    await this.#waitForRefresh();
    const directory=this.#membershipTemplateDirectory(anchor);
    return this.#preparedTemplatePacket('membership-template-publication',{
      intentId,planHash,reviewFingerprint,replacementHash:membershipAtomicDigest({proof,upload}),operation,
    },directory);
  }
  /** A retry must reuse the signature because the packet page commits to its bytes. */
  async #preparedTemplatePacket(action:string,payload:Record<string,WireValue>,directory:VerifiedDirectory){
    const current=()=>{if(!this.#refreshed||this.#open()!==directory)throw new Error('E2EE_DIRECTORY_CONFLICT');};
    const binding={action,payload,ownerId:directory.ownerId,scopeId:directory.scopeId,deviceId:this.#device.deviceId,
      expectedRevision:directory.checkpoint.revision,checkpointHash:directory.checkpoint.hash,securityEpoch:directory.securityEpoch};
    const fingerprint=membershipAtomicDigest(binding),id=MEMBERSHIP_TEMPLATE_PACKET_PREFIX+fingerprint;
    const read=async()=>{
      const saved=await this.#device.vault.read('outbox',id);
      try{
        current();
        if(!saved)return null;
        const packet=JSON.parse(decoder.decode(saved.value)) as SignedE2eeCommand;
        const {protocol,operationId,...observed}=await verifyE2eeCommand(packet,this.#device.keys().signing.publicKey);
        current();
        assertTechnical(operationId);
        if(protocol!==1||saved.serial!==1||membershipAtomicDigest(observed)!==fingerprint)throw new Error('E2EE_CORRUPT_OUTBOX');
        return {command:snapshotE2eeValue(packet.command),signature:packet.signature};
      }finally{saved?.value.fill(0);}
    };
    const saved=await read();
    if(saved)return saved;
    current();
    const packet=await this.#packet(action,payload),bytes=encoder.encode(JSON.stringify(packet));
    try {
      current();
      await this.#device.vault.write([{domain:'outbox',objectId:id,value:bytes,expected:null}],current);
      current();
      return packet;
    }catch(error){
      if(!(error instanceof Error)||error.message!=='E2EE_LOCAL_CONFLICT')throw error;
      const concurrent=await read();
      if(!concurrent)throw error;
      return concurrent;
    }finally{bytes.fill(0);}
  }
  #membershipTemplateDirectory(anchor:TemplateRekeyPreview['directories'][number]){
    const directory=this.#membershipTemplateReadDirectory(anchor),own=directory.devices.get(this.#device.deviceId);
    if(directory.ownerId!==this.#device.ownerId||own?.role!=='owner')throw new Error('E2EE_OWNER_REQUIRED');
    return directory;
  }
  #membershipTemplateReadDirectory(anchor:TemplateRekeyPreview['directories'][number]){
    const directory=this.#open(),own=directory.devices.get(this.#device.deviceId);
    if(!this.#refreshed||directory.kind!=='project'||directory.state!=='active'||!own||own.revoked||
      own.userId!==this.#device.ownerId)throw new Error('E2EE_MEMBERSHIP_REVIEW_MISMATCH');
    if(directory.scopeId!==anchor.scopeId||directory.ownerId!==anchor.ownerId||directory.resourceId!==anchor.projectId||
      directory.generation!==anchor.generation||directory.checkpoint.revision!==anchor.directoryRevision||
      directory.checkpoint.hash!==anchor.checkpointHash)throw new Error('E2EE_MEMBERSHIP_STALE');
    return directory;
  }
  /** Re-derive an imported proof from the actual ciphertext in normal storage. */
  async verifyMembershipTemplateSuccessor(input:{
    intentId:string;planHash:string;template:TemplateRekeyPreview;spaceId:string;
    previousReference:unknown;previousPayloadHash?:string;
    replacement:import('./membership-atomic-contract.ts').MembershipTemplateReplacement;
  },projected:ReadonlyMap<string,VerifiedDirectory>,guard:()=>void){
    const {intentId,planHash,template,spaceId,previousReference,previousPayloadHash,replacement}=snapshotE2eeValue(input);
    const {proof,upload}=validateMembershipTemplateReplacement(replacement),before=protectedTemplateReference(previousReference);
    const eventId=proof.eventId??undefined,anchor=template.directories.find(row=>row.scopeId===template.libraryScopeId);
    if(!anchor||anchor.scopeId!==this.#scopeId||upload.scopeId!==this.#scopeId||proof.templateId!==template.templateId||
      (eventId===undefined?(before.revision??1)!==template.revision:!template.auditEventIds.includes(eventId)))
      throw new Error('E2EE_MEMBERSHIP_REVIEW_MISMATCH');
    const after=protectedTemplateReference({format:'genesis-protected-shared-template-ref-v2',...proof.successor});
    const expectedId='protected-template:'+membershipAtomicDigest({format:'genesis-membership-template-file-v1',intentId,planHash,
      templateId:template.templateId,eventId:proof.eventId,scopeId:this.#scopeId,reference:before,nextRosterHash:template.nextRosterHash});
    if(after.objectId!==expectedId)throw new Error('E2EE_MEMBERSHIP_REVIEW_MISMATCH');
    await this.#waitForRefresh();
    const directory=this.#membershipTemplateReadDirectory(anchor);
    const current=()=>{guard();if(!this.#refreshed||this.#open()!==directory)throw new Error('E2EE_DIRECTORY_CONFLICT');};
    current();
    const sourceProjectIds=await this.readProductTemplateSources(template.templateId,anchor.projectId,spaceId);current();
    const lineage={templateId:template.templateId,projectId:anchor.projectId,spaceId,sourceProjectIds};
    const libraryDirectory=projected.get(anchor.scopeId);
    const sourceDirectories=template.directories.filter(row=>row.scopeId!==anchor.scopeId).map(row=>{
      const source=projected.get(row.scopeId);
      if(!source)throw new Error('E2EE_MEMBERSHIP_REVIEW_MISMATCH');
      return source;
    });
    if(!libraryDirectory)throw new Error('E2EE_MEMBERSHIP_REVIEW_MISMATCH');
    const original=await this.read('shared-project',before.objectId,
      previousPayloadHash?{revision:1,payloadHash:previousPayloadHash,currentGeneration:true}:undefined);
    if(!original)throw new Error('E2EE_PRIVATE_FILE_UNAVAILABLE');
    let successor:typeof original|null=null;
    try {
      current();
      successor=await this.read('shared-project',after.objectId,{revision:1,payloadHash:upload.payloadHash,currentGeneration:true});current();
      if(!successor)throw new Error('E2EE_PRIVATE_FILE_UNAVAILABLE');
      const beforeContext=validateE2eeEnvelope((await decodeProtectedTemplatePayload(before,original)).manifest).context;current();
      const afterContext=validateE2eeEnvelope((await decodeProtectedTemplatePayload(after,successor)).manifest).context;current();
      const originalSigner=directory.devices.get(beforeContext.deviceId),successorSigner=directory.devices.get(afterContext.deviceId);
      if(!originalSigner||!successorSigner||successorSigner.revoked||successorSigner.role!=='owner'||successorSigner.userId!==directory.ownerId||
        beforeContext.ownerId!==directory.ownerId||afterContext.ownerId!==directory.ownerId||
        beforeContext.dataGeneration!==directory.generation||afterContext.dataGeneration!==directory.generation||
        beforeContext.securityEpoch>directory.securityEpoch||afterContext.securityEpoch!==directory.securityEpoch)
        throw new Error('E2EE_TEMPLATE_SOURCE_CONTEXT_MISMATCH');
      const common={lineage,deviceId:this.#device.deviceId,receivingKey:this.#device.keys().receiving.privateKey,requireCurrent:current};
      const verified=await verifyProtectedTemplateRekeyFiles(
        {...common,reference:before,file:original,context:beforeContext,signer:await signingPublicKey(originalSigner.signingKey)},
        {...common,reference:after,file:successor,context:afterContext,signer:await signingPublicKey(successorSigner.signingKey),
          libraryDirectory,sourceDirectories},template.nextRosterHash,eventId);
      current();
      if(verified.fingerprint!==proof.fingerprint)throw new Error('E2EE_MEMBERSHIP_REVIEW_MISMATCH');
      return {proof:verified,upload:{...upload},reference:after};
    } finally {original.bytes.fill(0);successor?.bytes.fill(0);}
  }
  /** Prepare one immutable successor for the verified owner review. Publishing
   * it still requires the separate signatures and atomic membership commit. */
  async prepareMembershipTemplateReplacement(input:{
    intentId:string;planHash:string;template:TemplateRekeyPreview;spaceId:string;
    reference:unknown;eventId?:string;previousPayloadHash?:string;
  },projected:ReadonlyMap<string,VerifiedDirectory>,guard:()=>void){
    const {intentId,planHash,template,spaceId,reference:previousInput,eventId,previousPayloadHash}=snapshotE2eeValue(input);
    const previousReference=protectedTemplateReference(previousInput);
    assertTechnical(intentId);decodeE2eeBytes(planHash,32);
    if(eventId!==undefined&&!template.auditEventIds.includes(eventId))throw new Error('E2EE_MEMBERSHIP_REVIEW_MISMATCH');
    const anchor=template.directories.find(row=>row.scopeId===template.libraryScopeId);
    if(!anchor||template.libraryScopeId!==this.#scopeId)throw new Error('E2EE_MEMBERSHIP_REVIEW_MISMATCH');
    if(eventId===undefined&&(previousReference.revision??1)!==template.revision)throw new Error('E2EE_MEMBERSHIP_STALE');
    const selected=new Map(projected);
    await this.#waitForRefresh();
    const directory=this.#membershipTemplateDirectory(anchor);
    const current=()=>{guard();if(!this.#refreshed||this.#open()!==directory)throw new Error('E2EE_DIRECTORY_CONFLICT');};
    current();
    const {projectId}=anchor,templateId=template.templateId;
    const sourceProjectIds=await this.readProductTemplateSources(templateId,projectId,spaceId);
    current();
    const lineage={templateId,projectId,spaceId,sourceProjectIds};
    const libraryDirectory=selected.get(anchor.scopeId);
    const sourceDirectories=template.directories.filter(row=>row.scopeId!==anchor.scopeId).map(row=>{
      const source=selected.get(row.scopeId);
      if(!source)throw new Error('E2EE_MEMBERSHIP_REVIEW_MISMATCH');
      return source;
    });
    if(!libraryDirectory)throw new Error('E2EE_MEMBERSHIP_REVIEW_MISMATCH');
    const objectId='protected-template:'+membershipAtomicDigest({format:'genesis-membership-template-file-v1',intentId,planHash,
      templateId,eventId:eventId??null,scopeId:anchor.scopeId,reference:previousReference,nextRosterHash:template.nextRosterHash});
    const original=await this.read('shared-project',previousReference.objectId,
      previousPayloadHash?{revision:1,payloadHash:previousPayloadHash,currentGeneration:true}:undefined);
    if(!original)throw new Error('E2EE_PRIVATE_FILE_UNAVAILABLE');
    let bytes:Uint8Array<ArrayBuffer>|null=null;
    try {
      current();
      const record=await decodeProtectedTemplatePayload(previousReference,original);
      const {context}=validateE2eeEnvelope(record.manifest);
      const writer=directory.devices.get(context.deviceId);
      if(!writer||context.ownerId!==directory.ownerId||context.dataGeneration!==directory.generation||
        context.securityEpoch>directory.securityEpoch)throw new Error('E2EE_TEMPLATE_SOURCE_CONTEXT_MISMATCH');
      const keys=this.#device.keys(),previous={lineage,context,reference:previousReference,file:original,
        deviceId:this.#device.deviceId,receivingKey:keys.receiving.privateKey,signer:await signingPublicKey(writer.signingKey),requireCurrent:current};
      current();
      const revision=(previousReference.revision??1)+1;
      const signer=keys.signing.publicKey;
      const nextScope={lineage,libraryDirectory,sourceDirectories,deviceId:this.#device.deviceId,
        receivingKey:keys.receiving.privateKey,signer,requireCurrent:current};
      bytes=await this.readDraft('shared-project',objectId);
      if(!bytes){
        const prepared=await prepareProtectedTemplateRekeyFile(previous,{...nextScope,
          context:{...context,revision,cryptoEpoch:revision,securityEpoch:directory.securityEpoch,
            keyId:crypto.randomUUID(),deviceId:this.#device.deviceId,operationId:crypto.randomUUID()},
          signingKey:keys.signing.privateKey},template.nextRosterHash,eventId);
        bytes=prepared.bytes;
      }
      const reference=await protectedTemplateFileReference(objectId,revision,bytes);
      const file={bytes,filename:'',mediaType:'application/json',revision:1};
      const successor=await decodeProtectedTemplatePayload(reference,file);
      const nextContext=validateE2eeEnvelope(successor.manifest).context;
      if(nextContext.deviceId!==this.#device.deviceId)throw new Error('E2EE_TEMPLATE_SOURCE_CONTEXT_MISMATCH');
      const proof=await verifyProtectedTemplateRekeyFiles(previous,{...nextScope,context:nextContext,reference,file},template.nextRosterHash,eventId);
      current();
      await this.stageMembershipTemplateRekeyFile(intentId,{reference,bytes},anchor);
      current();
      const upload=await this.uploadStagedMembershipTemplateRekeyFile(intentId,reference,anchor);
      current();
      return {proof,upload,reference};
    } finally {original.bytes.fill(0);bytes?.fill(0);}
  }
  /** Queue the immutable encrypted replacement in the normal file outbox. */
  async stageMembershipTemplateRekeyFile(intentId:string,input:{reference:unknown;bytes:Uint8Array},expected:TemplateRekeyPreview['directories'][number]){
    assertTechnical(intentId);
    const reference=protectedTemplateReference(input.reference),anchor=snapshotE2eeValue(expected);
    if(reference.revision===undefined)throw new Error('E2EE_PROTECTED_TEMPLATE_INVALID');
    const bytes=new Uint8Array(input.bytes),metadata={filename:'',mediaType:'application/json'};
    try{
      await this.#waitForRefresh();
      const directory=this.#membershipTemplateDirectory(anchor);
      await decodeProtectedTemplatePayload(reference,{...metadata,bytes,revision:1});
      if(this.#open()!==directory)throw new Error('E2EE_DIRECTORY_CONFLICT');
      const saved=await this.#loadJob(await this.#id('shared-project',reference.objectId));
      if(saved&&saved.job.originId!==intentId)throw new Error('E2EE_PENDING_EDITOR_MISMATCH');
      const prior=await this.readDraft('shared-project',reference.objectId);
      try{
        if(prior)await decodeProtectedTemplatePayload(reference,{...metadata,bytes:prior,revision:1});
        else await this.#prepare('shared-project',reference.objectId,bytes,0,metadata,undefined,intentId,directory);
        if(this.#open()!==directory)throw new Error('E2EE_DIRECTORY_CONFLICT');
        return reference;
      }finally{prior?.fill(0);}
    }finally{bytes.fill(0);}
  }
  /** Upload an unreferenced ciphertext and authenticate its ordinary readback. */
  async uploadStagedMembershipTemplateRekeyFile(intentId:string,input:unknown,expected:TemplateRekeyPreview['directories'][number]){
    assertTechnical(intentId);
    const reference=protectedTemplateReference(input),anchor=snapshotE2eeValue(expected);
    if(reference.revision===undefined)throw new Error('E2EE_PROTECTED_TEMPLATE_INVALID');
    await this.#waitForRefresh();
    const directory=this.#membershipTemplateDirectory(anchor),domain='shared-project',objectId=reference.objectId;
    const saved=await this.#loadJob(await this.#id(domain,objectId));
    if(!saved||saved.job.originId!==intentId||saved.job.expected!==0||saved.job.size!==reference.size)
      throw new Error('E2EE_PENDING_EDITOR_MISMATCH');
    const prior=await this.readDraft(domain,objectId);
    if(!prior)throw new Error('E2EE_PENDING_SAVE_REQUIRED');
    try { await decodeProtectedTemplatePayload(reference,{...saved.job.metadata,bytes:prior,revision:1}); }
    finally { prior.fill(0); }
    if(this.#open()!==directory)throw new Error('E2EE_DIRECTORY_CONFLICT');
    const payloadHash=saved.job.plan.at(-1)?.hash;
    if(!payloadHash||await this.#flush(domain,objectId,intentId,directory)!==1)throw new Error('E2EE_OBJECT_REFERENCE_MISMATCH');
    if(this.#open()!==directory)throw new Error('E2EE_DIRECTORY_CONFLICT');
    const observed=await this.read(domain,objectId,{revision:1,payloadHash,currentGeneration:true});
    if(!observed)throw new Error('E2EE_PRIVATE_FILE_UNAVAILABLE');
    try {
      await decodeProtectedTemplatePayload(reference,observed);
      if(this.#open()!==directory)throw new Error('E2EE_DIRECTORY_CONFLICT');
      return {scopeId:directory.scopeId,objectId,revision:1,payloadHash};
    } finally { observed.bytes.fill(0); }
  }
  async authorizeMembershipAtomicApply(action:MembershipAtomicApplyAction,input:Record<string,WireValue>){
    const payload=membershipAtomicApplyPayload(action,input);
    await this.#waitForRefresh();
    const directory=this.#open(),own=directory.devices.get(this.#device.deviceId);
    if(!this.#refreshed||directory.kind!=='personal'||directory.ownerId!==this.#device.ownerId||directory.state!=='active'||own?.role!=='owner'||own.revoked)throw new Error('E2EE_OWNER_REQUIRED');
    return this.#packet(action,payload);
  }
  /** Frozen packet for the containing transaction. It cannot be executed by
   * the ordinary command route or renewed into a different directory frame. */
  async prepareMembershipProduct(intentId:string,membershipHash:string,input:ProductMutation[]){
    assertTechnical(intentId);decodeE2eeBytes(membershipHash,32);const operations=input.map(productMutation);
    if(operations.length<1||operations.length>100||new Set(operations.map(row=>row.entityId)).size!==operations.length)throw new Error('E2EE_PRODUCT_BATCH_INVALID');
    const payload=snapshotE2eeValue({intentId,membershipHash,operations}) as unknown as Record<string,WireValue>;
    await this.#waitForRefresh();
    const id='membership-product:'+await hash(this.#scopeId+'\0'+intentId),prior=await this.#device.vault.read('outbox',id);this.#device.requireOpen();
    try{if(prior){const packet=JSON.parse(decoder.decode(prior.value)) as SignedE2eeCommand,c=packet.command;
      const before=canonicalE2eeValue(c.payload),after=canonicalE2eeValue(payload);try{if(c.action!=='product-commit-bound'||c.ownerId!==this.#owner||c.scopeId!==this.#scopeId||c.deviceId!==this.#device.deviceId||before.length!==after.length||before.some((byte,index)=>byte!==after[index]))throw new Error('E2EE_IDEMPOTENCY_CONFLICT');}finally{before.fill(0);after.fill(0);}return snapshotE2eeValue(packet);}
      const directory=this.#open(),own=directory.devices.get(this.#device.deviceId);if(!this.#refreshed||directory.state!=='active'||!own||own.revoked||!['owner','writer'].includes(own.role))throw new Error('E2EE_WRITE_FORBIDDEN');
      const packet=await this.#packet('product-commit-bound',payload),bytes=encoder.encode(JSON.stringify(packet));try{await this.#device.vault.write([{domain:'outbox',objectId:id,value:bytes,expected:null}]);this.#device.requireOpen();}finally{bytes.fill(0);}return snapshotE2eeValue(packet);
    }finally{prior?.value.fill(0);}
  }
  async prepareDeviceAccess(input:DeviceAccessRequest,comparedFingerprint:string){
    input=snapshotE2eeValue(input);
    await this.#waitForRefresh();
    const request=await verifyDeviceAccessRequest(input),directory=this.#open();this.#device.requireOpen();
    const own=directory.devices.get(this.#device.deviceId),target=request.target,challenge=request.challenge;
    if(!this.#refreshed||directory.state!=='active'||directory.ownerId!==this.#device.ownerId||!own||own.revoked||own.role!=='owner'
      ||target.scopeId!==this.#scopeId||target.ownerId!==this.#owner||target.kind!==directory.kind||target.resourceId!==directory.resourceId
      ||target.authority.signingKey!==this.#pin.signingKey||target.authority.receivingKey!==this.#pin.receivingKey)throw new Error('E2EE_SCOPE_BINDING_MISMATCH');
    if(await deviceAccessFingerprint(request)!==comparedFingerprint)throw new Error('E2EE_DEVICE_FINGERPRINT_REQUIRED');
    if(challenge.expiresAt*1000<=Date.now())throw new Error('E2EE_CHALLENGE_EXPIRED');if(directory.devices.has(challenge.deviceId))throw new Error('E2EE_DEVICE_ALREADY_KNOWN');
    const forward=async(grant:{cryptoEpoch:number;keyId:string;capsule:unknown})=>{
      const context={ownerId:this.#owner,scopeId:this.#scopeId,cryptoEpoch:grant.cryptoEpoch,keyId:grant.keyId};
      const capsule=await forwardRoot(grant.capsule,this.#device.keys().receiving.privateKey,{...context,recipientId:this.#device.deviceId},challenge.receivingKey,{...context,recipientId:challenge.deviceId});
      this.#device.requireOpen();if(this.#open()!==directory)throw new Error('E2EE_DIRECTORY_CONFLICT');return capsule;
    };
    const historyCapsules:WireValue[]=[];for(const grant of own.historyCapsules)historyCapsules.push({cryptoEpoch:grant.cryptoEpoch,keyId:grant.keyId,capsule:await forward(grant) as unknown as WireValue});
    const capsule=await forward({cryptoEpoch:directory.cryptoEpoch,keyId:directory.keyId,capsule:own.capsule});
    if(this.#open()!==directory)throw new Error('E2EE_DIRECTORY_CONFLICT');return this.#packet('enroll',{challenge:challenge as unknown as WireValue,selfProof:request.selfProof,historyCapsules,capsule:capsule as unknown as WireValue});
  }
  async confirmMembershipRotation(packet:SignedE2eeCommand){
    const command=packet.command;if(command.scopeId!==this.#scopeId||command.ownerId!==this.#owner||command.action!=='rotate-membership')throw new Error('E2EE_CONTEXT_MISMATCH');
    await this.refresh();const frame=this.#directoryFrames.get(command.expectedRevision+1);
    const expected=await hash(`${command.checkpointHash}\0${await e2eeCommandHash(command)}`);
    if(!frame||frame.checkpoint.hash!==expected||frame.cryptoEpoch!==command.payload.cryptoEpoch||frame.keyId!==command.payload.keyId)throw new Error('E2EE_INVALID_RECEIPT');
    this.#device.requireOpen();
  }
  async reviewRecoveryManifest(){
    await this.#waitForRefresh();
    const directory=this.#open(),own=directory.devices.get(this.#device.deviceId);
    if(!this.#refreshed||directory.ownerId!==this.#device.ownerId||!own||own.revoked||own.role!=='owner'||directory.state!=='active')throw new Error('E2EE_OWNER_REQUIRED');
    const page=await this.#readPacket('active-heads',{offset:0,manifestHash:null});
    const manifest={manifestHash:page.manifestHash as string,objectCount:page.objectCount as number};
    await this.#verifyRotationManifest(directory,manifest,page);
    this.#device.requireOpen();if(this.#open()!==directory)throw new Error('E2EE_DIRECTORY_CONFLICT');
    return{...manifest,checkpoint:{...directory.checkpoint}};
  }
  async #verifyRotationManifest(directory:VerifiedDirectory,manifest:{manifestHash:string;objectCount:number},
    first?:Awaited<ReturnType<ScopeTransport['read']>>){
    decodeE2eeBytes(manifest.manifestHash,32);
    if(!Number.isSafeInteger(manifest.objectCount)||manifest.objectCount<0||manifest.objectCount>MAX_CATALOGUE_HEADS)throw new Error('E2EE_MANIFEST_MISMATCH');
    const objects:NonNullable<Awaited<ReturnType<ScopeTransport['read']>>['objects']>=[];
    do{const response=first??await this.#readPacket('active-heads',{offset:objects.length,manifestHash:objects.length===0?null:manifest.manifestHash});
      first=undefined;
      if(response.manifestHash!==manifest.manifestHash||response.objectCount!==manifest.objectCount||!Array.isArray(response.objects)||response.objects.length>50
        ||objects.length+response.objects.length>manifest.objectCount||response.objects.length===0&&objects.length<manifest.objectCount)throw new Error('E2EE_MANIFEST_MISMATCH');
      objects.push(...response.objects);
    }while(objects.length<manifest.objectCount);
    if(await objectManifestHash(objects)!==manifest.manifestHash)throw new Error('E2EE_MANIFEST_MISMATCH');
    await this.#assertKnownHeads(objects);
    const heads=new Map(objects.map(row=>[`${row.domain}\0${row.objectId}`,row]));
    for(const [id,floor] of await this.#sealedHeads()??[]){const head=heads.get(id);if(!head||head.revision<floor.revision||head.revision===floor.revision&&head.payloadHash!==floor.payloadHash)throw new Error('E2EE_REMOTE_ROLLBACK');}
    // Each current head must prove its historical device authority. The final
    // rotation CAS rejects a concurrent object change after this readback.
    for(const head of objects){exactKeys(head,['domain','objectId','revision','payloadHash']);assertTechnical(head.objectId);decodeE2eeBytes(head.payloadHash,32);
      const envelope=await this.#getEnvelope(head.domain as E2eeContext['domain'],head.objectId);if(!envelope||envelope.context.revision!==head.revision||await envelopePayloadHash(envelope)!==head.payloadHash)throw new Error('E2EE_MANIFEST_MISMATCH');
      const context=envelope.context,frame=this.#history.get(epochKey({cryptoEpoch:context.cryptoEpoch,securityEpoch:context.securityEpoch,keyId:context.keyId,generation:context.dataGeneration}));
      if(!frame||context.ownerId!==this.#owner||context.scopeId!==this.#scopeId||context.domain!==head.domain||context.objectId!==head.objectId||context.dataGeneration!==directory.generation)throw new Error('E2EE_CONTEXT_MISMATCH');
      await verifyE2eeEnvelope(envelope,context,await contentSigningKey(frame,context));await this.#historicalHead(envelope);
      const floor=await this.#device.vault.read('key-check',`floor:${await this.#id(context.domain,context.objectId)}`);
      try{if(floor){const prior=JSON.parse(decoder.decode(floor.value));if(head.revision<prior.revision||head.revision===prior.revision&&head.payloadHash!==prior.hash)throw new Error('E2EE_REMOTE_ROLLBACK');}}finally{floor?.value.fill(0);}
    }
    return objects;
  }
  /** The caller supplies an explicitly reviewed COMPLETE recipient roster. A
   * server preview may propose it, but may never silently approve recipients.
   * Only public HPKE capsules enter the durable retry record or the network. */
  async prepareMembershipRotation(changeHash:string,reviewed:ReviewedDeviceRole[],manifest:{manifestHash:string;objectCount:number},expected:{directoryRevision:number;checkpointHash:string;cryptoEpoch:number;securityEpoch:number;ownerId:string;kind:string;resourceId:string}):Promise<SignedE2eeCommand>{
    reviewed=snapshotE2eeValue(reviewed);manifest=snapshotE2eeValue(manifest);expected=snapshotE2eeValue(expected);
    await this.#waitForRefresh();
    decodeE2eeBytes(changeHash,32);decodeE2eeBytes(manifest.manifestHash,32);const roles=snapshotE2eeValue(reviewed),directory=this.#open(),own=directory.devices.get(this.#device.deviceId);
    if(!this.#refreshed||directory.kind==='personal'||directory.ownerId!==this.#device.ownerId||own?.role!=='owner'||own.revoked||!['active','retirement'].includes(directory.state))throw new Error('E2EE_OWNER_REQUIRED');
    const live=[...directory.devices.values()].filter(row=>!row.revoked),seen=new Set<string>();
    if(!Array.isArray(roles)||roles.length!==live.length||roles.length>MAX_E2EE_ROTATION_ROSTER)throw new Error('E2EE_MEMBERSHIP_ROTATION_INCOMPLETE');
    for(const row of roles){exactKeys(row,['deviceId','role']);assertTechnical(row.deviceId);const known=directory.devices.get(row.deviceId);
      if(!known||known.revoked||seen.has(row.deviceId)||row.role!==null&&!['owner','writer','commenter','reader'].includes(row.role)
        ||known.userId===directory.ownerId&&row.role!=='owner'||known.userId!==directory.ownerId&&row.role==='owner')throw new Error('E2EE_MEMBERSHIP_ROLE_INVALID');seen.add(row.deviceId);}
    const revokedCount=roles.filter(row=>row.role===null).length;
    if(revokedCount>MAX_E2EE_ROTATION_REVOCATIONS||roles.length-revokedCount>MAX_E2EE_ROTATION_RECIPIENTS)throw new Error('E2EE_DIRECTORY_CAPACITY');
    const key=`rotation:${await hash(`${this.#scopeId}\0${changeHash}`)}`,previous=await this.#device.vault.read('outbox',key);this.#device.requireOpen();
    try{
      if(previous){const saved=JSON.parse(decoder.decode(previous.value));exactKeys(saved,['protocol','roles','manifest','packet']);
        if(!saved.manifest||typeof saved.manifest!=='object'||Array.isArray(saved.manifest)||!saved.packet||typeof saved.packet!=='object'||Array.isArray(saved.packet))throw new Error('E2EE_CORRUPT_OUTBOX');
         const manifestSaved=saved.manifest as Record<string,unknown>,packetSaved=saved.packet as SignedE2eeCommand;
         if(saved.protocol!==1||encodeE2eeBytes(canonicalE2eeValue(saved.roles as WireValue))!==encodeE2eeBytes(canonicalE2eeValue(roles))
          ||manifestSaved.manifestHash!==manifest.manifestHash||manifestSaved.objectCount!==manifest.objectCount||packetSaved.command?.payload?.membershipHash!==changeHash
          ||packetSaved.command.scopeId!==this.#scopeId||packetSaved.command.ownerId!==this.#owner||packetSaved.command.deviceId!==this.#device.deviceId||packetSaved.command.action!=='rotate-membership')throw new Error('E2EE_CORRUPT_OUTBOX');
        await verifyE2eeCommand(packetSaved,this.#device.keys().signing.publicKey);return snapshotE2eeValue(packetSaved) as SignedE2eeCommand;
      }
      if(expected.directoryRevision!==directory.checkpoint.revision||expected.checkpointHash!==directory.checkpoint.hash||expected.cryptoEpoch!==directory.cryptoEpoch||expected.securityEpoch!==directory.securityEpoch
        ||expected.ownerId!==this.#owner||expected.kind!==directory.kind||expected.resourceId!==directory.resourceId)throw new Error('E2EE_MEMBERSHIP_STALE');
      const objects=await this.#verifyRotationManifest(directory,manifest);
      this.#device.requireOpen();if(this.#open()!==directory)throw new Error('E2EE_DIRECTORY_CONFLICT');
      const root=freshSecret(),keyId=crypto.randomUUID(),capsules:WireValue[]=[],cryptoEpoch=directory.cryptoEpoch+1;
      try{
        for(const row of roles)if(row.role!==null){const recipient=directory.devices.get(row.deviceId)!;capsules.push({deviceId:row.deviceId,capsule:await sealRoot(root,recipient.receivingKey,{ownerId:this.#owner,scopeId:this.#scopeId,cryptoEpoch,keyId,recipientId:row.deviceId}) as unknown as WireValue});}
        const recoveryCapsule=await sealRoot(root,directory.recoveryKit.authority.receivingKey,{ownerId:this.#owner,scopeId:this.#scopeId,cryptoEpoch,keyId,recipientId:'recovery'});
        this.#device.requireOpen();if(this.#open()!==directory)throw new Error('E2EE_DIRECTORY_CONFLICT');
        await this.#assertKnownHeads(objects);
        const packet=await this.#packet('rotate-membership',{membershipHash:changeHash,revokedDeviceIds:roles.filter(row=>row.role===null).map(row=>row.deviceId),
          roleChanges:roles.filter(row=>row.role!==null) as unknown as WireValue,cryptoEpoch,securityEpoch:directory.securityEpoch+1,keyId,capsules,recoveryCapsule:recoveryCapsule as unknown as WireValue,retiredManifestHash:manifest.manifestHash,retiredObjectCount:manifest.objectCount});
        const bytes=encoder.encode(JSON.stringify({protocol:1,roles,manifest,packet}));try{await this.#device.vault.write([{domain:'outbox',objectId:key,value:bytes,expected:null}]);}finally{bytes.fill(0);}
        return packet;
      }finally{root.fill(0);}
    }finally{previous?.value.fill(0);}
  }
  async objectReference(domain:E2eeContext['domain'],objectId:string){
    const directory=this.#open(),envelope=await this.#getEnvelope(domain,objectId);this.#device.requireOpen();if(!envelope)throw new Error('E2EE_PRIVATE_DOCUMENT_MISSING');
    const context=envelope.context,frame=this.#history.get(epochKey({cryptoEpoch:context.cryptoEpoch,securityEpoch:context.securityEpoch,keyId:context.keyId,generation:context.dataGeneration}));
    if(!frame||context.ownerId!==this.#owner||context.scopeId!==this.#scopeId||context.domain!==domain||context.objectId!==objectId||context.dataGeneration!==directory.generation)throw new Error('E2EE_CONTEXT_MISMATCH');
    const root=this.#roots.get(context.keyId);if(!root)throw new Error('E2EE_KEY_UNAVAILABLE');await this.#historicalHead(envelope);
    const bytes=await openE2eeEnvelope(root,await contentSigningKey(frame,context),context,envelope);bytes.fill(0);this.#device.requireOpen();
    return{scopeId:this.#scopeId,generation:context.dataGeneration,revision:context.revision,payloadHash:await envelopePayloadHash(envelope)};
  }
  verifyServiceProof(input:SignedE2eeCommand){return this.#verifyServiceProof(input);}
  /** Authenticate the successor of a specific audit reference in the library's signed directory. */
  async verifyTemplateAuditPublication(input:unknown,templateId:string,eventId:string,previous:unknown){
    const {proof,upload,publication}=validateMembershipTemplateReplacement(snapshotE2eeValue(input));
    const reference=protectedTemplateReference(previous);
    if(!publication||upload.scopeId!==this.#scopeId||proof.templateId!==templateId||proof.eventId!==eventId||
      !eventId||proof.previous.objectId!==reference.objectId||proof.previous.revision!==(reference.revision??1)||
      proof.previous.size!==reference.size||proof.previous.sha256!==reference.sha256)throw new Error('E2EE_PRODUCT_PROOF_INVALID');
    await this.#verifyServiceProof(publication,true);
    return {reference:protectedTemplateReference({format:'genesis-protected-shared-template-ref-v2',...proof.successor}),upload};
  }
  async readTemplateAuditPublicationPage(templateId:string,eventId:string,previous:unknown){
    assertTechnical(templateId);assertTechnical(eventId);
    let reference=protectedTemplateReference(previous),upload:ReturnType<typeof validateMembershipTemplateReplacement>['upload']|null=null;
    await this.#waitForRefresh();
    const directory=this.#open();
    const response=await this.#readPacket('template-audit-publications',{templateId,eventId,after:reference.revision??1});
    exactKeys(response,['templateId','eventId','replacements','next','checkpointHash','directoryRevision']);
    if(response.templateId!==templateId||response.eventId!==eventId||!Array.isArray(response.replacements)||response.replacements.length>10)
      throw new Error('E2EE_PRODUCT_PROOF_INVALID');
    for(const item of response.replacements){
      ({reference,upload}=await this.verifyTemplateAuditPublication(item,templateId,eventId,reference));
    }
    if(this.#open()!==directory)throw new Error('E2EE_DIRECTORY_CONFLICT');
    if(response.next!==null&&(response.replacements.length!==10||response.next!==reference.revision))
      throw new Error('E2EE_PRODUCT_PROOF_INVALID');
    return {reference,upload,next:response.next as number|null};
  }
  async currentTemplateAuditPredecessor(templateId:string,eventId:string,input:unknown){
    assertTechnical(templateId);assertTechnical(eventId);
    const reference=protectedTemplateReference(input);
    await this.#waitForRefresh();
    const directory=this.#open();
    if(directory.kind!=='project')throw new Error('E2EE_SCOPE_BINDING_MISMATCH');
    const current=()=>{if(this.#open()!==directory)throw new Error('E2EE_DIRECTORY_CONFLICT');};
    const publication=await this.#latestTemplateAuditPublication(templateId,eventId,reference,current);
    current();
    return {reference:publication?.reference??reference,upload:publication?.upload??null};
  }
  async #latestTemplateAuditPublication(templateId:string,eventId:string,reference:ReturnType<typeof protectedTemplateReference>,current:()=>void){
    if(![...this.#directoryFrames.values()].some(frame=>frame.membershipHash!==undefined))return null;
    let result=await this.readTemplateAuditPublicationPage(templateId,eventId,reference);
    current();
    for(let pages=1;result.next!==null;pages++){
      if(pages>=1000)throw new Error('E2EE_SHARED_QUERY_TOO_LARGE');
      const nextResult=await this.readTemplateAuditPublicationPage(templateId,eventId,result.reference);
      current();
      if(!nextResult.upload)throw new Error('E2EE_PRODUCT_PROOF_INVALID');
      result=nextResult;
    }
    return result;
  }
  async #verifyServiceProof(input:SignedE2eeCommand,audit=false){
    this.#open();const packet=snapshotE2eeValue(input),command=packet.command,frame=this.#directoryFrames.get(command.expectedRevision);
    if(!frame||command.ownerId!==this.#owner||command.scopeId!==this.#scopeId||command.checkpointHash!==frame.checkpoint.hash||command.securityEpoch!==frame.securityEpoch
      ||!['product-commit','product-commit-bound','product-approve','product-bootstrap-stage','product-bootstrap-complete','membership-template-publication'].includes(command.action))throw new Error('E2EE_PRODUCT_PROOF_INVALID');
    const signer=frame.devices.get(command.deviceId);if(!signer||signer.revoked)throw new Error('E2EE_PRODUCT_PROOF_INVALID');
    if(command.action.startsWith('product-bootstrap-')&&(signer.role!=='owner'||signer.userId!==frame.ownerId))throw new Error('E2EE_PRODUCT_PROOF_INVALID');
    if(command.action==='product-commit-bound'){
      const accepted=this.#directoryFrames.get(command.expectedRevision+1);if(!accepted||accepted.membershipHash!==command.payload.membershipHash||accepted.cryptoEpoch!==frame.cryptoEpoch+1)throw new Error('E2EE_PRODUCT_PROOF_INVALID');
    }
    if(command.action==='membership-template-publication'){
      const {planHash,reviewFingerprint,operation}=membershipTemplatePublicationPayload(command.payload);
      const accepted=this.#directoryFrames.get(command.expectedRevision+1);
      if(frame.kind!=='project'||signer.role!=='owner'||signer.userId!==frame.ownerId||(operation===null)!==audit||!accepted||
        accepted.membershipHash!==membershipTemplateRotationHash(planHash,reviewFingerprint)||accepted.cryptoEpoch!==frame.cryptoEpoch+1||
        accepted.generation!==frame.generation)throw new Error('E2EE_PRODUCT_PROOF_INVALID');
    }
    if(command.action==='product-commit'||command.action==='product-commit-bound'){
      const operations=command.payload.operations;if(!Array.isArray(operations)||operations.length<1||operations.length>100)throw new Error('E2EE_PRODUCT_PROOF_INVALID');
      for(const row of operations){if(!row||typeof row!=='object'||Array.isArray(row))throw new Error('E2EE_PRODUCT_PROOF_INVALID');const comment=['comment','project-comment'].includes(String(row.kind));
        if(!(comment?['owner','writer','commenter']:['owner','writer']).includes(signer.role))throw new Error('E2EE_PRODUCT_PROOF_INVALID');}
    }
    const key=await crypto.subtle.importKey('spki',decodeE2eeBytes(signer.signingKey,91),{name:'ECDSA',namedCurve:'P-256'},false,['verify']);
    const verified=await verifyE2eeCommand(packet,key);this.#device.requireOpen();return{command:verified,actorId:signer.userId,proofHash:await e2eeCommandHash(verified)};
  }
  async prepareAuroraResult(resultId:string,methodVersion:string){
    if(!/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(resultId)||methodVersion!=='aurora-two-circles-v2')throw new Error('AURORA_RESULT_MISMATCH');
    const directory=this.#open();if(directory.kind!=='personal'||directory.ownerId!==this.#device.ownerId||directory.state!=='active')throw new Error('E2EE_SCOPE_BINDING_MISMATCH');
    const objectId=`aurora-result-live:${resultId}`,envelope=await this.#getEnvelope('aurora',objectId);this.#device.requireOpen();
    if(!envelope||envelope.context.revision!==1)throw new Error('E2EE_AURORA_RESULT_MISSING');
    const payloadHash=await envelopePayloadHash(envelope);await this.assertObjectReference('aurora',objectId,1,payloadHash);
    const payload={id:resultId,methodVersion,objectId,payloadHash},id=`aurora-manifest:${resultId}`,previous=await this.#device.vault.read('outbox',id);this.#device.requireOpen();
    try{
      let packet:SignedE2eeCommand;
      if(previous){packet=JSON.parse(decoder.decode(previous.value));const command=packet.command;
        if(command?.action!=='aurora-result'||command.ownerId!==this.#owner||command.scopeId!==this.#scopeId||command.deviceId!==this.#device.deviceId
          ||JSON.stringify(command.payload)!==JSON.stringify(payload))throw new Error('E2EE_CORRUPT_OUTBOX');
        // A new checkpoint may supersede an unaccepted command. Both requests
        // can only bind this identical immutable object/result identity.
        if(command.expectedRevision!==directory.checkpoint.revision||command.securityEpoch!==directory.securityEpoch||command.checkpointHash!==directory.checkpoint.hash){
          packet=await this.#packet('aurora-result',payload);const bytes=encoder.encode(JSON.stringify(packet));
          try{await this.#device.vault.write([{domain:'local-snapshot',objectId:`${id}:attempt:${previous.serial}`,value:previous.value,expected:null},
            {domain:'outbox',objectId:id,value:bytes,expected:previous.serial}]);}finally{bytes.fill(0);}
        }
      }else{packet=await this.#packet('aurora-result',payload);const bytes=encoder.encode(JSON.stringify(packet));
        try{await this.#device.vault.write([{domain:'outbox',objectId:id,value:bytes,expected:null}]);}finally{bytes.fill(0);}}
      this.#device.requireOpen();const receipt=await this.#transport.command(packet);this.#device.requireOpen();
      if(receipt.id!==resultId||receipt.ready!==true)throw new Error('AURORA_RESULT_MISMATCH');
    }finally{previous?.value.fill(0);}
  }
  close(){this.#lifecycle++;this.#refreshed=false;this.#directory=null;this.#history.clear();this.#directoryFrames.clear();this.#roots.clear();this.#sealedCache.clear();}
}
