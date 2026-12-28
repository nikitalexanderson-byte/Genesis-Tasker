import {collectLocalContentArchive,openRetainedContentArchive,retainedContentArchives,retainImportedContentArchive} from './content-archive.ts';
import {IndexedDbDeviceKeyStorage} from './device-vault.ts';
import {verifyRecoveryDirectory} from './directory.ts';
import {recoverAuthority,retainE2eeSecret,type RecoveryKit} from './keys.ts';
import {openRetiredDeviceContent} from './retired-device-content.ts';
import {openReplacementHistory,sealReplacementHistory,storeReplacementHistory} from './recovery-replacement-archive.ts';
import {RecoveryReplacementOperation} from './recovery-replacement-operation.ts';
import {buildRecoveryReplacementSubmission} from './recovery-replacement-plan.ts';
import {prepareRecoveryReplacementScope} from './recovery-replacement-scope.ts';
import type {SignedE2eeCommand} from './commands.ts';
import type {WebPrivateAccount} from './product-session.ts';

type Ports={directory:(scopeId:string)=>Promise<{events:SignedE2eeCommand[]}>;
 send:(request:Awaited<ReturnType<typeof buildRecoveryReplacementSubmission>>)=>Promise<unknown>};
type Review={ownerId:string;operationId:string;previousAuthority:RecoveryKit['authority'];replacementAuthority:RecoveryKit['authority'];
 scopes:{scopeId:string;resourceId:string;kind:'personal'|'space'|'project';revision:number;hash:string}[];
 archives:Awaited<ReturnType<typeof sealReplacementHistory>>[]};

export class WebRecoveryReplacement {
 readonly operation:RecoveryReplacementOperation;
 constructor(private readonly account:WebPrivateAccount,private readonly ports:Ports,private readonly guard:()=>void){
  this.operation=new RecoveryReplacementOperation(account.device,ports.send,ports.directory,()=>this.#current());
 }
 #current(){this.guard();this.account.requireOpen();if(this.account.mode!=='online')throw new Error('E2EE_ONLINE_REQUIRED');}
 async #owned(kit:RecoveryKit){
  this.#current();const ownerId=this.account.ownerId,owned=[];
  for(const scope of await this.account.scopeSummaries()){
   this.#current();const response=await this.ports.directory(scope.scopeId);this.#current();
   if(response.events[0]?.command.ownerId!==ownerId)continue;
   const directory=await verifyRecoveryDirectory(ownerId,scope.scopeId,kit.authority,response.events);this.#current();
   if(directory.kind!==scope.kind||directory.resourceId!==scope.resourceId||directory.state!=='active')throw new Error('E2EE_SCOPE_BINDING_MISMATCH');
   const origin=directory.recoveryOrigin??kit.authority;
   const {client}=await this.account.openScope(scope,origin,ownerId);this.#current();
   owned.push({directory,origin,client,events:response.events});
  }
  if(!owned.some(row=>row.directory.kind==='personal'))throw new Error('E2EE_PERSONAL_SCOPE_REQUIRED');
  return owned.sort((a,b)=>a.directory.scopeId<b.directory.scopeId?-1:1);
 }

 async review(previousKit:RecoveryKit,previousSecret:Uint8Array,replacementKit:RecoveryKit,replacementSecret:Uint8Array):Promise<Review>{
  const prior=retainE2eeSecret(previousSecret);let next:Uint8Array|undefined;
  try{
   const secret=retainE2eeSecret(replacementSecret);next=secret;
   const ownerId=this.account.ownerId;
   await recoverAuthority(ownerId,prior,previousKit);this.#current();
   await recoverAuthority(ownerId,secret,replacementKit);this.#current();
   const owned=await this.#owned(previousKit);this.#current();
   const archived=new Map<string,Review['archives'][number]>();
   const add=async(payload:Parameters<typeof sealReplacementHistory>[0])=>{
    const sealed=await sealReplacementHistory(payload,secret,()=>this.#current());this.#current();
    const existing=archived.get(sealed.sourceId);
    if(existing&&existing.sourceHash!==sealed.sourceHash)throw new Error('E2EE_ORIGINAL_CUSTODY_UNAVAILABLE');
    if(!existing)archived.set(sealed.sourceId,sealed);
   };
   const personal=owned.find(item=>item.directory.kind==='personal');
   if(!personal)throw new Error('E2EE_PERSONAL_SCOPE_REQUIRED');
   for(const reference of personal.directory.recoveryArchives??[])await add(await openReplacementHistory(personal.client,reference,prior,()=>this.#current()));
   let local:Awaited<ReturnType<typeof collectLocalContentArchive>>;
   for(let attempt=0;;attempt++){
    try{local=await collectLocalContentArchive(this.account);break;}
    catch(error){
     this.#current();
     if(attempt>=2||!(error instanceof Error)||!['E2EE_SOURCE_HISTORY_CHANGED','E2EE_BACKUP_CAPTURE_CHANGED'].includes(error.message))throw error;
    }
   }
   this.#current();
   if(local.sections.length)await add(local);
   for(const id of await retainedContentArchives(this.account)){
    const archive=await openRetainedContentArchive(this.account,id);this.#current();
    if(archive.ownerId===ownerId&&archive.sections.length)await add(archive);
   }
   const records=await new IndexedDbDeviceKeyStorage().history(ownerId);this.#current();
   for(const record of records.slice(0,-1)){
    const retired=await openRetiredDeviceContent(ownerId,record.serial,prior,()=>this.#current());
    try{
     const archive=await retired.capture();this.#current();
     if(archive.sections.length)await add(archive);
    }finally{retired.close();}
   }
   if(replacementKit.ownerId!==ownerId||replacementKit.authority.signingKey===previousKit.authority.signingKey||
    replacementKit.authority.receivingKey===previousKit.authority.receivingKey)throw new Error('E2EE_RECOVERY_REPLACEMENT_INVALID');
   this.#current();return{ownerId,operationId:crypto.randomUUID(),archives:[...archived.values()],
    previousAuthority:{...previousKit.authority},replacementAuthority:{...replacementKit.authority},
    scopes:owned.map(({directory})=>({scopeId:directory.scopeId,resourceId:directory.resourceId,kind:directory.kind,
     revision:directory.checkpoint.revision,hash:directory.checkpoint.hash}))};
  }finally{prior.fill(0);next?.fill(0);}
 }

 /** The settings screen calls this only after separate owner confirmation. */
 async prepareConfirmed(review:Review,previousKit:RecoveryKit,previousSecret:Uint8Array,replacementKit:RecoveryKit,replacementSecret:Uint8Array){
  const old=retainE2eeSecret(previousSecret);let next:Uint8Array|undefined;
  try{
   const replacement=retainE2eeSecret(replacementSecret);next=replacement;
   const approved=structuredClone(review);this.#current();
   if(approved.ownerId!==this.account.ownerId)throw new Error('E2EE_ACCOUNT_CHANGED');
   const sameAuthority=(expected:RecoveryKit['authority'],kit:RecoveryKit)=>
    expected.signingKey===kit.authority.signingKey&&expected.receivingKey===kit.authority.receivingKey;
   if(!sameAuthority(approved.previousAuthority,previousKit)||!sameAuthority(approved.replacementAuthority,replacementKit))
    throw new Error('E2EE_RECOVERY_REPLACEMENT_INVALID');
   const status=await this.operation.status();this.#current();
   if(status?.phase==='prepared'||status?.phase==='submitted')throw new Error('E2EE_RECOVERY_REPLACEMENT_PENDING');
   await recoverAuthority(approved.ownerId,old,previousKit);this.#current();
   await recoverAuthority(approved.ownerId,replacement,replacementKit);this.#current();
   const owned=await this.#owned(previousKit);this.#current();
   if(owned.length!==approved.scopes.length||owned.some(({directory},index)=>directory.scopeId!==approved.scopes[index].scopeId||
    directory.checkpoint.revision!==approved.scopes[index].revision||directory.checkpoint.hash!==approved.scopes[index].hash))throw new Error('E2EE_DIRECTORY_CONFLICT');
   const personalBinding=this.account.personal(),personal=personalBinding.client;
   const originalArchives=[];
   for(const archive of approved.archives){
    originalArchives.push(await storeReplacementHistory(personal,archive,()=>this.#current()));this.#current();
   }
   originalArchives.sort((a,b)=>a.sourceId<b.sourceId?-1:1);
   const prepared=[];
   for(const {directory,origin,client,events} of owned){
    const manifest=await client.reviewRecoveryManifest();this.#current();
    if(manifest.checkpoint.revision!==directory.checkpoint.revision||manifest.checkpoint.hash!==directory.checkpoint.hash)throw new Error('E2EE_DIRECTORY_CONFLICT');
    prepared.push(await prepareRecoveryReplacementScope({ownerId:approved.ownerId,scopeId:directory.scopeId,genesisAuthority:origin,
     checkpoint:manifest.checkpoint,events,retiredManifest:{manifestHash:manifest.manifestHash,objectCount:manifest.objectCount}},
    previousKit,old,replacementKit,replacement,()=>this.#current()));
   }
   const submission=await buildRecoveryReplacementSubmission({protocol:2,ownerId:approved.ownerId,operationId:approved.operationId,personalScopeId:personalBinding.directory.scopeId,
    previousAuthority:previousKit.authority,replacementKit,scopes:prepared.map(scope=>scope.anchor),originalArchives},prepared,previousKit,old,replacement,
   {deviceId:this.account.device.deviceId,signingKey:this.account.device.keys().signing.privateKey},()=>this.#current());
   await this.operation.prepare(submission);this.#current();return approved.operationId;
  }finally{old.fill(0);next?.fill(0);}
 }

 async restoreOwnedAreas(kit:RecoveryKit,secret:Uint8Array){
  const held=retainE2eeSecret(secret);
  try{
   this.#current();await recoverAuthority(this.account.ownerId,held,kit);this.#current();
   const personal=await this.account.personal().client.refresh();this.#current();
   if(personal.recoveryKit.authority.signingKey!==kit.authority.signingKey||
    personal.recoveryKit.authority.receivingKey!==kit.authority.receivingKey)throw new Error('E2EE_AUTHORITY_CHANGED');
   const {E2eeSharedTrust,sharedScopeFingerprint}=await import('./shared-trust.ts');this.#current();
   const trust=new E2eeSharedTrust(this.account.ownerId);
   let count=0;
   for(const scope of await this.account.scopeSummaries()){
    this.#current();if(scope.kind==='personal'||scope.state!=='active')continue;
    const response=await this.ports.directory(scope.scopeId);this.#current();
    if(response.events[0]?.command.ownerId!==this.account.ownerId)continue;
    const {directory}=await this.account.recoverOwnedSharedScope(scope,held,kit);this.#current();
    const proposal={scopeId:scope.scopeId,ownerId:this.account.ownerId,kind:scope.kind,resourceId:scope.resourceId,
     authority:directory.recoveryOrigin??directory.recoveryKit.authority};
    const fingerprint=await sharedScopeFingerprint(proposal);this.#current();
    const existing=(await trust.list()).find(row=>row.scopeId===scope.scopeId);this.#current();
    if(existing?.fingerprint!==fingerprint)await trust.accept(proposal,fingerprint);
    this.#current();count++;
   }
   return count;
  }finally{held.fill(0);}
 }

 async history(){this.#current();const directory=await this.account.personal().client.refresh();this.#current();return structuredClone(directory.recoveryArchives??[]);}
 async openHistory(id:string,secret:Uint8Array){
  const held=retainE2eeSecret(secret);
  try{
   const reference=(await this.history()).find(item=>item.replacementId===id);this.#current();
   if(!reference)throw new Error('E2EE_ORIGINAL_CUSTODY_UNAVAILABLE');
   const payload=await openReplacementHistory(this.account.personal().client,reference,held,()=>this.#current());this.#current();
   return retainImportedContentArchive(this.account,payload);
  }finally{held.fill(0);}
 }
}
