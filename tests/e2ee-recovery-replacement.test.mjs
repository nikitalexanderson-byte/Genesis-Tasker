import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import test from 'node:test';
import {decodeE2eeBytes,importE2eeRoot,openE2eeEnvelope,sealE2eeEnvelope} from '../app/e2ee/envelope.ts';
import {createRecoveryKit,importDeviceKeys,openRoot,recoverAuthority} from '../app/e2ee/keys.ts';
import {prepareRecoveryReplacementScope} from '../app/e2ee/recovery-replacement-scope.ts';
import {buildRecoveryReplacementSubmission} from '../app/e2ee/recovery-replacement-plan.ts';
import {verifyRecoveryDirectory} from '../app/e2ee/directory.ts';
import {UnlockedE2eeVault} from '../app/e2ee/storage.ts';
import {RecoveryReplacementOperation,RecoveryReplacementRefused} from '../app/e2ee/recovery-replacement-operation.ts';
import {recoveryContentArchiveCopies} from '../app/e2ee/content-archive.ts';

const fixture=JSON.parse(readFileSync(new URL('./fixtures/e2ee/v1-runtime.json',import.meta.url),'utf8'));

test('replacement reviews the current owner’s retained safety snapshots and imported archives',async()=>{
 const ownerId=fixture.rootContext.ownerId;
 const backup=source=>({schema:1,backupId:crypto.randomUUID(),source,ownerId,createdAt:'2026-01-01T00:00:00Z',client:'web',sections:[],billingEvidence:null});
 const imported=backup('device_snapshot'),safety=backup('server_snapshot'),foreign={...backup('device_snapshot'),ownerId:'another-owner'};
 const rows=new Map([
  [`content-archive-import:${imported.backupId}`,imported],
  [`content-archive-safety:${safety.backupId}`,safety],
  [`content-archive-import:${foreign.backupId}`,foreign],
  ['unrelated-document',null],
 ]);
 const account={ownerId,requireOpen(){},device:{vault:{
  async listLocal(domain,prefix){assert.equal(domain,'draft');return [...rows.keys()].filter(id=>id.startsWith(prefix));},
  async read(domain,id){assert.equal(domain,'draft');assert(rows.get(id));return{value:new TextEncoder().encode(JSON.stringify(rows.get(id))),serial:1};},
 }}};
 const included=[];
 for await(const archive of recoveryContentArchiveCopies(account))included.push(archive);
 assert.deepEqual(included,[imported,safety]);
});

test('replacement recovery grants read previous epochs and the fresh root goes only to the new authority and surviving devices',async()=>{
 const {ownerId,scopeId}=fixture.rootContext;
 const oldSecret=decodeE2eeBytes(fixture.secret,32),replacement=await createRecoveryKit(ownerId);
 try{
  const last=fixture.directory.events.at(-1).command.payload;
  const prepared=await prepareRecoveryReplacementScope({ownerId,scopeId,genesisAuthority:fixture.recoveryKit.authority,
   checkpoint:fixture.directory.checkpoint,events:fixture.directory.events,retiredManifest:{manifestHash:last.retiredManifestHash,objectCount:last.retiredObjectCount}},
   fixture.recoveryKit,oldSecret,replacement.kit,replacement.secret,()=>{});
  assert.deepEqual(prepared.historyCapsules.map(row=>row.cryptoEpoch),[1,2]);
  assert.equal(prepared.anchor.checkpointHash,fixture.directory.checkpoint.hash);
  assert.deepEqual(prepared.rotation.capsules.map(row=>row.deviceId),['fixture-second']);
  const original=prepared.historyCapsules[0];
  const recovered=await openRoot(original.capsule,replacement.keys.receiving.privateKey,{ownerId,scopeId,cryptoEpoch:original.cryptoEpoch,keyId:original.keyId,recipientId:'recovery'});
  const privateKeys=await importDeviceKeys(fixture.device);
  const root=await importE2eeRoot(decodeE2eeBytes(fixture.root,32));
  const context=fixture.file.manifest.context;
  const bytes=new TextEncoder().encode('original-epoch');
  const envelope=await sealE2eeEnvelope(root,privateKeys.signing.privateKey,context,bytes);
  assert.deepEqual(await openE2eeEnvelope(recovered,privateKeys.signing.publicKey,context,envelope),bytes);
  const newRoot=prepared.rotation;
  const recipient={ownerId,scopeId,cryptoEpoch:newRoot.cryptoEpoch,keyId:newRoot.keyId,recipientId:'recovery'};
  await openRoot(newRoot.recoveryCapsule,replacement.keys.receiving.privateKey,recipient);
  const previous=await recoverAuthority(ownerId,oldSecret,fixture.recoveryKit);
  await assert.rejects(openRoot(newRoot.recoveryCapsule,previous.receiving.privateKey,recipient),/E2EE_CORRUPT_ROOT/);
  const survivor=await importDeviceKeys(fixture.secondDevice);
  await openRoot(newRoot.capsules[0].capsule,survivor.receiving.privateKey,{...recipient,recipientId:'fixture-second'});
  const plan={protocol:2,ownerId,operationId:'fixture-replace-kit',personalScopeId:scopeId,previousAuthority:fixture.recoveryKit.authority,
   replacementKit:replacement.kit,scopes:[prepared.anchor],originalArchives:[]};
  const request=await buildRecoveryReplacementSubmission(plan,[prepared],fixture.recoveryKit,oldSecret,replacement.secret,
   {deviceId:'fixture-second',signingKey:survivor.signing.privateKey},()=>{});
  assert.equal(request.authorization.command.scopeId,scopeId);
  const events=[...fixture.directory.events,request.scopes[0].directoryEvent];
  const restored=await verifyRecoveryDirectory(ownerId,scopeId,replacement.kit.authority,events);
  assert.deepEqual(restored.recoveryKit.authority,replacement.kit.authority);
  assert.deepEqual({...restored.recoveryOrigin},fixture.recoveryKit.authority);
  assert.deepEqual(restored.recoveryHistory.map(grant=>grant.cryptoEpoch),[1,2]);
  await assert.rejects(verifyRecoveryDirectory(ownerId,scopeId,fixture.recoveryKit.authority,events),/E2EE_AUTHORITY_CHANGED/);
  const rows=new Map(),storage={get:async id=>rows.get(id)??null,list:async prefix=>[...rows.keys()].filter(id=>id.startsWith(prefix)),
   commit:async(changes,_signal,current)=>{current();for(const change of changes)assert.equal(rows.get(change.key)?.serial??null,change.expected);for(const change of changes)rows.set(change.key,change.value);}};
  const deviceId='fixture-second';
  const vault=()=>new UnlockedE2eeVault(storage,{ownerId,scopeId:`device:${deviceId}`,deviceId,generation:1,cryptoEpoch:1,securityEpoch:1,
   keyId:'fixture-local-key',signingKey:survivor.signing.privateKey,roots:new Map([['fixture-local-key',root]]),trustedSigner:()=>survivor.signing.publicKey});
  let submitted=0,applied=0;
  const send=async value=>{
   assert.deepEqual(value,structuredClone(request));submitted++;
   if(submitted===1)throw new Error('test-request-interrupted');
   if(submitted===2){applied++;throw new Error('test-lost-response');}
   return{protocol:2,operationId:plan.operationId,planHash:request.authorization.command.payload.planHash,
    scopes:[{scopeId,directoryRevision:restored.checkpoint.revision,checkpointHash:restored.checkpoint.hash}]};
  };
  const operation=()=>new RecoveryReplacementOperation({ownerId,deviceId,vault:vault(),keys:()=>survivor,requireOpen:()=>{},ensureDurableKeys:async()=>{}},
   send,async()=>({events}),()=>{});
  const preparedOperation=operation();
  assert.equal(await preparedOperation.status(),null);
  await preparedOperation.prepare(request);
  assert.deepEqual(await operation().status(),{operationId:plan.operationId,phase:'prepared'});
  await assert.rejects(operation().prepare(request),/E2EE_RECOVERY_REPLACEMENT_PENDING/);
  await preparedOperation.cancel(plan.operationId);
  assert.equal((await operation().status()).phase,'cancelled');
  await assert.rejects(operation().submit(plan.operationId),/E2EE_RECOVERY_REPLACEMENT_INVALID/);
  await preparedOperation.prepare(request);
  await assert.rejects(preparedOperation.submit(plan.operationId),/test-request-interrupted/);
  assert.equal((await operation().status()).phase,'submitted');
  await assert.rejects(operation().cancel(plan.operationId),/E2EE_RECOVERY_REPLACEMENT_PENDING/);
  await assert.rejects(operation().submit(plan.operationId),/test-lost-response/);
  const reopened=operation();
  assert.equal((await reopened.submit(plan.operationId)).operationId,plan.operationId);
  assert.equal((await reopened.submit(plan.operationId)).operationId,plan.operationId);
  assert.equal((await operation().status()).phase,'confirmed');
  assert.equal(submitted,3);assert.equal(applied,1);

  const refused=new RecoveryReplacementOperation({ownerId,deviceId,vault:vault(),keys:()=>survivor,requireOpen:()=>{},ensureDurableKeys:async()=>{}},
   async()=>{throw new RecoveryReplacementRefused('test-server-refusal');},async()=>({events}),()=>{});
  await refused.prepare(request);
  await assert.rejects(refused.submit(plan.operationId),/test-server-refusal/);
  assert.equal((await operation().status()).phase,'refused');
  await assert.rejects(operation().submit(plan.operationId),/E2EE_RECOVERY_REPLACEMENT_INVALID/);
  const following=await createRecoveryKit(ownerId);
  try{
   const rereplacement=await prepareRecoveryReplacementScope({ownerId,scopeId,genesisAuthority:fixture.recoveryKit.authority,
    checkpoint:restored.checkpoint,events,retiredManifest:{manifestHash:last.retiredManifestHash,objectCount:last.retiredObjectCount}},
    replacement.kit,replacement.secret,following.kit,following.secret,()=>{});
   assert.deepEqual(rereplacement.historyCapsules.map(row=>row.cryptoEpoch),[1,2,3]);
  }finally{following.secret.fill(0);}
 }finally{oldSecret.fill(0);replacement.secret.fill(0);}
});
