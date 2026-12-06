import {createMembershipAtomicReview,membershipAtomicReviewFingerprint,type MembershipAtomicReviewPart} from './membership-atomic-review.ts';
import {membershipAtomicPages,type MembershipAtomicPage} from './membership-atomic-contract.ts';
import type {MembershipAtomicStager} from './membership-atomic-stager.ts';
import type {MembershipAtomicOwnerReviews} from './membership-atomic-owner.ts';
import type {MembershipAtomicPreviewPage} from './membership-atomic-preview.ts';
import type {SignedE2eeCommand} from './commands.ts';

/** Resolve the ordinary preview before signing product drafts, so a protected
 * operation can still use its independently reviewed change hash. */
export async function prepareMembershipAtomicReview(stager:Pick<MembershipAtomicStager,'inspect'|'previewPage'|'reviewAuthorization'|'readPlanPage'>,owners:Pick<MembershipAtomicOwnerReviews,'create'|'putPart'|'review'>,intentId:string,packets:SignedE2eeCommand[]|(()=>Promise<SignedE2eeCommand[]>),current:()=>void,createdAt:string){
 const productInput=typeof packets==='function'?packets:membershipAtomicPages('product-packets',packets);
 current();const state=await stager.inspect(intentId);current();if(!state.ready||state.cancelRequested)throw new Error('E2EE_MEMBERSHIP_REVIEW_REQUIRED');
 const previews:MembershipAtomicPreviewPage[]=[];
 for(let after=0;;){const page=await stager.previewPage(intentId,after);current();previews.push(page);if(page.next===null)break;after=page.next;}
 const products=typeof productInput==='function'?membershipAtomicPages('product-packets',await productInput()):productInput;current();
 const authorization=await stager.reviewAuthorization(intentId);current();const request=createMembershipAtomicReview(state.plan,previews,products,authorization,createdAt),fingerprint=membershipAtomicReviewFingerprint(request);
 await owners.create(request);current();const put=async(kind:MembershipAtomicReviewPart['kind'],index:number,page:MembershipAtomicPage|MembershipAtomicPreviewPage)=>{
  await owners.putPart({format:'genesis-membership-atomic-review-part-v2',fingerprint,kind,index,page});current();};
 for(let index=0;index<state.plan.pages.length;index++)await put('plan',index,await stager.readPlanPage(intentId,index));
 for(const [index,page]of previews.entries())await put('preview',index,page);
 for(const [index,page]of products.entries())await put('products',index,page);
 const reviewed=await owners.review(fingerprint);current();return{fingerprint,request,summary:{scopeCount:reviewed.scopes.length,productCount:reviewed.products.length}};
}
