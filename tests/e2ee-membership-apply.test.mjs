import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {test} from 'node:test';
import {membershipRuntime,durableRows} from './helpers/membership-runtime.mjs';
import {MembershipAtomicStager} from '../app/e2ee/membership-atomic-stager.ts';
import {MembershipAtomicApply,membershipAtomicFinalReviewFingerprint} from '../app/e2ee/membership-atomic-apply.ts';
import {membershipAtomicPageRef,membershipAtomicPlanHash,membershipAtomicBatchHash,membershipAtomicChangeHash,membershipAtomicDigest} from '../app/e2ee/membership-atomic-contract.ts';
import {membershipAtomicReceiptPageRef} from '../app/e2ee/membership-atomic-receipts.ts';
import {signE2eeCommand} from '../app/e2ee/commands.ts';
import {openRoot} from '../app/e2ee/keys.ts';

async function harness({templateConsent=false,templatePublication=false,boundRotation=true,externalLibrary=null}={}){
 const f=await membershipRuntime(),local=durableRows(),calls=[];
 let serial=0,committed=null,dropCommit=false,refuseReadback=false,refuseTemplate=false,reads=0,templateReads=0,acks=0;
 const library=externalLibrary?await membershipRuntime('template-library'):f;
 const runtimes=new Map([f,library].map(runtime=>[runtime.scopeId,runtime]));
 const peers={current:()=>{},target:id=>runtimes.get(id).peers.target(id),directory:id=>runtimes.get(id).peers.directory(id),
  checkpoint:id=>runtimes.get(id).peers.checkpoint(id),remember:(target,events)=>runtimes.get(target.scopeId).peers.remember(target,events)};
 const sign=async(action,payload)=>signE2eeCommand({protocol:1,ownerId:f.ownerId,scopeId:'personal:'+f.ownerId,deviceId:'review-owner-device',action,
  expectedRevision:1,checkpointHash:'A'.repeat(43),securityEpoch:1,operationId:'apply-auth-'+(++serial),payload},f.owner.signing.privateKey);
 const transport={
  membershipAtomicBegin:async input=>{calls.push({action:'begin'});return{intentId:input.plan.intentId,planHash:membershipAtomicPlanHash(input.plan),state:'staged'};},
  membershipAtomicPage:async input=>({intentId:input.intentId,planHash:input.planHash,phase:input.phase,page:membershipAtomicPageRef(input.index,input.page)}),
  membershipAtomicSeal:async input=>({intentId:input.intentId,planHash:input.planHash,batchHash:membershipAtomicBatchHash(f.plan,input.packetPages),state:'sealed'}),
  membershipAtomicCommit:async input=>{calls.push({action:'commit',input:structuredClone(input)});
   if(committed)assert.deepEqual(input,committed.input);
   else{
    const outcome=await f.commit(pages[0].items[0]);
    if(externalLibrary==='rotate')outcome.receiptPage.items.push(...(await library.commit(pages[0].items[1])).receiptPage.items);
    outcome.receipt.batchHash=membershipAtomicBatchHash(f.plan,pages.map((packetPage,index)=>membershipAtomicPageRef(index,packetPage)));
    outcome.receipt.pages=[membershipAtomicReceiptPageRef(0,outcome.receiptPage)];
    committed={input:structuredClone(input),outcome};
   }
   if(dropCommit){dropCommit=false;throw new Error('SYNTHETIC_COMMIT_ACK_LOST');}return structuredClone(committed.outcome.receipt);},
  membershipAtomicReceipt:async input=>{calls.push({action:'receipt'});assert(committed);assert.equal(input.planHash,committed.input.planHash);return structuredClone(committed.outcome.receipt);},
  membershipAtomicReceiptPage:async input=>({...Object.fromEntries(['intentId','planHash','batchHash','index'].map(key=>[key,input[key]])),page:structuredClone(committed.outcome.receiptPage)}),
  membershipAtomicCancel:async input=>({intentId:input.intentId,planHash:input.planHash,state:'cancelled'})
 };
 const stagePorts={ownerId:f.ownerId,deviceId:'review-owner-device',current:()=>{},...local,sign,transport};
 const stager=new MembershipAtomicStager(stagePorts);await stager.create(f.plan,f.pages);
 const pages=[{kind:'rotation-packets',items:[f.rotation]}];
 if(templateConsent){
  const hash='A'.repeat(43),payload={intentId:f.plan.intentId,planHash:membershipAtomicPlanHash(f.plan),rosterChangesHash:hash,reviewFingerprint:hash};
  const consent=runtime=>signE2eeCommand({...runtime.rotation.command,action:'membership-template-owner-consent',operationId:'template-approval',payload},runtime.owner.signing.privateKey);
  const approvals=await Promise.all((externalLibrary?[f,library]:[f]).map(consent));
  pages.push({kind:'template-consents',items:approvals});
  const {proofs,uploads}=JSON.parse(readFileSync(new URL('./fixtures/e2ee/template-owner-review-v1.json',import.meta.url),'utf8'));
  const replacement={proof:proofs[0],upload:{...uploads[0],scopeId:library.scopeId},operation:null};
  if(templatePublication){
   const {intentId,planHash,reviewFingerprint}=payload;
   const {proof,upload}=replacement;
   replacement.publication=await signE2eeCommand({...library.rotation.command,action:'membership-template-publication',operationId:'template-publication',
    payload:{intentId,planHash,reviewFingerprint,replacementHash:membershipAtomicDigest({proof,upload}),operation:null}},library.owner.signing.privateKey);
   const rotation=runtime=>signE2eeCommand({...runtime.rotation.command,
    payload:{...runtime.rotation.command.payload,membershipHash:membershipAtomicChangeHash(f.plan,reviewFingerprint)}},runtime.owner.signing.privateKey);
   if(boundRotation)pages[0].items[0]=await rotation(f);
   if(externalLibrary==='rotate')pages[0].items.push(await rotation(library));
  }
  pages.push({kind:'template-replacements',items:[replacement]});
 }
 await stager.createPackets(f.plan.intentId,pages);
 const ports={...stagePorts,stager,peers,list:()=>local.list('membership-atomic-apply:'),scope:async packet=>{
  reads++;if(refuseReadback)throw new Error('SYNTHETIC_READBACK_FAILURE');
  const runtime=runtimes.get(packet.command.scopeId);
  assert.deepEqual(packet,structuredClone(pages[0].items.find(row=>row.command.scopeId===runtime.scopeId)));
  await openRoot(packet.command.payload.capsules[0].capsule,runtime.owner.receiving.privateKey,runtime.rootContext(2,'review-root-two','review-owner-device'));},
  product:async()=>{throw new Error('Unexpected product');},
  template:async row=>{templateReads++;assert.deepEqual(row,structuredClone(pages[2].items[0]));if(refuseTemplate)throw new Error('SYNTHETIC_TEMPLATE_READBACK_FAILURE');},
  acl:async()=>{acks++;}};
 const model=()=>new MembershipAtomicApply(ports);
 return{f,local,calls,stager,model,reopenStager:()=>new MembershipAtomicStager(stagePorts),counts:()=>({reads,acks}),templateReads:()=>templateReads,
  drop:()=>{dropCommit=true;},refuse:value=>{refuseReadback=value;},refuseTemplate:value=>{refuseTemplate=value;},confirmed:async()=>{
  const manifest=await stager.readPacketManifest(f.plan.intentId);return model().confirm(f.plan.intentId,membershipAtomicFinalReviewFingerprint(membershipAtomicPlanHash(f.plan),manifest.batchHash));}};
}

test('a relayed template consent and ciphertext reference survive restart and sealed staging',async()=>{
 const h=await harness({templateConsent:true}),id=h.f.plan.intentId;
 const original=await h.stager.readPacketPage(id,1);
 const replacements=await h.stager.readPacketPage(id,2);
 assert.equal(original.kind,'template-consents');
 assert.equal(replacements.kind,'template-replacements');
 const restarted=h.reopenStager();
 await restarted.stagePackets(id);
 assert.deepEqual(await restarted.readPacketPage(id,1),original);
 assert.deepEqual(await restarted.readPacketPage(id,2),replacements);
 await assert.rejects(h.model().describe(id),/E2EE_TEMPLATE_REKEY_REQUIRED/);
 assert.equal(h.calls.filter(row=>row.action==='commit').length,0);
});
test('signed template publications require a matching rotation commitment and survive sealed staging',async()=>{
 await assert.rejects(harness({templateConsent:true,templatePublication:true,boundRotation:false}),/E2EE_MEMBERSHIP_ATOMIC_INVALID/);
 const h=await harness({templateConsent:true,templatePublication:true}),id=h.f.plan.intentId;
 const original=await h.stager.readPacketPage(id,2);
 const restarted=h.reopenStager();
 await restarted.stagePackets(id);
 assert.deepEqual(await restarted.readPacketPage(id,2),original);
 assert.equal(original.items[0].publication.command.payload.reviewFingerprint,'A'.repeat(43));
});
test('a protected template in another library requires its own signed directory rotation',async()=>{
 await assert.rejects(harness({templateConsent:true,templatePublication:true,externalLibrary:'missing'}),/E2EE_MEMBERSHIP_ATOMIC_INVALID/);
 const h=await harness({templateConsent:true,templatePublication:true,externalLibrary:'rotate'});
 const page=await h.stager.readPacketPage(h.f.plan.intentId,0);
 assert.equal(page.items.length,2);
 assert(!h.f.plan.scopeIds.includes(page.items[1].command.scopeId));
 await h.reopenStager().stagePackets(h.f.plan.intentId);
});
test('a protected audit outcome requires both signed rotations and ordinary readback before acknowledgement',async()=>{
 const h=await harness({templateConsent:true,templatePublication:true,externalLibrary:'rotate'}),id=h.f.plan.intentId;
 await assert.rejects(h.model().submit(id),/E2EE_MEMBERSHIP_FINAL_REVIEW_REQUIRED/);
 assert.equal(h.calls.filter(row=>row.action==='commit').length,0);
 await h.confirmed();
 h.refuseTemplate(true);
 await assert.rejects(h.model().submit(id),/SYNTHETIC_TEMPLATE_READBACK_FAILURE/);
 assert.deepEqual(h.counts(),{reads:2,acks:0});
 assert.equal((await h.model().inspect(id)).complete,false);
 h.refuseTemplate(false);
 await h.model().submit(id);
 assert.deepEqual(h.counts(),{reads:4,acks:1});
 assert.equal(h.templateReads(),2);
 assert.equal(h.calls.filter(row=>row.action==='commit').length,1);
 assert.equal((await h.model().inspect(id)).complete,true);
});

test('a lost final ACK resumes with the same signed POST, no restaging, and complete verified readback',async()=>{
 const h=await harness(),id=h.f.plan.intentId;await h.confirmed();const originalKeys=[...h.local.rows.keys()];h.drop();
 await assert.rejects(h.model().submit(id),/SYNTHETIC_COMMIT_ACK_LOST/);assert.equal((await h.model().inspect(id)).complete,false);assert.equal(h.counts().acks,0);
 const starts=h.calls.filter(row=>row.action==='begin').length;const receipt=await h.model().submit(id);
 assert.equal(h.calls.filter(row=>row.action==='begin').length,starts);const commits=h.calls.filter(row=>row.action==='commit');assert.equal(commits.length,2);assert.deepEqual(commits[0].input,commits[1].input);
 assert.equal((await h.model().inspect(id)).complete,true);assert.equal(h.counts().acks,1);assert.equal(h.counts().reads,1);
 assert.deepEqual(await h.model().submit(id),receipt);assert.equal(h.calls.filter(row=>row.action==='commit').length,2);
 for(const key of originalKeys)assert(h.local.rows.has(key),'Original plan/packet/consent must survive completion');
});
test('a received receipt with failed readback stays incomplete and cold retry never executes the transaction again',async()=>{
 const h=await harness(),id=h.f.plan.intentId;await h.confirmed();h.refuse(true);
 await assert.rejects(h.model().submit(id),/SYNTHETIC_READBACK_FAILURE/);const pending=await h.model().inspect(id);assert(pending.receipt);assert.equal(pending.complete,false);assert.equal(h.counts().acks,0);
 h.refuse(false);await h.model().submit(id);assert.equal((await h.model().inspect(id)).complete,true);assert.equal(h.calls.filter(row=>row.action==='commit').length,1);
 assert.equal(h.counts().reads,2);assert.equal(h.counts().acks,1);
});
test('final apply requires separate compared consent and a cancelled plan cannot obtain it',async()=>{
 const h=await harness(),id=h.f.plan.intentId;
 await assert.rejects(h.model().submit(id),/E2EE_MEMBERSHIP_FINAL_REVIEW_REQUIRED/);
 await assert.rejects(h.model().confirm(id,'A'.repeat(43)),/E2EE_MEMBERSHIP_REVIEW_MISMATCH/);assert.equal(h.calls.length,0);
 await h.stager.cancel(id);await assert.rejects(h.confirmed(),/E2EE_MEMBERSHIP_CANCELLED/);assert.equal(h.calls.filter(row=>row.action==='commit').length,0);
});
