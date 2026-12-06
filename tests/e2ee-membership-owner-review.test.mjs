import assert from 'node:assert/strict';
import {test} from 'node:test';
import {readFileSync} from 'node:fs';
import {membershipRuntime,durableRows} from './helpers/membership-runtime.mjs';
import {MembershipAtomicOwnerReviews,membershipAtomicOwnerId,membershipAtomicOwnerScopeSuffix} from '../app/e2ee/membership-atomic-owner.ts';
import {MembershipAtomicReceiptVerifier} from '../app/e2ee/membership-atomic-proofs.ts';
import {bindMembershipTemplateOwnerGroups,combineMembershipTemplateScopeApprovals,membershipLibraryContribution,membershipTemplatePreparationFingerprint,prepareMembershipTemplateOwnerReview,prepareMembershipTemplateScopeApproval,verifyMembershipTemplateDirectories,verifyMembershipTemplateOwnerConsents,verifyMembershipTemplatePredecessors,verifyMembershipTemplateRosters,verifyMembershipTemplateRotationApproval} from '../app/e2ee/membership-atomic-review.ts';
import {membershipAtomicDigest,membershipTemplateRotationHash} from '../app/e2ee/membership-atomic-contract.ts';
import {membershipTemplateRotationReviewFingerprint,templateRosterChangesDigest} from '../app/e2ee/membership-atomic-preview.ts';
import {prepareMembershipAtomicReview} from '../app/e2ee/membership-atomic-review-prepare.ts';
import {signE2eeCommand} from '../app/e2ee/commands.ts';
import {protectedTemplateRosterFingerprint} from '../app/e2ee/protected-template-record.ts';
import {createRecoveryKit,generateDeviceKeys,openRoot,publicDeviceKeys} from '../app/e2ee/keys.ts';
import {E2EE_SUITE,sealE2eeEnvelope,openE2eeEnvelope} from '../app/e2ee/envelope.ts';
import {UnlockedWebDevice} from '../app/e2ee/device-vault.ts';
import {inspectDeviceControlCustody} from '../app/e2ee/device-control-custody.ts';
import {membershipTemplateImportSlot,MEMBERSHIP_TEMPLATE_IMPORT_PREFIX} from '../app/e2ee/membership-template-import-store.ts';

test('the protected rotation review binds the roster and retired manifest on both clients',()=>{
 const planHash='A'.repeat(43),reviewFingerprint=Buffer.alloc(32,1).toString('base64url');
 const scope={scopeId:'project:library',ownerId:'owner-library',resourceId:'library',kind:'project',generation:1,
  directoryRevision:2,checkpointHash:planHash,cryptoEpoch:2,securityEpoch:2,
  roles:[{deviceId:'owner-device',userId:'owner-library',role:'owner'}],manifest:{manifestHash:planHash,objectCount:4}};
 const fingerprint=membershipTemplateRotationReviewFingerprint(planHash,reviewFingerprint,[scope]);
 assert.equal(fingerprint,'DOzogI9cEF3CGBEfahfGFRFZFrTWD1EiN-7umROmF3g');
 const assignReader={...scope,roles:[...scope.roles,{deviceId:'reader-device',userId:'reader',role:'reader'}]};
 const retireNewObject={...scope,manifest:{...scope.manifest,objectCount:5}};
 for(const change of [assignReader,retireNewObject])
  assert.notEqual(membershipTemplateRotationReviewFingerprint(planHash,reviewFingerprint,[change]),fingerprint);
});

test('a separate library owner signs the current rotation for one protected plan',async()=>{
 const source=await membershipRuntime('source'),library=await membershipRuntime('library');
 const scope=library.scope,directory=library.frame;
 const review={intentId:source.plan.intentId,planHash:membershipAtomicDigest(source.plan),
  reviewFingerprint:membershipAtomicDigest('complete template review')};
 const command={...library.rotation.command,payload:{...library.rotation.command.payload,
  membershipHash:membershipTemplateRotationHash(review.planHash,review.reviewFingerprint)}};
 const packet=await signE2eeCommand(command,library.owner.signing.privateKey);
 const fingerprint=scope=>membershipTemplateRotationReviewFingerprint(review.planHash,review.reviewFingerprint,[scope]);
 const file={format:'genesis-membership-template-rotation-v1',...review,scopeId:scope.scopeId,rotationFingerprint:fingerprint(scope),packet};
 const verify=(value,expected=scope,frame=directory)=>verifyMembershipTemplateRotationApproval(value,review,expected,frame,()=>{});
 assert.equal(membershipAtomicDigest(await verify(file)),membershipAtomicDigest(file));
 await assert.rejects(verify({...file,intentId:'another-intent'}),/E2EE_MEMBERSHIP_REVIEW_MISMATCH/);
 await assert.rejects(verify({...file,scopeId:source.scopeId}),/E2EE_MEMBERSHIP_REVIEW_MISMATCH/);
 await assert.rejects(verify({...file,packet:await signE2eeCommand(command,source.owner.signing.privateKey)}));
 const changedManifest={...scope,manifest:{...scope.manifest,objectCount:1}};
 await assert.rejects(verify({...file,rotationFingerprint:fingerprint(changedManifest)},changedManifest),/E2EE_MEMBERSHIP_REVIEW_MISMATCH/);
 const keptDevice={...scope,roles:scope.roles.map(row=>row.role===null?{...row,role:'reader'}:row)};
 await assert.rejects(verify({...file,rotationFingerprint:fingerprint(keptDevice)},keptDevice),/E2EE_MEMBERSHIP_REVIEW_MISMATCH/);
 const revoked=structuredClone(directory);
 revoked.devices.get(command.deviceId).revoked=true;
 await assert.rejects(verify(file,scope,revoked));
});

test('owners independently bind their checked library to the full grouped review',async()=>{
 const data=JSON.parse(readFileSync(new URL('./fixtures/e2ee/template-owner-review-v2.json',import.meta.url),'utf8'));
 const {review,originals,proofs,uploads,groups,expected}=data;
 const noHead=()=>assert.fail('The fixture has no head to read');
 const full=await prepareMembershipTemplateOwnerReview(review,originals,proofs,[],uploads,noHead);
 assert.deepEqual(full.groups,groups);
 assert.equal(bindMembershipTemplateOwnerGroups(review,full).fingerprint,expected);
 for(const [index,template] of review.templatePlans.entries()){
  const local={...review,templatePlans:[template]};
  const held=await prepareMembershipTemplateOwnerReview(local,{
   templateRecords:[originals.templateRecords[index]],auditRecords:[originals.auditRecords[index]],
  },[proofs[index]],[],[uploads[index]],noHead);
  const scopeId=template.libraryScopeId;
  assert.throws(()=>bindMembershipTemplateOwnerGroups(local,held),/E2EE_MEMBERSHIP_REVIEW_MISMATCH/);
  assert.throws(()=>bindMembershipTemplateOwnerGroups(local,held,{scopeId:'project:source',groups}),/E2EE_MEMBERSHIP_REVIEW_MISMATCH/);
  const unrelated=[membershipAtomicDigest('foreign-a'),membershipAtomicDigest('foreign-b')].sort();
  assert.throws(()=>bindMembershipTemplateOwnerGroups(local,held,{scopeId,groups:unrelated}),/E2EE_MEMBERSHIP_REVIEW_MISMATCH/);
  const delegated=bindMembershipTemplateOwnerGroups(local,held,{scopeId,groups});
  assert.equal(delegated.fingerprint,expected);
  await assert.rejects(combineMembershipTemplateScopeApprovals(local,delegated,[],new Map(),()=>{}),/E2EE_MEMBERSHIP_REVIEW_MISMATCH/);
 }
});

test('a returned library file must cover exactly the predecessors in its retained request',()=>{
 const {review,originals,proofs,uploads}=JSON.parse(readFileSync(new URL('./fixtures/e2ee/template-owner-review-v1.json',import.meta.url),'utf8'));
 const [template]=review.templatePlans,[proof]=proofs,[upload]=uploads;
 const request={templateId:template.templateId,intentId:review.intentId,planHash:review.planHash,
  rosterChangesHash:review.rosterChangesHash,libraryOwner:{ownerId:'owner-library',scopeId:template.libraryScopeId}};
 const file={proof,upload,reference:{...proof.successor,format:'genesis-protected-shared-template-ref-v2'}};
 const input={format:'genesis-membership-library-successors-v1',request,files:[file],products:[]};
 const parse=value=>membershipLibraryContribution(value,[request],review.templatePlans,originals);
 assert.deepEqual(parse(input).files,[{replacement:{proof,upload,operation:null},previousReference:originals.auditRecords[0].reference}]);
 assert.throws(()=>parse({...input,request:{...request,intentId:'another-intent'}}),/E2EE_MEMBERSHIP_REVIEW_MISMATCH/);
 assert.throws(()=>parse({...input,files:[]}),/E2EE_MEMBERSHIP_REVIEW_MISMATCH/);
 assert.throws(()=>parse({...input,files:[{...file,reference:{...file.reference,size:file.reference.size+1}}]}),/E2EE_MEMBERSHIP_REVIEW_MISMATCH/);
});
test('a protected scope approval signs only the displayed complete review for its own scope',async()=>{
 const {review,originals,proofs,uploads,products}=JSON.parse(readFileSync(new URL('./fixtures/e2ee/template-owner-review-v1.json',import.meta.url),'utf8'));
 review.rosterChangesHash=templateRosterChangesDigest(review.templatePlans);
 const verified=await prepareMembershipTemplateOwnerReview(review,originals,proofs,products,uploads,()=>assert.fail('The fixture has no head to read'));
 const target={scopeId:'project:library',reviewFingerprint:verified.fingerprint},seen=[];
 const open=anchor=>{
  assert.equal(anchor.scopeId,target.scopeId);
  return{
   prepareMembershipTemplateConsent:async(payload,_anchor,fingerprint)=>{seen.push({kind:'consent',payload,fingerprint});return {consent:true};},
   prepareMembershipTemplatePublication:async(payload,replacement,_anchor,fingerprint)=>{seen.push({kind:'publication',payload,fingerprint,replacement});return {publication:true};},
  };
 };
 const approve=(value,ownerId,held)=>prepareMembershipTemplateScopeApproval(review,held,value,ownerId,open,async()=>{},()=>{});
 await assert.rejects(approve(target,'owner-library',null),/E2EE_MEMBERSHIP_REVIEW_MISMATCH/);
 await assert.rejects(approve({...target,reviewFingerprint:review.planHash},'owner-library',verified),/E2EE_MEMBERSHIP_REVIEW_MISMATCH/);
 await assert.rejects(approve(target,'owner-source',verified),/E2EE_OWNER_REQUIRED/);
 await assert.rejects(prepareMembershipTemplateScopeApproval({...review,rosterChangesHash:membershipAtomicDigest('unseen-template')},
  verified,target,'owner-library',open,async()=>{},()=>{}),/E2EE_MEMBERSHIP_REVIEW_MISMATCH/);
 const unrelated={...review,planHash:membershipAtomicDigest('different-plan')};
 await assert.rejects(prepareMembershipTemplateScopeApproval(unrelated,verified,target,'owner-library',open,async()=>{},()=>{}),/E2EE_MEMBERSHIP_REVIEW_MISMATCH/);
 assert.deepEqual(seen,[]);
 const result=await approve(target,'owner-library',verified);
 assert.deepEqual(result.publications,[{publication:true}]);assert.deepEqual(result.consent,{consent:true});
 assert.deepEqual(seen.map(row=>row.kind),['publication','consent']);
 for(const row of seen){
  assert.deepEqual(row.payload,{intentId:review.intentId,planHash:review.planHash,rosterChangesHash:review.rosterChangesHash,reviewFingerprint:verified.fingerprint});
  assert.equal(row.fingerprint,verified.fingerprint);
 }
});

test('the initiator reopens exact protected template imports and verifies signed scope approval coverage',async t=>{
 const {review,originals,proofs,uploads,products}=JSON.parse(readFileSync(new URL('./fixtures/e2ee/template-owner-review-v1.json',import.meta.url),'utf8'));
 review.rosterChangesHash=templateRosterChangesDigest(review.templatePlans);
 const verified=await prepareMembershipTemplateOwnerReview(review,originals,proofs,products,uploads,()=>assert.fail('The fixture has no head to read'));
 const directories=new Map(),files=[];
 for(const anchor of review.templatePlans[0].directories){
  const keys=await generateDeviceKeys();
  const {signingKey}=await publicDeviceKeys(keys);
  const {scopeId,ownerId,checkpointHash,directoryRevision}=anchor;
  const deviceId=ownerId+'-device';
  directories.set(scopeId,{scopeId,ownerId,checkpoint:{revision:directoryRevision,hash:checkpointHash},securityEpoch:1,
   devices:new Map([[deviceId,{userId:ownerId,role:'owner',revoked:false,signingKey}]])});
  const sign=(action,payload)=>signE2eeCommand({protocol:1,scopeId,ownerId,deviceId,checkpointHash,expectedRevision:directoryRevision,
   securityEpoch:1,operationId:action,action,payload},keys.signing.privateKey);
  const input={scopeId,reviewFingerprint:verified.fingerprint};
  files.push(await prepareMembershipTemplateScopeApproval(review,verified,input,ownerId,()=>({
   prepareMembershipTemplateConsent:payload=>sign('membership-template-owner-consent',payload),
   prepareMembershipTemplatePublication:({intentId,planHash,reviewFingerprint},{proof,upload,operation})=>
    sign('membership-template-publication',{intentId,planHash,reviewFingerprint,replacementHash:membershipAtomicDigest({proof,upload}),operation}),
  }),async()=>{},()=>{}));
 }
 const [library,source]=files;
 const combine=input=>combineMembershipTemplateScopeApprovals(review,verified,input,directories,()=>{});
 const replacedPlan={...review,templatePlans:review.templatePlans.map(row=>({...row,revision:row.revision+1}))};
 await assert.rejects(combineMembershipTemplateScopeApprovals(replacedPlan,verified,[],directories,()=>{}),/E2EE_MEMBERSHIP_REVIEW_MISMATCH/);
 const partial=await combine([library,library]);
 assert.equal(partial.acceptedApprovals.length,1);
 assert.equal(partial.requiredScopeCount,2);
 assert.equal(partial.pages,null);
 const complete=await combine([source,library]);
 assert.deepEqual(complete.pages.map(page=>page.kind),['template-consents','template-replacements']);
 assert.deepEqual(complete.pages[0].items.map(item=>item.signature),files.map(file=>file.consent.signature));
 assert.equal(complete.pages[1].items[0].publication.signature,library.publications[0].signature);
 await assert.rejects(combine([source,{...library,publications:[]}]),/E2EE_MEMBERSHIP_REVIEW_MISMATCH/);
 await assert.rejects(combine([library,{...library,consent:source.consent}]),/E2EE_MEMBERSHIP_REVIEW_MISMATCH/);
 await assert.rejects(combine([{...library,reviewFingerprint:review.planHash}]),/E2EE_MEMBERSHIP_REVIEW_MISMATCH/);
 const ownerId='review-initiator',recovery=await createRecoveryKit(ownerId),rows=new Map(),keyRows=new Map();
 const records={
  get:async id=>structuredClone(rows.get(id)??null),
  list:async prefix=>[...rows.keys()].filter(id=>id.startsWith(prefix)),
  commit:async(changes,_signal,current)=>{
   current?.();
   if(changes.some(({key,expected})=>(rows.get(key)?.serial??null)!==expected))throw Error('E2EE_LOCAL_CONFLICT');
   for(const {key,value} of changes)rows.set(key,structuredClone(value));
  },
 };
 const keys={
  get:async id=>structuredClone(keyRows.get(id)??null),
  create:async(id,bundle)=>{assert(!keyRows.has(id));keyRows.set(id,{serial:1,bundle:structuredClone(bundle)});},
 };
 const {intentId,planHash}=review,digest=membershipAtomicDigest('preparation-accepted');
 const binding={intentId,planHash,preparationFingerprint:digest};
 const approval=(device,slotId,overrides={})=>membershipTemplateImportSlot(device,
  {...binding,kind:'approval',slotId,reviewFingerprint:verified.fingerprint,...overrides},()=>device.requireOpen());
 const [{templateId,libraryScopeId}]=review.templatePlans;
 const contributionBinding={...binding,kind:'contribution',slotId:templateId,reviewFingerprint:null};
 const contribution=device=>membershipTemplateImportSlot(device,contributionBinding,()=>device.requireOpen());
 const request={intentId,planHash,templateId,rosterChangesHash:review.rosterChangesHash,
  libraryOwner:{scopeId:libraryScopeId,ownerId:'owner-library'}};
 const proof=proofs[0],input={format:'genesis-membership-library-successors-v1',request,
  files:[{proof,upload:uploads[0],reference:{...proof.successor,format:'genesis-protected-shared-template-ref-v2'}}],products:[]};
 const device=await UnlockedWebDevice.provision(ownerId,recovery.secret,recovery.kit,records,keys);
 t.after(()=>{device.lock();recovery.secret.fill(0);});
 await contribution(device).retainVerified(input);
 await Promise.all([approval(device,library.scopeId).retainVerified(library),approval(device,library.scopeId).retainVerified(library)]);
 await approval(device,source.scopeId).retainVerified(source);
 await assert.rejects(approval(device,library.scopeId).retainVerified({...library,publications:[]}),/E2EE_LOCAL_CONFLICT/);
 assert(!JSON.stringify([...rows.values()]).includes(library.consent.signature));
 device.lock();
 const cold=await UnlockedWebDevice.unlock(ownerId,recovery.secret,records,keys);
 t.after(()=>cold.lock());
 const restored=await contribution(cold).read();
 assert.deepEqual(restored,input);
 assert.equal(membershipLibraryContribution(restored,[request],review.templatePlans,originals).files.length,1);
 const restoredApprovals=await Promise.all(files.map(file=>approval(cold,file.scopeId).read()));
 assert.deepEqual(await combine(restoredApprovals),complete);
 assert.equal(await approval(cold,library.scopeId,{reviewFingerprint:membershipAtomicDigest('another-review')}).read(),undefined);
 assert.equal(await approval(cold,library.scopeId,{preparationFingerprint:membershipAtomicDigest('another-preparation')}).read(),undefined);
 const claims=[];
 await inspectDeviceControlCustody({device:cold,vault:cold.vault,personalScopeId:'scope:personal',current:()=>cold.requireOpen(),
  claim:(...args)=>claims.push(args)});
 assert.equal(claims.filter(([,id])=>id.startsWith(MEMBERSHIP_TEMPLATE_IMPORT_PREFIX)).length,3);
 assert.equal(claims.filter(([,id])=>id.startsWith('device-doc:')).length,3);
 assert(claims.every(([domain,,scope,role])=>domain==='draft'&&scope==='scope:personal'&&role==='device-control-history'));
 assert.deepEqual(await cold.vault.listContentArchiveDocuments(),[]);
});

function ownerModel(f,extra={}){
 const local=durableRows();let rotations=0,reviews=0;
 const ports={ownerId:f.ownerId,current:()=>{},peers:f.peers,...local,
  reviewEffects:async()=>{reviews++;return{taskCount:0,categoryCount:0,eventCount:0,renames:[]};},
  rotate:async()=>{rotations++;const consent=local.rows.get(membershipAtomicOwnerId(f.ownerId,f.fingerprint,2,membershipAtomicOwnerScopeSuffix(f.scopeId)));
   assert(consent,'Exact consent must be durable before root rotation');assert.equal(consent.value.packet,null);assert.deepEqual(consent.value.roles,f.scope.roles);return structuredClone(f.rotation);},...extra};
 return{...local,ports,model:()=>new MembershipAtomicOwnerReviews(ports),counts:()=>({rotations,reviews})};
}
async function upload(model,f){await model.create(f.request);for(const part of f.parts)await model.putPart(part);}

test('owner approval requires every immutable part, compared fingerprint and exact displayed roster',async()=>{
 const f=await membershipRuntime(),h=ownerModel(f),model=h.model();await model.create(f.request);
 await model.putPart(f.parts[0]);await assert.rejects(model.approve(f.fingerprint,f.scopeId,f.fingerprint,f.scope.roles),/E2EE_MEMBERSHIP_LOCAL_PAGE_REQUIRED/);
 for(const part of f.parts.slice(1))await model.putPart(part);
 await assert.rejects(model.approve(f.fingerprint,f.scopeId,'A'.repeat(43),f.scope.roles),/E2EE_MEMBERSHIP_FINGERPRINT_REQUIRED/);
 await assert.rejects(model.approve(f.fingerprint,f.scopeId,f.fingerprint,[...f.scope.roles].reverse()),/E2EE_MEMBERSHIP_REVIEW_MISMATCH/);
 assert.equal(h.counts().rotations,0);
 const approved=await model.approve(f.fingerprint,f.scopeId,f.fingerprint,f.scope.roles);assert.deepEqual(approved.packet,f.rotation);assert.equal(h.counts().rotations,1);
 assert.deepEqual(await h.model().exportApproval(f.fingerprint,f.scopeId),approved);
 assert.deepEqual(await h.model().approve(f.fingerprint,f.scopeId,f.fingerprint,f.scope.roles),approved);assert.equal(h.counts().rotations,1);
});
test('substituted recipient identities or a different pinned authority never reach owner rotation',async()=>{
 for(const damage of ['identity','authority']){
  const f=await membershipRuntime();let peers=f.peers;
  if(damage==='identity')peers={...peers,directory:async()=>{const value=await f.peers.directory(f.scopeId);value.events.at(-1).command.payload.challenge.userId='foreign-user';return value;}};
  else peers={...peers,target:async id=>{const value=await f.peers.target(id);value.authority.signingKey=f.rotation.command.payload.capsules[0].capsule.enc;return value;}};
  const h=ownerModel(f,{peers}),model=h.model();await upload(model,f);
  await assert.rejects(model.approve(f.fingerprint,f.scopeId,f.fingerprint,f.scope.roles),/E2EE_/);assert.equal(h.counts().rotations,0);
 }
});
test('ordinary preparation leaves product signatures available for protected owner review',async()=>{
 const handled=[];
 const stager={inspect:async()=>({ready:true,cancelRequested:false}),previewPage:async(_id,after)=>{
  handled.push(after);
  if(after===0)return {next:1};
  throw new Error('E2EE_TEMPLATE_REKEY_REQUIRED');
 }};
 const sign=async()=>{assert.fail('Unreviewed change hash must not reach the product signer');};
 await assert.rejects(prepareMembershipAtomicReview(stager,{},'protected-review',sign,()=>{},'2026-12-04T00:00:00.000Z'),
  /E2EE_TEMPLATE_REKEY_REQUIRED/);
 assert.deepEqual(handled,[0,1]);
});
test('template preparation consent binds predecessors and projected roles across clients',()=>{
 const input={planHash:'A'.repeat(43),rosterChangesHash:'A'.repeat(43),
  templatePlans:[{templateId:'template-1',revision:2}],
  templateRecords:[{templateId:'template-1',reference:{objectId:'head-1'}}],
  auditRecords:[{templateId:'template-1',eventId:'audit-1',reference:{objectId:'audit-file-1'}}],
  scopePlans:[{scopeId:'project:p1',roles:[{deviceId:'device-1',role:'reader'}],manifest:{objectCount:4}}]};
 const fingerprint=membershipTemplatePreparationFingerprint(input);
 assert.equal(fingerprint,'YFGsQFbevZt-PUNg-qsKoLyCXD9gTiPEfOQer9WcZf4');
 for(const change of [
  value=>{value.templatePlans[0].revision++;},
  value=>{value.templateRecords[0].reference.objectId='head-2';},
  value=>{value.auditRecords[0].reference.objectId='audit-file-2';},
  value=>{value.scopePlans[0].roles[0].role=null;},
 ]){
  const updated=structuredClone(input);change(updated);
  assert.notEqual(membershipTemplatePreparationFingerprint(updated),fingerprint);
 }
 input.scopePlans[0].manifest.objectCount++;
 assert.equal(membershipTemplatePreparationFingerprint(input),fingerprint);
});
test('template review verifies fresh pinned directories for independently owned source projects',async()=>{
 const library=await membershipRuntime('library'),source=await membershipRuntime('source');
 const runtimes=new Map([library,source].map(value=>[value.scopeId,value.peers]));
 let reads=0;
 const peers={current:()=>{},target:id=>runtimes.get(id).target(id),
  directory:id=>{reads++;return runtimes.get(id).directory(id);},
  checkpoint:id=>runtimes.get(id).checkpoint(id),remember:(target,events)=>runtimes.get(target.scopeId).remember(target,events)};
 const directories=[library,source].map(({anchor})=>({
  projectId:anchor.resourceId,scopeId:anchor.scopeId,ownerId:anchor.ownerId,generation:anchor.generation,
  directoryRevision:anchor.directoryRevision,checkpointHash:anchor.checkpointHash,
 }));
 const first={templateId:'first',directories},second={templateId:'second',directories};
 await verifyMembershipTemplateDirectories([first,second],peers);
 assert.equal(reads,2);
 const hash='A'.repeat(43),payload={intentId:'review-intent',planHash:hash,rosterChangesHash:hash,reviewFingerprint:hash};
 const consent=async runtime=>signE2eeCommand({...runtime.rotation.command,action:'membership-template-owner-consent',payload},runtime.owner.signing.privateKey);
 const approvals=await Promise.all([consent(library),consent(source)]);
 await verifyMembershipTemplateOwnerConsents([first,second],payload,approvals,peers);
 await assert.rejects(verifyMembershipTemplateOwnerConsents([first],payload,[approvals[0]],peers),/E2EE_TEMPLATE_OWNER_CONSENT_INCOMPLETE/);
 await assert.rejects(verifyMembershipTemplateOwnerConsents([first],payload,[approvals[0],approvals[0]],peers),/E2EE_TEMPLATE_OWNER_CONSENT_INCOMPLETE/);
 await assert.rejects(verifyMembershipTemplateDirectories([{...first,directories:[
  directories[0],{...directories[1],ownerId:library.ownerId},
 ]}],peers),/E2EE_MEMBERSHIP_REVIEW_MISMATCH/);
 await source.commit();
 await assert.rejects(verifyMembershipTemplateDirectories([first],peers),/E2EE_MEMBERSHIP_STALE/);
 await assert.rejects(verifyMembershipTemplateOwnerConsents([first],payload,approvals,peers),/E2EE_MEMBERSHIP_STALE/);
});
test('template review authenticates exact predecessor revisions through the shared product repository',async()=>{
 const libraryScopeId='project:library',payloadHash='A'.repeat(43),libraries=[{projectId:'library',scopeId:libraryScopeId}];
 const first={templateId:'first',libraryScopeId,revision:1,payloadHash,directories:libraries,auditEventIds:['old-event']};
 const second={...first,templateId:'second',auditEventIds:[]};
 const entities=[{entityId:'template:first',kind:'template',revision:1,payloadHash},{entityId:'template:second',kind:'template',revision:1,payloadHash}];
 const reference={format:'genesis-protected-shared-template-ref-v1',objectId:'protected-template:old-event',sha256:payloadHash,size:64};
 const templateReference={...reference,objectId:'protected-template:old-body'};
 const audit={id:'old-event',project_id:'library',object_id:'first',action:'template.updated',details_json:JSON.stringify(reference)};
 let source=[audit,{...audit,id:'unrelated',object_id:'unrelated-template',details_json:'{}'}];
 const opened=[],read=[];
 const open=async(scopeId,projectId)=>{
  opened.push([scopeId,projectId]);
  return{index:async()=>entities,read:async entity=>{
   read.push(entity.entityId);
   return{deleted:entity.entityId==='template:second',body:{format:'genesis-shared-record-v1',kind:'template',
    scopeId:libraryScopeId,scopeKind:'project',resourceId:'library',table:'shared_templates',execution:'live',related:{},
    record:{title:'',project_id:'library',source_notices_json:'[]',manifest_json:JSON.stringify(templateReference)}}};
  },
   sourceTable:async table=>{assert.equal(table,'shared_audit_events');return source;}};
 };
 const originals=await verifyMembershipTemplatePredecessors([first,second],open,()=>{});
 assert.deepEqual(opened,[[libraryScopeId,'library']]);
 assert.deepEqual(read,['template:first','template:second']);
 assert.deepEqual(originals.auditRecords,[{libraryScopeId,templateId:'first',eventId:'old-event',reference}]);
 assert.deepEqual(originals.templateRecords.map(row=>row.reference),[templateReference,null]);
 await assert.rejects(verifyMembershipTemplatePredecessors([{...first,revision:2}],open,()=>{}),/E2EE_MEMBERSHIP_STALE/);
 assert.deepEqual(read,['template:first','template:second']);
 await assert.rejects(verifyMembershipTemplatePredecessors([{...first,auditEventIds:[]}],open,()=>{}),/E2EE_MEMBERSHIP_STALE/);
 const published={...reference,format:'genesis-protected-shared-template-ref-v2',objectId:'protected-template:current-event',revision:2};
 const repeated=await verifyMembershipTemplatePredecessors([first],open,()=>{},async(scope,project,template,event,baseline)=>{
  assert.deepEqual([scope,project,template,event,baseline],[libraryScopeId,'library','first','old-event',reference]);
  return published;
 });
 assert.deepEqual(repeated.auditRecords[0].reference,published);
 source=[{...audit,details_json:'{}'}];
 await assert.rejects(verifyMembershipTemplatePredecessors([first],open,()=>{}),/E2EE_TEMPLATE_WRITE_REVIEW_REQUIRED/);
});
test('template rekey review can only derive recipients from the pinned device keys and signed scope plans',async()=>{
 const library=await membershipRuntime('library'),source=await membershipRuntime('source');
 const sharedDevices=new Map(library.frame.devices);
 const member=sharedDevices.get('review-member-device');
 const sourceDirectory={...source.frame,devices:sharedDevices};
 const nextLibrary={...library.frame,devices:new Map(sharedDevices).set(member.deviceId,{...member,revoked:true})};
 const templateId='roster-template',libraryScopeId=library.scopeId;
 const directories=new Map([[libraryScopeId,library.frame],[source.scopeId,sourceDirectory]]);
 const priorRosterHash=await protectedTemplateRosterFingerprint(templateId,library.frame,[sourceDirectory]);
 const nextRosterHash=await protectedTemplateRosterFingerprint(templateId,nextLibrary,[sourceDirectory]);
 assert.notEqual(priorRosterHash,nextRosterHash);
 const review={templateId,libraryScopeId,priorRosterHash,nextRosterHash,directories:[{scopeId:libraryScopeId},{scopeId:source.scopeId}]};
 await verifyMembershipTemplateRosters([review],directories,[library.scope],()=>{});
 await assert.rejects(verifyMembershipTemplateRosters([{...review,nextRosterHash:priorRosterHash}],directories,[library.scope],()=>{}),
  /E2EE_MEMBERSHIP_REVIEW_MISMATCH/);
 const forged={...library.scope,roles:library.scope.roles.map(role=>({...role,userId:'unexpected-user'}))};
 await assert.rejects(verifyMembershipTemplateRosters([review],directories,[forged],()=>{}),/E2EE_MEMBERSHIP_REVIEW_MISMATCH/);
 await verifyMembershipTemplateRosters([],directories,[library.scope],()=>{});
 await assert.rejects(verifyMembershipTemplateRosters([],directories,[forged],()=>{}),/E2EE_MEMBERSHIP_REVIEW_MISMATCH/);
 const invalidRoles={...library.scope,roles:library.scope.roles.map(role=>role.role==='owner'?{...role,role:'reader'}:role)};
 await assert.rejects(verifyMembershipTemplateRosters([review],directories,[invalidRoles],()=>{}),/E2EE_MEMBERSHIP_REVIEW_MISMATCH/);
});
test('private-effect refusal and foreign ownership cannot release a new root',async()=>{
 const f=await membershipRuntime(),h=ownerModel(f,{reviewEffects:async()=>{throw new Error('E2EE_MEMBERSHIP_EFFECTS_INCOMPLETE');}}),model=h.model();await upload(model,f);
 await assert.rejects(model.approve(f.fingerprint,f.scopeId,f.fingerprint,f.scope.roles),/E2EE_MEMBERSHIP_EFFECTS_INCOMPLETE/);
 assert.equal(h.counts().rotations,0);assert(!h.rows.has(membershipAtomicOwnerId(f.ownerId,f.fingerprint,2,membershipAtomicOwnerScopeSuffix(f.scopeId))));
 const other=ownerModel(f,{ownerId:'foreign-owner'}),foreign=other.model();await upload(foreign,f);
 await assert.rejects(foreign.approve(f.fingerprint,f.scopeId,f.fingerprint,f.scope.roles),/E2EE_MEMBERSHIP_REVIEW_MISMATCH/);assert.equal(other.counts().rotations,0);
});
test('observed completed rotation makes the old review stale without losing its exact exportable approval',async()=>{
 const f=await membershipRuntime(),h=ownerModel(f),model=h.model();await upload(model,f);const approved=await model.approve(f.fingerprint,f.scopeId,f.fingerprint,f.scope.roles);
 await f.commit();await assert.rejects(h.model().approve(f.fingerprint,f.scopeId,f.fingerprint,f.scope.roles),/E2EE_MEMBERSHIP_STALE/);
 assert.deepEqual(await h.model().exportApproval(f.fingerprint,f.scopeId),approved);assert.equal(h.counts().rotations,1);
});

async function verifier(f,outcome,scope){
 const model=new MembershipAtomicReceiptVerifier(f.plan,outcome.packetRefs,outcome.receipt,{current:()=>{},peers:f.peers,scope,product:async()=>{throw new Error('Unexpected product');}});
 f.pages.forEach((page,index)=>model.planPage(index,page));await model.packetPage(0,outcome.packetPage);await model.seal();return model;
}
test('a signed receipt cannot acknowledge before mandatory readback; failed readback can be retried',async()=>{
 const f=await membershipRuntime(),outcome=await f.commit();let refuse=true,reads=0;
 const model=await verifier(f,outcome,async()=>{reads++;if(refuse)throw new Error('SYNTHETIC_READBACK_FAILURE');});
 await assert.rejects(model.finish(),/E2EE_INVALID_RECEIPT/);await assert.rejects(model.consume(0,outcome.receiptPage),/SYNTHETIC_READBACK_FAILURE/);
 await assert.rejects(model.finish(),/E2EE_INVALID_RECEIPT/);refuse=false;
 await model.consume(0,outcome.receiptPage);assert.deepEqual(await model.finish(),outcome.receipt);assert.equal(reads,2);
 await model.consume(0,outcome.receiptPage);assert.equal(reads,2);
});
test('membership root release opens future content for the survivor and refuses the removed device',async()=>{
 const f=await membershipRuntime(),outcome=await f.commit(),capsule=f.rotation.command.payload.capsules[0].capsule,context=f.rootContext(2,'review-root-two','review-owner-device');
 const root=await openRoot(capsule,f.owner.receiving.privateKey,context);
 await assert.rejects(openRoot(capsule,f.member.receiving.privateKey,context));
 const header={cryptoProtocol:1,suite:E2EE_SUITE,ownerId:f.ownerId,scopeId:f.scopeId,domain:'shared-project',objectId:'membership-future',schemaVersion:1,dataGeneration:1,
  writerProtocol:9,cryptoEpoch:2,securityEpoch:2,revision:1,keyId:'review-root-two',deviceId:'review-owner-device',operationId:'membership-write'};
 const bytes=new TextEncoder().encode('PRIVATE MEMBERSHIP FUTURE');const envelope=await sealE2eeEnvelope(root,f.owner.signing.privateKey,header,bytes);
 assert.deepEqual(await openE2eeEnvelope(root,f.owner.signing.publicKey,header,envelope),bytes);
 const model=await verifier(f,outcome,async(packet)=>{assert.deepEqual(packet,f.rotation);await openRoot(packet.command.payload.capsules[0].capsule,f.owner.receiving.privateKey,context);});
 await model.consume(0,outcome.receiptPage);assert.deepEqual(await model.finish(),outcome.receipt);
});
