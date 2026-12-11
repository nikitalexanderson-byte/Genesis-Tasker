import { MAX_CATALOGUE_HEADS } from './catalogue-limits.ts';
import {sha256} from '@noble/hashes/sha2.js';
import {canonicalE2eeValue,verifyE2eeCommand,e2eeCommandHash,type SignedE2eeCommand,type WireValue} from './commands.ts';
import {decodeE2eeBytes,encodeE2eeBytes,openE2eeEnvelope,validateE2eeEnvelope,type E2eeContext} from './envelope.ts';
import {E2EE_CHUNK_BYTES,E2EE_MAX_FILE_BYTES,envelopePayloadHash,openE2eeFileStream} from './files.ts';
import {HPKE_SUITE,assertTechnical,exactKeys,openRoot} from './keys.ts';
import {contentSigningKey,signingPublicKey,verifyDeviceDirectory,type VerifiedDirectory} from './directory.ts';
import {privateProductDomainAllowed} from './private-paths.ts';
import {parseLegacyMigrationJson} from './legacy-json.ts';
import {productMutation} from './product-contract.ts';
import {validatePrivateProjectTopology} from './project-create-contract.ts';
import {MEMBERSHIP_HASH_FORMAT,validateMembershipChanges,membershipChangesProjection,membershipChangeHashValue,membershipGrantReviewRequired} from './membership-contract.ts';
import {validateMembershipReviewRequest,validateMembershipOwnerApproval,type MembershipReviewRequest} from './membership-exchange.ts';
import {membershipAtomicLocalId,membershipAtomicLocalPageId,membershipAtomicLocalRequestId,validateMembershipAtomicLocalState,
 validateMembershipAtomicLocalPage,validateMembershipAtomicLocalRequest,membershipAtomicLocalPageMatches,membershipAtomicLocalPacketsId,membershipAtomicLocalPacketPageId,
 validateMembershipAtomicLocalPackets,membershipAtomicLocalPacketPageMatches,type MembershipAtomicLocalState,type MembershipAtomicLocalPackets} from './membership-atomic-local.ts';
import {MEMBERSHIP_TEMPLATE_PACKET_PREFIX,MembershipAtomicPacketBindings,membershipAtomicDigest,membershipTemplateConsentPayload,
 membershipTemplatePublicationPayload,type MembershipAtomicPage,type MembershipAtomicPacketContext} from './membership-atomic-contract.ts';
import {membershipAtomicApplyId,membershipAtomicApplyRequestId,validateMembershipAtomicApplyState,type MembershipAtomicApplyState} from './membership-atomic-apply.ts';
import {membershipAtomicApplyPayload,validateMembershipAtomicReceipt,validateMembershipAtomicReceiptPage,membershipAtomicReceiptPageRef,type MembershipAtomicApplyAction} from './membership-atomic-receipts.ts';
import type {SourceStageReadVault} from './source-stage.ts';
import {MEMBERSHIP_ATOMIC_OWNER_PREFIXES,membershipAtomicOwnerId,membershipAtomicOwnerScopeSuffix,validateMembershipAtomicOwnerLocal,
 type MembershipAtomicOwnerState,type MembershipAtomicOwnerPart,type MembershipAtomicOwnerConsent,type MembershipAtomicOwnerRelay} from './membership-atomic-owner.ts';
import {MembershipAtomicReviewCollector,membershipAtomicReviewFingerprint,membershipAtomicRotationShape,type MembershipAtomicReview,type MembershipAtomicReviewPart} from './membership-atomic-review.ts';
import type {DeviceAccessTarget} from './device-access-contract.ts';

type Options={vault:SourceStageReadVault;actor:{ownerId:string;deviceId:string};receivingKey:CryptoKey;selfKeys:{signingKey:string;receivingKey:string};assertCurrent:()=>void;
 outbox:readonly string[];copies:readonly string[];jobHistory:readonly string[];controlHistory:readonly string[];personalScopeId:string|null;
 claimed:(domain:E2eeContext['domain'],id:string)=>boolean;claim:(domain:E2eeContext['domain'],id:string,scopeId:string,role:string)=>void;
 directory:(scopeId:string,select:(frame:VerifiedDirectory)=>boolean)=>Promise<VerifiedDirectory>;
 directoryEvidence?:(scopeId:string)=>Promise<{target:DeviceAccessTarget;events:SignedE2eeCommand[]}>};
type Job={protocol:1;scopeId:string;domain:E2eeContext['domain'];objectId:string;generation:number;cryptoEpoch:number;keyId:string;expected:number;size:number;
 metadata:{filename:string;mediaType:string};originId?:string|null;draftId:string;draftParts:number;plan:{recordId:string;hash:string;expected:number}[];
 uploaded:number;pending:SignedE2eeCommand|null;cancelling:SignedE2eeCommand|null;complete:boolean};
const encoder=new TextEncoder(),decoder=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}),uuid=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const digest=(bytes:Uint8Array)=>encodeE2eeBytes(sha256(bytes));
function equal(a:unknown,b:unknown){const left=canonicalE2eeValue(a as WireValue),right=canonicalE2eeValue(b as WireValue);try{return left.length===right.length&&left.every((byte,at)=>byte===right[at]);}finally{left.fill(0);right.fill(0);}}
function invalid():never{throw new Error('E2EE_PRODUCT_CUSTODY_REVIEW_REQUIRED');}
function integer(value:unknown,min=0,max=Number.MAX_SAFE_INTEGER):asserts value is number{if(!Number.isSafeInteger(value)||(value as number)<min||(value as number)>max)invalid();}
function object(value:unknown):asserts value is Record<string,unknown>{if(!value||typeof value!=='object'||Array.isArray(value))invalid();}

/** All normal outboxes are explicitly authenticated, never skipped as foreign
 * migration prefixes. No network, refresh, signer, receipt replay or writer is
 * exposed. In particular, an interrupted/denied request stays inert evidence. */
export async function inspectRetainedProductCustody(options:Options){
 const {vault,assertCurrent:current,claim,claimed}=options;current();
 const metadata=async(domain:E2eeContext['domain'],id:string,immutable=false)=>{
  const row=await vault.read(domain,id);if(!row)invalid();try{current();if(immutable&&row.serial!==1||row.value.length<1||row.value.length>4*1024*1024)invalid();return parseLegacyMigrationJson(decoder.decode(row.value),'E2EE_PRODUCT_CUSTODY_REVIEW_REQUIRED',4*1024*1024);}finally{row.value.fill(0);}
 };
 const packet=async(input:unknown)=>{
  exactKeys(input,['command','signature']);const signed=input as unknown as SignedE2eeCommand,command=signed.command;
  if(!command||command.deviceId!==options.actor.deviceId&&command.deviceId!=='recovery')invalid();
  const directory=await options.directory(command.scopeId,frame=>frame.checkpoint.revision===command.expectedRevision&&frame.checkpoint.hash===command.checkpointHash&&frame.securityEpoch===command.securityEpoch);current();
  if(directory.ownerId!==command.ownerId)invalid();
  const own=directory.devices.get(options.actor.deviceId),key=command.deviceId==='recovery'?directory.recoveryKit.authority.signingKey:own?.signingKey;
  if(!key||command.deviceId!=='recovery'&&(!own||own.revoked||own.userId!==options.actor.ownerId))invalid();
  await verifyE2eeCommand(signed,await signingPublicKey(key));current();return{signed,command,directory};
 };
 const roles=(value:unknown)=>{
  if(!Array.isArray(value)||value.length>256)invalid();const ids=new Set<string>();for(const row of value){exactKeys(row,['deviceId','role']);assertTechnical(row.deviceId);if(ids.has(row.deviceId)||row.role!==null&&!['owner','writer','commenter','reader'].includes(String(row.role)))invalid();ids.add(row.deviceId);}return value as {deviceId:string;role:string|null}[];
 };
 const capsule=(value:unknown)=>{exactKeys(value,['suite','enc','ciphertext']);if(value.suite!==HPKE_SUITE)invalid();decodeE2eeBytes(value.enc,65);decodeE2eeBytes(value.ciphertext,48);};
 const rotation=async(value:unknown)=>{
  const checked=await packet(value),{command,directory}=checked,payload=command.payload,own=directory.devices.get(options.actor.deviceId);
  if(command.action!=='rotate-membership'||command.deviceId!==options.actor.deviceId||directory.kind==='personal'||directory.ownerId!==options.actor.ownerId||own?.role!=='owner')invalid();
  exactKeys(payload,['membershipHash','revokedDeviceIds','roleChanges','cryptoEpoch','securityEpoch','keyId','capsules','recoveryCapsule','retiredManifestHash','retiredObjectCount']);
  decodeE2eeBytes(payload.membershipHash,32);decodeE2eeBytes(payload.retiredManifestHash,32);integer(payload.retiredObjectCount,0,MAX_CATALOGUE_HEADS);assertTechnical(payload.keyId);
  if(payload.cryptoEpoch!==directory.cryptoEpoch+1||payload.securityEpoch!==directory.securityEpoch+1||!Array.isArray(payload.revokedDeviceIds)||!Array.isArray(payload.capsules))invalid();
  const live=[...directory.devices.values()].filter(device=>!device.revoked),changes=roles(payload.roleChanges),removed=payload.revokedDeviceIds;
  for(const id of removed)assertTechnical(id);if(new Set(removed).size!==removed.length||new Set([...changes.map(row=>row.deviceId),...removed]).size!==live.length||changes.length+removed.length!==live.length)invalid();
  for(const device of live){const change=changes.find(row=>row.deviceId===device.deviceId);if(!change&&!removed.includes(device.deviceId)||device.userId===directory.ownerId&&change?.role!=='owner'||device.userId!==directory.ownerId&&change?.role==='owner')invalid();}
  if(changes.some(row=>row.role===null)||payload.capsules.length!==changes.length)invalid();const recipients=new Set<string>();
  for(const row of payload.capsules){exactKeys(row,['deviceId','capsule']);assertTechnical(row.deviceId);if(recipients.has(row.deviceId)||!changes.some(change=>change.deviceId===row.deviceId))invalid();recipients.add(row.deviceId);capsule(row.capsule);}
  capsule(payload.recoveryCapsule);const self=payload.capsules.find(row=>{object(row);return row.deviceId===options.actor.deviceId;});object(self);
  await openRoot(self.capsule,options.receivingKey,{ownerId:directory.ownerId,scopeId:directory.scopeId,cryptoEpoch:payload.cryptoEpoch as number,keyId:payload.keyId,recipientId:options.actor.deviceId});current();
  return checked;
 };
 const membership=async(input:unknown,id:string)=>{
  object(input);exactKeys(input,['protocol',...(Object.hasOwn(input,'hashFormat')?['hashFormat']:[]),...(Object.hasOwn(input,'ownerApprovals')?['ownerApprovals']:[]),'ownerId','intentId','scopeIds','changes','preview','review','batch','result']);
  if(input.protocol!==1||input.ownerId!==options.actor.ownerId||id!=='membership:'+input.intentId||!Array.isArray(input.scopeIds)||input.scopeIds.length>256||!Array.isArray(input.changes)||input.changes.length<1||input.changes.length>200)invalid();
  assertTechnical(input.intentId);for(const scope of input.scopeIds)assertTechnical(scope);if(!equal(input.scopeIds,[...new Set(input.scopeIds)].sort()))invalid();
  validateMembershipChanges(input.changes,true);
  if(!Object.hasOwn(input,'hashFormat')||membershipGrantReviewRequired(input.changes)){if([input.preview,input.review,input.batch,input.result].some(value=>value!==null)||Object.hasOwn(input,'ownerApprovals')&&(!Array.isArray(input.ownerApprovals)||input.ownerApprovals.length!==0)||!options.personalScopeId)invalid();claim('outbox',id,options.personalScopeId,'membership-plan');return;}
  if(input.hashFormat!==MEMBERSHIP_HASH_FORMAT)invalid();
  const changeHash=digest(canonicalE2eeValue(membershipChangeHashValue(options.actor.ownerId,input.intentId,input.changes,input.scopeIds as string[])));
  const request=()=>validateMembershipReviewRequest({format:'genesis-membership-review-v1',hashFormat:MEMBERSHIP_HASH_FORMAT,actorId:input.ownerId,intentId:input.intentId,scopeIds:input.scopeIds,changes:input.changes,preview:input.preview});
  const peer=async(raw:unknown,source:MembershipReviewRequest)=>{
   const approval=validateMembershipOwnerApproval(raw,source),plan=source.preview.scopePlans.find(row=>row.scopeId===approval.scopeId)!,command=approval.packet.command;
   const frame=await options.directory(plan.scopeId,value=>value.checkpoint.revision===plan.directoryRevision&&value.checkpoint.hash===plan.checkpointHash&&value.cryptoEpoch===plan.cryptoEpoch&&value.securityEpoch===plan.securityEpoch);current();
   if(frame.ownerId!==plan.ownerId||frame.kind!==plan.kind||frame.resourceId!==plan.resourceId)invalid();const signer=frame.devices.get(command.deviceId);
   if(!signer||signer.revoked||signer.userId!==plan.ownerId||signer.role!=='owner')invalid();await verifyE2eeCommand(approval.packet,await signingPublicKey(signer.signingKey));current();
   const live=[...frame.devices.values()].filter(row=>!row.revoked);if(live.length!==plan.roles.length)invalid();
   for(const device of live){const role=plan.roles.find(row=>row.deviceId===device.deviceId);if(!role||device.userId===plan.ownerId&&role.role!=='owner'||device.userId!==plan.ownerId&&role.role==='owner')invalid();}
   return approval;
  };
  if(Object.hasOwn(input,'ownerApprovals')){if(!Array.isArray(input.ownerApprovals)||input.ownerApprovals.length>256)invalid();const scopes=new Set<string>();
   for(const row of input.ownerApprovals){exactKeys(row,['approval','verified']);if(typeof row.verified!=='boolean')invalid();const approval=validateMembershipOwnerApproval(row.approval,request());if(scopes.has(approval.scopeId))invalid();scopes.add(approval.scopeId);
    // An unverified paste stays typed inert local input; it grants no directory
    // trust or scope ownership. Verified relays must prove the owner's signature.
    if(row.verified)await peer(approval,request());}
  }
  if(input.preview!==null){exactKeys(input.preview,['intentId','changeHash','scopePlans']);if(input.preview.intentId!==input.intentId||input.preview.changeHash!==changeHash||!Array.isArray(input.preview.scopePlans)||!equal(input.preview.scopePlans.map(plan=>{object(plan);return plan.scopeId;}).sort(),input.scopeIds))invalid();
   for(const plan of input.preview.scopePlans){exactKeys(plan,['scopeId','ownerId','kind','resourceId','directoryRevision','checkpointHash','cryptoEpoch','securityEpoch','roles','manifest']);assertTechnical(plan.scopeId);const directory=await options.directory(plan.scopeId,frame=>frame.checkpoint.revision===plan.directoryRevision&&frame.checkpoint.hash===plan.checkpointHash&&frame.cryptoEpoch===plan.cryptoEpoch&&frame.securityEpoch===plan.securityEpoch);current();
    if(directory.ownerId!==plan.ownerId||directory.kind!==plan.kind||directory.resourceId!==plan.resourceId)invalid();roles(plan.roles);exactKeys(plan.manifest,['manifestHash','objectCount']);decodeE2eeBytes(plan.manifest.manifestHash,32);integer(plan.manifest.objectCount,0,MAX_CATALOGUE_HEADS);}
  }
  if(input.review!==null){if(!input.preview||!Array.isArray(input.review)||!equal(input.review.map(row=>{exactKeys(row,['scopeId','roles']);roles(row.roles);return row.scopeId;}).sort(),input.scopeIds))invalid();
   for(const row of input.review)if(!equal(row.roles,(input.preview.scopePlans as Record<string,unknown>[]).find(plan=>plan.scopeId===row.scopeId)?.roles))invalid();}
  if(input.batch!==null){
   exactKeys(input.batch,['intentId','changes','authorization','rotations']);if(!input.review||input.batch.intentId!==input.intentId||!equal(membershipChangesProjection(input.batch.changes),membershipChangesProjection(input.changes))||!Array.isArray(input.batch.rotations))invalid();
   const authority=await packet(input.batch.authorization);exactKeys(authority.command.payload,['intentId','changeHash']);
   if(authority.command.action!=='membership-authorize'||authority.directory.kind!=='personal'||authority.directory.ownerId!==options.actor.ownerId||authority.command.payload.intentId!==input.intentId||authority.command.payload.changeHash!==changeHash)invalid();
   const scopeIds:string[]=[];for(const value of input.batch.rotations){exactKeys(value,['command','signature']);const c=value.command as unknown as SignedE2eeCommand['command'];
    if(c.deviceId===options.actor.deviceId&&c.ownerId===options.actor.ownerId){const checked=await rotation(value);if(checked.command.payload.membershipHash!==changeHash)invalid();scopeIds.push(checked.directory.scopeId);}
    else{const imported=(input.ownerApprovals as {approval:unknown;verified:boolean}[]|undefined)?.find(row=>{if(!row.verified)return false;const approval=validateMembershipOwnerApproval(row.approval,request());return approval.scopeId===c.scopeId&&equal(approval.packet,value);});if(!imported)invalid();
     const approval=await peer(imported.approval,request());scopeIds.push(approval.scopeId);}}
   if(!equal(scopeIds.sort(),input.scopeIds))invalid();
  }
  if(input.result!==null){object(input.result);if(!input.batch||input.result.intentId!==input.intentId||input.result.changeHash!==changeHash)invalid();}
  if(!options.personalScopeId)invalid();claim('outbox',id,options.personalScopeId,'membership-plan');
 };
 const ownerRequests=new Map<string,MembershipAtomicReview>();
 const ownerRequest=async(fingerprint:string)=>{
  const cached=ownerRequests.get(fingerprint);if(cached)return cached;if(!options.personalScopeId)invalid();const id=membershipAtomicOwnerId(options.actor.ownerId,fingerprint);
  const state=validateMembershipAtomicOwnerLocal(await metadata('outbox',id,true),options.actor.ownerId) as MembershipAtomicOwnerState;
  if(state.format!=='genesis-membership-atomic-owner-local-v2'||membershipAtomicReviewFingerprint(state.request)!==fingerprint)invalid();ownerRequests.set(fingerprint,state.request);claim('outbox',id,options.personalScopeId,'membership-atomic-owner-input');return state.request;
 };
 const ownerPart=async(request:MembershipAtomicReview,kind:MembershipAtomicReviewPart['kind'],index:number)=>{
  if(!options.personalScopeId)invalid();const fingerprint=membershipAtomicReviewFingerprint(request),id=membershipAtomicOwnerId(options.actor.ownerId,fingerprint,1,':'+kind+':'+index);
  const value=validateMembershipAtomicOwnerLocal(await metadata('outbox',id,true),options.actor.ownerId,request) as MembershipAtomicOwnerPart;
  if(value.format!=='genesis-membership-atomic-owner-part-local-v2'||value.part.kind!==kind||value.part.index!==index)invalid();claim('outbox',id,options.personalScopeId,'membership-atomic-owner-input');return value.part;
 };
 const completeOwnerReview=async(request:MembershipAtomicReview)=>{
  if(!options.directoryEvidence)invalid();const evidence=new Map<string,Awaited<ReturnType<NonNullable<Options['directoryEvidence']>>>>();
  const at=async(scopeId:string)=>{const prior=evidence.get(scopeId);if(prior)return prior;const value=await options.directoryEvidence!(scopeId);current();if(value.target.scopeId!==scopeId)invalid();evidence.set(scopeId,value);return value;};
  const collector=new MembershipAtomicReviewCollector(request,{current,target:async scopeId=>(await at(scopeId)).target,directory:async scopeId=>({events:(await at(scopeId)).events}),checkpoint:async()=>undefined,
   // The archive reader has no writer: hypothetical events and fresh pins are
   // never persisted. Existing authenticated saved history is the only input.
   remember:async()=>{current();}},true);
  for(const kind of ['plan','preview','products'] as const){const refs=kind==='plan'?request.plan.pages:kind==='preview'?request.previewPages:request.productPages;
   for(let index=0;index<refs.length;index++){await collector.consume(await ownerPart(request,kind,index));current();}}
  return collector.finish();
 };
 const ownerControl=async(input:unknown,id:string)=>{
  object(input);if(!options.personalScopeId)invalid();
  if(id.startsWith(MEMBERSHIP_ATOMIC_OWNER_PREFIXES[0])){const state=validateMembershipAtomicOwnerLocal(input,options.actor.ownerId) as MembershipAtomicOwnerState;
   if(state.format!=='genesis-membership-atomic-owner-local-v2')invalid();const fingerprint=membershipAtomicReviewFingerprint(state.request);if(id!==membershipAtomicOwnerId(options.actor.ownerId,fingerprint))invalid();await ownerRequest(fingerprint);return;}
  if(id.startsWith(MEMBERSHIP_ATOMIC_OWNER_PREFIXES[1])){object(input.part);const request=await ownerRequest(String(input.part.fingerprint)),value=validateMembershipAtomicOwnerLocal(input,options.actor.ownerId,request) as MembershipAtomicOwnerPart;
   if(value.format!=='genesis-membership-atomic-owner-part-local-v2')invalid();const part=await ownerPart(request,value.part.kind,value.part.index);if(!equal(value.part,part))invalid();return;}
  const request=await ownerRequest(String(input.fingerprint)),value=validateMembershipAtomicOwnerLocal(input,options.actor.ownerId,request),row=await vault.read('outbox',id);if(!row)invalid();let serial:number;try{serial=row.serial;}finally{row.value.fill(0);}current();
  if(value.format!=='genesis-membership-atomic-owner-consent-local-v2'&&value.format!=='genesis-membership-atomic-owner-relay-local-v2')invalid();
  const consent=value.format==='genesis-membership-atomic-owner-consent-local-v2'?value as MembershipAtomicOwnerConsent:null,relay=value.format==='genesis-membership-atomic-owner-relay-local-v2'?value as MembershipAtomicOwnerRelay:null;
  const scopeId=consent?.scopeId??relay!.approval.scopeId,kind=consent?2:3;if(id!==membershipAtomicOwnerId(options.actor.ownerId,String(input.fingerprint),kind,membershipAtomicOwnerScopeSuffix(scopeId)))invalid();
  if(serial!==(consent?(consent.packet?2:1):(relay!.verified?2:1)))invalid();
  // Even an unverified paste is retained exactly, but supplies no authority.
  if(relay&&!relay.verified){if(request.plan.actorId!==options.actor.ownerId)invalid();claim('outbox',id,options.personalScopeId,'membership-atomic-owner-input');return;}
  const reviewed=await completeOwnerReview(request),scope=reviewed.scopes.find(item=>item.scopeId===scopeId);if(!scope||consent&&(scope.ownerId!==options.actor.ownerId||!equal(scope.roles,consent.roles))||relay&&request.plan.actorId!==options.actor.ownerId)invalid();
  const signed=consent?.packet??relay?.approval.packet;if(signed){membershipAtomicRotationShape(signed,request,scope);
   const frame=await options.directory(scopeId,frame=>frame.checkpoint.revision===scope.directoryRevision&&frame.checkpoint.hash===scope.checkpointHash&&frame.generation===scope.generation);current();const signer=frame.devices.get(signed.command.deviceId);
   if(frame.ownerId!==scope.ownerId||!signer||signer.revoked||signer.role!=='owner'||signer.userId!==scope.ownerId||consent&&signer.deviceId!==options.actor.deviceId)invalid();await verifyE2eeCommand(signed,await signingPublicKey(signer.signingKey));current();
  }claim('outbox',id,options.personalScopeId,'membership-atomic-owner-evidence');
 };
 const atomicStates=new Map<string,MembershipAtomicLocalState>();
 const atomicState=async(intentId:string)=>{
  const cached=atomicStates.get(intentId);if(cached)return cached;
  if(!options.personalScopeId)invalid();const id=membershipAtomicLocalId(options.actor.ownerId,intentId);
  const state=validateMembershipAtomicLocalState(await metadata('outbox',id),options.actor.ownerId);
  if(state.plan.intentId!==intentId)invalid();atomicStates.set(intentId,state);claim('outbox',id,options.personalScopeId,'membership-atomic-stage');
  if(state.ready)for(let index=0;index<state.plan.pages.length;index++){
   const pageId=membershipAtomicLocalPageId(options.actor.ownerId,intentId,index);
   membershipAtomicLocalPageMatches(state,await metadata('outbox',pageId,true));current();claim('outbox',pageId,options.personalScopeId,'membership-atomic-page');
  }return state;
 };
 const atomicSigned=async(state:MembershipAtomicLocalState,page:MembershipAtomicPage)=>{
  if(page.kind==='template-consents'||page.kind==='template-replacements'){
   const packets=page.kind==='template-consents'?page.items:page.items.flatMap(row=>row.publication?[row.publication]:[]);
   for(const signed of packets){
    const c=signed.command;
    const frame=await options.directory(c.scopeId,dir=>dir.checkpoint.revision===c.expectedRevision&&dir.checkpoint.hash===c.checkpointHash&&dir.securityEpoch===c.securityEpoch);current();
    const signer=frame.devices.get(c.deviceId);
    if(frame.kind!=='project'||frame.ownerId!==c.ownerId||!signer||signer.revoked||signer.role!=='owner'||signer.userId!==frame.ownerId)invalid();
    await verifyE2eeCommand(signed,await signingPublicKey(signer.signingKey));current();
   }
   return;
  }
  if(page.kind!=='rotation-packets'&&page.kind!=='product-packets')invalid();
  for(const signed of page.items){const c=signed.command,p=c.payload;
   const frame=await options.directory(c.scopeId,dir=>dir.checkpoint.revision===c.expectedRevision&&dir.checkpoint.hash===c.checkpointHash&&dir.securityEpoch===c.securityEpoch);current();
   const signer=frame.devices.get(c.deviceId);if(frame.ownerId!==c.ownerId||!signer||signer.revoked)invalid();
   await verifyE2eeCommand(signed,await signingPublicKey(signer.signingKey));current();
   if(page.kind==='product-packets'){
    exactKeys(p,['intentId','membershipHash','operations']);assertTechnical(p.intentId);if(!state.plan.scopeIds.includes(frame.scopeId)||!['owner','writer'].includes(signer.role)||!Array.isArray(p.operations)||p.operations.length<1||p.operations.length>100)invalid();
    for(const operation of p.operations)if(productMutation(operation).action==='propose-complete')invalid();continue;
   }
   if(signer.userId!==frame.ownerId||signer.role!=='owner')invalid();
   exactKeys(p,['membershipHash','revokedDeviceIds','roleChanges','cryptoEpoch','securityEpoch','keyId','capsules','recoveryCapsule','retiredManifestHash','retiredObjectCount']);
   assertTechnical(p.keyId);decodeE2eeBytes(p.retiredManifestHash,32);integer(p.retiredObjectCount,0,MAX_CATALOGUE_HEADS);
   if(p.cryptoEpoch!==frame.cryptoEpoch+1||p.securityEpoch!==frame.securityEpoch+1||!Array.isArray(p.revokedDeviceIds)||!Array.isArray(p.capsules))invalid();
   const changes=roles(p.roleChanges),removed=p.revokedDeviceIds,live=[...frame.devices.values()].filter(row=>!row.revoked);
   for(const id of removed)assertTechnical(id);if(changes.some(row=>row.role===null)||new Set([...changes.map(row=>row.deviceId),...removed]).size!==live.length||changes.length+removed.length!==live.length)invalid();
   for(const device of live){const change=changes.find(row=>row.deviceId===device.deviceId);if(!change&&!removed.includes(device.deviceId)||device.userId===frame.ownerId&&change?.role!=='owner'||device.userId!==frame.ownerId&&change?.role==='owner')invalid();}
   if(p.capsules.length!==changes.length)invalid();const recipients=new Set<string>();
   for(const row of p.capsules){exactKeys(row,['deviceId','capsule']);assertTechnical(row.deviceId);if(recipients.has(row.deviceId)||!changes.some(change=>change.deviceId===row.deviceId))invalid();recipients.add(row.deviceId);capsule(row.capsule);}capsule(p.recoveryCapsule);
  }
 };
 const atomicPacketManifests=new Map<string,MembershipAtomicLocalPackets>();
 const atomicPacketContexts=new Map<string,MembershipAtomicPacketContext>();
 const atomicPackets=async(state:MembershipAtomicLocalState)=>{
  const intentId=state.plan.intentId,cached=atomicPacketManifests.get(intentId);if(cached)return cached;if(!state.ready||!options.personalScopeId)invalid();
  const id=membershipAtomicLocalPacketsId(options.actor.ownerId,intentId),manifest=validateMembershipAtomicLocalPackets(await metadata('outbox',id),state);
  atomicPacketManifests.set(intentId,manifest);claim('outbox',id,options.personalScopeId,'membership-atomic-packets');
  if(manifest.ready){
   const binding=new MembershipAtomicPacketBindings(state.plan);
   for(let index=0;index<state.plan.pages.length;index++){
    const row=await metadata('outbox',membershipAtomicLocalPageId(options.actor.ownerId,intentId,index),true);binding.planPage(membershipAtomicLocalPageMatches(state,row).page);
   }
   for(let index=0;index<manifest.pages.length;index++){
    const pageId=membershipAtomicLocalPacketPageId(options.actor.ownerId,intentId,index),checked=membershipAtomicLocalPacketPageMatches(manifest,await metadata('outbox',pageId,true));
    binding.packetPage(checked.page);await atomicSigned(state,checked.page);claim('outbox',pageId,options.personalScopeId,'membership-atomic-packet-page');
   }atomicPacketContexts.set(intentId,binding.complete());
  }return manifest;
 };
 const atomicApplies=new Map<string,MembershipAtomicApplyState>();
 const atomicReceiptId=(intentId:string,index:number)=>'membership-atomic-receipt-page:'+membershipAtomicLocalId(options.actor.ownerId,intentId).slice('membership-atomic-v2:'.length)+':'+index;
 const atomicReceipt=async(value:unknown,id:string,apply:MembershipAtomicApplyState)=>{
  exactKeys(value,['format','ownerId','intentId','planHash','batchHash','index','page']);integer(value.index,0,9999);
  const index=value.index as number,page=validateMembershipAtomicReceiptPage(value.page);
  if(!apply.receipt||value.format!=='genesis-membership-local-receipt-page-v2'||value.ownerId!==options.actor.ownerId||value.intentId!==apply.intentId||value.planHash!==apply.planHash||value.batchHash!==apply.batchHash
   ||id!==atomicReceiptId(apply.intentId,index)||!equal(membershipAtomicReceiptPageRef(index,page),apply.receipt.pages[index]))invalid();
  if(!options.personalScopeId)invalid();claim('outbox',id,options.personalScopeId,'membership-atomic-receipt-page');return page;
 };
 const atomicApply=async(intentId:string)=>{
  const cached=atomicApplies.get(intentId);if(cached)return cached;if(!options.personalScopeId)invalid();
  const id=membershipAtomicApplyId(options.actor.ownerId,intentId),apply=validateMembershipAtomicApplyState(await metadata('outbox',id),options.actor.ownerId),state=await atomicState(intentId),manifest=await atomicPackets(state);
  if(apply.intentId!==intentId||apply.planHash!==state.planHash||apply.batchHash!==manifest.batchHash||!manifest.ready)invalid();
  const context=atomicPacketContexts.get(intentId);if(!context)invalid();
  if(apply.receipt)validateMembershipAtomicReceipt(apply.receipt,state.plan,manifest.pages,context);atomicApplies.set(intentId,apply);claim('outbox',id,options.personalScopeId,'membership-atomic-apply');
  if(apply.complete){
   if(!apply.receipt||state.cancelled)invalid();const rotations=new Map<string,SignedE2eeCommand>(),products=new Map<string,SignedE2eeCommand>();
   for(let index=0;index<manifest.pages.length;index++){
    const page=membershipAtomicLocalPacketPageMatches(manifest,await metadata('outbox',membershipAtomicLocalPacketPageId(options.actor.ownerId,intentId,index),true)).page;
    if(context.hasTemplatePublications&&(page.kind==='template-consents'||page.kind==='template-replacements'))continue;
    if(page.kind!=='rotation-packets'&&page.kind!=='product-packets')invalid();for(const signed of page.items)if(page.kind==='rotation-packets')rotations.set(signed.command.scopeId,signed);else products.set(signed.command.scopeId+'\0'+signed.command.payload.intentId,signed);
   }
   const scopes=new Set<string>(),seenProducts=new Set<string>();
   for(let index=0;index<apply.receipt.pages.length;index++){
    const pageId=atomicReceiptId(intentId,index),page=await atomicReceipt(await metadata('outbox',pageId,true),pageId,apply);
    for(const row of page.items)if(page.kind==='scopes'){
     const scopeRow=row as import('./membership-atomic-receipts.ts').MembershipAtomicScopeReceipt,signed=rotations.get(scopeRow.scopeId);if(!signed||scopes.has(scopeRow.scopeId))invalid();scopes.add(scopeRow.scopeId);
     const c=signed.command,p=c.payload,checkpoint=digest(encoder.encode(c.checkpointHash+'\0'+await e2eeCommandHash(c)));
     const frame=await options.directory(c.scopeId,value=>value.checkpoint.revision===c.expectedRevision+1&&value.checkpoint.hash===checkpoint&&value.membershipHash===p.membershipHash);current();
     if(scopeRow.ownerId!==c.ownerId||scopeRow.result.directoryRevision!==c.expectedRevision+1||scopeRow.result.checkpointHash!==checkpoint||scopeRow.result.cryptoEpoch!==p.cryptoEpoch||scopeRow.result.securityEpoch!==p.securityEpoch
      ||frame.cryptoEpoch!==p.cryptoEpoch||frame.securityEpoch!==p.securityEpoch||!Array.isArray(p.revokedDeviceIds)||scopeRow.result.signInRequired!==(p.revokedDeviceIds.length>0))invalid();
    }else{
     const productRow=row as import('./membership-atomic-receipts.ts').MembershipAtomicProductReceipt,key=productRow.scopeId+'\0'+productRow.intentId,signed=products.get(key);if(!signed||seenProducts.has(key))invalid();seenProducts.add(key);
     const c=signed.command,frame=await options.directory(c.scopeId,value=>value.checkpoint.revision===c.expectedRevision&&value.checkpoint.hash===c.checkpointHash&&value.securityEpoch===c.securityEpoch);current();
     if(frame.devices.get(c.deviceId)?.userId!==productRow.actorId)invalid();const accepted=await options.directory(c.scopeId,value=>value.checkpoint.revision===c.expectedRevision+1&&value.membershipHash===c.payload.membershipHash);current();if(accepted.cryptoEpoch!==frame.cryptoEpoch+1)invalid();
     const operations=(c.payload.operations as unknown[]).map(productMutation);if(operations.length!==productRow.result.results.length)invalid();for(const operation of operations){const result=productRow.result.results.find(value=>value.entityId===operation.entityId);if(!result||result.revision!==operation.expectedRevision+1||result.payloadHash!==operation.payloadHash)invalid();}
    }
   }
   if(!equal([...scopes].sort(),context.scopeIds)||seenProducts.size!==products.size)invalid();
  }return apply;
 };
 const atomic=async(value:unknown,id:string)=>{
  if(!options.personalScopeId)invalid();
  if(id.startsWith('membership-atomic-v2:')){
   const state=validateMembershipAtomicLocalState(value,options.actor.ownerId);
   if(id!==membershipAtomicLocalId(options.actor.ownerId,state.plan.intentId))invalid();await atomicState(state.plan.intentId);
  }else if(id.startsWith('membership-atomic-page:')){
   const row=validateMembershipAtomicLocalPage(value,options.actor.ownerId),state=await atomicState(row.intentId);
   if(id!==membershipAtomicLocalPageId(options.actor.ownerId,row.intentId,row.index))invalid();membershipAtomicLocalPageMatches(state,value);
   // Even a page saved before ready=true must remain an immutable original.
   membershipAtomicLocalPageMatches(state,await metadata('outbox',id,true));claim('outbox',id,options.personalScopeId,'membership-atomic-page');
  }else if(id.startsWith('membership-atomic-packets:')){
   object(value);assertTechnical(value.intentId);const state=await atomicState(value.intentId);
   if(id!==membershipAtomicLocalPacketsId(options.actor.ownerId,value.intentId))invalid();await atomicPackets(state);
  }else if(id.startsWith('membership-atomic-packet-page:')){
   object(value);assertTechnical(value.intentId);const state=await atomicState(value.intentId),manifest=await atomicPackets(state);
   const checked=membershipAtomicLocalPacketPageMatches(manifest,await metadata('outbox',id,true));
   if(id!==membershipAtomicLocalPacketPageId(options.actor.ownerId,value.intentId,checked.index))invalid();await atomicSigned(state,checked.page);claim('outbox',id,options.personalScopeId,'membership-atomic-packet-page');
  }else if(id.startsWith('membership-atomic-apply:')){
   const apply=validateMembershipAtomicApplyState(value,options.actor.ownerId);if(id!==membershipAtomicApplyId(options.actor.ownerId,apply.intentId))invalid();await atomicApply(apply.intentId);
  }else if(id.startsWith('membership-atomic-apply-request:')){
   exactKeys(value,['format','ownerId','action','payload','packet']);const action=value.action as MembershipAtomicApplyAction,payload=membershipAtomicApplyPayload(action,value.payload),apply=await atomicApply(payload.intentId as string);
   if(value.format!=='genesis-membership-apply-request-v2'||value.ownerId!==options.actor.ownerId||payload.planHash!==apply.planHash||payload.batchHash!==apply.batchHash||id!==membershipAtomicApplyRequestId(options.actor.ownerId,action,payload)||!equal(await metadata('outbox',id,true),value))invalid();
   if(action==='membership-atomic-commit'&&!apply.started||action==='membership-atomic-receipt-page'&&(!apply.receipt||!apply.receipt.pages[payload.index as number]))invalid();
   const checked=await packet(value.packet);current();if(checked.command.deviceId!==options.actor.deviceId||checked.directory.scopeId!==options.personalScopeId||checked.directory.kind!=='personal'||checked.directory.ownerId!==options.actor.ownerId||checked.directory.devices.get(options.actor.deviceId)?.role!=='owner'||checked.command.action!==action||!equal(checked.command.payload,payload))invalid();
   claim('outbox',id,options.personalScopeId,'membership-atomic-apply-control');
  }else if(id.startsWith('membership-atomic-receipt-page:')){
   object(value);assertTechnical(value.intentId);const apply=await atomicApply(value.intentId);await atomicReceipt(await metadata('outbox',id,true),id,apply);
  }else{
   const request=validateMembershipAtomicLocalRequest(value,options.actor.ownerId),state=await atomicState(request.payload.intentId as string);
   if(id!==membershipAtomicLocalRequestId(options.actor.ownerId,request.action,request.payload)||request.payload.planHash!==state.planHash||!equal(await metadata('outbox',id,true),value))invalid();
   if(request.action==='membership-atomic-page'){
    const manifest=request.payload.phase==='packets'?await atomicPackets(state):null,ref=(manifest?.pages??state.plan.pages)[request.payload.index as number];
    if(!state.ready||manifest&&!manifest.ready||!ref||ref.pageHash!==request.payload.pageHash)invalid();
   }else if(request.action==='membership-atomic-seal'){
    const manifest=await atomicPackets(state);if(!manifest.ready||request.payload.batchHash!==manifest.batchHash)invalid();
   }else if(request.action==='membership-atomic-preview'&&(!state.ready||request.payload.templateReview!==true&&Number(request.payload.after)>state.plan.scopeIds.length)
    ||request.action==='membership-atomic-begin'&&!state.ready||request.action==='membership-atomic-cancel'&&!state.cancelRequested)invalid();
   const checked=await packet(request.packet),own=checked.directory.devices.get(options.actor.deviceId);current();
   if(checked.command.deviceId!==options.actor.deviceId||checked.directory.scopeId!==options.personalScopeId||checked.directory.kind!=='personal'
    ||checked.directory.ownerId!==options.actor.ownerId||own?.role!=='owner')invalid();
   claim('outbox',id,options.personalScopeId,'membership-atomic-control');
  }
 };
 const groups=new Map<string,string[]>();
 for(const id of options.outbox){
  if(claimed('outbox',id))continue;
  const match=/^([a-f0-9-]{36}):cipher:(0|[1-9][0-9]*)$/.exec(id);
  if(match){if(!uuid.test(match[1])||Number(match[2])>257)invalid();const rows=groups.get(match[1])??[];rows.push(id);groups.set(match[1],rows);}
 }
 const proofs=new Map<string,{scopeId:string;domain:E2eeContext['domain'];objectId:string;size:number;hash:string;metadata:{filename:string;mediaType:string};context:E2eeContext;hashes:readonly string[]}>();
 const inspectGroup=async(draftId:string)=>{
  const prior=proofs.get(draftId);if(prior)return prior;
  const ids=groups.get(draftId);if(!ids?.length)invalid();ids.sort((a,b)=>Number(a.slice(a.lastIndexOf(':')+1))-Number(b.slice(b.lastIndexOf(':')+1)));
  if(ids.some((id,index)=>id!==`${draftId}:cipher:${index}`))invalid();
  const headers:{id:string;context:E2eeContext;hash:string}[]=[];
  for(const id of ids){const envelope=validateE2eeEnvelope(await metadata('outbox',id,true));headers.push({id,context:envelope.context,hash:await envelopePayloadHash(envelope)});current();}
  const last=headers.at(-1)!,context=last.context,frame=await options.directory(context.scopeId,dir=>dir.cryptoEpoch===context.cryptoEpoch&&dir.securityEpoch===context.securityEpoch&&dir.keyId===context.keyId&&dir.generation===context.dataGeneration);current();
  const own=frame.devices.get(options.actor.deviceId);
  if(!own||own.userId!==options.actor.ownerId||context.ownerId!==frame.ownerId||context.deviceId!==options.actor.deviceId||context.writerProtocol!==9||context.schemaVersion!==1
   ||!privateProductDomainAllowed(frame.kind,context.domain))invalid();
  const signer=await contentSigningKey(frame,context),root=await openRoot(own.capsule,options.receivingKey,{ownerId:frame.ownerId,scopeId:frame.scopeId,cryptoEpoch:frame.cryptoEpoch,keyId:frame.keyId,recipientId:options.actor.deviceId});current();
  const byCoordinate=new Map<string,typeof headers[number]>(),used=new Set<string>();
  for(const header of headers){const c=header.context;
   if(c.ownerId!==frame.ownerId||c.scopeId!==frame.scopeId||c.deviceId!==context.deviceId||c.cryptoEpoch!==context.cryptoEpoch||c.securityEpoch!==context.securityEpoch||c.keyId!==context.keyId
    ||c.dataGeneration!==context.dataGeneration||c.writerProtocol!==9||c.schemaVersion!==1||header!==last&&(c.domain!=='attachment'||c.revision!==1))invalid();
   const coordinate=c.domain+'\0'+c.objectId;if(byCoordinate.has(coordinate))invalid();byCoordinate.set(coordinate,header);
  }
  const load=async(header:typeof headers[number])=>{
   const value=validateE2eeEnvelope(await metadata('outbox',header.id,true));if(!equal(value.context,header.context)||await envelopePayloadHash(value)!==header.hash)invalid();current();
   claim('outbox',header.id,frame.scopeId,'product-cipher');return value;
  };
  const manifest=await load(last),hash=sha256.create();let size=0,description={filename:'',mediaType:'application/json'};
  try{
   if(context.domain==='shared-comment'){
    if(headers.length!==1)invalid();const bytes=await openE2eeEnvelope(root,signer,context,manifest);try{current();if(bytes.length>65536)invalid();size=bytes.length;hash.update(bytes);}finally{bytes.fill(0);}
   }else{const opened=await openE2eeFileStream({root,signer,expectedContext:context,manifestEnvelope:manifest,assertCurrent:current,
    fetchChunk:async objectId=>{const item=byCoordinate.get('attachment\0'+objectId);if(!item||item===last||used.has(item.id))invalid();used.add(item.id);return load(item);},
    writeQuarantinedPlaintext:async bytes=>{current();size+=bytes.length;hash.update(bytes);}});description={filename:opened.filename,mediaType:opened.mediaType};}
   if(used.size!==headers.length-1)invalid();const bodyHash=hash.digest();let plaintextHash:string;try{plaintextHash=encodeE2eeBytes(bodyHash);}finally{bodyHash.fill(0);}
   const draftHash=sha256.create();let draftSize=0;
   try{
    const parts=Math.ceil(size/E2EE_CHUNK_BYTES),actual=(await vault.listLocal('draft',draftId+':')).sort(),expected=Array.from({length:parts},(_,at)=>`${draftId}:${at}`).sort();current();if(!equal(actual,expected))invalid();
    for(let at=0;at<parts;at++){const id=`${draftId}:${at}`,row=await vault.read('draft',id);if(!row)invalid();try{current();if(row.serial!==1||row.value.length!==Math.min(E2EE_CHUNK_BYTES,size-draftSize))invalid();draftHash.update(row.value);draftSize+=row.value.length;claim('draft',id,frame.scopeId,'product-draft');}finally{row.value.fill(0);}}
    const bytes=draftHash.digest();try{if(draftSize!==size||encodeE2eeBytes(bytes)!==plaintextHash)invalid();}finally{bytes.fill(0);}
   }finally{draftHash.destroy();}
   const proof={scopeId:frame.scopeId,domain:context.domain,objectId:context.objectId,size,hash:plaintextHash,metadata:description,context,hashes:headers.map(header=>header.hash)};proofs.set(draftId,proof);return proof;
  }finally{hash.destroy();}
 };
 const inspectJob=async(input:unknown,id:string,domain:'outbox'|'local-snapshot')=>{
  object(input);exactKeys(input,['protocol','scopeId','domain','objectId','generation','cryptoEpoch','keyId','expected','size','metadata','draftId','draftParts','plan','uploaded','pending','cancelling','complete',...(Object.hasOwn(input,'originId')?['originId']:[])]);
  const job=input as unknown as Job;
  if(job.protocol!==1||!uuid.test(job.draftId)||typeof job.complete!=='boolean'||!Array.isArray(job.plan)||job.plan.length<1||job.plan.length>258)invalid();
  assertTechnical(job.scopeId);assertTechnical(job.objectId);assertTechnical(job.keyId);integer(job.expected);integer(job.size,0,E2EE_MAX_FILE_BYTES);integer(job.generation,1);integer(job.cryptoEpoch,1);integer(job.uploaded,0,job.plan.length);
  if(job.draftParts!==Math.ceil(job.size/E2EE_CHUNK_BYTES)||job.complete!==(job.uploaded===job.plan.length)||job.complete&&(job.pending||job.cancelling)||job.originId!==undefined&&job.originId!==null&&typeof job.originId!=='string')invalid();
  exactKeys(job.metadata,['filename','mediaType']);if(typeof job.metadata.filename!=='string'||job.metadata.filename.length>512||typeof job.metadata.mediaType!=='string'||job.metadata.mediaType.length>128)invalid();
  const proof=await inspectGroup(job.draftId);current();
  if(job.scopeId!==proof.scopeId||job.domain!==proof.domain||job.objectId!==proof.objectId||job.generation!==proof.context.dataGeneration||job.cryptoEpoch!==proof.context.cryptoEpoch||job.keyId!==proof.context.keyId
   ||job.expected+1!==proof.context.revision||job.size!==proof.size||!equal(job.metadata,proof.metadata)||job.plan.length!==proof.hashes.length)invalid();
  for(const[itemIndex,item]of job.plan.entries()){exactKeys(item,['recordId','hash','expected']);if(item.recordId!==`${job.draftId}:cipher:${itemIndex}`||item.hash!==proof.hashes[itemIndex]||item.expected!==(itemIndex===job.plan.length-1?job.expected:0))invalid();}
  if(domain==='outbox'){if(id!=='job:'+digest(encoder.encode(`${job.scopeId}\0${job.domain}\0${job.objectId}`)))invalid();}
  else if(!new RegExp('^'+job.draftId+':(?:rebase|completed|cancel):[a-f0-9-]{36}$').test(id)||!uuid.test(id.slice(id.lastIndexOf(':')+1)))invalid();
  if(job.pending){const pending=await packet(job.pending),item=job.plan[job.uploaded];
   exactKeys(pending.command.payload,['envelope','expectedObjectRevision','migrationId','fence']);const envelope=validateE2eeEnvelope(pending.command.payload.envelope);
   if(!item||pending.command.action!=='put'||pending.command.scopeId!==job.scopeId||pending.command.deviceId!==options.actor.deviceId||pending.command.payload.migrationId!==null||pending.command.payload.fence!==0
    ||pending.command.payload.expectedObjectRevision!==item.expected||envelope.context.operationId!==pending.command.operationId||await envelopePayloadHash(envelope)!==item.hash)invalid();current();}
  if(job.cancelling){const cancel=await packet(job.cancelling);exactKeys(cancel.command.payload,['original']);if(!job.pending||cancel.command.action!=='cancel-put'||cancel.command.scopeId!==job.scopeId||!equal(cancel.command.payload.original,job.pending))invalid();}
  claim(domain,id,job.scopeId,'product-job');
 };
 for(const id of options.outbox)if(!claimed('outbox',id)&&id.startsWith('job:'))await inspectJob(await metadata('outbox',id),id,'outbox');
 for(const id of [...new Set([...options.copies,...options.jobHistory])])if(!claimed('local-snapshot',id)){
  const value=await metadata('local-snapshot',id,true);if(value&&typeof value==='object'&&!Array.isArray(value)&&'draftId'in value&&'scopeId'in value&&'plan'in value)await inspectJob(value,id,'local-snapshot');
 }
 // Pre-index completed jobs can have lost only the mutable job header. Their
 // complete signed file + exact protected draft still prove inert CONTENT,
 // never "not started", an acknowledgement or a replayable operation.
 for(const id of groups.keys())await inspectGroup(id);
 const inspectControl=async(value:unknown,id:string,domain:'outbox'|'local-snapshot')=>{
  const baseId=domain==='outbox'?id:id.slice(0,id.lastIndexOf(':attempt:'));
  if(domain==='local-snapshot'&&(!/:[1-9][0-9]*$/.test(id)||baseId===id))invalid();
  const {command,directory}=await packet(value),payload=command.payload;
  if(baseId.startsWith('service:')){
   if(!['product-commit','product-approve','stoicheion-grant','advice-issue','product-bootstrap-start','product-bootstrap-stage','product-bootstrap-complete','resource-create-prepare','resource-create-resolve','shared-invitations-issue','shared-invitation-revoke','shared-invitation-respond'].includes(command.action))invalid();
   assertTechnical(payload.intentId);if(baseId!=='service:'+digest(encoder.encode(`${command.action}\0${payload.intentId}`))||command.deviceId!==options.actor.deviceId)invalid();
   if(command.action==='shared-invitations-issue'){
    exactKeys(payload,['intentId','invitations']);if(!Array.isArray(payload.invitations)||payload.invitations.length<1||payload.invitations.length>20)invalid();const ids=new Set<string>(),emails=new Set<string>();
    if(!['space','project'].includes(directory.kind))invalid();for(const row of payload.invitations){const space=directory.kind==='space';exactKeys(row,['id','email','role',...(space?['permissions']:[])]);assertTechnical(row.id);if(ids.has(row.id)||typeof row.email!=='string'||row.email.length>320||!(space?/^\S+@(?:gmail|googlemail)\.com$/i:/^\S+@\S+\.\S+$/).test(row.email)||emails.has(row.email.toLowerCase())||!(space?['admin','member','guest']:['manager','member','commenter','viewer']).includes(String(row.role)))invalid();ids.add(row.id);emails.add(row.email.toLowerCase());
     if(space&&row.permissions!==null){exactKeys(row.permissions,['createProjects','editTasks','organizeTasks','comment','manageProjects','inviteMembers']);if(Object.values(row.permissions).some(value=>typeof value!=='boolean'))invalid();}}
   }else if(command.action==='shared-invitation-respond'){exactKeys(payload,['intentId','id','accept']);assertTechnical(payload.id);if(directory.kind!=='personal'||directory.ownerId!==options.actor.ownerId||typeof payload.accept!=='boolean')invalid();
   }else if(command.action==='shared-invitation-revoke'){exactKeys(payload,['intentId','id']);assertTechnical(payload.id);
   }else if(['resource-create-prepare','resource-create-resolve'].includes(command.action)){
    let request=payload;if(command.action==='resource-create-resolve'){
     exactKeys(payload,['intentId','original']);exactKeys(payload.original,['intentId','bootstrap','topology']);request=payload.original as Record<string,WireValue>;
     assertTechnical(request.intentId);if(payload.intentId!=='resource-create-resolve:'+request.intentId)invalid();
    }
    exactKeys(request,Object.hasOwn(request,'topology')?['intentId','bootstrap','topology']:['intentId','bootstrap']);exactKeys(request.bootstrap,['command','signature']);const initial=request.bootstrap as unknown as SignedE2eeCommand;
    const kind=initial.command.payload.kind;
    if(initial.command.action!=='bootstrap'||initial.command.ownerId!==options.actor.ownerId||initial.command.deviceId!==options.actor.deviceId||!['space','project'].includes(String(kind))||(kind==='project')!==Object.hasOwn(request,'topology')||initial.command.expectedRevision!==0||initial.command.checkpointHash!=='genesis'||initial.command.securityEpoch!==1||command.action==='resource-create-resolve'&&kind!=='project')invalid();
    if(kind==='project')validatePrivateProjectTopology(request.topology,options.actor.ownerId);
    const fresh=await verifyDeviceDirectory(options.actor.ownerId,initial.command.scopeId,directory.recoveryKit.authority,[initial]);current();
    const own=fresh.devices.get(options.actor.deviceId);if(fresh.generation!==1||fresh.kind!==kind||!own||own.signingKey!==options.selfKeys.signingKey||own.receivingKey!==options.selfKeys.receivingKey)invalid();
   }
   else if(command.action==='product-commit'){exactKeys(payload,['intentId','operations']);if(!Array.isArray(payload.operations)||payload.operations.length<1||payload.operations.length>100)invalid();payload.operations.forEach(productMutation);}
   else if(command.action==='product-approve'){exactKeys(payload,['intentId','proposalId','entityId','baseRevision','payloadHash']);assertTechnical(payload.proposalId);assertTechnical(payload.entityId);integer(payload.baseRevision);decodeE2eeBytes(payload.payloadHash,32);}
   else if(command.action==='product-bootstrap-start'){exactKeys(payload,['intentId','bootstrapId','sourceManifestHash','expectedCount']);assertTechnical(payload.bootstrapId);decodeE2eeBytes(payload.sourceManifestHash,32);integer(payload.expectedCount,0,100000);}
   else if(command.action==='product-bootstrap-stage'){exactKeys(payload,['intentId','bootstrapId','partIndex','items']);assertTechnical(payload.bootstrapId);integer(payload.partIndex,0,9999);if(!Array.isArray(payload.items)||payload.items.length<1||payload.items.length>100)invalid();for(const item of payload.items){exactKeys(item,['operation','authorId']);productMutation(item.operation);assertTechnical(item.authorId);}}
   else if(command.action==='product-bootstrap-complete'){exactKeys(payload,['intentId','bootstrapId','parts','expectedCount']);assertTechnical(payload.bootstrapId);integer(payload.expectedCount,0,100000);if(!Array.isArray(payload.parts)||payload.parts.length>10000)invalid();for(const part of payload.parts){exactKeys(part,['partIndex','proofHash']);integer(part.partIndex,0,9999);decodeE2eeBytes(part.proofHash,32);}}
   else if(command.action==='advice-issue'){exactKeys(payload,['intentId','dayKey','collection','expectedCount','objectId','payloadHash']);assertTechnical(payload.dayKey);assertTechnical(payload.objectId);decodeE2eeBytes(payload.payloadHash,32);integer(payload.expectedCount,0,8);if(!['aurora','philosophers'].includes(String(payload.collection))||payload.objectId!=='advice-live:'+payload.intentId)invalid();}
   else if(command.action==='stoicheion-grant'){exactKeys(payload,['intentId','kind','action','position','expectedRevision','periodKey','objectId','payloadHash']);integer(payload.expectedRevision);assertTechnical(payload.periodKey);decodeE2eeBytes(payload.payloadHash,32);if(payload.position!==null)integer(payload.position,0,8);if(!['daily','spread','timeline'].includes(String(payload.kind))||!['draw','spread-card','reveal','reroll'].includes(String(payload.action))||payload.objectId!=='stoicheion-live:'+payload.intentId)invalid();}
   }else if(baseId.startsWith('membership-product:')){
    exactKeys(payload,['intentId','membershipHash','operations']);assertTechnical(payload.intentId);decodeE2eeBytes(payload.membershipHash,32);
    if(command.action!=='product-commit-bound'||command.deviceId!==options.actor.deviceId||baseId!=='membership-product:'+digest(encoder.encode(`${command.scopeId}\0${payload.intentId}`))||!Array.isArray(payload.operations)||payload.operations.length<1||payload.operations.length>100)invalid();payload.operations.forEach(productMutation);
   }else if(baseId.startsWith('enrollment:')){
   if(baseId!=='enrollment:'+command.scopeId||command.action!=='enroll'||command.deviceId!=='recovery')invalid();
   exactKeys(payload,['challenge','capsule','historyCapsules','selfProof']);exactKeys(payload.challenge,['id','scopeId','userId','role','sessionHash','deviceId','signingKey','receivingKey','nonce','expiresAt']);const challenge=payload.challenge;
   if(challenge.scopeId!==command.scopeId||challenge.userId!==options.actor.ownerId||challenge.deviceId!==options.actor.deviceId||challenge.signingKey!==options.selfKeys.signingKey||challenge.receivingKey!==options.selfKeys.receivingKey
    ||!['owner','writer','commenter','reader'].includes(String(challenge.role))||!Array.isArray(payload.historyCapsules))invalid();integer(challenge.expiresAt,1);if(typeof challenge.sessionHash!=='string'||!/^[a-f0-9]{64}$/.test(challenge.sessionHash))invalid();
   const prefix=encoder.encode('GENESIS-E2EE-ENROLLMENT\0v1\0'),body=canonicalE2eeValue(challenge as unknown as WireValue),proof=new Uint8Array(prefix.length+body.length);proof.set(prefix);proof.set(body,prefix.length);
   try{if(!await crypto.subtle.verify({name:'ECDSA',hash:'SHA-256'},await signingPublicKey(challenge.signingKey as string),decodeE2eeBytes(payload.selfProof,64),proof))invalid();current();}finally{body.fill(0);proof.fill(0);}
   await openRoot(payload.capsule,options.receivingKey,{ownerId:directory.ownerId,scopeId:directory.scopeId,cryptoEpoch:directory.cryptoEpoch,keyId:directory.keyId,recipientId:options.actor.deviceId});current();
   for(const history of payload.historyCapsules){exactKeys(history,['cryptoEpoch','keyId','capsule']);integer(history.cryptoEpoch,1,directory.cryptoEpoch-1);assertTechnical(history.keyId);
    await openRoot(history.capsule,options.receivingKey,{ownerId:directory.ownerId,scopeId:directory.scopeId,cryptoEpoch:history.cryptoEpoch,keyId:history.keyId as string,recipientId:options.actor.deviceId});current();}
  }else if(baseId.startsWith('aurora-manifest:')){
   exactKeys(payload,['id','methodVersion','objectId','payloadHash']);assertTechnical(payload.id);assertTechnical(payload.objectId);decodeE2eeBytes(payload.payloadHash,32);
   if(baseId!=='aurora-manifest:'+payload.id||command.action!=='aurora-result'||command.deviceId!==options.actor.deviceId||typeof payload.methodVersion!=='string')invalid();
  }else invalid();claim(domain,id,directory.scopeId,'product-control');
 };
 for(const id of options.controlHistory)if(!claimed('local-snapshot',id))await inspectControl(await metadata('local-snapshot',id),id,'local-snapshot');
 for(const id of options.outbox){
  if(claimed('outbox',id))continue;
  if(id.startsWith(MEMBERSHIP_TEMPLATE_PACKET_PREFIX)){
   const {command,directory}=await packet(await metadata('outbox',id,true)),{protocol,operationId,...binding}=command;
   if(protocol!==1||command.deviceId!==options.actor.deviceId||directory.kind!=='project'||directory.ownerId!==options.actor.ownerId||
     directory.devices.get(command.deviceId)?.role!=='owner'||id!==MEMBERSHIP_TEMPLATE_PACKET_PREFIX+membershipAtomicDigest(binding))invalid();
   assertTechnical(operationId);
   if(command.action==='membership-template-owner-consent')membershipTemplateConsentPayload(command.payload);
   else if(command.action==='membership-template-publication')membershipTemplatePublicationPayload(command.payload);
   else invalid();
   claim('outbox',id,directory.scopeId,'product-control');
   continue;
  }
  const value=await metadata('outbox',id);
   if(id.startsWith('service:')||id.startsWith('membership-product:')||id.startsWith('enrollment:')||id.startsWith('aurora-manifest:'))await inspectControl(value,id,'outbox');
  else if(id==='advice-pending-v1'||id==='advice-policy-v1'){
   if(!options.personalScopeId)invalid();const directory=await options.directory(options.personalScopeId,()=>true);if(directory.kind!=='personal')invalid();
   const {inspectAdviceLocalCell}=await import('./advice-product.ts');inspectAdviceLocalCell(id,value,options.actor.ownerId,directory.scopeId);current();claim('outbox',id,directory.scopeId,'advice-job');
  }else if(/^stoicheion-job:(daily|spread|timeline)$/.test(id)){
   object(value);object(value.content);assertTechnical(value.content.scopeId);const directory=await options.directory(value.content.scopeId,()=>true);if(directory.kind!=='personal')invalid();
   const {inspectStoicheionLocalJob}=await import('./stoicheion-product.ts');inspectStoicheionLocalJob(value,options.actor.ownerId,directory.scopeId,id.slice('stoicheion-job:'.length) as 'daily'|'spread'|'timeline');current();claim('outbox',id,directory.scopeId,'stoicheion-job');
  }else if(MEMBERSHIP_ATOMIC_OWNER_PREFIXES.some(prefix=>id.startsWith(prefix)))await ownerControl(value,id);
  else if(['membership-atomic-v2:','membership-atomic-page:','membership-atomic-request:','membership-atomic-packets:','membership-atomic-packet-page:','membership-atomic-apply:','membership-atomic-apply-request:','membership-atomic-receipt-page:'].some(prefix=>id.startsWith(prefix)))await atomic(value,id);
  else if(id.startsWith('membership:'))await membership(value,id);
  else if(id.startsWith('rotation:')){
   exactKeys(value,['protocol','roles','manifest','packet']);if(value.protocol!==1)invalid();const checked=await rotation(value.packet),payload=checked.command.payload;
   if(id!=='rotation:'+digest(encoder.encode(`${checked.directory.scopeId}\0${payload.membershipHash}`)))invalid();
   const expected=[...(payload.roleChanges as {deviceId:string;role:string}[]),...(payload.revokedDeviceIds as string[]).map(deviceId=>({deviceId,role:null}))].sort((a,b)=>a.deviceId.localeCompare(b.deviceId));
   if(!equal([...roles(value.roles)].sort((a,b)=>a.deviceId.localeCompare(b.deviceId)),expected))invalid();exactKeys(value.manifest,['manifestHash','objectCount']);if(value.manifest.manifestHash!==payload.retiredManifestHash||value.manifest.objectCount!==payload.retiredObjectCount)invalid();claim('outbox',id,checked.directory.scopeId,'membership-rotation');
  }
 }
}
