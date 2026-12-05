import {E2eeDeviceDocument} from './device-document.ts';
import type {UnlockedWebDevice} from './device-vault.ts';
import {decodeE2eeBytes} from './envelope.ts';
import {assertTechnical,exactKeys} from './keys.ts';
import {membershipAtomicDigest} from './membership-atomic-contract.ts';
import {samePrivateJson} from './product-json.ts';

export const MEMBERSHIP_TEMPLATE_IMPORT_PREFIX='membership-template-import:';
const FORMAT='genesis-membership-template-import-local-v1';
type Binding={intentId:string;planHash:string;preparationFingerprint:string}&(
 {kind:'contribution';slotId:string;reviewFingerprint:null}|
 {kind:'approval'|'rotation';slotId:string;reviewFingerprint:string}
);
type RetainedImport={format:typeof FORMAT;ownerId:string;binding:Binding;input:unknown};

function invalid():never{throw new Error('E2EE_MEMBERSHIP_REVIEW_MISMATCH');}
function importId(ownerId:string,binding:Binding){
 return MEMBERSHIP_TEMPLATE_IMPORT_PREFIX+membershipAtomicDigest({format:FORMAT,ownerId,binding});
}

/** Retention validates the local coordinate and keeps the original as inert evidence.
 * The active review must independently verify every restored input. */
export function validateRetainedMembershipTemplateImport(input:unknown,ownerId:string,id:string):RetainedImport{
 exactKeys(input,['format','ownerId','binding','input']);
 if(input.format!==FORMAT||input.ownerId!==ownerId)invalid();
 const {binding,input:artifact}=input;
 exactKeys(binding,['intentId','planHash','preparationFingerprint','kind','slotId','reviewFingerprint']);
 assertTechnical(binding.intentId);assertTechnical(binding.slotId);
 decodeE2eeBytes(binding.planHash,32);decodeE2eeBytes(binding.preparationFingerprint,32);
 if(binding.kind==='contribution'){
  if(binding.reviewFingerprint!==null)invalid();
  exactKeys(artifact,['format','request','files','products']);
  const request=artifact.request as Record<string,unknown>|null;
  if(artifact.format!=='genesis-membership-library-successors-v1'||!Array.isArray(artifact.files)||!Array.isArray(artifact.products)||
   !request||request.intentId!==binding.intentId||request.planHash!==binding.planHash||request.templateId!==binding.slotId)invalid();
 }else if(binding.kind==='approval'){
  decodeE2eeBytes(binding.reviewFingerprint,32);
  exactKeys(artifact,['format','intentId','planHash','reviewFingerprint','scopeId','consent','publications']);
  if(artifact.format!=='genesis-membership-template-owner-approval-v1'||artifact.intentId!==binding.intentId||
   artifact.planHash!==binding.planHash||artifact.reviewFingerprint!==binding.reviewFingerprint||
   artifact.scopeId!==binding.slotId||!Array.isArray(artifact.publications))invalid();
 }else if(binding.kind==='rotation'){
  decodeE2eeBytes(binding.reviewFingerprint,32);
  exactKeys(artifact,['format','intentId','planHash','reviewFingerprint','rotationFingerprint','scopeId','packet']);
  if(artifact.format!=='genesis-membership-template-rotation-v1'||artifact.intentId!==binding.intentId||
   artifact.planHash!==binding.planHash||artifact.rotationFingerprint!==binding.reviewFingerprint||artifact.scopeId!==binding.slotId)invalid();
  decodeE2eeBytes(artifact.reviewFingerprint,32);
 }else invalid();
 if(id!==importId(ownerId,binding as Binding))invalid();
 return input as RetainedImport;
}

export function membershipTemplateImportSlot(device:UnlockedWebDevice,binding:Binding,current:()=>void){
 const {ownerId}=device,id=importId(ownerId,binding);
 const document=new E2eeDeviceDocument(device,id,input=>validateRetainedMembershipTemplateImport(input,ownerId,id),current);
 const load=async()=>{
  const saved=await document.load();current();
  if(saved&&saved.serial!==1)invalid();
  return saved;
 };
 return {
  async read(){return (await load())?.value.input;},
  async retainVerified(input:unknown){
   const value=validateRetainedMembershipTemplateImport({format:FORMAT,ownerId,binding,input},ownerId,id);
   let saved=await load();
   if(!saved){
    try{await document.save(value,null);}catch(error){
     if(!(error instanceof Error)||error.message!=='E2EE_LOCAL_CONFLICT')throw error;
    }
    saved=await load();
   }
   if(!saved||!samePrivateJson(saved.value,value))throw new Error('E2EE_LOCAL_CONFLICT');
  },
 };
}
