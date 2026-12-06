import {canonicalE2eeValue,commandBytes,type SignedE2eeCommand,type WireValue} from './commands.ts';
import {assertTechnical,exactKeys} from './keys.ts';
import {decodeE2eeBytes,encodeE2eeBytes} from './envelope.ts';
import {sha256} from '@noble/hashes/sha2.js';
import {validateMembershipChanges,membershipChangesProjection,type MembershipChange} from './membership-contract.ts';
import {productMutation,type ProductMutation} from './product-contract.ts';
import {samePrivateJson as same} from './product-json.ts';
import {validateMembershipOperation,membershipOperationWire,type MembershipOperation,type MembershipOperationPlan} from './membership-operation-plan.ts';
import {protectedTemplateReference,type verifyProtectedTemplateRekeyFiles} from './protected-template-record.ts';

export type MembershipAtomicAnchor={scopeId:string;ownerId:string;kind:'space'|'project';resourceId:string;generation:number;directoryRevision:number;checkpointHash:string;entityId:string;revision:number;payloadHash:string;productIndexHash?:string};
export type MembershipAtomicProducts={scopeId:string;intentId:string;operations:ProductMutation[]};
export type MembershipTemplateReplacement={
 proof:Awaited<ReturnType<typeof verifyProtectedTemplateRekeyFiles>>;
 upload:{scopeId:string;objectId:string;revision:number;payloadHash:string};
 operation:ProductMutation|null;
 publication?:SignedE2eeCommand;
};
type GrantOperation=Extract<MembershipOperation,{kind:'project-grants'}>;
export type MembershipAtomicOperationHeader=Exclude<MembershipOperation,GrantOperation>|Omit<GrantOperation,'grants'>;
export type MembershipAtomicPage=
 |{kind:'operation';items:MembershipAtomicOperationHeader[]}
 |{kind:'operation-grants';items:GrantOperation['grants']}
 |{kind:'acl';items:MembershipChange[]}
 |{kind:'anchors';items:MembershipAtomicAnchor[]}
 |{kind:'clear-assignments';items:{projectId:string;userId:string}[]}
 |{kind:'revoke-invitations';items:{kind:'space'|'project';resourceId:string;userId:string}[]}
 |{kind:'role-events';items:{projectId:string;userId:string;from:string|null;to:string|null}[]}
 |{kind:'product-operations';items:MembershipAtomicProducts[]}
 |{kind:'rotation-packets'|'product-packets';items:SignedE2eeCommand[]}
 |{kind:'template-consents';items:SignedE2eeCommand[]}
 |{kind:'template-replacements';items:MembershipTemplateReplacement[]};
export type MembershipAtomicPageRef={index:number;kind:MembershipAtomicPage['kind'];count:number;pageHash:string};
export type MembershipAtomicPlan={format:'genesis-membership-atomic-plan-v2';actorId:string;intentId:string;spaceId:string;reviewFingerprint:string;scopeIds:string[];pages:MembershipAtomicPageRef[]};
export type {MembershipAtomicReceipt} from './membership-atomic-receipts.ts';
export type MembershipAtomicPhase='plan'|'packets';
export type MembershipAtomicBeginInput={plan:MembershipAtomicPlan;authorization:SignedE2eeCommand};
export type MembershipAtomicPageInput={intentId:string;planHash:string;phase:MembershipAtomicPhase;index:number;page:MembershipAtomicPage;authorization:SignedE2eeCommand};
export type MembershipAtomicStatusInput={intentId:string;planHash:string;phase:MembershipAtomicPhase;after:number;authorization:SignedE2eeCommand};
export type MembershipAtomicCancelInput={intentId:string;planHash:string;authorization:SignedE2eeCommand};
export type MembershipAtomicSealInput={intentId:string;planHash:string;packetPages:MembershipAtomicPageRef[];authorization:SignedE2eeCommand};
export type MembershipAtomicPreviewInput={intentId:string;planHash:string;after:number;authorization:SignedE2eeCommand;templateReview?:true|'scope-plans'|'library-scope';rosterChangesHash?:string;templateId?:string;libraryOwner?:{ownerId:string;scopeId:string};templateHash?:string};
export type MembershipTemplateConsentPayload={intentId:string;planHash:string;rosterChangesHash:string;reviewFingerprint:string};
export type MembershipAtomicStagingAction='membership-atomic-begin'|'membership-atomic-page'|'membership-atomic-status'|'membership-atomic-cancel'|'membership-atomic-seal'|'membership-atomic-preview';
export interface MembershipAtomicTransport{
 membershipAtomicBegin(input:MembershipAtomicBeginInput):Promise<unknown>;
 membershipAtomicPage(input:MembershipAtomicPageInput):Promise<unknown>;
 membershipAtomicStatus(input:MembershipAtomicStatusInput):Promise<unknown>;
 membershipAtomicCancel(input:MembershipAtomicCancelInput):Promise<unknown>;
 membershipAtomicSeal(input:MembershipAtomicSealInput):Promise<unknown>;
 membershipAtomicPreview(input:MembershipAtomicPreviewInput):Promise<unknown>;
}
const planKinds=['operation','operation-grants','acl','anchors','clear-assignments','revoke-invitations','role-events','product-operations'] as const;
export const membershipAtomicPacketKinds=['rotation-packets','product-packets','template-consents','template-replacements'] as const;
function invalid():never{throw new Error('E2EE_MEMBERSHIP_ATOMIC_INVALID');}
const integer=(value:unknown,min=0)=>{if(!Number.isSafeInteger(value)||Number(value)<min||Number(value)>=Number.MAX_SAFE_INTEGER)invalid();};
export function membershipTemplateConsentPayload(input:unknown):MembershipTemplateConsentPayload{
 exactKeys(input,['intentId','planHash','rosterChangesHash','reviewFingerprint']);
 assertTechnical(input.intentId);
 for(const hash of [input.planHash,input.rosterChangesHash,input.reviewFingerprint])decodeE2eeBytes(hash,32);
 return structuredClone(input) as MembershipTemplateConsentPayload;
}
export function membershipAtomicStagingPayload(action:MembershipAtomicStagingAction,input:unknown):Record<string,WireValue>{
 const preview=action==='membership-atomic-preview'&&input!==null&&typeof input==='object'?input as Record<string,unknown>:null;
 const templateReview=preview!==null&&Object.hasOwn(preview,'templateReview');
 const continuingTemplates=preview?.templateReview===true&&typeof preview.after==='number'&&preview.after>0;
 const libraryPreview=preview?.templateReview==='library-scope';
 const libraryOwner=libraryPreview&&Object.hasOwn(preview,'libraryOwner');
 const fields=action==='membership-atomic-page'?['intentId','planHash','phase','index','pageHash']:
  action==='membership-atomic-status'?['intentId','planHash','phase','after']:action==='membership-atomic-seal'?['intentId','planHash','batchHash']:action==='membership-atomic-preview'?
   ['intentId','planHash','after',...(templateReview?['templateReview']:[]),...(continuingTemplates||libraryPreview?['rosterChangesHash']:[]),
    ...(libraryPreview?['templateId']:[]),...(libraryOwner?['libraryOwner','templateHash']:[])]:['intentId','planHash'];
 if(!['membership-atomic-begin','membership-atomic-page','membership-atomic-status','membership-atomic-cancel','membership-atomic-seal','membership-atomic-preview'].includes(action))invalid();exactKeys(input,fields);
 assertTechnical(input.intentId);decodeE2eeBytes(input.planHash,32);
 if(action==='membership-atomic-page'||action==='membership-atomic-status')if(!['plan','packets'].includes(String(input.phase)))invalid();
 if(action==='membership-atomic-page'){integer(input.index);if(Number(input.index)>=10000)invalid();decodeE2eeBytes(input.pageHash,32);}
 if(action==='membership-atomic-status'){integer(input.after);if(Number(input.after)>10000)invalid();}
 if(action==='membership-atomic-seal')decodeE2eeBytes(input.batchHash,32);
 if(action==='membership-atomic-preview'){
  integer(input.after);
  if(Number(input.after)>(input.templateReview===true?10000:5001)||
    templateReview&&input.templateReview!==true&&input.templateReview!=='scope-plans'&&!libraryPreview)invalid();
  if(continuingTemplates||libraryPreview)decodeE2eeBytes(input.rosterChangesHash,32);
  if(libraryPreview){if(input.after!==0)invalid();assertTechnical(input.templateId);}
  if(libraryOwner){
   exactKeys(input.libraryOwner,['ownerId','scopeId']);
   assertTechnical(input.libraryOwner.ownerId);assertTechnical(input.libraryOwner.scopeId);
   decodeE2eeBytes(input.templateHash,32);
  }
 }
 return structuredClone(input) as Record<string,WireValue>;
}
export function membershipAtomicDigest(value:unknown){const bytes=canonicalE2eeValue(value as WireValue);try{return encodeE2eeBytes(sha256(bytes));}finally{bytes.fill(0);}}
export const MEMBERSHIP_TEMPLATE_PACKET_PREFIX='membership-template-packet:';
export function membershipTemplatePublicationPayload(input:unknown){
 exactKeys(input,['intentId','planHash','reviewFingerprint','replacementHash','operation']);
 assertTechnical(input.intentId);decodeE2eeBytes(input.planHash,32);decodeE2eeBytes(input.reviewFingerprint,32);decodeE2eeBytes(input.replacementHash,32);
 const operation=input.operation===null?null:productMutation(input.operation);
 if(operation&&(operation.kind!=='template'||operation.action!=='update'||operation.expectedRevision<1))invalid();
 return {intentId:input.intentId as string,planHash:input.planHash as string,reviewFingerprint:input.reviewFingerprint as string,
  replacementHash:input.replacementHash as string,operation};
}
export function validateMembershipTemplateReplacement(input:unknown):MembershipTemplateReplacement {
 const hasPublication=!!input&&typeof input==='object'&&Object.hasOwn(input,'publication');
 exactKeys(input,['proof','upload','operation',...(hasPublication?['publication']:[])]);
 const {proof,upload,operation}=input;
 exactKeys(proof,['format','templateId','eventId','previous','successor','rosterHash','fingerprint']);
 assertTechnical(proof.templateId);
 if(proof.eventId!==null)assertTechnical(proof.eventId);
 decodeE2eeBytes(proof.rosterHash,32);decodeE2eeBytes(proof.fingerprint,32);
 const reference=(value:unknown)=>{
  exactKeys(value,['objectId','revision','size','sha256']);integer(value.revision,1);
  if(value.revision===1)protectedTemplateReference({format:'genesis-protected-shared-template-ref-v1',objectId:value.objectId,size:value.size,sha256:value.sha256});
  else protectedTemplateReference({format:'genesis-protected-shared-template-ref-v2',...value});
  return value;
 };
 const before=reference(proof.previous),after=reference(proof.successor),{fingerprint,...binding}=proof;
 if(proof.format!=='genesis-protected-template-rekey-proof-v1'||before.objectId===after.objectId||
   after.revision!==Number(before.revision)+1||fingerprint!==membershipAtomicDigest(binding))invalid();
 exactKeys(upload,['scopeId','objectId','revision','payloadHash']);assertTechnical(upload.scopeId);decodeE2eeBytes(upload.payloadHash,32);
 if(upload.objectId!==after.objectId||upload.revision!==1)invalid();
 if(proof.eventId===null){
  const product=productMutation(operation);
  if(product.action!=='update'||product.kind!=='template'||product.entityId!=='template:'+proof.templateId||product.expectedRevision<1)invalid();
 }else if(operation!==null)invalid();
 if(hasPublication){
  exactKeys(input.publication,['command','signature']);
  const command=input.publication.command as SignedE2eeCommand['command'];
  commandBytes(command).fill(0);decodeE2eeBytes(input.publication.signature,64);
  const payload=membershipTemplatePublicationPayload(command.payload);
  if(command.action!=='membership-template-publication'||command.scopeId!==upload.scopeId||
    payload.replacementHash!==membershipAtomicDigest({proof,upload})||!same(payload.operation,operation))invalid();
 }
 return input as MembershipTemplateReplacement;
}
export function membershipAtomicOperationHeader(input:unknown):MembershipAtomicOperationHeader{
 if(input&&typeof input==='object'&&!Array.isArray(input)&&(input as Record<string,unknown>).kind==='project-grants'){
  exactKeys(input,['kind','spaceId','userId','allProjects']);const value=validateMembershipOperation({...input,grants:[]}) as GrantOperation;return {kind:value.kind,spaceId:value.spaceId,userId:value.userId,allProjects:value.allProjects};
 }if(input&&typeof input==='object'&&Object.hasOwn(input,'privateTitle'))invalid();return validateMembershipOperation(input) as MembershipAtomicOperationHeader;
}
export function validateMembershipAtomicAnchor(input:unknown):MembershipAtomicAnchor{
 exactKeys(input,['scopeId','ownerId','kind','resourceId','generation','directoryRevision','checkpointHash','entityId','revision','payloadHash',...(input&&typeof input==='object'&&Object.hasOwn(input,'productIndexHash')?['productIndexHash']:[])]);
 for(const key of ['scopeId','ownerId','resourceId','entityId'])assertTechnical(input[key]);if(!['space','project'].includes(String(input.kind))||input.entityId!==input.kind+':'+input.resourceId)invalid();
 for(const key of ['generation','directoryRevision','revision'])integer(input[key],1);decodeE2eeBytes(input.checkpointHash,32);decodeE2eeBytes(input.payloadHash,32);if(Object.hasOwn(input,'productIndexHash'))decodeE2eeBytes(input.productIndexHash,32);return structuredClone(input) as MembershipAtomicAnchor;
}
export function validateMembershipAtomicPage(input:unknown):MembershipAtomicPage{
 exactKeys(input,['kind','items']);if(!Array.isArray(input.items)||input.items.length<1||input.items.length>200||![...planKinds,...membershipAtomicPacketKinds].includes(input.kind as never))invalid();
 const seen=new Set<string>();const unique=(key:string)=>{if(seen.has(key))invalid();seen.add(key);};
 if(input.kind==='acl')validateMembershipChanges(input.items);
 else for(const item of input.items){
  switch(input.kind){
   case'operation':if(input.items.length!==1)invalid();membershipAtomicOperationHeader(item);break;
   case'operation-grants':exactKeys(item,['projectId','role','includeDescendants']);assertTechnical(item.projectId);
    if(!['member','commenter','viewer','none'].includes(String(item.role))||typeof item.includeDescendants!=='boolean')invalid();unique(item.projectId);break;
   case'anchors':{const row=validateMembershipAtomicAnchor(item);unique(row.scopeId);break;}
   case'clear-assignments':exactKeys(item,['projectId','userId']);assertTechnical(item.projectId);assertTechnical(item.userId);unique(item.projectId+'\0'+item.userId);break;
   case'revoke-invitations':exactKeys(item,['kind','resourceId','userId']);if(!['space','project'].includes(String(item.kind)))invalid();assertTechnical(item.resourceId);assertTechnical(item.userId);unique(item.kind+'\0'+item.resourceId+'\0'+item.userId);break;
   case'role-events':exactKeys(item,['projectId','userId','from','to']);assertTechnical(item.projectId);assertTechnical(item.userId);for(const key of ['from','to'])if(item[key]!==null&&!['manager','member','commenter','viewer'].includes(String(item[key])))invalid();unique(item.projectId+'\0'+item.userId);break;
   case'product-operations':exactKeys(item,['scopeId','intentId','operations']);assertTechnical(item.scopeId);assertTechnical(item.intentId);unique(item.scopeId+'\0'+item.intentId);
    if(!Array.isArray(item.operations)||item.operations.length<1||item.operations.length>100||new Set(item.operations.map(row=>productMutation(row).entityId)).size!==item.operations.length||item.operations.some(row=>row.action==='propose-complete'))invalid();break;
   case'template-replacements':{
    const row=validateMembershipTemplateReplacement(item);unique(row.proof.templateId+'\0'+(row.proof.eventId??''));break;
   }
   case'rotation-packets':case'product-packets':case'template-consents':{
    exactKeys(item,['command','signature']);commandBytes(item.command as Parameters<typeof commandBytes>[0]);exactKeys(item.command,['protocol','ownerId','scopeId','deviceId','action','expectedRevision','checkpointHash','securityEpoch','operationId','payload']);decodeE2eeBytes(item.signature,64);
    const action=input.kind==='rotation-packets'?'rotate-membership':input.kind==='product-packets'?'product-commit-bound':'membership-template-owner-consent';
    if(item.command.action!==action)invalid();
    if(input.kind==='template-consents')membershipTemplateConsentPayload(item.command.payload);
    unique(item.command.scopeId+'\0'+item.command.operationId);break;
   }
   default:invalid();
  }
 }
 const bytes=canonicalE2eeValue({format:'genesis-membership-page-v2',kind:input.kind,items:input.kind==='acl'?membershipChangesProjection(input.items):input.items} as WireValue);
 try{if(bytes.length>512*1024)throw new Error('E2EE_MEMBERSHIP_PAGE_TOO_LARGE');}finally{bytes.fill(0);}return structuredClone(input) as MembershipAtomicPage;
}
export function membershipAtomicPageRef(index:number,input:unknown):MembershipAtomicPageRef{
 integer(index);const page=validateMembershipAtomicPage(input);return{index,kind:page.kind,count:page.items.length,pageHash:membershipAtomicDigest({format:'genesis-membership-page-v2',kind:page.kind,items:page.kind==='acl'?membershipChangesProjection(page.items):page.items})};
}
export function validateMembershipAtomicRefs(input:unknown,packets:boolean):MembershipAtomicPageRef[]{
 if(!Array.isArray(input)||input.length>10000||!packets&&input.length<1)invalid();
 const kinds:readonly string[]=packets?membershipAtomicPacketKinds:planKinds;
 for(const [index,row]of input.entries()){exactKeys(row,['index','kind','count','pageHash']);if(row.index!==index||!kinds.includes(String(row.kind)))invalid();integer(row.count,1);if(Number(row.count)>200)invalid();decodeE2eeBytes(row.pageHash,32);}
 return structuredClone(input) as MembershipAtomicPageRef[];
}
export function validateMembershipAtomicPlan(input:unknown):MembershipAtomicPlan{
 exactKeys(input,['format','actorId','intentId','spaceId','reviewFingerprint','scopeIds','pages']);if(input.format!=='genesis-membership-atomic-plan-v2')invalid();
 for(const key of ['actorId','intentId','spaceId'])assertTechnical(input[key]);decodeE2eeBytes(input.reviewFingerprint,32);
 if(!Array.isArray(input.scopeIds)||input.scopeIds.length<1||input.scopeIds.length>5001)invalid();for(const id of input.scopeIds)assertTechnical(id);if(!same([...new Set(input.scopeIds)].sort(),input.scopeIds))invalid();
 validateMembershipAtomicRefs(input.pages,false);return structuredClone(input) as MembershipAtomicPlan;
}
export function membershipAtomicPlanHash(input:MembershipAtomicPlan){return membershipAtomicDigest(validateMembershipAtomicPlan(input));}
export function membershipAtomicChangeHash(input:MembershipAtomicPlan,templateReviewFingerprint?:string){
 const plan=validateMembershipAtomicPlan(input);
 const planHash=membershipAtomicPlanHash(plan);
 if(templateReviewFingerprint!==undefined)return membershipTemplateRotationHash(planHash,templateReviewFingerprint);
 return membershipAtomicDigest({protocol:2,actorId:plan.actorId,intentId:plan.intentId,planHash,scopeIds:plan.scopeIds});
}
/** The plan hash already binds the initiator, intent and complete scope list. */
export function membershipTemplateRotationHash(planHash:string,reviewFingerprint:string){
 decodeE2eeBytes(planHash,32);decodeE2eeBytes(reviewFingerprint,32);
 return membershipAtomicDigest({format:'genesis-membership-template-change-v1',planHash,reviewFingerprint});
}
export function membershipAtomicBatchHash(input:MembershipAtomicPlan,pages:MembershipAtomicPageRef[]){return membershipAtomicDigest({protocol:2,planHash:membershipAtomicPlanHash(input),packetPages:validateMembershipAtomicRefs(pages,true)});}
/** Technical binding only. An imported owner packet still needs independent
 * pinned-directory verification/review; this collector grants no trust. */
type MembershipRotationAnchor=Pick<SignedE2eeCommand['command'],'ownerId'|'expectedRevision'|'checkpointHash'|'securityEpoch'>;
export type MembershipAtomicPacketContext={changeHash:string;scopeIds:string[];hasTemplatePublications:boolean};
export class MembershipAtomicPacketBindings{
 #anchors=new Map<string,MembershipAtomicAnchor>();#products=new Map<string,string>();#rotations=new Map<string,MembershipRotationAnchor>();#seenProducts=new Set<string>();#packetChangeHash?:string;#plan:MembershipAtomicPlan;
 #templateConsents=new Set<string>();#templateBindingHash:string|undefined;
 #templateReviewFingerprint?:string;#publicationFingerprint?:string;#publications=0;#planHash:string;
 #templateReplacements=new Set<string>();#templateReplacementUploads=new Set<string>();
 #libraryAnchors=new Map<string,MembershipRotationAnchor>();
 constructor(plan:MembershipAtomicPlan){this.#plan=validateMembershipAtomicPlan(plan);this.#planHash=membershipAtomicPlanHash(this.#plan);}
 planPage(input:MembershipAtomicPage){const page=validateMembershipAtomicPage(input);
  if(page.kind==='anchors')for(const row of page.items){if(this.#anchors.has(row.scopeId)||!this.#plan.scopeIds.includes(row.scopeId))invalid();this.#anchors.set(row.scopeId,row);}
  if(page.kind==='product-operations')for(const row of page.items){const key=row.scopeId+'\0'+row.intentId;if(this.#products.has(key)||!this.#plan.scopeIds.includes(row.scopeId))invalid();this.#products.set(key,membershipAtomicDigest(row.operations));}
 }
 packetPage(input:MembershipAtomicPage){const page=validateMembershipAtomicPage(input);
  if(page.kind==='template-consents'){
   for(const {command} of page.items){
    const payload=membershipTemplateConsentPayload(command.payload),binding=membershipAtomicDigest(payload);
    if(payload.intentId!==this.#plan.intentId||payload.planHash!==this.#planHash||
      this.#templateBindingHash!==undefined&&this.#templateBindingHash!==binding||this.#templateConsents.has(command.scopeId))invalid();
    this.#templateBindingHash=binding;this.#templateReviewFingerprint=payload.reviewFingerprint;this.#templateConsents.add(command.scopeId);
   }
   return;
  }
  if(page.kind==='template-replacements'){
   for(const {proof,upload,publication} of page.items){
    const itemKey=proof.templateId+'\0'+(proof.eventId??''),uploadKey=upload.scopeId+'\0'+upload.objectId;
    if(this.#templateReplacements.has(itemKey)||this.#templateReplacementUploads.has(uploadKey))invalid();
    this.#templateReplacements.add(itemKey);this.#templateReplacementUploads.add(uploadKey);
    if(publication){
     const {ownerId,expectedRevision,checkpointHash,securityEpoch,payload}=publication.command;
     const {intentId,planHash,reviewFingerprint}=payload;
     if(intentId!==this.#plan.intentId||planHash!==this.#planHash||
       this.#publicationFingerprint!==undefined&&this.#publicationFingerprint!==reviewFingerprint)invalid();
     const anchor={ownerId,expectedRevision,checkpointHash,securityEpoch},prior=this.#libraryAnchors.get(upload.scopeId);
     if(prior&&!same(prior,anchor))invalid();
     this.#libraryAnchors.set(upload.scopeId,anchor);
     this.#publicationFingerprint=String(reviewFingerprint);this.#publications++;
    }
   }
   return;
  }
  if(page.kind!=='rotation-packets'&&page.kind!=='product-packets')invalid();
  for(const packet of page.items){const c=packet.command,anchor=this.#anchors.get(c.scopeId);
   const declaredHash=c.payload.membershipHash;
   decodeE2eeBytes(declaredHash,32);
   if(anchor&&(c.ownerId!==anchor.ownerId||c.expectedRevision!==anchor.directoryRevision||c.checkpointHash!==anchor.checkpointHash)||
     this.#packetChangeHash!==undefined&&declaredHash!==this.#packetChangeHash)invalid();
   this.#packetChangeHash=String(declaredHash);
   if(page.kind==='rotation-packets'){if(this.#rotations.has(c.scopeId))invalid();
    const {ownerId,expectedRevision,checkpointHash,securityEpoch}=c;this.#rotations.set(c.scopeId,{ownerId,expectedRevision,checkpointHash,securityEpoch});}
   else{if(!anchor)invalid();const key=c.scopeId+'\0'+c.payload.intentId;exactKeys(c.payload,['intentId','membershipHash','operations']);assertTechnical(c.payload.intentId);
    if(this.#seenProducts.has(key)||!this.#products.has(key)||this.#products.get(key)!==membershipAtomicDigest(c.payload.operations))invalid();this.#seenProducts.add(key);}
  }
 }
 complete():MembershipAtomicPacketContext{
  const required=new Set([...this.#plan.scopeIds,...this.#libraryAnchors.keys()]);
  if(!same([...this.#anchors.keys()].sort(),this.#plan.scopeIds)||this.#rotations.size!==required.size||[...required].some(id=>!this.#rotations.has(id))||this.#seenProducts.size!==this.#products.size||
    this.#templateReplacements.size&&!this.#templateConsents.size)invalid();
  if(this.#publications&&(this.#publications!==this.#templateReplacements.size||this.#publicationFingerprint!==this.#templateReviewFingerprint))invalid();
  for(const [id,anchor] of this.#libraryAnchors)if(!this.#templateConsents.has(id)||!same(this.#rotations.get(id),anchor))invalid();
  const changeHash=membershipAtomicChangeHash(this.#plan,this.#publicationFingerprint);
  if(this.#packetChangeHash!==changeHash)invalid();
  return {changeHash,scopeIds:[...required].sort(),hasTemplatePublications:this.#publications>0};
 }
}
/** Adaptive paging keeps the complete ordered result and never drops a suffix. */
export function membershipAtomicPages(kind:MembershipAtomicPage['kind'],items:unknown[]):MembershipAtomicPage[]{
 const pages:MembershipAtomicPage[]=[];let size=Math.min(200,items.length);for(let offset=0;offset<items.length;){
  try{pages.push(validateMembershipAtomicPage({kind,items:items.slice(offset,offset+size)}));offset+=size;size=Math.min(200,items.length-offset);}
  catch(error){if(!(error instanceof Error)||!['E2EE_MEMBERSHIP_PAGE_TOO_LARGE','E2EE_COMMAND_TOO_LARGE'].includes(error.message)||size<=1)throw error;size=Math.max(1,Math.floor(size/2));}
 }return pages;
}
/** Freeze the full effects/anchor manifest after intent-bound immutable product
 * versions were prepared, before owner rotations or final authorization. The
 * raw input and membership-bound product drafts already precede that upload. */
export function membershipAtomicOperationPlan(actorId:string,intentId:string,spaceId:string,reviewFingerprint:string,operation:MembershipOperationPlan,products:MembershipAtomicProducts[]){
 assertTechnical(actorId);assertTechnical(intentId);assertTechnical(spaceId);decodeE2eeBytes(reviewFingerprint,32);
 if(operation.requiredScopes.some(scope=>!scope.root.productIndexHash))throw new Error('E2EE_MEMBERSHIP_REVIEW_REQUIRED');
 if('spaceId'in operation.operation&&operation.operation.spaceId!==spaceId)invalid();
 const anchors=operation.requiredScopes.map(scope=>validateMembershipAtomicAnchor({scopeId:scope.scopeId,ownerId:scope.ownerId,
  kind:scope.root.entityId.startsWith('space:')?'space':'project',resourceId:scope.root.entityId.slice(scope.root.entityId.indexOf(':')+1),
  generation:scope.root.generation,directoryRevision:scope.root.directoryRevision,checkpointHash:scope.root.checkpointHash,
  entityId:scope.root.entityId,revision:scope.root.revision,payloadHash:scope.root.payloadHash,productIndexHash:scope.root.productIndexHash})).sort((a,b)=>a.scopeId<b.scopeId?-1:a.scopeId>b.scopeId?1:0);
 const raw=membershipOperationWire(operation.operation),header=raw.kind==='project-grants'?{kind:raw.kind,spaceId:raw.spaceId,userId:raw.userId,allProjects:raw.allProjects}:raw;
 const pages=[...membershipAtomicPages('operation',[header]),...membershipAtomicPages('operation-grants',raw.kind==='project-grants'?raw.grants:[]),
  ...membershipAtomicPages('acl',operation.changes),...membershipAtomicPages('anchors',anchors),
  ...membershipAtomicPages('clear-assignments',operation.clearAssignments),...membershipAtomicPages('revoke-invitations',operation.revokeInvitations),
  ...membershipAtomicPages('role-events',operation.roleEvents),...membershipAtomicPages('product-operations',products)];
 const scopeIds=[...operation.scopeIds].sort();if(!same(anchors.map(row=>row.scopeId).sort(),scopeIds))invalid();
 const plan=validateMembershipAtomicPlan({format:'genesis-membership-atomic-plan-v2',actorId,intentId,
  spaceId,reviewFingerprint,scopeIds,pages:pages.map((page,index)=>membershipAtomicPageRef(index,page))});
 for(const row of products)if(!scopeIds.includes(row.scopeId))invalid();
 return {plan,pages,planHash:membershipAtomicPlanHash(plan),changeHash:membershipAtomicChangeHash(plan)};
}
