import {canonicalE2eeValue,e2eeCommandHash,signE2eeCommand,snapshotE2eeValue,verifyE2eeCommand,type E2eeCommand,type WireValue} from './commands.ts';
import {MAX_E2EE_DIRECTORY_EVENTS,signingPublicKey,type RecoveryArchiveEvidence} from './directory.ts';
import {decodeE2eeBytes,encodeE2eeBytes} from './envelope.ts';
import {assertTechnical,exactKeys,recoverAuthority,retainE2eeSecret,type PublicDeviceKeys,type RecoveryKit} from './keys.ts';
import type {prepareRecoveryReplacementScope} from './recovery-replacement-scope.ts';

const action='approve-recovery-replacement-v2';
type ScopeAnchor={scopeId:string;generation:number;directoryRevision:number;checkpointHash:string;cryptoEpoch:number;securityEpoch:number;
 genesisAuthority:PublicDeviceKeys;rotationHash:string;historyCapsulesHash:string};
export type RecoveryReplacementPlan={protocol:2;ownerId:string;operationId:string;personalScopeId:string;previousAuthority:PublicDeviceKeys;replacementKit:RecoveryKit;
 scopes:ScopeAnchor[];originalArchives:RecoveryArchiveEvidence[]};
export type RecoveryReplacementProofs={previous:string;replacement:string};

function invalid():never{throw new Error('E2EE_RECOVERY_REPLACEMENT_INVALID');}
function pin(value:PublicDeviceKeys){
 exactKeys(value,['signingKey','receivingKey']);
 decodeE2eeBytes(value.signingKey,91);decodeE2eeBytes(value.receivingKey,65);
}
const samePin=(a:PublicDeviceKeys,b:PublicDeviceKeys)=>a.signingKey===b.signingKey&&a.receivingKey===b.receivingKey;
function integer(value:number,maximum=Number.MAX_SAFE_INTEGER){if(!Number.isSafeInteger(value)||value<1||value>maximum)invalid();}

function preparePlan(source:RecoveryReplacementPlan){
 const plan=snapshotE2eeValue(source);
 exactKeys(plan,['protocol','ownerId','operationId','personalScopeId','previousAuthority','replacementKit','scopes','originalArchives']);
 if(plan.protocol!==2||!Array.isArray(plan.scopes)||plan.scopes.length<1||plan.scopes.length>4096||
  !Array.isArray(plan.originalArchives)||plan.originalArchives.length>4096)invalid();
 assertTechnical(plan.ownerId);assertTechnical(plan.operationId);assertTechnical(plan.personalScopeId);pin(plan.previousAuthority);
 const kit=plan.replacementKit;
 exactKeys(kit,['protocol','ownerId','authority','protectedKeys']);
 exactKeys(kit.protectedKeys,['protocol','ownerId','purpose','salt','nonce','ciphertext']);
 if(kit.protocol!==1||kit.ownerId!==plan.ownerId||kit.protectedKeys.protocol!==1||kit.protectedKeys.ownerId!==plan.ownerId||
  kit.protectedKeys.purpose!=='recovery-authority')invalid();
 pin(kit.authority);
 if(kit.authority.signingKey===plan.previousAuthority.signingKey||kit.authority.receivingKey===plan.previousAuthority.receivingKey)invalid();
 decodeE2eeBytes(kit.protectedKeys.salt,32);decodeE2eeBytes(kit.protectedKeys.nonce,12);decodeE2eeBytes(kit.protectedKeys.ciphertext,16,65552);
 let priorScope='';
 for(const scope of plan.scopes){
  exactKeys(scope,['scopeId','generation','directoryRevision','checkpointHash','cryptoEpoch','securityEpoch','genesisAuthority','rotationHash','historyCapsulesHash']);
  assertTechnical(scope.scopeId);if(scope.scopeId<=priorScope)invalid();priorScope=scope.scopeId;
  integer(scope.generation);integer(scope.directoryRevision,MAX_E2EE_DIRECTORY_EVENTS-1);integer(scope.cryptoEpoch);integer(scope.securityEpoch);
  pin(scope.genesisAuthority);
  for(const hash of [scope.checkpointHash,scope.rotationHash,scope.historyCapsulesHash])decodeE2eeBytes(hash,32);
 }
 const personal=plan.scopes.find(scope=>scope.scopeId===plan.personalScopeId);
 if(!personal)return invalid();
 let priorArchive='';const replacements=new Set<string>();
 for(const item of plan.originalArchives){
  exactKeys(item,['sourceId','sourceHash','replacementId','replacementHash','contentManifestHash']);
  assertTechnical(item.sourceId);assertTechnical(item.replacementId);
  if(item.sourceId<=priorArchive||item.sourceId===item.replacementId||replacements.has(item.replacementId))invalid();
  priorArchive=item.sourceId;replacements.add(item.replacementId);
  for(const hash of [item.sourceHash,item.replacementHash,item.contentManifestHash])decodeE2eeBytes(hash,32);
 }
 const command:E2eeCommand={protocol:1,ownerId:plan.ownerId,scopeId:personal.scopeId,deviceId:'recovery',action,
  expectedRevision:personal.directoryRevision,checkpointHash:personal.checkpointHash,securityEpoch:personal.securityEpoch,
  operationId:plan.operationId,payload:{plan:plan as unknown as WireValue}};
 return{plan,command};
}

/** Proves possession of both kits for the exact proposed account transition. */
export async function proveRecoveryReplacement(source:RecoveryReplacementPlan,oldKit:RecoveryKit,oldSecret:Uint8Array,
 newSecret:Uint8Array,current:()=>void):Promise<RecoveryReplacementProofs>{
 const prior=retainE2eeSecret(oldSecret);let next:Uint8Array|undefined;
 try{
  const replacementSecret=retainE2eeSecret(newSecret);next=replacementSecret;
  const {plan,command}=preparePlan(source),previousKit=snapshotE2eeValue(oldKit);
  if(!samePin(previousKit.authority,plan.previousAuthority)||prior.every((byte,index)=>byte===replacementSecret[index]))invalid();
  current();const previous=await recoverAuthority(plan.ownerId,prior,previousKit);current();
  const replacement=await recoverAuthority(plan.ownerId,replacementSecret,plan.replacementKit);current();
  const previousProof=await signE2eeCommand(command,previous.signing.privateKey);current();
  const replacementProof=await signE2eeCommand(command,replacement.signing.privateKey);current();
  return{previous:previousProof.signature,replacement:replacementProof.signature};
 }finally{prior.fill(0);next?.fill(0);}
}

/** Verifies the two attestations against independently selected authorities. */
export async function verifyRecoveryReplacement(source:RecoveryReplacementPlan,proofSource:RecoveryReplacementProofs,
 expectedPrevious:PublicDeviceKeys,expectedReplacement:PublicDeviceKeys,current:()=>void){
 const {plan,command}=preparePlan(source),proofs=snapshotE2eeValue(proofSource);
 exactKeys(proofs,['previous','replacement']);pin(expectedPrevious);pin(expectedReplacement);
 if(!samePin(plan.previousAuthority,expectedPrevious)||!samePin(plan.replacementKit.authority,expectedReplacement))invalid();
 for(const [signature,authority] of [[proofs.previous,plan.previousAuthority],[proofs.replacement,plan.replacementKit.authority]] as const){
  await verifyE2eeCommand({command,signature},await signingPublicKey(authority.signingKey));current();
 }
 const hash=await e2eeCommandHash(command);current();
 return{plan,hash};
}

type PreparedScope=Awaited<ReturnType<typeof prepareRecoveryReplacementScope>>;
async function digest(source:WireValue){
 const bytes=canonicalE2eeValue(source);
 try{return encodeE2eeBytes(new Uint8Array(await crypto.subtle.digest('SHA-256',bytes)));}finally{bytes.fill(0);}
}

/** Signs the complete submission for durable storage before its first send. */
export async function buildRecoveryReplacementSubmission(source:RecoveryReplacementPlan,prepared:PreparedScope[],oldKit:RecoveryKit,
 oldSecret:Uint8Array,newSecret:Uint8Array,device:{deviceId:string;signingKey:CryptoKey},current:()=>void){
 const prior=retainE2eeSecret(oldSecret);let next:Uint8Array|undefined;
 try{
  const replacementSecret=retainE2eeSecret(newSecret);next=replacementSecret;
  const {plan,command}=preparePlan(source),previousKit=snapshotE2eeValue(oldKit),scopes=prepared.map(value=>snapshotE2eeValue(value));
  const {deviceId,signingKey}=device;
  assertTechnical(deviceId);
  if(deviceId==='recovery'||plan.scopes.length!==scopes.length||!samePin(previousKit.authority,plan.previousAuthority)||
   prior.every((byte,index)=>byte===replacementSecret[index]))invalid();
  current();const previous=await recoverAuthority(plan.ownerId,prior,previousKit);current();
  const replacement=await recoverAuthority(plan.ownerId,replacementSecret,plan.replacementKit);current();
  const previousProof=await signE2eeCommand(command,previous.signing.privateKey);current();
  const replacementProof=await signE2eeCommand(command,replacement.signing.privateKey);current();
  const planHash=await e2eeCommandHash(command);current();
  const entries=[];
  for(const [index,scope] of scopes.entries()){
   const anchor=plan.scopes[index];
   if(scope.anchor.scopeId!==anchor.scopeId||await digest(scope.anchor)!==await digest(anchor)||
    await digest(scope.rotation)!==anchor.rotationHash||await digest(scope.historyCapsules)!==anchor.historyCapsulesHash)invalid();
   current();
   const {rotation,historyCapsules}=scope;
   const event:E2eeCommand={...command,scopeId:anchor.scopeId,expectedRevision:anchor.directoryRevision,checkpointHash:anchor.checkpointHash,
    securityEpoch:anchor.securityEpoch,action:'replace-recovery',payload:{protocol:2,planHash,kit:plan.replacementKit as unknown as WireValue,rotation,historyCapsules,
     originalArchives:anchor.scopeId===command.scopeId?plan.originalArchives:[]}};
   const proof=await signE2eeCommand(event,replacement.signing.privateKey);current();
   const directoryEvent=await signE2eeCommand({...event,payload:{...event.payload,selfProof:proof.signature}},previous.signing.privateKey);current();
   entries.push({rotation,historyCapsules,directoryEvent});
  }
  const authorization=await signE2eeCommand({...command,deviceId,action:'commit-recovery-replacement-v2',payload:{planHash}},signingKey);current();
  return{plan,proofs:{previous:previousProof.signature,replacement:replacementProof.signature},scopes:entries,authorization};
 }finally{prior.fill(0);next?.fill(0);}
}
