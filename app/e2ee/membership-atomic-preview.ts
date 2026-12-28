import { MAX_CATALOGUE_HEADS } from './catalogue-limits.ts';
import {assertTechnical,exactKeys} from './keys.ts';
import {MAX_E2EE_ROTATION_ROSTER} from './directory.ts';
import {decodeE2eeBytes} from './envelope.ts';
import {samePrivateJson as same} from './product-json.ts';
import {membershipAtomicChangeHash,membershipAtomicDigest,membershipAtomicPlanHash,membershipAtomicStagingPayload,type MembershipAtomicPlan,type MembershipAtomicAnchor} from './membership-atomic-contract.ts';
import {commandBytes,type SignedE2eeCommand} from './commands.ts';
export type MembershipAtomicScopePreview={scopeId:string;ownerId:string;kind:'space'|'project';resourceId:string;generation:number;directoryRevision:number;checkpointHash:string;cryptoEpoch:number;securityEpoch:number;
 roles:{deviceId:string;userId:string;role:'owner'|'writer'|'commenter'|'reader'|null}[];manifest:{manifestHash:string;objectCount:number}};
export type MembershipAtomicPreviewPage={intentId:string;planHash:string;changeHash:string;scopePlans:MembershipAtomicScopePreview[];next:number|null};
export type TemplateRekeyPreview={templateId:string;libraryScopeId:string;revision:number;payloadHash:string;priorRosterHash:string;nextRosterHash:string;auditEventIds:string[];
 directories:{projectId:string;scopeId:string;ownerId:string;generation:number;directoryRevision:number;checkpointHash:string}[]};
export type MembershipTemplatePreviewPage={intentId:string;planHash:string;changeHash:string;rosterChangesHash:string;templatePlans:TemplateRekeyPreview[];next:number|null};
export type MembershipTemplateLibraryRequest={intentId:string;planHash:string;after:0;templateReview:'library-scope';rosterChangesHash:string;
 templateId:string;libraryOwner:{ownerId:string;scopeId:string};templateHash:string;authorization:SignedE2eeCommand};
const LIBRARY_REQUEST_SET='genesis-membership-library-review-set-v1';
export const MAX_MEMBERSHIP_LIBRARY_REQUEST_BYTES=32*1024*1024;
type MembershipTemplateLibraryRequestFile=MembershipTemplateLibraryRequest|{format:typeof LIBRARY_REQUEST_SET;requests:MembershipTemplateLibraryRequest[]};
function invalid():never{throw new Error('E2EE_MEMBERSHIP_REVIEW_MISMATCH');}
export function membershipTemplateRotationReviewFingerprint(planHash:string,reviewFingerprint:string,scopes:readonly MembershipAtomicScopePreview[]){
 decodeE2eeBytes(planHash,32);decodeE2eeBytes(reviewFingerprint,32);
 return membershipAtomicDigest({format:'genesis-membership-template-rotation-review-v1',planHash,reviewFingerprint,
  scopes:scopes.map(scope=>membershipAtomicDigest(scope))});
}
const integer=(value:unknown,min=0,max=Number.MAX_SAFE_INTEGER-1)=>{if(!Number.isSafeInteger(value)||Number(value)<min||Number(value)>max)invalid();};
function scopePreviewRow(row:unknown,anchor:Pick<MembershipAtomicAnchor,'scopeId'|'ownerId'|'kind'|'resourceId'|'generation'|'directoryRevision'|'checkpointHash'>){
 exactKeys(row,['scopeId','ownerId','kind','resourceId','generation','directoryRevision','checkpointHash','cryptoEpoch','securityEpoch','roles','manifest']);
 if(row.scopeId!==anchor.scopeId||row.ownerId!==anchor.ownerId||row.kind!==anchor.kind||row.resourceId!==anchor.resourceId||row.generation!==anchor.generation||row.directoryRevision!==anchor.directoryRevision||row.checkpointHash!==anchor.checkpointHash)invalid();
 integer(row.cryptoEpoch,1);integer(row.securityEpoch,1);exactKeys(row.manifest,['manifestHash','objectCount']);decodeE2eeBytes(row.manifest.manifestHash,32);integer(row.manifest.objectCount,0,MAX_CATALOGUE_HEADS);
 if(!Array.isArray(row.roles)||row.roles.length<1||row.roles.length>MAX_E2EE_ROTATION_ROSTER)invalid();let previous='';
 for(const role of row.roles){exactKeys(role,['deviceId','userId','role']);assertTechnical(role.deviceId);assertTechnical(role.userId);if(role.deviceId<=previous||role.role!==null&&!['owner','writer','commenter','reader'].includes(String(role.role)))invalid();previous=role.deviceId;}
 return row as MembershipAtomicScopePreview;
}
export function validateMembershipAtomicPreviewPage(input:unknown,plan:MembershipAtomicPlan,planHash:string,after:number,anchors:ReadonlyMap<string,MembershipAtomicAnchor>):MembershipAtomicPreviewPage{
 integer(after,0,plan.scopeIds.length);exactKeys(input,['intentId','planHash','changeHash','scopePlans','next']);
 if(planHash!==membershipAtomicPlanHash(plan)||input.intentId!==plan.intentId||input.planHash!==planHash||input.changeHash!==membershipAtomicChangeHash(plan)||!Array.isArray(input.scopePlans)||input.scopePlans.length>200||after+input.scopePlans.length>plan.scopeIds.length)invalid();
 const next=after+input.scopePlans.length;if(input.next!==(next<plan.scopeIds.length?next:null)||!input.scopePlans.length&&after<plan.scopeIds.length)invalid();
 for(const [index,row]of input.scopePlans.entries()){
  const anchor=anchors.get(plan.scopeIds[after+index]);if(!anchor)invalid();scopePreviewRow(row,anchor);
 }
 return structuredClone(input) as MembershipAtomicPreviewPage;
}
export function validateMembershipTemplateLibraryPreview(input:unknown,plan:MembershipAtomicPlan,template:TemplateRekeyPreview,rosterChangesHash:string){
 exactKeys(input,['intentId','planHash','changeHash','templateId','rosterChangesHash','scopePlan']);
 if(input.intentId!==plan.intentId||input.planHash!==membershipAtomicPlanHash(plan)||input.changeHash!==membershipAtomicChangeHash(plan)||
   input.templateId!==template.templateId||input.rosterChangesHash!==rosterChangesHash)invalid();
 const anchor=template.directories.find(row=>row.scopeId===template.libraryScopeId);
 if(!anchor)invalid();
 return structuredClone(scopePreviewRow(input.scopePlan,{...anchor,kind:'project',resourceId:anchor.projectId}));
}
export function validateMembershipTemplateLibraryRequest(input:unknown,ownerId:string):MembershipTemplateLibraryRequest{
 exactKeys(input,['intentId','planHash','after','templateReview','rosterChangesHash','templateId','libraryOwner','templateHash','authorization']);
 exactKeys(input.libraryOwner,['ownerId','scopeId']);
 if(input.libraryOwner.ownerId!==ownerId||input.templateReview!=='library-scope'||input.after!==0)invalid();
 const {authorization,...payload}=input;
 const expected=membershipAtomicStagingPayload('membership-atomic-preview',payload);
 exactKeys(authorization,['command','signature']);
 const packet=authorization as SignedE2eeCommand;
 commandBytes(packet.command).fill(0);decodeE2eeBytes(packet.signature,64);
 if(packet.command.action!=='membership-atomic-preview'||packet.command.ownerId===ownerId||
   !same(packet.command.payload,expected))invalid();
 return structuredClone(input) as MembershipTemplateLibraryRequest;
}
export function readMembershipTemplateLibraryRequestFile(input:unknown,ownerId:string):MembershipTemplateLibraryRequest[]{
 if(!input||typeof input!=='object'||!('format' in input))return [validateMembershipTemplateLibraryRequest(input,ownerId)];
 exactKeys(input,['format','requests']);
 if(input.format!==LIBRARY_REQUEST_SET||!Array.isArray(input.requests)||input.requests.length<2||input.requests.length>10000)invalid();
 const requests=input.requests.map(row=>validateMembershipTemplateLibraryRequest(row,ownerId))
  .sort((left,right)=>left.templateId<right.templateId?-1:left.templateId>right.templateId?1:0);
 const first=requests[0];
 if(requests.some((row,index)=>row.templateId===requests[index-1]?.templateId||row.intentId!==first.intentId||
  row.planHash!==first.planHash||row.rosterChangesHash!==first.rosterChangesHash||row.libraryOwner.scopeId!==first.libraryOwner.scopeId||
  row.authorization.command.ownerId!==first.authorization.command.ownerId))invalid();
 return requests;
}
export function membershipTemplateLibraryRequestFile(requests:MembershipTemplateLibraryRequest[]):MembershipTemplateLibraryRequestFile{
 if(!requests.length)invalid();
 if(requests.length===1)return validateMembershipTemplateLibraryRequest(requests[0],requests[0].libraryOwner.ownerId);
 const packed={format:LIBRARY_REQUEST_SET,requests:readMembershipTemplateLibraryRequestFile({format:LIBRARY_REQUEST_SET,requests},requests[0].libraryOwner.ownerId)} as const;
 if(new TextEncoder().encode(JSON.stringify(packed)).byteLength>MAX_MEMBERSHIP_LIBRARY_REQUEST_BYTES)throw new Error('E2EE_MEMBERSHIP_FILE_TOO_LARGE');
 return packed;
}
const GROUPED_LIBRARY_REVIEW='genesis-membership-library-grouped-review-v1';
export function membershipTemplateGroupedLibraryFile(request:MembershipTemplateLibraryRequestFile,groups:string[]){
 const file={format:GROUPED_LIBRARY_REVIEW,request,groups};
 if(new TextEncoder().encode(JSON.stringify(file)).byteLength>MAX_MEMBERSHIP_LIBRARY_REQUEST_BYTES)throw new Error('E2EE_MEMBERSHIP_FILE_TOO_LARGE');
 return file;
}
export function readMembershipTemplateGroupedLibraryFile(input:unknown,ownerId:string){
 if(!input||typeof input!=='object'||!('format' in input)||input.format!==GROUPED_LIBRARY_REVIEW)
  return {requests:readMembershipTemplateLibraryRequestFile(input,ownerId),groups:null};
 exactKeys(input,['format','request','groups']);
 if(!Array.isArray(input.groups)||input.groups.length<2||input.groups.length>10000)invalid();
 const groups=input.groups.map((value,index)=>{
  decodeE2eeBytes(value,32);
  if(index&&input.groups instanceof Array&&input.groups[index-1]>=value)invalid();
  return value as string;
 });
 return {requests:readMembershipTemplateLibraryRequestFile(input.request,ownerId),groups};
}
export function validateMembershipTemplateLibraryHandoff(input:unknown,request:MembershipTemplateLibraryRequest){
 exactKeys(input,['intentId','planHash','changeHash','templateId','rosterChangesHash','scopePlan','template','recipientDeviceIds']);
 if(input.intentId!==request.intentId||input.planHash!==request.planHash||input.templateId!==request.templateId||
   input.rosterChangesHash!==request.rosterChangesHash||membershipAtomicDigest(input.template)!==request.templateHash)invalid();
 decodeE2eeBytes(input.changeHash,32);
 const [template]=validateTemplateRekeyRows([input.template],new Map());
 if(template.templateId!==request.templateId||template.libraryScopeId!==request.libraryOwner.scopeId)invalid();
 const library=template.directories.find(row=>row.scopeId===template.libraryScopeId);
 if(!library||library.ownerId!==request.libraryOwner.ownerId)invalid();
 const scopePlan=scopePreviewRow(input.scopePlan,{...library,kind:'project',resourceId:library.projectId});
 const eligible=new Set(scopePlan.roles.filter(row=>row.role!==null).map(row=>row.deviceId));
 const recipientDeviceIds=input.recipientDeviceIds;
 if(!Array.isArray(recipientDeviceIds)||recipientDeviceIds.length>eligible.size)invalid();
 let previous='';
 for(const deviceId of recipientDeviceIds){
  assertTechnical(deviceId);
  if(deviceId<=previous||!eligible.has(deviceId))invalid();
  previous=deviceId;
 }
 return structuredClone({template,scopePlan,recipientDeviceIds:recipientDeviceIds as string[]});
}

/** Coordinates only. Ownership, current directories and the predecessor's
 * encrypted body require independent verification before authorizing a rekey. */
export function validateMembershipTemplatePreviewPage(
 input:unknown,plan:MembershipAtomicPlan,planHash:string,after:number,anchors:ReadonlyMap<string,MembershipAtomicAnchor>,
 expectedRosterChangesHash?:string,
):MembershipTemplatePreviewPage{
 integer(after,0,10000);
 exactKeys(input,['intentId','planHash','changeHash','rosterChangesHash','templatePlans','next']);
 if(planHash!==membershipAtomicPlanHash(plan)||input.intentId!==plan.intentId||input.planHash!==planHash||
   input.changeHash!==membershipAtomicChangeHash(plan)||!Array.isArray(input.templatePlans)||input.templatePlans.length>50||
   after+input.templatePlans.length>10000)invalid();
 decodeE2eeBytes(input.rosterChangesHash,32);
 if(expectedRosterChangesHash!==undefined&&input.rosterChangesHash!==expectedRosterChangesHash)invalid();
 if(input.next!==null&&(!input.templatePlans.length||input.next!==after+input.templatePlans.length||Number(input.next)>=10000))invalid();
 validateTemplateRekeyRows(input.templatePlans,anchors);
 return structuredClone(input) as MembershipTemplatePreviewPage;
}
function validateTemplateRekeyRows(rows:unknown[],anchors:ReadonlyMap<string,MembershipAtomicAnchor>):TemplateRekeyPreview[]{
 const projectAnchors=new Map([...anchors.values()].filter(anchor=>anchor.kind==='project').map(anchor=>[anchor.resourceId,anchor]));
 let previous='';
 for(const row of rows){
  exactKeys(row,['templateId','libraryScopeId','revision','payloadHash','priorRosterHash','nextRosterHash','directories','auditEventIds']);
  assertTechnical(row.templateId);assertTechnical(row.libraryScopeId);integer(row.revision,1);
  for(const hash of [row.payloadHash,row.priorRosterHash,row.nextRosterHash])decodeE2eeBytes(hash,32);
  if(row.templateId<=previous||row.priorRosterHash===row.nextRosterHash||!Array.isArray(row.directories)||
    row.directories.length<2||row.directories.length>51)invalid();
  previous=row.templateId;
  if(!Array.isArray(row.auditEventIds)||row.auditEventIds.length>10000)invalid();
  let previousEvent='';
  for(const id of row.auditEventIds){assertTechnical(id);if(id<=previousEvent)invalid();previousEvent=id;}
  const scopes=new Set<string>();let previousProject='';
  for(const directory of row.directories){
   exactKeys(directory,['projectId','scopeId','ownerId','generation','directoryRevision','checkpointHash']);
   assertTechnical(directory.projectId);assertTechnical(directory.scopeId);assertTechnical(directory.ownerId);
   integer(directory.generation,1);integer(directory.directoryRevision,1);decodeE2eeBytes(directory.checkpointHash,32);
   if(directory.projectId<=previousProject||scopes.has(directory.scopeId))invalid();
   previousProject=directory.projectId;scopes.add(directory.scopeId);
   const anchor=anchors.get(directory.scopeId)??projectAnchors.get(directory.projectId);
   if(anchor&&(anchor.kind!=='project'||anchor.resourceId!==directory.projectId||anchor.scopeId!==directory.scopeId||anchor.ownerId!==directory.ownerId||
     anchor.generation!==directory.generation||anchor.directoryRevision!==directory.directoryRevision||
     anchor.checkpointHash!==directory.checkpointHash))invalid();
  }
  if(!scopes.has(row.libraryScopeId))invalid();
 }
 return rows as TemplateRekeyPreview[];
}

export function templateRosterChangesDigest(rows:readonly TemplateRekeyPreview[]){
 const byScope=new Map<string,TemplateRekeyPreview['directories'][number]>();
 const byProject=new Map<string,string>();
 const changes=rows.map(({templateId,priorRosterHash,nextRosterHash,directories},index)=>{
  if(index&&rows[index-1].templateId>=templateId)invalid();
  for(const directory of directories){
   const priorScope=byProject.get(directory.projectId),priorDirectory=byScope.get(directory.scopeId);
   if(priorScope!==undefined&&priorScope!==directory.scopeId||priorDirectory&&!same(priorDirectory,directory))invalid();
   byProject.set(directory.projectId,directory.scopeId);
   byScope.set(directory.scopeId,directory);
  }
  return {templateId,priorRosterHash,nextRosterHash};
 });
 return membershipAtomicDigest({format:'genesis-membership-template-roster-changes-v1',changes});
}

export function requireCompleteTemplateRosterChanges(rows:readonly TemplateRekeyPreview[],expected:string){
 if(templateRosterChangesDigest(rows)!==expected)invalid();
}
