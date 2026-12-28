import {MAX_CATALOGUE_HEADS} from './catalogue-limits.ts';
import {canonicalE2eeValue,snapshotE2eeValue,type SignedE2eeCommand,type WireValue} from './commands.ts';
import {MAX_E2EE_DIRECTORY_EVENTS,MAX_E2EE_ROTATION_RECIPIENTS,verifyDeviceDirectory,type DirectoryCheckpoint,type VerifiedDirectory} from './directory.ts';
import {decodeE2eeBytes,encodeE2eeBytes} from './envelope.ts';
import {forwardRoot,freshSecret,openRoot,recoverAuthority,retainE2eeSecret,sealRoot,type PublicDeviceKeys,type RecoveryKit,type RootCapsule} from './keys.ts';

type ScopeInput={ownerId:string;scopeId:string;genesisAuthority:PublicDeviceKeys;checkpoint:DirectoryCheckpoint;events:SignedE2eeCommand[];
 retiredManifest:{manifestHash:string;objectCount:number}};
type ScopeRotation={cryptoEpoch:number;securityEpoch:number;keyId:string;capsules:{deviceId:string;capsule:RootCapsule}[];
 recoveryCapsule:RootCapsule;retiredManifestHash:string;retiredObjectCount:number};
async function hash(value:WireValue){
 const encoded=canonicalE2eeValue(value);
 try{return encodeE2eeBytes(new Uint8Array(await crypto.subtle.digest('SHA-256',encoded)));}finally{encoded.fill(0);}
}
function invalid():never{throw new Error('E2EE_RECOVERY_REPLACEMENT_INVALID');}

/** Prepare new recovery grants for every historic epoch and a fresh root for
 * the current roster. The caller still needs to verify the retained manifest,
 * confirm the complete plan, and submit its atomic operation. */
export async function prepareRecoveryReplacementScope(input:ScopeInput,oldKit:RecoveryKit,oldSecret:Uint8Array,
 nextKit:RecoveryKit,nextSecret:Uint8Array,current:()=>void){
 const prior=retainE2eeSecret(oldSecret);let next:Uint8Array|undefined,root:Uint8Array|undefined;
 try{
  const replacementSecret=retainE2eeSecret(nextSecret);next=replacementSecret;
  const {ownerId,scopeId}=input;
  const anchors=snapshotE2eeValue({genesisAuthority:input.genesisAuthority,checkpoint:input.checkpoint,retiredManifest:input.retiredManifest});
  const old=snapshotE2eeValue(oldKit),kit=snapshotE2eeValue(nextKit);
  const {manifestHash,objectCount}=anchors.retiredManifest;
  decodeE2eeBytes(manifestHash,32);
  if(kit.ownerId!==ownerId||old.ownerId!==ownerId||kit.authority.signingKey===old.authority.signingKey||kit.authority.receivingKey===old.authority.receivingKey||
   !Number.isSafeInteger(objectCount)||objectCount<0||objectCount>MAX_CATALOGUE_HEADS||prior.every((byte,index)=>byte===replacementSecret[index]))invalid();
  const frames=new Map<number,VerifiedDirectory>();
  current();const directory=await verifyDeviceDirectory(ownerId,scopeId,anchors.genesisAuthority,input.events,anchors.checkpoint,
   frame=>{frames.set(frame.cryptoEpoch,frame);});current();
  if(directory.state!=='active'||directory.checkpoint.revision>=MAX_E2EE_DIRECTORY_EVENTS||directory.checkpoint.revision!==anchors.checkpoint.revision||
   directory.recoveryKit.authority.signingKey!==old.authority.signingKey||directory.recoveryKit.authority.receivingKey!==old.authority.receivingKey)invalid();
  const recipients=[...directory.devices.values()].filter(device=>!device.revoked).sort((a,b)=>a.deviceId<b.deviceId?-1:1);
  if(!recipients.length||recipients.length>MAX_E2EE_ROTATION_RECIPIENTS||frames.size!==directory.cryptoEpoch)invalid();
  const previous=await recoverAuthority(ownerId,prior,old);current();
  const replacement=await recoverAuthority(ownerId,replacementSecret,kit);current();
  const historyCapsules=[];
  const activeHistory=new Map(directory.recoveryHistory?.map(grant=>[grant.cryptoEpoch,grant.capsule]));
  for(const frame of frames.values()){
   const context={ownerId,scopeId,cryptoEpoch:frame.cryptoEpoch,keyId:frame.keyId,recipientId:'recovery'};
   const capsule=await forwardRoot(activeHistory.get(frame.cryptoEpoch)??frame.recoveryCapsule,previous.receiving.privateKey,context,kit.authority.receivingKey,context);current();
   await openRoot(capsule,replacement.receiving.privateKey,context);current();
   historyCapsules.push({cryptoEpoch:frame.cryptoEpoch,keyId:frame.keyId,capsule});
  }
  root=freshSecret();const keyId=crypto.randomUUID(),cryptoEpoch=directory.cryptoEpoch+1;
  const recoveryContext={ownerId,scopeId,keyId,cryptoEpoch,recipientId:'recovery'};
  const capsules:ScopeRotation['capsules']=[];
  for(const recipient of recipients){
   const capsule=await sealRoot(root,recipient.receivingKey,{...recoveryContext,recipientId:recipient.deviceId});current();
   capsules.push({deviceId:recipient.deviceId,capsule});
  }
  const recoveryCapsule=await sealRoot(root,kit.authority.receivingKey,recoveryContext);current();
  await openRoot(recoveryCapsule,replacement.receiving.privateKey,recoveryContext);current();
  const rotation:ScopeRotation={cryptoEpoch,securityEpoch:directory.securityEpoch+1,keyId,capsules,recoveryCapsule,retiredManifestHash:manifestHash,retiredObjectCount:objectCount};
  const rotationHash=await hash(rotation),historyCapsulesHash=await hash(historyCapsules);current();
  return{rotation,historyCapsules,anchor:{scopeId,generation:directory.generation,cryptoEpoch:directory.cryptoEpoch,
   securityEpoch:directory.securityEpoch,directoryRevision:directory.checkpoint.revision,checkpointHash:directory.checkpoint.hash,
   genesisAuthority:anchors.genesisAuthority,rotationHash,historyCapsulesHash}};
 }finally{prior.fill(0);next?.fill(0);root?.fill(0);}
}
