import {assertTechnical,exactKeys} from './keys.ts';
import {decodeE2eeBytes,encodeE2eeBytes} from './envelope.ts';
import {samePrivateJson as same} from './product-json.ts';
import {verifyDeviceDirectory,signingPublicKey,type VerifiedDirectory} from './directory.ts';
import {validateDeviceAccessTarget} from './device-access-contract.ts';
import {validateMembershipChanges,membershipFields} from './membership-contract.ts';
import {validateMembershipOperation} from './membership-operation-plan.ts';
import {membershipRotationShapeForHash,type MembershipPeerPorts} from './membership-exchange.ts';
import {verifyMembershipAtomicPacket} from './membership-atomic-proofs.ts';
import {membershipTemplateRotationReviewFingerprint,requireCompleteTemplateRosterChanges,validateMembershipAtomicPreviewPage,type MembershipAtomicPreviewPage,type MembershipAtomicScopePreview,
 type MembershipTemplateLibraryRequest,type TemplateRekeyPreview} from './membership-atomic-preview.ts';
import {membershipAtomicDigest,membershipAtomicPages,membershipAtomicPlanHash,membershipAtomicChangeHash,membershipAtomicPageRef,membershipTemplateConsentPayload,membershipTemplatePublicationPayload,membershipTemplateRotationHash,validateMembershipAtomicPage,validateMembershipAtomicPlan,validateMembershipAtomicRefs,
 validateMembershipTemplateReplacement,type MembershipAtomicPlan,type MembershipAtomicPage,type MembershipAtomicPageRef,type MembershipAtomicAnchor,type MembershipAtomicProducts,type MembershipTemplateReplacement} from './membership-atomic-contract.ts';
import {commandBytes,verifyE2eeCommand,type SignedE2eeCommand} from './commands.ts';
import {protectedSharedTemplateReference,sharedEntityId,type SharedRecordBody} from './shared-domain.ts';
import {productMutation,type ProductEntity,type ProductMutation} from './product-contract.ts';
import type {E2eeSharedRecords} from './shared-records.ts';
import type {E2eeSharedProduct} from './shared-product.ts';
import {isProtectedTemplateRecord,protectedTemplateReference,protectedTemplateRosterFingerprint,type verifyProtectedTemplateRekeyFiles} from './protected-template-record.ts';
import {parseLegacyMigrationJson} from './legacy-json.ts';

export type MembershipAtomicPreviewRef={index:number;after:number;count:number;pageHash:string};
export type MembershipAtomicReview={format:'genesis-membership-atomic-review-v2';plan:MembershipAtomicPlan;previewPages:MembershipAtomicPreviewRef[];productPages:MembershipAtomicPageRef[];authorization:SignedE2eeCommand;createdAt?:string};
export type MembershipAtomicReviewPart={format:'genesis-membership-atomic-review-part-v2';fingerprint:string;kind:'plan'|'preview'|'products';index:number;page:MembershipAtomicPage|MembershipAtomicPreviewPage};
export type MembershipAtomicOwnerApproval={format:'genesis-membership-atomic-owner-approval-v2';requestFingerprint:string;scopeId:string;packet:SignedE2eeCommand};
export type MembershipAtomicProductOrigin={scopeId:string;intentId:string;actorId:string;deviceId:string;commandHash:string};
function invalid():never{throw new Error('E2EE_MEMBERSHIP_REVIEW_MISMATCH');}
const integer=(value:unknown,max:number)=>{if(!Number.isSafeInteger(value)||Number(value)<0||Number(value)>max)invalid();};
export function membershipAtomicPreviewRef(index:number,page:MembershipAtomicPreviewPage,after:number):MembershipAtomicPreviewRef{
 integer(index,5000);integer(after,5000);return{index,after,count:page.scopePlans.length,pageHash:membershipAtomicDigest({format:'genesis-membership-atomic-preview-page-v2',after,page})};
}
/** The header commits to EVERY effects page and the complete attributed roster.
 * Individual parts are bounded; importing a prefix never enables approval. */
export function validateMembershipAtomicReview(input:unknown):MembershipAtomicReview{
 exactKeys(input,['format','plan','previewPages','productPages','authorization',...(input&&typeof input==='object'&&Object.hasOwn(input,'createdAt')?['createdAt']:[])]);if(input.format!=='genesis-membership-atomic-review-v2')invalid();const plan=validateMembershipAtomicPlan(input.plan);
 if(Object.hasOwn(input,'createdAt')&&(typeof input.createdAt!=='string'||input.createdAt.length!==24||!Number.isFinite(Date.parse(input.createdAt))||new Date(input.createdAt).toISOString()!==input.createdAt))invalid();
 exactKeys(input.authorization,['command','signature']);const authorization=input.authorization as SignedE2eeCommand;commandBytes(authorization.command).fill(0);decodeE2eeBytes(authorization.signature,64);
 const command=authorization.command;exactKeys(command.payload,['intentId','planHash']);if(command.ownerId!==plan.actorId||command.action!=='membership-atomic-begin'||command.payload.intentId!==plan.intentId||command.payload.planHash!==membershipAtomicPlanHash(plan))invalid();
 if(!Array.isArray(input.previewPages)||input.previewPages.length<1||input.previewPages.length>plan.scopeIds.length)invalid();let next=0;
 for(const [index,ref]of input.previewPages.entries()){exactKeys(ref,['index','after','count','pageHash']);if(ref.index!==index||ref.after!==next)invalid();integer(ref.count,200);if(Number(ref.count)<1)invalid();next+=Number(ref.count);decodeE2eeBytes(ref.pageHash,32);}
 if(next!==plan.scopeIds.length)invalid();const products=validateMembershipAtomicRefs(input.productPages,true);if(products.some(ref=>ref.kind!=='product-packets'))invalid();
 return structuredClone(input) as MembershipAtomicReview;
}
export function membershipAtomicReviewFingerprint(input:MembershipAtomicReview){return membershipAtomicDigest(validateMembershipAtomicReview(input));}
export function createMembershipAtomicReview(plan:MembershipAtomicPlan,previews:MembershipAtomicPreviewPage[],products:MembershipAtomicPage[],authorization:SignedE2eeCommand,createdAt:string){
 let after=0;const refs=previews.map((page,index)=>{const ref=membershipAtomicPreviewRef(index,page,after);after+=page.scopePlans.length;return ref;});
 return validateMembershipAtomicReview({format:'genesis-membership-atomic-review-v2',plan,previewPages:refs,productPages:products.map((page,index)=>membershipAtomicPageRef(index,page)),authorization,createdAt});
}
export function validateMembershipAtomicReviewPart(input:unknown,request:MembershipAtomicReview):MembershipAtomicReviewPart{
 const header=validateMembershipAtomicReview(request);exactKeys(input,['format','fingerprint','kind','index','page']);
 if(input.format!=='genesis-membership-atomic-review-part-v2'||input.fingerprint!==membershipAtomicReviewFingerprint(header)||!['plan','preview','products'].includes(String(input.kind)))invalid();integer(input.index,9999);const index=Number(input.index);
 if(input.kind==='preview'){
  const ref=header.previewPages[index];if(!ref)invalid();exactKeys(input.page,['intentId','planHash','changeHash','scopePlans','next']);
  if(!Array.isArray(input.page.scopePlans)||input.page.scopePlans.length!==ref.count||!same(membershipAtomicPreviewRef(index,input.page as MembershipAtomicPreviewPage,ref.after),ref))invalid();
 }else{
  const page=validateMembershipAtomicPage(input.page),ref=(input.kind==='plan'?header.plan.pages:header.productPages)[index];
  if(!ref||!same(membershipAtomicPageRef(index,page),ref)||input.kind==='products'&&page.kind!=='product-packets')invalid();
 }return structuredClone(input) as MembershipAtomicReviewPart;
}
export function membershipAtomicRotationShape(input:unknown,request:MembershipAtomicReview,scope:MembershipAtomicScopePreview){
 return membershipRotationShapeForHash(input,membershipAtomicChangeHash(request.plan),{...scope,roles:scope.roles.map(({deviceId,role})=>({deviceId,role}))});
}
export function validateMembershipAtomicOwnerApproval(input:unknown,request:MembershipAtomicReview,scope:MembershipAtomicScopePreview):MembershipAtomicOwnerApproval{
 exactKeys(input,['format','requestFingerprint','scopeId','packet']);if(input.format!=='genesis-membership-atomic-owner-approval-v2'||input.requestFingerprint!==membershipAtomicReviewFingerprint(request)||input.scopeId!==scope.scopeId)invalid();
 membershipAtomicRotationShape(input.packet,request,scope);return structuredClone(input) as MembershipAtomicOwnerApproval;
}
/** Resolve the catalogue coordinates through existing pins. Projects outside
 * the rotation plan still require fresh, independently verified directories. */
export async function verifyMembershipTemplateDirectories(templates:readonly TemplateRekeyPreview[],ports:MembershipPeerPorts){
 const expected=new Map<string,TemplateRekeyPreview['directories'][number]>();
 for(const {directories} of templates)for(const directory of directories){
  const prior=expected.get(directory.scopeId);
  if(prior&&!same(prior,directory))invalid();
  expected.set(directory.scopeId,directory);
 }
 const verified=new Map<string,VerifiedDirectory>();
 for(const {scopeId,projectId,ownerId,generation,directoryRevision,checkpointHash} of expected.values()){
  ports.current();
  const target=validateDeviceAccessTarget(await ports.target(scopeId));ports.current();
  if(target.scopeId!==scopeId||target.ownerId!==ownerId||target.kind!=='project'||target.resourceId!==projectId)invalid();
  const prior=await ports.checkpoint(scopeId);ports.current();
  const {events}=await ports.directory(scopeId);ports.current();
  const current=await verifyDeviceDirectory(ownerId,scopeId,target.authority,events,prior);ports.current();
  if(current.checkpoint.revision!==directoryRevision||current.checkpoint.hash!==checkpointHash||current.generation!==generation||
    current.kind!=='project'||current.resourceId!==projectId||!['active','retirement'].includes(current.state))
   throw new Error('E2EE_MEMBERSHIP_STALE');
  await ports.remember(target,events);ports.current();verified.set(scopeId,current);
 }
 return verified;
}
/** Compute both recipient sets locally. Previewed roles can remove devices
 * from existing pinned directories but cannot supply key material. */
export async function verifyMembershipTemplateRosters(templates:readonly TemplateRekeyPreview[],directories:ReadonlyMap<string,VerifiedDirectory>,
 scopes:readonly MembershipAtomicScopePreview[],current:()=>void){
 const nextDirectories=new Map(directories);
 for(const scope of scopes){
  const previous=directories.get(scope.scopeId);if(!previous)continue;
  if(nextDirectories.get(scope.scopeId)!==previous||previous.ownerId!==scope.ownerId||previous.resourceId!==scope.resourceId||previous.kind!==scope.kind||
    previous.generation!==scope.generation||previous.checkpoint.revision!==scope.directoryRevision||
    previous.checkpoint.hash!==scope.checkpointHash||previous.cryptoEpoch!==scope.cryptoEpoch||
    previous.securityEpoch!==scope.securityEpoch)invalid();
  if(scope.roles.length!==[...previous.devices.values()].filter(device=>!device.revoked).length)invalid();
  const devices=new Map(previous.devices);
  const seen=new Set<string>();
  for(const role of scope.roles){
   const device=previous.devices.get(role.deviceId);
   if(!device||device.revoked||device.userId!==role.userId||seen.has(role.deviceId)||
     (role.role==='owner')!==(device.userId===previous.ownerId))invalid();
   seen.add(role.deviceId);
   if(role.role===null)devices.set(role.deviceId,{...device,revoked:true});
  }
  nextDirectories.set(scope.scopeId,{...previous,devices});
 }
 for(const template of templates){
  const compare=async(catalogue:ReadonlyMap<string,VerifiedDirectory>,expected:string)=>{
   current();
   const library=catalogue.get(template.libraryScopeId);if(!library)invalid();
   const sources=template.directories.filter(row=>row.scopeId!==template.libraryScopeId).map(row=>{
    const source=catalogue.get(row.scopeId);if(!source)invalid();return source;
   });
   if(await protectedTemplateRosterFingerprint(template.templateId,library,sources)!==expected)invalid();
   current();
  };
  await compare(directories,template.priorRosterHash);
  await compare(nextDirectories,template.nextRosterHash);
 }
 return nextDirectories;
}
/** A recipient rotation may only replace the authenticated manifest reference. */
export function membershipTemplateBodyFingerprint(body:SharedRecordBody){
 exactKeys(body,['format','kind','scopeId','scopeKind','resourceId','table','record','related','execution']);
 if(body.format!=='genesis-shared-record-v1'||body.kind!=='template'||body.scopeKind!=='project'||body.table!=='shared_templates')invalid();
 exactKeys(body.related,[]);
 // Column names and private text are values, not keys of a signed command.
 const record=Object.keys(body.record).sort().filter(key=>key!=='manifest_json').map(key=>{
  const value=body.record[key];
  if(typeof value==='string'){
   if(/[\uD800-\uDFFF]/u.test(value))invalid();
   return [key,encodeE2eeBytes(new TextEncoder().encode(value))];
  }
  if(value!==null&&typeof value!=='number')invalid();
  return [key,value];
 });
 return membershipAtomicDigest({format:'genesis-template-body-fingerprint-v1',scopeId:body.scopeId,
  resourceId:body.resourceId,execution:body.execution,record});
}
/** Read the claimed predecessor through the ordinary signed product repository. */
export async function verifyMembershipTemplatePredecessors(
 templates:readonly TemplateRekeyPreview[],
 open:(scopeId:string,projectId:string)=>Promise<Pick<E2eeSharedRecords,'index'|'read'|'sourceTable'>>,
 current:()=>void,
 resolveAudit?:(scopeId:string,projectId:string,templateId:string,eventId:string,reference:ReturnType<typeof protectedTemplateReference>)=>Promise<ReturnType<typeof protectedTemplateReference>>,
){
 const libraries=new Map<string,{
  projectId:string;records:Pick<E2eeSharedRecords,'index'|'read'|'sourceTable'>;entities:Map<string,ProductEntity>;auditByTemplate:Map<string,string[]>;
 }>();
 const templateRecords:{templateId:string;libraryScopeId:string;revision:number;payloadHash:string;reference:ReturnType<typeof protectedSharedTemplateReference>;bodyFingerprint?:string}[]=[];
 for(const {templateId,libraryScopeId,revision,payloadHash,directories,auditEventIds} of templates){
  current();
  let library=libraries.get(libraryScopeId);
  if(!library){
   const binding=directories.find(directory=>directory.scopeId===libraryScopeId);
   if(!binding)invalid();
   const records=await open(libraryScopeId,binding.projectId);current();
   const entities=await records.index();current();
   library={projectId:binding.projectId,records,entities:new Map(entities.map(entity=>[entity.entityId,entity])),auditByTemplate:new Map()};
   libraries.set(libraryScopeId,library);
  }
  const entity=library.entities.get(sharedEntityId('template',templateId));
  if(!entity||entity.kind!=='template'||entity.revision!==revision||entity.payloadHash!==payloadHash)
   throw new Error('E2EE_MEMBERSHIP_STALE');
  const version=await library.records.read(entity);current();
  const reference=version.deleted?null:protectedSharedTemplateReference(version.body as SharedRecordBody);
  if(!version.deleted&&(!reference||(reference.revision??1)!==revision))throw new Error('E2EE_TEMPLATE_WRITE_REVIEW_REQUIRED');
  templateRecords.push({templateId,libraryScopeId,revision,payloadHash,reference,
   ...(reference?{bodyFingerprint:membershipTemplateBodyFingerprint(version.body as SharedRecordBody)}:{})});
  library.auditByTemplate.set(templateId,auditEventIds);
 }
 const auditRecords:{libraryScopeId:string;templateId:string;eventId:string;reference:ReturnType<typeof protectedTemplateReference>}[]=[];
 for(const [libraryScopeId,{projectId,records,auditByTemplate}] of libraries){
  const rows=await records.sourceTable('shared_audit_events');current();
  if(rows.length>10000)throw new Error('E2EE_SHARED_QUERY_TOO_LARGE');
  const found=new Set<string>();
  const foundByTemplate=new Map<string,string[]>();
  for(const row of rows){
   if(typeof row.action!=='string'||!row.action.startsWith('template.')||typeof row.object_id!=='string'||!auditByTemplate.has(row.object_id))continue;
   if(row.project_id!==projectId)throw new Error('E2EE_SCOPE_BINDING_MISMATCH');
   assertTechnical(row.id);
   if(found.has(row.id)||typeof row.details_json!=='string')invalid();
   found.add(row.id);
   const detail=parseLegacyMigrationJson(row.details_json,'E2EE_SHARED_DOMAIN_INVALID',4096);
   if(!isProtectedTemplateRecord(detail))throw new Error('E2EE_TEMPLATE_WRITE_REVIEW_REQUIRED');
   const initial=protectedTemplateReference(detail);
   const reference=resolveAudit?await resolveAudit(libraryScopeId,projectId,row.object_id,row.id,initial):initial;current();
   auditRecords.push({libraryScopeId,templateId:row.object_id,eventId:row.id,reference});
   const ids=foundByTemplate.get(row.object_id)??[];
   ids.push(row.id);foundByTemplate.set(row.object_id,ids);
  }
  for(const [templateId,expected] of auditByTemplate)if(!same((foundByTemplate.get(templateId)??[]).sort(),expected))
   throw new Error('E2EE_MEMBERSHIP_STALE');
 }
 const order=(left:string,right:string)=>left<right?-1:left>right?1:0;
 auditRecords.sort((left,right)=>order(left.libraryScopeId,right.libraryScopeId)||
  order(left.templateId,right.templateId)||order(left.eventId,right.eventId));
 return {templateRecords,auditRecords};
}

type TemplateRekeyProof=Awaited<ReturnType<typeof verifyProtectedTemplateRekeyFiles>>;
type TemplateReviewOriginals=Awaited<ReturnType<typeof verifyMembershipTemplatePredecessors>>;
type TemplateRekeyUpload={scopeId:string;objectId:string;revision:number;payloadHash:string};
export const MAX_MEMBERSHIP_LIBRARY_CONTRIBUTION_BYTES=32*1024*1024;
/** The file claims no authority. Match the retained request and enumerate
 * the exact ciphertexts the caller must read back before combining reviews. */
export function membershipLibraryContribution(input:unknown,requests:readonly MembershipTemplateLibraryRequest[],
 templates:readonly TemplateRekeyPreview[],originals:TemplateReviewOriginals){
 exactKeys(input,['format','request','files','products']);
 if(input.format!=='genesis-membership-library-successors-v1')invalid();
 const request=requests.find(row=>same(row,input.request));
 if(!request)invalid();
 const template=templates.find(row=>row.templateId===request.templateId&&row.libraryScopeId===request.libraryOwner.scopeId);
 const original=originals.templateRecords.find(row=>row.templateId===request.templateId&&row.libraryScopeId===request.libraryOwner.scopeId);
 if(!template||!original||!Array.isArray(input.files)||!Array.isArray(input.products)||
   input.products.length!==(original.reference?1:0)||input.files.length!==input.products.length+template.auditEventIds.length)invalid();
 const products=input.products.map(row=>{
  exactKeys(row,['scopeId','operation']);
  if(row.scopeId!==template.libraryScopeId)invalid();
  return {scopeId:template.libraryScopeId,operation:productMutation(row.operation)};
 });
 const predecessors=new Map<string|null,ReturnType<typeof protectedTemplateReference>>();
 if(original.reference)predecessors.set(null,original.reference);
 for(const row of originals.auditRecords)if(row.templateId===template.templateId&&row.libraryScopeId===template.libraryScopeId)predecessors.set(row.eventId,row.reference);
 const files=input.files.map(file=>{
  exactKeys(file,['proof','upload','reference']);
  exactKeys(file.proof,['format','templateId','eventId','previous','successor','rosterHash','fingerprint']);
  const replacement=validateMembershipTemplateReplacement({
   proof:file.proof,upload:file.upload,operation:file.proof.eventId===null?products[0]?.operation:null,
  });
  const {proof,upload}=replacement;
  const previousReference=predecessors.get(proof.eventId);
  if(!previousReference||proof.templateId!==template.templateId||upload.scopeId!==template.libraryScopeId||
    proof.rosterHash!==template.nextRosterHash||proof.previous.objectId!==previousReference.objectId||
    proof.previous.revision!==(previousReference.revision??1)||proof.previous.sha256!==previousReference.sha256||
    proof.previous.size!==previousReference.size||
    !same(file.reference,{format:'genesis-protected-shared-template-ref-v2',...proof.successor}))invalid();
  predecessors.delete(proof.eventId);
  return {replacement,previousReference};
 });
 if(predecessors.size)invalid();
 return {request,template,files,products};
}
/** Bind preparation consent to verified predecessors and the exact records and
 * recipients shown. The upload manifest advances as replacements are staged. */
export function membershipTemplatePreparationFingerprint(input:{planHash:string;rosterChangesHash:string;
 templatePlans:readonly TemplateRekeyPreview[];scopePlans:readonly MembershipAtomicScopePreview[]}&TemplateReviewOriginals){
 const {planHash,rosterChangesHash,templatePlans,templateRecords,auditRecords,scopePlans}=input;
 const scopes=[...scopePlans].sort((a,b)=>a.scopeId<b.scopeId?-1:a.scopeId>b.scopeId?1:0).map(row=>{
  const scope:Partial<MembershipAtomicScopePreview>={...row};
  delete scope.manifest;
  return membershipAtomicDigest(scope);
 });
 return membershipAtomicDigest({format:'genesis-membership-template-preparation-v1',planHash,rosterChangesHash,
  templates:templatePlans.map(row=>membershipAtomicDigest(row)),
  originals:templateRecords.map(row=>membershipAtomicDigest(row)),
  audit:auditRecords.map(row=>membershipAtomicDigest(row)),scopes});
}
type MembershipTemplateReviewCoordinates={intentId:string;planHash:string;rosterChangesHash:string;templatePlans:TemplateRekeyPreview[]};
function templateOwnerReviewBinding(review:MembershipTemplateReviewCoordinates){
 return membershipAtomicDigest({intentId:review.intentId,planHash:review.planHash,rosterChangesHash:review.rosterChangesHash,
  templates:review.templatePlans.map(row=>membershipAtomicDigest(row))});
}
function templateOwnerGroupDigests(plans:readonly {libraryScopeId:string}[]){
 const groups=new Map<string,{libraryScopeId:string}[]>();
 for(const plan of plans){
  const group=groups.get(plan.libraryScopeId)??[];
  group.push(plan);
  groups.set(plan.libraryScopeId,group);
 }
 return [...groups].map(([libraryScopeId,rows])=>membershipAtomicDigest({
  format:'genesis-membership-template-owner-group-v1',libraryScopeId,rows,
 })).sort();
}
function groupedTemplateOwnerFingerprint(review:MembershipTemplateReviewCoordinates,groups:readonly string[]){
 return membershipAtomicDigest({format:'genesis-membership-template-owner-review-v2',intentId:review.intentId,planHash:review.planHash,
  rosterChangesHash:review.rosterChangesHash,groups});
}
type VerifiedTemplateOwnerReview={
 fingerprint:string;reviewBinding:string;pages:MembershipAtomicPage[];groups:string[];delegatedScopeId?:string;
};

/** Bind the complete set of independently verified ciphertext proofs and
 * product writes to the original membership plan, before any owner signs. */
export async function prepareMembershipTemplateOwnerReview(
 review:MembershipTemplateReviewCoordinates,
 originals:TemplateReviewOriginals,
 proofs:TemplateRekeyProof[],
 products:{scopeId:string;operation:ProductMutation}[],
 uploads:TemplateRekeyUpload[],
 openProduct:(scopeId:string)=>Pick<E2eeSharedProduct,'readPreparedUpdate'>,
){
 ({review,originals,proofs,products,uploads}=structuredClone({review,originals,proofs,products,uploads}));
 assertTechnical(review.intentId);decodeE2eeBytes(review.planHash,32);decodeE2eeBytes(review.rosterChangesHash,32);
 const templates=new Map(originals.templateRecords.map(row=>[row.templateId,row]));
 if(templates.size!==originals.templateRecords.length||templates.size!==review.templatePlans.length)invalid();
 const audits=new Map(originals.auditRecords.map(row=>[row.templateId+'\0'+row.eventId,row]));
 if(audits.size!==originals.auditRecords.length)invalid();
 const replacements=new Map(proofs.map(row=>[row.templateId+'\0'+(row.eventId??''),row]));
 if(replacements.size!==proofs.length)invalid();
 const writes=new Map(products.map(row=>[row.operation.entityId,row]));
 if(writes.size!==products.length)invalid();
 const uploaded=new Map(uploads.map(row=>{
  exactKeys(row,['scopeId','objectId','revision','payloadHash']);assertTechnical(row.scopeId);assertTechnical(row.objectId);
  if(row.revision!==1)invalid();decodeE2eeBytes(row.payloadHash,32);
  return [row.scopeId+'\0'+row.objectId,row] as const;
 }));
 if(uploaded.size!==uploads.length)invalid();
 let previous='';
 const plans=[];
 const staged:MembershipTemplateReplacement[]=[];
 for(const plan of review.templatePlans){
  const {templateId,libraryScopeId,revision,payloadHash,priorRosterHash,nextRosterHash}=plan;
  const original=templates.get(templateId);
  if(templateId<=previous||!original||original.libraryScopeId!==libraryScopeId||original.revision!==revision||original.payloadHash!==payloadHash)invalid();
  previous=templateId;
  const consume=(eventId:string|null,reference:ReturnType<typeof protectedTemplateReference>,operation:ProductMutation|null=null)=>{
   const key=templateId+'\0'+(eventId??'');
   const proof=replacements.get(key);
   if(!proof||proof.format!=='genesis-protected-template-rekey-proof-v1'||proof.templateId!==templateId||
     proof.eventId!==eventId||proof.rosterHash!==nextRosterHash)invalid();
   exactKeys(proof,['format','templateId','eventId','previous','successor','rosterHash','fingerprint']);
   exactKeys(proof.previous,['objectId','revision','size','sha256']);
   const {fingerprint,...binding}=proof;
   if(fingerprint!==membershipAtomicDigest(binding)||proof.previous.revision!==(reference.revision??1)||
     proof.previous.objectId!==reference.objectId||proof.previous.sha256!==reference.sha256||proof.previous.size!==reference.size||
     proof.successor.objectId===reference.objectId||proof.successor.revision!==proof.previous.revision+1)invalid();
   const successor=protectedTemplateReference({format:'genesis-protected-shared-template-ref-v2',...proof.successor});
   const uploadKey=libraryScopeId+'\0'+proof.successor.objectId,upload=uploaded.get(uploadKey);
   if(!upload)invalid();
   uploaded.delete(uploadKey);
   replacements.delete(key);
   staged.push({proof,upload,operation});
   return {digest:membershipAtomicDigest({fileProof:fingerprint,upload}),successor};
  };
  const entity=sharedEntityId('template',templateId);
  const write=writes.get(entity);
  let successorProductHash:string|null=null,templateProof:string|null=null;
  if(original.reference){
   if(!write||write.scopeId!==libraryScopeId)invalid();
   const operation=productMutation(write.operation);
   if(operation.kind!=='template'||operation.action!=='update'||operation.expectedRevision!==revision||operation.payloadHash===payloadHash)invalid();
   const replacement=consume(null,original.reference,operation);
   const verified=await openProduct(libraryScopeId).readPreparedUpdate(operation);
   const body=verified.body as SharedRecordBody;
   if(verified.scopeId!==libraryScopeId||!same(protectedSharedTemplateReference(body),replacement.successor)||
     membershipTemplateBodyFingerprint(body)!==original.bodyFingerprint)invalid();
   successorProductHash=membershipAtomicDigest(operation);
   templateProof=replacement.digest;
   writes.delete(entity);
  }
  const auditProofs=plan.auditEventIds.map(eventId=>{
   const key=templateId+'\0'+eventId,originalAudit=audits.get(key);
   if(!originalAudit||originalAudit.libraryScopeId!==libraryScopeId)invalid();
   audits.delete(key);
   return consume(eventId,originalAudit.reference).digest;
  });
  plans.push({templateId,libraryScopeId,revision,payloadHash,successorProductHash,priorRosterHash,nextRosterHash,templateProof,
   directoriesHash:membershipAtomicDigest(plan.directories),auditProofsHash:membershipAtomicDigest(auditProofs)});
 }
 if(replacements.size||writes.size||audits.size||uploaded.size)invalid();
 const fingerprint=membershipAtomicDigest({format:'genesis-membership-template-owner-review-v1',intentId:review.intentId,planHash:review.planHash,
  rosterChangesHash:review.rosterChangesHash,plans});
 return {fingerprint,reviewBinding:templateOwnerReviewBinding(review),pages:membershipAtomicPages('template-replacements',staged),
  groups:templateOwnerGroupDigests(plans)} satisfies VerifiedTemplateOwnerReview;
}
export function bindMembershipTemplateOwnerGroups(
 review:MembershipTemplateReviewCoordinates,verified:VerifiedTemplateOwnerReview,
 delegated?:{scopeId:string;groups:readonly string[]},
):VerifiedTemplateOwnerReview{
 if(verified.reviewBinding!==templateOwnerReviewBinding(review))invalid();
 const groups=delegated?[...delegated.groups]:verified.groups;
 if(groups.length<2||groups.length>10000||groups.some((hash,index)=>{
  decodeE2eeBytes(hash,32);return index>0&&groups[index-1]>=hash;
 }))invalid();
 if(delegated){
  if(verified.groups.length!==1||!groups.includes(verified.groups[0])||!review.templatePlans.length||
    review.templatePlans.some(plan=>plan.libraryScopeId!==delegated.scopeId))invalid();
 }else requireCompleteTemplateRosterChanges(review.templatePlans,review.rosterChangesHash);
 return {...verified,fingerprint:groupedTemplateOwnerFingerprint(review,groups),groups,
  ...(delegated?{delegatedScopeId:delegated.scopeId}:{})};
}
export async function membershipTemplateOwnerReviewFingerprint(...input:Parameters<typeof prepareMembershipTemplateOwnerReview>){
 return (await prepareMembershipTemplateOwnerReview(...input)).fingerprint;
}
export async function prepareMembershipTemplateScopeApproval(
 review:MembershipTemplateReviewCoordinates,
 verified:VerifiedTemplateOwnerReview|null,
 target:{scopeId:string;reviewFingerprint:string},ownerId:string,
 open:(anchor:TemplateRekeyPreview['directories'][number])=>Pick<import('./scope-client.ts').E2eeScopeClient,
  'prepareMembershipTemplateConsent'|'prepareMembershipTemplatePublication'>,
 active:()=>Promise<void>,current:()=>void,
){
 const {scopeId,reviewFingerprint}=target;
 if(!verified||reviewFingerprint!==verified.fingerprint||verified.reviewBinding!==templateOwnerReviewBinding(review))invalid();
 if(verified.delegatedScopeId!==undefined){
  if(verified.delegatedScopeId!==scopeId)invalid();
 }else requireCompleteTemplateRosterChanges(review.templatePlans,review.rosterChangesHash);
 const anchor=review.templatePlans.flatMap(row=>row.directories).find(row=>row.scopeId===scopeId);
 if(!anchor||anchor.ownerId!==ownerId)throw new Error('E2EE_OWNER_REQUIRED');
 const payload=membershipTemplateConsentPayload({intentId:review.intentId,planHash:review.planHash,
  rosterChangesHash:review.rosterChangesHash,reviewFingerprint});
 await active();
 const client=open(anchor),publications:SignedE2eeCommand[]=[];
 for(const page of verified.pages)if(page.kind==='template-replacements')for(const replacement of page.items)if(replacement.upload.scopeId===scopeId){
  await active();
  publications.push(await client.prepareMembershipTemplatePublication(payload,replacement,anchor,reviewFingerprint));current();
 }
 await active();
 const consent=await client.prepareMembershipTemplateConsent(payload,anchor,reviewFingerprint);current();
 await active();
 return {format:'genesis-membership-template-owner-approval-v1',intentId:review.intentId,planHash:review.planHash,
  reviewFingerprint,scopeId,consent,publications};
}
async function verifyTemplateScopeSignature(packet:SignedE2eeCommand,directory:VerifiedDirectory,current:()=>void){
 const {command}=packet;
 if(command.scopeId!==directory.scopeId||command.ownerId!==directory.ownerId)invalid();
 if(command.expectedRevision!==directory.checkpoint.revision||command.checkpointHash!==directory.checkpoint.hash||
   command.securityEpoch!==directory.securityEpoch)throw new Error('E2EE_MEMBERSHIP_STALE');
 const owner=directory.devices.get(command.deviceId);
 if(!owner||owner.revoked||owner.role!=='owner'||owner.userId!==directory.ownerId)throw new Error('E2EE_OWNER_REQUIRED');
 await verifyE2eeCommand(packet,await signingPublicKey(owner.signingKey));current();
}
export async function verifyMembershipTemplateRotationApproval(
 input:unknown,review:{intentId:string;planHash:string;reviewFingerprint:string},
 scope:MembershipAtomicScopePreview,directory:VerifiedDirectory,current:()=>void,
){
 const file=structuredClone(input);
 exactKeys(file,['format','intentId','planHash','reviewFingerprint','rotationFingerprint','scopeId','packet']);
 const {intentId,planHash,reviewFingerprint}=review;
 const rotationFingerprint=membershipTemplateRotationReviewFingerprint(planHash,reviewFingerprint,[scope]);
 if(file.format!=='genesis-membership-template-rotation-v1'||file.intentId!==intentId||file.planHash!==planHash||
   file.reviewFingerprint!==reviewFingerprint||file.rotationFingerprint!==rotationFingerprint||file.scopeId!==scope.scopeId)invalid();
 await verifyMembershipTemplateRosters([],new Map([[scope.scopeId,directory]]),[scope],current);
 const packet=membershipRotationShapeForHash(file.packet,membershipTemplateRotationHash(planHash,reviewFingerprint),
  {...scope,roles:scope.roles.map(({deviceId,role})=>({deviceId,role}))});
 await verifyTemplateScopeSignature(packet,directory,current);
 return {format:'genesis-membership-template-rotation-v1' as const,intentId,planHash,reviewFingerprint,rotationFingerprint,scopeId:scope.scopeId,packet};
}

/** Verify each returned signature only against the pinned frame and the exact
 * review already derived from client readback. A prefix cannot be staged. */
export async function combineMembershipTemplateScopeApprovals(
 review:MembershipTemplateReviewCoordinates,
 verified:VerifiedTemplateOwnerReview,
 input:readonly unknown[],directories:ReadonlyMap<string,VerifiedDirectory>,current:()=>void,
){
 if(verified.delegatedScopeId!==undefined||verified.reviewBinding!==templateOwnerReviewBinding(review))invalid();
 const reviewFingerprint=verified.fingerprint;
 const binding=membershipTemplateConsentPayload({intentId:review.intentId,planHash:review.planHash,rosterChangesHash:review.rosterChangesHash,reviewFingerprint});
 const required=[...new Set(review.templatePlans.flatMap(row=>row.directories.map(anchor=>anchor.scopeId)))].sort();
 const requiredSet=new Set(required),replacements=new Map<string,MembershipTemplateReplacement>();
 const publicationsByScope=new Map<string,Set<string>>();
 for(const page of verified.pages)if(page.kind==='template-replacements')for(const replacement of page.items){
  const hash=membershipAtomicDigest({proof:replacement.proof,upload:replacement.upload});
  const scopeId=replacement.upload.scopeId;
  if(replacements.has(hash)||!requiredSet.has(scopeId))invalid();
  replacements.set(hash,replacement);
  const hashes=publicationsByScope.get(scopeId)??new Set<string>();hashes.add(hash);publicationsByScope.set(scopeId,hashes);
 }
 const accepted=new Map<string,Awaited<ReturnType<typeof prepareMembershipTemplateScopeApproval>>>();
 const signed=new Map<string,SignedE2eeCommand>();
 for(const raw of input){
  current();
  const file=structuredClone(raw);
  exactKeys(file,['format','intentId','planHash','reviewFingerprint','scopeId','consent','publications']);
  if(file.format!=='genesis-membership-template-owner-approval-v1'||file.intentId!==review.intentId||
    file.planHash!==review.planHash||file.reviewFingerprint!==reviewFingerprint||typeof file.scopeId!=='string'||
    !requiredSet.has(file.scopeId)||!Array.isArray(file.publications))invalid();
  const prior=accepted.get(file.scopeId);
  if(prior){if(!same(prior,file))invalid();continue;}
  const directory=directories.get(file.scopeId);
  if(!directory)invalid();
  exactKeys(file.consent,['command','signature']);
  const consent=file.consent as SignedE2eeCommand;
  if(consent.command.action!=='membership-template-owner-consent'||!same(membershipTemplateConsentPayload(consent.command.payload),binding))invalid();
  await verifyTemplateScopeSignature(consent,directory,current);
  const outstanding=new Set(publicationsByScope.get(file.scopeId));
  if(file.publications.length!==outstanding.size)invalid();
  const publications:SignedE2eeCommand[]=[];
  for(const entry of file.publications){
   exactKeys(entry,['command','signature']);
   const publication=entry as SignedE2eeCommand;
   const payload=membershipTemplatePublicationPayload(publication.command.payload);
   if(payload.intentId!==binding.intentId||payload.planHash!==binding.planHash||payload.reviewFingerprint!==reviewFingerprint||
     !outstanding.delete(payload.replacementHash))invalid();
   const replacement=replacements.get(payload.replacementHash);
   if(!replacement)invalid();
   validateMembershipTemplateReplacement({...replacement,publication});
   await verifyTemplateScopeSignature(publication,directory,current);
   signed.set(payload.replacementHash,publication);
   publications.push(publication);
  }
  accepted.set(file.scopeId,{format:'genesis-membership-template-owner-approval-v1',intentId:review.intentId,planHash:review.planHash,
   reviewFingerprint,scopeId:file.scopeId,consent,publications});
 }
 current();
 const acceptedApprovals=required.flatMap(scopeId=>{const entry=accepted.get(scopeId);return entry?[entry]:[];});
 const pages=accepted.size===required.length?[
  ...membershipAtomicPages('template-consents',required.map(scopeId=>accepted.get(scopeId)!.consent)),
  ...membershipAtomicPages('template-replacements',[...replacements].map(([hash,replacement])=>({...replacement,publication:signed.get(hash)!}))),
 ]:null;
 return {acceptedApprovals,requiredScopeCount:required.length,pages};
}
/** All required project owners must consent to the same exact review. */
export async function verifyMembershipTemplateOwnerConsents(
 templates:readonly TemplateRekeyPreview[],input:unknown,approvals:readonly SignedE2eeCommand[],peers:MembershipPeerPorts,
){
 const payload=membershipTemplateConsentPayload(input);
 const required=new Set(templates.flatMap(template=>template.directories.map(directory=>directory.scopeId)));
 if(required.size!==approvals.length)throw new Error('E2EE_TEMPLATE_OWNER_CONSENT_INCOMPLETE');
 const packets=approvals.map(approval=>structuredClone(approval));
 const directories=await verifyMembershipTemplateDirectories(templates,peers);peers.current();
 for(const packet of packets){
  exactKeys(packet,['command','signature']);
  const command=packet.command;
  if(!required.delete(command.scopeId))throw new Error('E2EE_TEMPLATE_OWNER_CONSENT_INCOMPLETE');
  const directory=directories.get(command.scopeId);if(!directory)invalid();
  if(command.action!=='membership-template-owner-consent'||command.ownerId!==directory.ownerId||
    !same(membershipTemplateConsentPayload(command.payload),payload))invalid();
  await verifyTemplateScopeSignature(packet,directory,peers.current);
 }
}
/** The HTTP preview cannot assign user identities to public keys. Each claimed
 * user/device comes from an independently pinned signed directory frame. */
export async function verifyMembershipAtomicRecipients(anchor:MembershipAtomicAnchor,scope:MembershipAtomicScopePreview,ports:MembershipPeerPorts,request?:MembershipAtomicReview,retained=false){
 ports.current();const target=validateDeviceAccessTarget(await ports.target(anchor.scopeId));ports.current();
 if(['scopeId','ownerId','kind','resourceId'].some(key=>target[key as keyof typeof target]!==anchor[key as keyof MembershipAtomicAnchor]))invalid();
 const previous=await ports.checkpoint(anchor.scopeId);ports.current();const response=await ports.directory(anchor.scopeId);ports.current();const frames=new Map<number,VerifiedDirectory>();
 const current=await verifyDeviceDirectory(anchor.ownerId,anchor.scopeId,target.authority,response.events,previous,value=>{if(value.checkpoint.revision===anchor.directoryRevision)frames.set(anchor.directoryRevision,structuredClone(value));});ports.current();const frame=frames.get(anchor.directoryRevision);
 if(!frame||frame.checkpoint.hash!==anchor.checkpointHash||frame.generation!==anchor.generation||frame.kind!==anchor.kind||frame.resourceId!==anchor.resourceId||frame.cryptoEpoch!==scope.cryptoEpoch||frame.securityEpoch!==scope.securityEpoch)invalid();
 if(!retained&&current.checkpoint.revision!==anchor.directoryRevision)throw new Error('E2EE_MEMBERSHIP_STALE');const live=[...frame.devices.values()].filter(device=>!device.revoked);
 if(live.length!==scope.roles.length)invalid();for(const role of scope.roles){const device=frame.devices.get(role.deviceId);if(!device||device.revoked||device.userId!==role.userId||device.userId===anchor.ownerId&&role.role!=='owner'||device.userId!==anchor.ownerId&&role.role==='owner')invalid();}
 // The initiating device is identified through existing independent SHARED
 // pins. Its personal begin packet creates no new personal trust authority.
 let actorVerified=false;if(request){const signer=frame.devices.get(request.authorization.command.deviceId);if(signer&&!signer.revoked&&signer.userId===request.plan.actorId&&['owner','writer'].includes(signer.role)){
  await verifyE2eeCommand(request.authorization,await signingPublicKey(signer.signingKey));ports.current();actorVerified=true;
 }}
 await ports.remember(target,response.events);ports.current();return{roles:structuredClone(scope.roles),actorVerified};
}
/** One-use complete collector. Its ports only verify observed history. It has
 * no signer, root, ACL writer or HTTP mutation capability. */
export class MembershipAtomicReviewCollector{
 readonly header:MembershipAtomicReview;readonly fingerprint:string;
 #planAt=0;#previewAt=0;#productAt=0;#sealed=false;#actorVerified=false;#anchors=new Map<string,MembershipAtomicAnchor>();#scopes=new Map<string,MembershipAtomicScopePreview>();
 #products=new Map<string,MembershipAtomicProducts>();#origins=new Map<string,MembershipAtomicProductOrigin>();#operation:Record<string,unknown>|null=null;#grants:unknown[]=[];#unique=new Set<string>();
 constructor(input:MembershipAtomicReview,private readonly peers:MembershipPeerPorts,private readonly retained=false){this.header=validateMembershipAtomicReview(input);if(!retained&&!this.header.createdAt)throw new Error('E2EE_MEMBERSHIP_REVIEW_REQUIRED');this.fingerprint=membershipAtomicReviewFingerprint(this.header);}
 async consume(input:MembershipAtomicReviewPart){this.peers.current();if(this.#sealed)invalid();const part=validateMembershipAtomicReviewPart(input,this.header);
  if(part.kind==='plan'){
   if(part.index!==this.#planAt||this.#previewAt||this.#productAt)invalid();const page=part.page as MembershipAtomicPage;
   for(const row of page.items){let key:string;
    switch(page.kind){
     case'operation':if(this.#operation)invalid();this.#operation=structuredClone(row) as Record<string,unknown>;continue;
     case'operation-grants':this.#grants.push(row);key='grant:'+String((row as {projectId:string}).projectId);break;
     case'anchors':{const anchor=row as MembershipAtomicAnchor;if(!this.header.plan.scopeIds.includes(anchor.scopeId))invalid();if(!this.retained&&!anchor.productIndexHash)throw new Error('E2EE_MEMBERSHIP_REVIEW_REQUIRED');this.#anchors.set(anchor.scopeId,anchor);key='anchor:'+anchor.scopeId;break;}
     case'product-operations':{const product=row as MembershipAtomicProducts;if(!this.header.plan.scopeIds.includes(product.scopeId))invalid();key='product:'+product.scopeId+'\0'+product.intentId;this.#products.set(key,product);for(const op of product.operations){const entity='entity:'+product.scopeId+'\0'+op.entityId;if(this.#unique.has(entity))invalid();this.#unique.add(entity);}break;}
     case'acl':{const change=row as {table:string;key:Record<string,unknown>};key='acl:'+change.table+'\0'+membershipAtomicDigest(membershipFields(change.key));break;}
     case'clear-assignments':case'role-events':{const effect=row as {projectId:string;userId:string};key=page.kind+':'+effect.projectId+'\0'+effect.userId;break;}
     case'revoke-invitations':{const effect=row as {kind:string;resourceId:string;userId:string};key=page.kind+':'+effect.kind+'\0'+effect.resourceId+'\0'+effect.userId;break;}
     default:invalid();
    }if(this.#unique.has(key))invalid();this.#unique.add(key);
   }if(page.kind==='acl')validateMembershipChanges(page.items);this.#planAt++;return;
  }
  if(this.#planAt!==this.header.plan.pages.length||!this.#operation||!same([...this.#anchors.keys()].sort(),this.header.plan.scopeIds))invalid();
  validateMembershipOperation(this.#operation.kind==='project-grants'?{...this.#operation,grants:this.#grants}:this.#operation);if(this.#operation.kind!=='project-grants'&&this.#grants.length)invalid();
  if(part.kind==='preview'){
   if(part.index!==this.#previewAt||this.#productAt)invalid();const ref=this.header.previewPages[part.index],page=validateMembershipAtomicPreviewPage(part.page,this.header.plan,membershipAtomicPlanHash(this.header.plan),ref.after,this.#anchors);
   for(const scope of page.scopePlans){const checked=await verifyMembershipAtomicRecipients(this.#anchors.get(scope.scopeId)!,scope,this.peers,this.header,this.retained);this.peers.current();this.#actorVerified||=checked.actorVerified;this.#scopes.set(scope.scopeId,scope);}this.#previewAt++;return;
  }
  if(this.#previewAt!==this.header.previewPages.length||part.index!==this.#productAt)invalid();const page=part.page as Extract<MembershipAtomicPage,{kind:'product-packets'|'rotation-packets'}>;
  for(const packet of page.items){const command=packet.command,key='product:'+command.scopeId+'\0'+command.payload.intentId,expected=this.#products.get(key),anchor=this.#anchors.get(command.scopeId);
   if(!expected||!anchor||this.#origins.has(key)||!same(command.payload.operations,expected.operations))invalid();const proof=await verifyMembershipAtomicPacket(this.header.plan,anchor,packet,this.peers);this.peers.current();
   this.#origins.set(key,{scopeId:command.scopeId,intentId:String(command.payload.intentId),...proof});
  }this.#productAt++;
 }
 finish(){this.peers.current();if(this.#sealed||!this.#actorVerified||this.#planAt!==this.header.plan.pages.length||this.#previewAt!==this.header.previewPages.length||this.#productAt!==this.header.productPages.length||this.#origins.size!==this.#products.size||!same([...this.#scopes.keys()].sort(),this.header.plan.scopeIds))invalid();this.#sealed=true;
  return{fingerprint:this.fingerprint,scopes:structuredClone([...this.#scopes.values()]),products:structuredClone([...this.#origins.values()])};
 }
}
