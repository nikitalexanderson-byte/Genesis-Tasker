import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {test} from 'node:test';
import {UnlockedWebDevice} from '../app/e2ee/device-vault.ts';
import {E2eeScopeClient} from '../app/e2ee/scope-client.ts';
import {E2eeReadRateError} from '../app/e2ee/read-rate-retry.ts';
import {E2eeEditorQueue} from '../app/e2ee/editor-queue.ts';
import {createRecoveryKit,freshSecret,generateDeviceKeys,sealRoot,publicDeviceKeys} from '../app/e2ee/keys.ts';
import {deviceAccessFingerprint,deviceAccessProofBytes} from '../app/e2ee/device-access-contract.ts';
import {E2eeDeviceAccess} from '../app/e2ee/device-access.ts';
import {E2EE_SUITE,encodeE2eeBytes,importE2eeRoot,sealE2eeEnvelope} from '../app/e2ee/envelope.ts';
import {signE2eeCommand,verifyE2eeCommand,e2eeCommandHash} from '../app/e2ee/commands.ts';
import {envelopePayloadHash,objectManifestHash,sealE2eeFile} from '../app/e2ee/files.ts';
import {verifyDeviceDirectory} from '../app/e2ee/directory.ts';
import {showPrivateMigration,privateMigrationUi,closePrivateMigrationUi} from '../app/private-migration-ui.ts';
import {holdPrivateProductMutations,requirePrivateProductMutation} from '../app/e2ee/product-mutation-fence.ts';
import {inspectRetainedProductCustody} from '../app/e2ee/retained-product-custody.ts';
import {WebPrivateAccount} from '../app/e2ee/product-session.ts';
import {E2eeSharedProduct} from '../app/e2ee/shared-product.ts';
import {E2eePersonalProduct} from '../app/e2ee/personal-product.ts';
import {normalizeHabitWorkspace} from '../app/habits.ts';
import {encodeProtectedTemplatePayload,protectedTemplateRosterFingerprint,sealProtectedTemplateAudit,sealProtectedTemplateRecord} from '../app/e2ee/protected-template-record.ts';
import {sharedPublicTemplateStarters} from '../app/e2ee/shared-template-catalog.ts';
import {membershipAtomicDigest,membershipTemplateRotationHash,validateMembershipAtomicPage} from '../app/e2ee/membership-atomic-contract.ts';
import {membershipTemplateBodyFingerprint,membershipTemplateOwnerReviewFingerprint} from '../app/e2ee/membership-atomic-review.ts';

class Records {
  rows=new Map();fail=false;
  async get(id){return structuredClone(this.rows.get(id)??null);}
  async list(prefix){return [...this.rows.keys()].filter(key=>key.startsWith(prefix));}
  async commit(changes,signal){
    if(signal?.aborted)throw new Error('E2EE_UNLOCK_REQUIRED');if(this.fail)throw new Error('SYNTHETIC_DISK_FULL');
    for(const change of changes)if((this.rows.get(change.key)?.serial??null)!==change.expected)throw new Error('E2EE_LOCAL_CONFLICT');
    const copy=new Map(this.rows);for(const change of changes)if(change.value===null)copy.delete(change.key);else copy.set(change.key,structuredClone(change.value));this.rows=copy;
  }
}
class Keys {
  rows=new Map();async get(id){return structuredClone(this.rows.get(id)??null);}
  async create(id,bundle){assert.ok(!this.rows.has(id));this.rows.set(id,{serial:1,bundle:structuredClone(bundle)});}
}
const bytes=text=>new TextEncoder().encode(text),text=value=>new TextDecoder().decode(value);

// Real device encryption, immutable envelopes, signed business proofs and scope
// client; only server projection/transport is modeled in this component suite.
async function immutableProductFixture(){
 const f=await fixture({kind:'project'});let client=f.make(),page,bodyGets=0,indexReads=0;
 const transportRead=f.transport.read;
 f.transport.read=async packet=>{
  if(packet.command.action==='product-index'){indexReads++;return structuredClone(page);}
  if(packet.command.action==='get')bodyGets++;
  return transportRead(packet);
 };
 const scopeId=f.rootContext.scopeId,entityId='label:immutable-cache',make=()=>new E2eeSharedProduct({scopeId,kind:'project',device:f.device,client,
  assertCurrent:()=>f.device.requireOpen(),validateBody:(_kind,body)=>body});
 const proof=async(action,payload)=>{
  const directory=await client.refresh(),command={protocol:1,ownerId:f.device.ownerId,scopeId,deviceId:f.device.deviceId,action,
   expectedRevision:directory.checkpoint.revision,checkpointHash:directory.checkpoint.hash,securityEpoch:directory.securityEpoch,operationId:crypto.randomUUID(),payload};
  const packet=await signE2eeCommand(command,f.device.keys().signing.privateKey);return{command,proofHash:await e2eeCommandHash(command),packet:JSON.stringify(packet)};
 };
 let baseline,stage;
 const update=async(title,revision=1)=>{
  await client.refresh();const objectId='product-version:'+crypto.randomUUID(),version={protocol:1,scopeId,entityId,kind:'label',revision,parentId:null,deleted:false,metadata:{protocol:1},body:{title}};
  await client.prepare('shared-project',objectId,bytes(JSON.stringify(version)),0);await client.flush('shared-project',objectId);
  const reference=await client.objectReference('shared-project',objectId),entity={entityId,kind:'label',revision,domain:'shared-project',objectId,payloadHash:reference.payloadHash,parentId:null,authorId:f.device.ownerId,deleted:false,metadata:{protocol:1},updatedAt:'2026-11-24T00:00:00Z'};
  const operation={action:revision===1?'create':'update',entityId,kind:'label',expectedRevision:revision-1,domain:entity.domain,objectId,payloadHash:entity.payloadHash,parentId:null,metadata:entity.metadata,proposalId:null};
  let head;
  if(revision===1){
   stage=await proof('product-bootstrap-stage',{intentId:'cache-stage',bootstrapId:'cache-bootstrap',partIndex:0,items:[{operation,authorId:f.device.ownerId}]});
   baseline=await proof('product-bootstrap-complete',{intentId:'cache-complete',bootstrapId:'cache-bootstrap',parts:[{partIndex:0,proofHash:stage.proofHash}],expectedCount:1});head=stage;
  }else head=await proof('product-commit',{intentId:crypto.randomUUID(),operations:[operation]});
  page={entities:[entity],heads:[{entityId,revision,proofHash:head.proofHash}],proofs:[baseline,head].map(({proofHash,packet})=>({proofHash,packet})),proposals:[],attestations:[],bootstrapProofHash:baseline.proofHash,checkpointHash:baseline.command.checkpointHash,directoryRevision:baseline.command.expectedRevision};
  return version;
 };
 await update('PRIVATE IMMUTABLE CACHE CANARY');
 return{f,make,update,get page(){return page;},bodyGets:()=>bodyGets,indexReads:()=>indexReads,cold:async()=>{client=await f.reopen();return make();}};
}

test('fresh authorized snapshots reuse exact immutable content across restart without repeating body requests',async()=>{
 const f=await immutableProductFixture();try{
  const model=f.make(),first=await model.versions(),gets=f.bodyGets();assert(gets>0);first[0].body.title='caller mutation';
  const second=await model.versions();assert.equal(second[0].body.title,'PRIVATE IMMUTABLE CACHE CANARY');assert.equal(f.bodyGets(),gets);assert.equal(f.indexReads(),2);
  assert(!JSON.stringify([...f.f.storage.rows]).includes('PRIVATE IMMUTABLE CACHE CANARY'));
  const cold=await f.cold();assert.equal((await cold.versions())[0].body.title,'PRIVATE IMMUTABLE CACHE CANARY');assert.equal(f.bodyGets(),gets);assert.equal(f.indexReads(),3);
 }finally{f.f.device.lock();}
});

test('a signed changed head fetches new immutable bytes and a forged head cannot select cached content',async()=>{
 const f=await immutableProductFixture();try{
  const model=f.make();await model.versions();const gets=f.bodyGets();await f.update('second immutable body',2);
  const next=await model.versions();assert.equal(next[0].body.title,'second immutable body');assert.equal(next[0].revision,2);assert(f.bodyGets()>gets);
  const acceptedGets=f.bodyGets();f.page.entities[0].payloadHash=encodeE2eeBytes(freshSecret());
  await assert.rejects(model.versions(),/E2EE_PRODUCT_PROOF_INVALID/);assert.equal(f.bodyGets(),acceptedGets);
 }finally{f.f.device.lock();}
});

test('cached immutable content never substitutes for a refused online directory or a locked device',async()=>{
 const f=await immutableProductFixture();try{
  const model=f.make();await model.versions();const before=structuredClone(f.f.storage.rows),indexReads=f.indexReads(),gets=f.bodyGets();
  f.f.transport.directory=async()=>{throw Error('E2EE_REVOKED_DEVICE');};
  await assert.rejects(model.versions(),/E2EE_REVOKED_DEVICE/);assert.equal(f.indexReads(),indexReads);assert.equal(f.bodyGets(),gets);assert.deepEqual(f.f.storage.rows,before);
  f.f.device.lock();await assert.rejects(model.versions(),/E2EE_UNLOCK_REQUIRED/);assert.equal(f.bodyGets(),gets);
 }finally{f.f.device.lock();}
});

test('the signed index reference binds the exact body read before it can enter the immutable cache',async()=>{
 const f=await immutableProductFixture();try{
  const entity=f.page.entities[0],original=f.f.server.objects.get(`${entity.domain}\0${entity.objectId}`);
  const substituted={protocol:1,scopeId:f.f.rootContext.scopeId,entityId:entity.entityId,kind:entity.kind,revision:entity.revision,parentId:entity.parentId,deleted:entity.deleted,metadata:entity.metadata,body:{title:'signed bytes outside the approved index reference'}};
  const forged=await sealE2eeFile(await importE2eeRoot(f.f.raw),f.f.device.keys().signing.privateKey,{...original.context,operationId:crypto.randomUUID()},bytes(JSON.stringify(substituted)),{filename:'',mediaType:'application/json'});
  // Empty local content cache on an already trusted device; directory and
  // signatures remain genuine. The server alternates two signed manifests.
  f.f.storage.rows.clear();const read=f.f.transport.read;let manifestReads=0;
  f.f.transport.read=async packet=>{
   const command=packet.command,base={checkpointHash:command.checkpointHash,directoryRevision:command.expectedRevision};
   if(command.action==='get'&&command.payload.domain===entity.domain&&command.payload.objectId===entity.objectId&&++manifestReads===1)return{...base,envelopes:[structuredClone(forged.manifest)]};
   const chunk=command.action==='get'&&forged.chunks.find(row=>row.context.objectId===command.payload.objectId);
   return chunk?{...base,envelopes:[structuredClone(chunk)]}:read(packet);
  };
  const model=f.make();await assert.rejects(model.versions(),/E2EE_MANIFEST_MISMATCH/);assert.equal(manifestReads,1);
  f.f.transport.read=read;assert.equal((await model.versions())[0].body.title,'PRIVATE IMMUTABLE CACHE CANARY');
 }finally{f.f.device.lock();}
});

test('parallel scope readers wait for one verified refresh rather than observing its temporary closed flag',async()=>{
 const f=await fixture(),client=f.make();await client.refresh();
 let release,started,calls=0,settled=false;const gate=new Promise(resolve=>release=resolve),begun=new Promise(resolve=>started=resolve),directory=f.transport.directory;
 f.transport.directory=async()=>{calls++;started();await gate;return directory();};
 const first=client.refresh();await begun;const second=client.refresh();
 const read=client.recoverReceipt('diary','not-saved').finally(()=>settled=true);read.catch(()=>{});
 await new Promise(resolve=>setTimeout(resolve,10));
 const before={calls,settled};release();await Promise.allSettled([first,second,read]);
 assert.deepEqual(before,{calls:1,settled:false});assert.equal(await read,null);f.device.lock();
});
test('a failed parallel scope refresh cannot silently use stale online authority',async()=>{
 const f=await fixture(),client=f.make();await client.refresh();let release,started;
 const gate=new Promise(resolve=>release=resolve),begun=new Promise(resolve=>started=resolve);
 f.transport.directory=async()=>{started();await gate;throw Error('DIRECTORY_UNAVAILABLE');};
 const refresh=client.refresh();await begun;
 const read=client.recoverReceipt('diary','not-saved');read.catch(()=>{});release();
 await assert.rejects(refresh,/DIRECTORY_UNAVAILABLE/);await assert.rejects(read,/DIRECTORY_UNAVAILABLE/);
 await assert.rejects(client.recoverReceipt('diary','not-saved'),/E2EE_REFRESH_REQUIRED/);f.device.lock();
});
test('a rate-limited directory refresh keeps readers waiting for verified authority',async()=>{
 const f=await fixture(),client=f.make();await client.refresh();const directory=f.transport.directory;let calls=0;
 f.transport.directory=async()=>{if(++calls===1)throw new E2eeReadRateError(0);return directory();};
 try{await Promise.all([client.refresh(),client.read('diary','not-saved')]);assert.equal(calls,2);assert.equal(await client.read('diary','not-saved'),null);}
 finally{f.device.lock();}
});
test('rate-limited scope discovery retries only while its account remains open',async()=>{
 const f=await fixture(),scopes=[{scopeId:f.rootContext.scopeId,kind:'personal',resourceId:f.device.ownerId,state:'active'}];let calls=0,retire=false,account;
 f.transport.status=async()=>{calls++;if(calls%2===1){if(retire)account.close();throw new E2eeReadRateError(0);}return{pilotAllowed:true,cryptoProtocol:1,scopes};};
 account=new WebPrivateAccount(f.device.ownerId,f.device,f.transport,()=>{});
 try{assert.deepEqual(await account.scopeSummaries(),scopes);assert.equal(calls,2);retire=true;await assert.rejects(account.scopeSummaries(),/E2EE_UNLOCK_REQUIRED/);assert.equal(calls,3);}
 finally{account.close();}
});
test('clean recovery respects the status retry window and stops on account change',async()=>{
 const secret=new Uint8Array(32);
 let calls=0,changed=false,cancelOnRequest=false;
 const transport={status:async()=>{
  calls++;
  if(cancelOnRequest)changed=true;
  if(calls===1||changed)throw new E2eeReadRateError(0);
  return{pilotAllowed:true,cryptoProtocol:1,scopes:[]};
 }};
 try{
  await assert.rejects(WebPrivateAccount.open('owner',secret,transport,()=>{}),/E2EE_PERSONAL_SCOPE_REQUIRED/);
  assert.equal(calls,2);
  cancelOnRequest=true;
  await assert.rejects(WebPrivateAccount.open('owner',secret,transport,()=>{if(changed)throw new Error('E2EE_ACCOUNT_CHANGED');}),/E2EE_ACCOUNT_CHANGED/);
  assert.equal(calls,3);
 }finally{secret.fill(0);}
});
test('closing a scope during a directory rate refusal prevents another directory request',async()=>{
 const f=await fixture(),client=f.make();await client.refresh();const before=structuredClone(f.storage.rows);let calls=0;
 f.transport.directory=async()=>{calls++;client.close();throw new E2eeReadRateError(0);};
 try{await assert.rejects(client.refresh(),/E2EE_UNLOCK_REQUIRED/);assert.equal(calls,1);assert.deepEqual(f.storage.rows,before);}
 finally{f.device.lock();}
});
test('closing the scope during a pending refresh cannot reinstall an open channel',async()=>{
 const f=await fixture(),client=f.make();await client.refresh();let release,started;
 const gate=new Promise(resolve=>release=resolve),begun=new Promise(resolve=>started=resolve),directory=f.transport.directory;
 f.transport.directory=async()=>{started();await gate;return directory();};
 const refresh=client.refresh();await begun;client.close();release();
 await assert.rejects(refresh,/E2EE_UNLOCK_REQUIRED/);await assert.rejects(client.recoverReceipt('diary','not-saved'),/E2EE_REFRESH_REQUIRED/);f.device.lock();
});
test('a multi-chunk file keeps its original bytes when a rate refusal interrupts upload and the same journal resumes',async()=>{
 const f=await fixture(),client=f.make();await client.refresh();const input=new Uint8Array(1331200).map((_,i)=>i%251);
 const command=f.transport.command;let puts=0,refused=false;
 f.transport.command=async packet=>{if(packet.command.action==='put'&&++puts===2){refused=true;throw Error('E2EE_HTTP_ERROR');}return command(packet);};
 await client.prepare('attachment','retained-file',input,0,{filename:'private.txt',mediaType:'text/plain'});
 await assert.rejects(client.flush('attachment','retained-file'),/E2EE_HTTP_ERROR/);assert(refused);
 await client.refresh();await client.flush('attachment','retained-file');
 const reopened=await f.reopen();await reopened.refresh();const actual=await reopened.read('attachment','retained-file');
 assert(actual);assert.deepEqual(actual.bytes,input);assert.equal(actual.filename,'private.txt');f.device.lock();
});
test('a rate refusal repeats the exact signed read without replacing its operation identity',async()=>{
 const f=await fixture(),client=f.make();await client.refresh();const original=f.transport.read,seen=[];
 f.transport.read=async packet=>{seen.push(structuredClone(packet));if(seen.length===1)throw new E2eeReadRateError(0);return original(packet);};
 assert.equal(await client.read('diary','not-saved'),null);assert.equal(seen.length,2);assert.deepEqual(seen[0],seen[1]);f.device.lock();
});
test('scope closure during a refused read prevents its retry',async()=>{
 const f=await fixture(),client=f.make();await client.refresh();let calls=0;
 f.transport.read=async()=>{calls++;client.close();throw new E2eeReadRateError(0);};
 await assert.rejects(client.read('diary','not-saved'),/E2EE_UNLOCK_REQUIRED/);assert.equal(calls,1);f.device.lock();
});
test('an owning account change refuses the next RPC even while the underlying device remains open',async()=>{
 const f=await fixture();let live=true,calls=0;const client=f.make(()=>{if(!live)throw Error('E2EE_ACCOUNT_CHANGED');});await client.refresh();
 f.transport.read=async()=>{calls++;live=false;throw new E2eeReadRateError(0);};
 await assert.rejects(client.read('diary','not-saved'),/E2EE_ACCOUNT_CHANGED/);assert.equal(calls,1);f.device.requireOpen();f.device.lock();
});
test('a newly verified crypto epoch retires an older refused read before another RPC',async()=>{
 const f=await fixture(),client=f.make();await client.refresh();const original=f.transport.read;let intercepted=false,gets=0;
 f.transport.read=async packet=>{if(packet.command.action==='get'){gets++;if(!intercepted){intercepted=true;await f.rotate();await client.refresh();throw new E2eeReadRateError(0);}}return original(packet);};
 await assert.rejects(client.read('diary','not-saved'),/E2EE_DIRECTORY_CONFLICT/);assert.equal(gets,1);f.device.lock();
});
test('an active migration freezes encrypted uploads and editors, then permits initialization while its surface remains visible',async()=>{
  const f=await fixture(),client=f.make();await client.refresh();
  await client.prepare('diary','frozen-upload',bytes('retained pending input'),0);
  const queue=new E2eeEditorQueue(f.device,client,f.rootContext.scopeId,'diary','frozen-editor');
  showPrivateMigration(f.device.ownerId,'en','resume',{scopeId:'project:synthetic',kind:'project',resourceId:'synthetic'});
  const release=holdPrivateProductMutations(f.device.ownerId);
  const retained=JSON.stringify([...f.storage.rows]);
  try{
    await assert.rejects(client.flush('diary','frozen-upload'),/E2EE_MIGRATION_BUSY/);
    await assert.rejects(queue.stage(bytes('new ordinary input'),null,0),/E2EE_MIGRATION_BUSY/);
    assert(JSON.stringify([...f.storage.rows])===retained,'the migration must see the same retained job and editor inventory');
    assert.equal(f.server.writes,0);
    release();assert(privateMigrationUi(),'completion UI remains mounted during product initialization');
    await client.flush('diary','frozen-upload');assert.equal(f.server.writes,2,'one content chunk and its manifest are uploaded after admission resumes');
  }finally{release();closePrivateMigrationUi(privateMigrationUi().id);f.device.lock();}
});

test('an upload committed as migration opens retains its exact pending packet until the surface closes',async()=>{
  const f=await fixture(),client=f.make();await client.refresh();
  await client.prepare('diary','race-upload',bytes('immutable pending input'),0);
  const command=f.transport.command;let retained,release=()=>{};
  f.transport.command=async packet=>{
    showPrivateMigration(f.device.ownerId,'en','resume',{scopeId:'project:synthetic',kind:'project',resourceId:'synthetic'});
    release=holdPrivateProductMutations(f.device.ownerId);
    retained=JSON.stringify([...f.storage.rows]);return command(packet);
  };
  try{
    await assert.rejects(client.flush('diary','race-upload'),/E2EE_MIGRATION_BUSY/);
    assert.equal(f.server.writes,1);
    assert(JSON.stringify([...f.storage.rows])===retained,'a late receipt must not mutate the authenticated custody snapshot');
    release();f.transport.command=command;
    await client.flush('diary','race-upload');assert.equal(f.server.writes,2,'retry recovers the first chunk receipt and adds only its manifest');
  }finally{release();if(privateMigrationUi())closePrivateMigrationUi(privateMigrationUi().id);f.transport.command=command;f.device.lock();}
});

test('nested migration holds release independently, tolerate repeated cleanup, and do not block another owner',()=>{
  const first=holdPrivateProductMutations('nested-owner'),second=holdPrivateProductMutations('nested-owner');
  try{
    assert.throws(()=>requirePrivateProductMutation('nested-owner'),/E2EE_MIGRATION_BUSY/);
    requirePrivateProductMutation('other-owner');first();first();
    assert.throws(()=>requirePrivateProductMutation('nested-owner'),/E2EE_MIGRATION_BUSY/);
    second();requirePrivateProductMutation('nested-owner');
  }finally{first();second();}
});
async function fixture(options={}){
  const ownerId='scope-owner',scopeId=options.kind?`${options.kind}:scope-resource`:'personal:scope-owner',recovery=await createRecoveryKit(ownerId),storage=new Records(),keyStorage=new Keys();
  let device=await UnlockedWebDevice.provision(ownerId,recovery.secret,recovery.kit,storage,keyStorage);
  const raw=freshSecret(),keyId='root-one',keys=device.keys(),pub=await publicDeviceKeys(keys);
  const rootContext={ownerId,scopeId,cryptoEpoch:1,keyId,recipientId:device.deviceId};
  const command={protocol:1,ownerId,scopeId,deviceId:device.deviceId,action:'bootstrap',expectedRevision:0,checkpointHash:'genesis',securityEpoch:1,operationId:'bootstrap',payload:{
    kind:options.kind??'personal',resourceId:options.kind?'scope-resource':ownerId,keyId,generation:1,recoveryKit:recovery.kit,deviceKeys:pub,
    deviceCapsule:await sealRoot(raw,pub.receivingKey,rootContext),recoveryCapsule:await sealRoot(raw,recovery.kit.authority.receivingKey,{...rootContext,recipientId:'recovery'})}};
  command.payload.selfProof=(await signE2eeCommand(command,keys.signing.privateKey)).signature;
  const events=[await signE2eeCommand(command,recovery.keys.signing.privateKey)];
  let directory=await verifyDeviceDirectory(ownerId,scopeId,recovery.kit.authority,events);
  const append=async(action,payload)=>{
    const c={protocol:1,ownerId,scopeId,deviceId:device.deviceId,action,expectedRevision:directory.checkpoint.revision,checkpointHash:directory.checkpoint.hash,
      securityEpoch:directory.securityEpoch,operationId:crypto.randomUUID(),payload};
    events.push(await signE2eeCommand(c,keys.signing.privateKey));directory=await verifyDeviceDirectory(ownerId,scopeId,recovery.kit.authority,events);
  };
  const initial=options.initialCatalogue?await options.initialCatalogue({ownerId,scopeId,keyId,device,raw}):{heads:[],envelopes:[]};
  await append('migration-commit',{generation:1,migrationId:'synthetic-migration',fence:1,manifestHash:await objectManifestHash(initial.heads),objectCount:initial.heads.length,verifiedCheckpoint:encodeE2eeBytes(freshSecret())});
  if(options.member){
    const applicant=await publicDeviceKeys(options.member);
    const challenge={id:'synthetic-joining-device',scopeId,userId:'template-reader',role:'reader',sessionHash:'a'.repeat(64),
      deviceId:'template-reader-device',...applicant,nonce:'b'.repeat(64),expiresAt:2_000_000_000};
    const selfProof=encodeE2eeBytes(new Uint8Array(await crypto.subtle.sign({name:'ECDSA',hash:'SHA-256'},
      options.member.signing.privateKey,deviceAccessProofBytes(challenge))));
    await append('enroll',{challenge,selfProof,historyCapsules:[],
      capsule:await sealRoot(raw,applicant.receivingKey,{...rootContext,recipientId:challenge.deviceId})});
  }
  const server={objects:new Map(),receipts:new Map(),writes:0,crashed:false};
  for(const envelope of initial.envelopes)server.objects.set(envelope.context.domain+'\0'+envelope.context.objectId,envelope);
  const transport={
    async directory(){return {events:structuredClone(events)};},
    async command(packet){
      const c=await verifyE2eeCommand(packet,keys.signing.publicKey),identity=await e2eeCommandHash(c),receipt=server.receipts.get(c.operationId);
      if(receipt){assert.equal(receipt.payloadHash,identity);return receipt.result;}
      assert.equal(c.expectedRevision,directory.checkpoint.revision);assert.equal(c.checkpointHash,directory.checkpoint.hash);assert.equal(c.securityEpoch,directory.securityEpoch);
      const p=c.payload;
      if(c.action==='cancel-put') {
        const original=p.original.command,originalHash=await e2eeCommandHash(original);
        const old=server.receipts.get(original.operationId),outcome=old??{payloadHash:originalHash,result:{cancelled:true}};
        assert.equal(outcome.payloadHash,originalHash);server.receipts.set(original.operationId,outcome);
        const result={operationReceipt:outcome};server.receipts.set(c.operationId,{payloadHash:identity,result});
        if(options.crashAfterCancel&&!server.cancelCrashed){server.cancelCrashed=true;throw new Error('SYNTHETIC_PROCESS_DEATH');}return result;
      }
      server.lastPut=structuredClone(packet);
      if(options.crashBeforePut&&!server.beforeCrashed){server.beforeCrashed=true;throw new Error('SYNTHETIC_PROCESS_DEATH');}
      const e=p.envelope,k=`${e.context.domain}\0${e.context.objectId}`,old=server.objects.get(k);
      if((old?.context.revision??0)!==p.expectedObjectRevision)throw new Error('E2EE_OBJECT_CONFLICT');
      const result={revision:e.context.revision,generation:e.context.dataGeneration,payloadHash:await envelopePayloadHash(e)};
      server.objects.set(k,structuredClone(e));server.receipts.set(c.operationId,{payloadHash:identity,result});server.writes++;
      if(options.crashAfterPut&&!server.crashed&&server.writes===(options.crashAtWrite??1)){server.crashed=true;throw new Error('SYNTHETIC_PROCESS_DEATH');}
      return result;
    },
    async read(packet){
      const c=await verifyE2eeCommand(packet,keys.signing.publicKey);assert.equal(c.checkpointHash,directory.checkpoint.hash);
      const base={checkpointHash:c.checkpointHash,directoryRevision:c.expectedRevision};
      if(c.action==='receipt')return {...base,receipt:server.receipts.get(c.payload.operationId)??null};
      if(c.action==='sealed-heads'){
        const rows=c.payload.cryptoEpoch===0?initial.heads:server.retired;
        const page=c.payload.page;
        return {...base,objects:page===undefined?rows:rows.slice(page*256,(page+1)*256)};
      }
      assert.equal(c.action,'get');const e=server.objects.get(`${c.payload.domain}\0${c.payload.objectId}`);return {...base,envelopes:e?[structuredClone(e)]:[]};
    },
  };
  const make=current=>new E2eeScopeClient(device,ownerId,scopeId,recovery.kit.authority,transport,current);
  const reopen=async()=>{device.lock();device=await UnlockedWebDevice.unlock(ownerId,recovery.secret,storage,keyStorage);return make();};
  const rotate=async(membershipHash,extraHeads=[])=>{
    server.retired=await Promise.all([...server.objects.values()].map(async e=>({domain:e.context.domain,objectId:e.context.objectId,revision:e.context.revision,payloadHash:await envelopePayloadHash(e)})));
    server.retired.push(...extraHeads);
    const newRoot=freshSecret(),ctx={...rootContext,cryptoEpoch:2,keyId:'root-two'};
    const membership=membershipHash?{membershipHash,roleChanges:[{deviceId:device.deviceId,role:'owner'}]}:{};
    await append(membershipHash?'rotate-membership':'rotate',{...membership,revokedDeviceIds:[],cryptoEpoch:2,securityEpoch:2,keyId:'root-two',retiredManifestHash:await objectManifestHash(server.retired),retiredObjectCount:server.retired.length,
      capsules:[{deviceId:device.deviceId,capsule:await sealRoot(newRoot,pub.receivingKey,ctx)}],recoveryCapsule:await sealRoot(newRoot,recovery.kit.authority.receivingKey,{...ctx,recipientId:'recovery'})});
    return newRoot;
  };
  return {make,reopen,storage,keyStorage,server,transport,rotate,raw,keys,rootContext,get device(){return device;}};
}

test('shared device approval requires a fresh review of its device, role and history checkpoint',async()=>{
  const f=await fixture({kind:'project'});
  try{
    const client=f.make(),initial=await client.refresh(),candidate=await generateDeviceKeys();
    const target={scopeId:initial.scopeId,ownerId:initial.ownerId,resourceId:initial.resourceId,kind:initial.kind,authority:initial.recoveryKit.authority};
    const challenge={id:'reviewed-device-request',scopeId:target.scopeId,userId:'project-participant',role:'reader',sessionHash:'c'.repeat(64),
      deviceId:'reviewed-new-device',...await publicDeviceKeys(candidate),nonce:'d'.repeat(64),expiresAt:Math.floor(Date.now()/1000)+600};
    const makeRequest=async requested=>({format:'genesis-device-access-request-v1',target,challenge:requested,
      selfProof:encodeE2eeBytes(new Uint8Array(await crypto.subtle.sign({name:'ECDSA',hash:'SHA-256'},candidate.signing.privateKey,deviceAccessProofBytes(requested))))});
    const request=await makeRequest(challenge),fingerprint=await deviceAccessFingerprint(request);
    const access=new E2eeDeviceAccess({ownerId:f.device.ownerId,device:f.device,mode:'online',requireOpen:()=>f.device.requireOpen()},{
      target:async()=>target,client:async()=>client,
    });
    await assert.rejects(access.approve(request,fingerprint),/E2EE_DEVICE_ACCESS_PLAN_CHANGED/);
    const first=await access.review(request);
    assert.deepEqual({...first.checkpoint},{...initial.checkpoint});
    assert.equal(first.protectedPeriods,1);
    await f.rotate();
    await assert.rejects(access.approve(request,first.fingerprint,first.checkpoint),/E2EE_DEVICE_ACCESS_PLAN_CHANGED/);
    assert.deepEqual(await access.pending(),[]);

    const next=await access.review(request);
    assert.equal(next.protectedPeriods,2);
    const altered=await makeRequest({...challenge,role:'writer'});
    await assert.rejects(access.approve(altered,next.fingerprint,next.checkpoint),/E2EE_DEVICE_FINGERPRINT_REQUIRED/);
    const approval=await access.approve(next.request,next.fingerprint,next.checkpoint);
    assert.equal(approval.approval.command.expectedRevision,next.checkpoint.revision);
    assert.equal(approval.approval.command.checkpointHash,next.checkpoint.hash);
    assert.equal(approval.approval.command.payload.challenge.deviceId,challenge.deviceId);
    assert.equal(approval.approval.command.payload.challenge.role,'reader');
    assert.equal(approval.approval.command.payload.historyCapsules.length+1,next.protectedPeriods);
    assert.deepEqual(await access.approve(next.request,next.fingerprint,next.checkpoint),approval);
  }finally{f.device.lock();}
});

async function personalConflictFixture(workspace,tasks=[]){
  const f=await fixture(),objectId='personal-product-live-v1',ownerId=f.device.ownerId;
  const write=async(client,revision,workspace,tasks)=>{
    const body={protocol:1,ownerId,contentRevision:revision+1,workspace,
      tasks:{protocol:1,ownerId,externalCopy:'requires-new-consent',tasks:tasks.map(value=>({id:value.id,value,deleted:false}))}};
    await client.prepare('workspace',objectId,bytes(JSON.stringify(body)),revision);
    await client.flush('workspace',objectId);
  };
  const product=async(client)=>{
    const directory=await client.refresh(),device=f.device;
    return new E2eePersonalProduct({ownerId,device,mode:'online',requireOpen:()=>device.requireOpen(),personal:()=>({client,directory})});
  };
  const client=f.make(),model=await product(client);
  await write(client,0,workspace,tasks);
  await model.load();
  return{f,client,objectId,write,model,cold:async()=>product(await f.reopen())};
}

const emptyPersonalWorkspace={projects:[],categories:[],taskListLinks:[],taskLists:[]};

test('persisting the same rendered personal workspace does not queue another revision',async()=>{
  const task={id:'same-task',title:'Original'},workspace={...emptyPersonalWorkspace,projects:[{id:'project',title:'Kept'}]};
  const {f,model,cold}=await personalConflictFixture(workspace,[task]);
  try{
    const before=f.server.writes;
    const initial=model.restoreView();
    await model.stageSnapshot({...workspace,projects:[{title:'Kept',id:'project',optional:undefined}],tasks:[task]},undefined,true);
    assert.deepEqual(model.restoreView(),initial);
    assert.equal(f.server.writes,before);
    await model.stageSnapshot({...workspace,tasks:[{...task,title:'A real edit'}]});
    assert.equal(model.restoreView().pending,true);
    const reopened=await cold();
    await reopened.load();
    await reopened.stageSnapshot({...workspace,tasks:[{...task,title:'A real edit',description:undefined}]},undefined,true);
    assert.equal(reopened.restoreView().contentRevision,initial.contentRevision+1);
    assert.equal(reopened.restoreView().pending,false);
    assert.equal(reopened.snapshot().tasks[0].title,'A real edit');
    const acknowledged=f.server.writes;
    await reopened.load();
    await reopened.stageSnapshot({...workspace,tasks:[{...task,title:'A real edit'}]},undefined,true);
    assert.equal(f.server.writes,acknowledged);
  }finally{f.device.lock();}
});

test('a passive calendar render retains Android habit and achievement fields without signing a new revision',async()=>{
  const at='2026-12-15T00:00:00.000Z';
  const normalized=normalizeHabitWorkspace({
    habits:[{id:'habit',title:'Original',createdDate:'2026-12-15',createdAt:at,updatedAt:at}],
    achievementUnlocks:[{achievementId:'first-step',unlockedAt:at}],
  });
  const workspace={...emptyPersonalWorkspace,...normalized,
    habits:normalized.habits.map(habit=>({...habit,timerEnabled:true,timerPreferences:null})),
    achievementUnlocks:normalized.achievementUnlocks.map(unlock=>({...unlock,id:unlock.achievementId})),
  };
  const {f,model,cold}=await personalConflictFixture(workspace);
  try{
    const revision=model.restoreView().contentRevision,writes=f.server.writes;
    const rendered={...workspace,...normalizeHabitWorkspace(workspace),tasks:[]};
    assert.notDeepEqual(rendered.habits,workspace.habits);
    assert.notDeepEqual(rendered.achievementUnlocks,workspace.achievementUnlocks);
    await model.stageSnapshot(rendered,undefined,true,'sacred');
    assert.equal(f.server.writes,writes);
    assert.equal(model.restoreView().contentRevision,revision);
    const changed={...rendered,habits:rendered.habits.map(habit=>({...habit,title:'A real edit'}))};
    await model.stageSnapshot(changed,undefined,true,'sacred');
    const reopened=await (await cold()).load();
    assert.equal(f.server.objects.get('workspace\0personal-product-live-v1').context.revision,2);
    assert.equal(reopened.workspace.habits[0].title,'A real edit');
    assert.deepEqual(reopened.workspace.achievementUnlocks,workspace.achievementUnlocks);
  }finally{f.device.lock();}
});

test('saving the same personal structure acknowledges the callback and flushes an existing draft',async()=>{
  const workspace={...emptyPersonalWorkspace,projects:[{id:'project',title:'Kept'}]};
  const {f,model}=await personalConflictFixture(workspace);
  try{
    const before=f.server.writes;
    let queued=0;
    const unchanged={...workspace,projects:[{title:'Kept',id:'project',optional:undefined}]};
    assert.equal(await model.saveWorkspace(unchanged,()=>queued++),1);
    assert.equal(queued,1);
    assert.equal(f.server.writes,before);
    await model.stageSnapshot({...workspace,tasks:[{id:'task',title:'Pending edit'}]});
    assert.equal(model.restoreView().pending,true);
    assert.equal(await model.saveWorkspace(unchanged,()=>queued++),2);
    assert.equal(queued,2);
    assert.equal(f.server.objects.get('workspace\0personal-product-live-v1').context.revision,2);
    assert.equal(model.restoreView().pending,false);
    await assert.rejects(model.restoreSnapshot(model.snapshot(),1),/E2EE_RESTORE_REVIEW_STALE/);
  }finally{f.device.lock();}
});

test('a cold personal workspace merges a legacy queued habit edit with a newer signed task and achievement',async()=>{
  const baseline={...emptyPersonalWorkspace,habits:[{id:'habit',title:'Original'}],achievementUnlocks:[]};
  const {f,client,objectId,write,model,cold}=await personalConflictFixture(baseline);
  try{
    const local={...baseline,habits:[{id:'habit',title:'Local edit'}]};
    await model.stageSnapshot({...local,tasks:[]});
    const digest=await crypto.subtle.digest('SHA-256',bytes(`${f.rootContext.scopeId}\0workspace\0${objectId}`));
    const rowId=`editor:${encodeE2eeBytes(new Uint8Array(digest))}`;
    const row=await f.device.vault.read('draft',rowId),legacy=JSON.parse(text(row.value));
    delete legacy.mergeBase;
    await f.device.vault.write([{domain:'draft',objectId:rowId,value:bytes(JSON.stringify(legacy)),expected:row.serial}]);
    const achievement={achievementId:'first-step',unlockedAt:'2026-12-15T00:00:00.000Z'};
    await write(client,1,{...baseline,achievementUnlocks:[achievement]},[{id:'remote-task',title:'Phone task'}]);
    const reopened=await cold(),merged=await reopened.load();
    assert.equal(merged.pending,false);
    assert.equal(merged.workspace.habits[0].title,'Local edit');
    assert.deepEqual(merged.workspace.achievementUnlocks,[{...achievement,id:'achievement:first-step'}]);
    assert.deepEqual(merged.tasks.map(row=>row.id),['remote-task']);
    const confirmed=await (await cold()).load();
    assert.deepEqual(confirmed,merged);
  }finally{f.device.lock();}
});

test('personal conflicts wait for explicit choices and reject review after a newer signed revision',async()=>{
  const original={id:'same-task',title:'Original'},local={...original,title:'Browser edit'},remote={...original,title:'Phone edit'};
  const {f,client,write,model,cold}=await personalConflictFixture(emptyPersonalWorkspace,[original]);
  try{
    await model.stageSnapshot({...emptyPersonalWorkspace,tasks:[local]});
    await write(client,1,emptyPersonalWorkspace,[remote]);
    const reopened=await cold(),initialWrites=f.server.writes;
    await assert.rejects(reopened.load('online',async()=>({})),/E2EE_PRODUCT_CONFLICT_REVIEW_REQUIRED/);
    assert.equal(f.server.writes,initialWrites);
    const withWriter=f.make();await withWriter.refresh();
    await assert.rejects(reopened.load('online',async([row])=>{
      assert.deepEqual([row.local,row.remote],[local,remote]);
      await write(withWriter,2,emptyPersonalWorkspace,[remote,{id:'later-task',title:'Later edit'}]);
      return{[row.key]:'local'};
    }),/E2EE_CONFLICT_REVIEW_STALE/);
    assert.equal(f.server.objects.get('workspace\0personal-product-live-v1').context.revision,3);
    const merged=await reopened.load('online',async([row])=>({[row.key]:'local'}));
    assert.equal(merged.pending,false);
    assert.deepEqual(merged.tasks.map(row=>row.title),['Browser edit','Later edit']);
  }finally{f.device.lock();}
});

test('a signed initial epoch-zero catalogue reopens an original through authenticated pages',async()=>{
  const body=bytes('original attachment');
  const f=await fixture({initialCatalogue:async({ownerId,scopeId,keyId,device,raw})=>{
    const context={cryptoProtocol:1,suite:E2EE_SUITE,ownerId,scopeId,keyId,deviceId:device.deviceId,
      domain:'attachment',objectId:'initial-file',schemaVersion:1,dataGeneration:1,writerProtocol:9,cryptoEpoch:1,
      securityEpoch:1,revision:1,operationId:crypto.randomUUID()};
    const file=await sealE2eeFile(await importE2eeRoot(raw),device.keys().signing.privateKey,context,body,{filename:'original.bin',mediaType:'application/octet-stream'});
    const envelopes=[...file.chunks,file.manifest];
    const heads=await Promise.all(envelopes.map(async e=>({domain:e.context.domain,objectId:e.context.objectId,revision:e.context.revision,payloadHash:await envelopePayloadHash(e)})));
    const paddingHash=encodeE2eeBytes(new Uint8Array(32));for(let i=heads.length;i<10001;i++)heads.push({domain:'workspace',objectId:'shadow-'+i,revision:1,payloadHash:paddingHash});
    return{envelopes,heads};
  }});
  try{
    const client=f.make();await client.refresh();
    let breakSecond=true,reads=0;const signedRead=f.transport.read;
    f.transport.read=async packet=>{
      const response=await signedRead(packet);
      if(packet.command.action==='sealed-heads'){
        assert.equal(packet.command.payload.cryptoEpoch,0);assert.ok(Number.isInteger(packet.command.payload.page));reads++;
        if(breakSecond&&packet.command.payload.page===1)return{...response,objects:response.objects.slice(1)};
      }
      return response;
    };
    await assert.rejects(client.originalMigrationManifest(),/E2EE_MANIFEST_MISMATCH/);assert.equal(reads,2);
    breakSecond=false;assert.equal((await client.originalMigrationManifest()).objectCount,10001);assert.equal(reads,42);
    const reopened=await f.reopen();await reopened.refresh();
    assert.deepEqual((await reopened.readMigrationOriginal('attachment','initial-file')).bytes,body);

    let mode='short', gets=0, pages=0;
    const read=f.transport.read;
    f.transport.read=async packet=>{
      const command=await verifyE2eeCommand(packet,f.keys.signing.publicKey);
      if(command.action!=='read'){
        if(command.action==='get')gets++;
        return read(packet);
      }
      const {domain,after,limit}=command.payload;
      assert.equal(limit,50);pages++;
      const row=[...f.server.objects.values()]
        .filter(row=>row.context.domain===domain&&row.context.objectId>after)
        .sort((a,b)=>a.context.objectId<b.context.objectId?-1:1)
        .find(row=>mode!=='omit'||row.context.objectId!=='initial-file');
      const envelopes=row?[structuredClone(row)]:[];
      if(mode==='corrupt'&&row?.context.objectId==='initial-file'){
        envelopes[0].signature=encodeE2eeBytes(new Uint8Array(64));
      }
      if(mode==='lock')f.device.lock();
      return {checkpointHash:command.checkpointHash,directoryRevision:command.expectedRevision,envelopes};
    };
    const open=()=>reopened.withPagedOriginalReads(['attachment'],read=>read('attachment','initial-file'));
    assert.deepEqual((await open()).bytes,body);
    assert.equal(gets,0);assert.equal(pages,3);
    mode='omit';assert.deepEqual((await open()).bytes,body);assert.equal(gets,1);
    mode='corrupt';await assert.rejects(open(),/E2EE_CORRUPT_FILE|E2EE_INVALID_SIGNATURE/);assert.equal(gets,1);
    mode='lock';await assert.rejects(open(),/E2EE_UNLOCK_REQUIRED/);
  }finally{f.device.lock();}
});
test('a paged signed rotation preserves a multi-chunk attachment and the latest edit across a cold reopen',async(t)=>{
  const f=await fixture();let client=f.make();await client.refresh();
  try{
    const body=Uint8Array.from({length:600*1024},(_,i)=>i%251);
    await client.prepare('attachment','original-file',body,0,{filename:'sample.bin',mediaType:'application/octet-stream'});
    await client.flush('attachment','original-file');
    assert.equal(f.server.objects.size,4);
    const storedBytes=()=>[...f.server.objects.values()].reduce((total,entry)=>total+Buffer.byteLength(JSON.stringify(entry)),0);
    const fileBytes=storedBytes();
    for(let i=0;i<32;i++){
      await client.prepare('workspace','personal-product-live-v1',bytes('edit-'+i),i);
      assert.equal(await client.flush('workspace','personal-product-live-v1'),i+1);
    }
    assert.equal(f.server.objects.size,37);
    t.diagnostic(JSON.stringify({attachmentBytes:body.length,attachmentObjects:4,attachmentEnvelopeBytes:fileBytes,
      shortEdits:32,editObjects:33,editEnvelopeBytes:storedBytes()-fileBytes}));
    const hash=encodeE2eeBytes(freshSecret());
    const padding=Array.from({length:10001-f.server.objects.size},(_,i)=>({domain:'attachment',objectId:'padding-'+i,revision:1,payloadHash:hash}));
    await f.rotate(undefined,padding);
    let pages=0,truncate=true;const read=f.transport.read;
    f.transport.read=async packet=>{
      const result=await read(packet);
      if(packet.command.action==='sealed-heads'&&packet.command.payload.cryptoEpoch===1){
        pages++;
        if(truncate&&packet.command.payload.page===2)return {...result,objects:[]};
      }
      return result;
    };
    await assert.rejects(client.refresh(),/E2EE_MANIFEST_MISMATCH/);
    truncate=false;pages=0;await client.refresh();assert.equal(pages,40);
    assert.deepEqual((await client.read('attachment','original-file')).bytes,body);
    client=await f.reopen();await client.refresh();assert.equal(pages,40);
    assert.deepEqual((await client.read('attachment','original-file')).bytes,body);
    assert.equal(text((await client.read('workspace','personal-product-live-v1')).bytes),'edit-31');
  }finally{f.device.lock();}
});

test('a refused capacity reservation keeps the local pending job across restart and accepts exactly one later revision',async()=>{
  const f=await fixture();let client=f.make();await client.refresh();
  try{
    const deliver=f.transport.command;
    let quotaFull=true;
    f.transport.command=async packet=>{
      if(quotaFull)throw new Error('E2EE_STORAGE_CAPACITY');
      return deliver(packet);
    };
    const origin='synthetic-pending-job';
    await client.prepare('workspace','pending-capacity',bytes('local edit'),0,{filename:'',mediaType:'application/json'},origin);
    await assert.rejects(client.flush('workspace','pending-capacity'),/E2EE_STORAGE_CAPACITY/);
    assert.equal(f.server.receipts.size,0);
    client=await f.reopen();await client.refresh();
    assert.equal(text(await client.readDraft('workspace','pending-capacity')),'local edit');
    assert.equal((await client.localJob('workspace','pending-capacity')).complete,false);
    assert.equal(await client.recoverReceipt('workspace','pending-capacity'),null);
    quotaFull=false;
    assert.equal(await client.flush('workspace','pending-capacity'),1);
    assert.equal(await client.flush('workspace','pending-capacity'),1);
    assert.equal(f.server.writes,2);
    assert.equal((await client.localJob('workspace','pending-capacity')).complete,true);
    assert.equal(text((await client.read('workspace','pending-capacity')).bytes),'local edit');
  }finally{f.device.lock();}
});
test('a project owner prepares an authenticated rekey and resumes the same ciphertext after a lost reply',async()=>{
 const options={kind:'project',member:await generateDeviceKeys(),crashAfterPut:false,crashAtWrite:0};
 const f=await fixture(options);
 let client=f.make();const library=await client.refresh();
 const {scopeId,resourceId:projectId,ownerId,checkpoint}=library;
 const source={...library,resourceId:'source',scopeId:'project:source'};
 const removed=library.devices.get('template-reader-device');
 const nextSource={...source,devices:new Map(source.devices).set(removed.deviceId,{...removed,revoked:true})};
 const templateId='ordinary-rekey',spaceId='space',planHash='A'.repeat(43),intentId='template-prepare';
 const lineage={templateId,projectId,spaceId,sourceProjectIds:['source']};
 const from=frame=>({scopeId:frame.scopeId,projectId:frame.resourceId,ownerId:frame.ownerId,generation:frame.generation,
   directoryRevision:checkpoint.revision,checkpointHash:checkpoint.hash});
 const template={templateId,libraryScopeId:scopeId,revision:1,payloadHash:planHash,directories:[from(library),from(source)],
  priorRosterHash:await protectedTemplateRosterFingerprint(templateId,library,[source]),
  nextRosterHash:await protectedTemplateRosterFingerprint(templateId,library,[nextSource]),auditEventIds:[]};
 const projected=new Map([[scopeId,library],[source.scopeId,nextSource]]);
 const context={cryptoProtocol:1,suite:E2EE_SUITE,ownerId,scopeId:'template:'+templateId,objectId:'template:'+templateId,
  domain:'shared-project',schemaVersion:1,dataGeneration:1,writerProtocol:9,cryptoEpoch:1,securityEpoch:1,revision:1,
  keyId:'prior-inner-key',deviceId:f.device.deviceId,operationId:'prior-template'};
 const record=await sealProtectedTemplateRecord({lineage,context,libraryDirectory:library,sourceDirectories:[source],
  signingKey:f.keys.signing.privateKey,requireCurrent:()=>f.device.requireOpen(),
  content:{title:'Private rekey source',manifest:sharedPublicTemplateStarters('en')[1].manifest,notices:[]}});
 const original=await encodeProtectedTemplatePayload(record,'protected-template:original-for-rekey');
 const read=f.transport.read;
 f.transport.read=async packet=>{
  if(packet.command.action!=='product-context')return read(packet);
  const command=await verifyE2eeCommand(packet,f.keys.signing.publicKey);
  assert.deepEqual(command.payload,{protocol:3,templateId});
  return {templateSources:lineage,checkpointHash:checkpoint.hash,directoryRevision:checkpoint.revision};
 };
 try{
  await client.prepare('shared-project',original.reference.objectId,original.bytes,0);
  await client.flush('shared-project',original.reference.objectId);
  const baseline=f.server.writes;
  options.crashAfterPut=true;
  options.crashAtWrite=baseline+1;
  const input={intentId,planHash,template,spaceId,reference:original.reference};
  await assert.rejects(client.prepareMembershipTemplateReplacement(input,projected,()=>{}),/SYNTHETIC_PROCESS_DEATH/);
  assert.equal(f.server.writes,baseline+1);
  const interrupted=f.server.lastPut;
  const attempts=[];const send=f.transport.command;
  f.transport.command=packet=>{attempts.push(structuredClone(packet));return send(packet);};
  client=await f.reopen();await client.refresh();
  const result=await client.prepareMembershipTemplateReplacement(input,projected,()=>{});
  assert.deepEqual(attempts[0],interrupted);
  const writes=f.server.writes,requests=attempts.length;
  assert.equal(writes,baseline+requests);
  assert.equal(result.proof.previous.objectId,original.reference.objectId);
  assert.equal(result.reference.revision,2);
  assert.equal(result.proof.rosterHash,template.nextRosterHash);
  assert.equal(result.upload.objectId,result.reference.objectId);
  const replacement={proof:result.proof,upload:result.upload,operation:{action:'update',kind:'template',entityId:'template:'+templateId,
    expectedRevision:1,domain:'shared-project',objectId:'product-version:00000000-0000-0000-0000-000000000001',payloadHash:planHash,parentId:null,
    metadata:{protocol:1},proposalId:null}};
  const imported={intentId,planHash,template,spaceId,previousReference:original.reference,replacement};
  assert.deepEqual(await client.verifyMembershipTemplateSuccessor(imported,projected,()=>{}),result);
  await assert.rejects(client.verifyMembershipTemplateSuccessor({...imported,replacement:{...replacement,
    upload:{...result.upload,payloadHash:'B'+'A'.repeat(42)}}},projected,()=>{}),/E2EE_MANIFEST_MISMATCH/);
  assert.deepEqual(await client.prepareMembershipTemplateReplacement(input,projected,()=>{}),result);
  assert.equal(attempts.length,requests);
  await assert.rejects(client.prepareMembershipTemplateReplacement(input,new Map([[scopeId,library],[source.scopeId,source]]),()=>{}),
   /E2EE_TEMPLATE_REKEY_RECIPIENTS_CHANGED/);
  assert.equal(f.server.writes,writes);
 }finally{original.bytes.fill(0);f.device.lock();f.raw.fill(0);}
});
test('a project owner signs template consent and resumes the exact staged ciphertext after restart',{timeout:10000},async()=>{
 const f=await fixture({kind:'project',crashAfterPut:true});
 let client=f.make();await client.refresh();
 try{
  const directory=await f.device.savedDirectory(f.rootContext.scopeId);
  const anchor={scopeId:directory.scopeId,projectId:directory.resourceId,ownerId:directory.ownerId,generation:directory.generation,
   directoryRevision:directory.checkpoint.revision,checkpointHash:directory.checkpoint.hash};
  const hash='A'.repeat(43),payload={intentId:'template-consent',planHash:hash,rosterChangesHash:hash,reviewFingerprint:hash};
  await assert.rejects(client.prepareMembershipTemplateConsent(payload,anchor,'different'),/E2EE_MEMBERSHIP_FINGERPRINT_REQUIRED/);
  const sibling=f.make();
  await sibling.refresh();
  const commit=f.storage.commit.bind(f.storage);
  let writers=0,releaseWriters;
  const simultaneous=new Promise(resolve=>releaseWriters=resolve);
  f.storage.commit=async(changes,...guards)=>{
   if(changes.some(change=>change.key.includes('membership-template-packet:'))){
    if(++writers===2)releaseWriters();
    await simultaneous;
   }
   return commit(changes,...guards);
  };
  let signed;
  try{
   const [first,second]=await Promise.all([client,sibling].map(active=>active.prepareMembershipTemplateConsent(payload,anchor,hash)));
   assert.equal(writers,2);
   assert.deepEqual(first,second);
   signed=first;
  }finally{releaseWriters();f.storage.commit=commit;sibling.close();}
  const command=await verifyE2eeCommand(signed,f.keys.signing.publicKey);
  assert.equal(command.action,'membership-template-owner-consent');
  assert.equal(command.scopeId,anchor.scopeId);
  assert.equal(command.checkpointHash,anchor.checkpointHash);
  assert.deepEqual(structuredClone(command.payload),payload);
  const retainedPackets=(await f.device.vault.listMigrationPlanOutputs()).remote;
  const claims=new Map(),storageBefore=JSON.stringify([...f.storage.rows]);
  await inspectRetainedProductCustody({vault:f.device.vault,actor:{ownerId:f.device.ownerId,deviceId:f.device.deviceId},
   receivingKey:f.keys.receiving.privateKey,selfKeys:await publicDeviceKeys(f.keys),assertCurrent:()=>f.device.requireOpen(),
   outbox:retainedPackets,copies:[],jobHistory:[],controlHistory:[],personalScopeId:null,
   claimed:(domain,id)=>claims.has(domain+'\0'+id),claim:(domain,id,scopeId,role)=>claims.set(domain+'\0'+id,{scopeId,role}),
   directory:async(scopeId,select)=>{assert.equal(scopeId,directory.scopeId);assert(select(directory));return directory;}});
  assert.deepEqual([...claims.values()],[{scopeId:anchor.scopeId,role:'product-control'}]);
  assert.equal(JSON.stringify([...f.storage.rows]),storageBefore);
  const lineage={templateId:'staged-template',projectId:directory.resourceId,spaceId:'space',sourceProjectIds:['source']};
  const source={...directory,scopeId:'project:source',resourceId:'source'};
  const context={cryptoProtocol:1,suite:E2EE_SUITE,ownerId:directory.ownerId,scopeId:'template:staged-template',domain:'shared-project',
   objectId:'template:staged-template',schemaVersion:1,dataGeneration:1,writerProtocol:9,cryptoEpoch:2,securityEpoch:1,
   revision:2,keyId:'new-template-key',deviceId:f.device.deviceId,operationId:'new-template'};
  const record=await sealProtectedTemplateRecord({lineage,context,libraryDirectory:directory,sourceDirectories:[source],
   signingKey:f.keys.signing.privateKey,requireCurrent:()=>f.device.requireOpen(),
   content:{title:'Synthetic staged template',manifest:sharedPublicTemplateStarters('en')[1].manifest,notices:[]}});
  const prepared=await encodeProtectedTemplatePayload(record,'protected-template:staged-owner-review');
  try{
   assert.deepEqual(await client.stageMembershipTemplateRekeyFile(payload.intentId,prepared,anchor),prepared.reference);
   assert.deepEqual(await client.stageMembershipTemplateRekeyFile(payload.intentId,prepared,anchor),prepared.reference);
   const initialReference={...prepared.reference,revision:1};
   await assert.rejects(client.stageMembershipTemplateRekeyFile(payload.intentId,{...prepared,reference:initialReference},anchor),
    /E2EE_PROTECTED_TEMPLATE_INVALID/);
   const retained=await client.readDraft('shared-project',prepared.reference.objectId);
   try{assert.deepEqual(retained,prepared.bytes);}finally{retained.fill(0);}
   await assert.rejects(client.stageMembershipTemplateRekeyFile(payload.intentId,{...prepared,reference:{...prepared.reference,sha256:hash}},anchor),
    /E2EE_PROTECTED_TEMPLATE_INVALID/);
   await assert.rejects(client.uploadStagedMembershipTemplateRekeyFile('other-intent',prepared.reference,anchor),
    /E2EE_PENDING_EDITOR_MISMATCH/);
   assert.equal(f.server.writes,0);
   await assert.rejects(client.uploadStagedMembershipTemplateRekeyFile(payload.intentId,prepared.reference,anchor),
    /SYNTHETIC_PROCESS_DEATH/);
   assert.equal(f.server.writes,1);
   const original=f.server.lastPut,sent=[],send=f.transport.command;
   f.transport.command=packet=>{sent.push(structuredClone(packet));return send(packet);};
   client=await f.reopen();await client.refresh();
   assert.deepEqual(await client.prepareMembershipTemplateConsent(payload,anchor,hash),signed);
   const uploaded=await client.uploadStagedMembershipTemplateRekeyFile(payload.intentId,prepared.reference,anchor);
   assert.deepEqual(sent[0],original);
   assert.equal(uploaded.objectId,prepared.reference.objectId);
   assert.equal(uploaded.revision,1);
   const writes=f.server.writes;
   assert(writes>0);
   assert.deepEqual(await client.uploadStagedMembershipTemplateRekeyFile(payload.intentId,prepared.reference,anchor),uploaded);
   assert.equal(f.server.writes,writes);
  }finally{prepared.bytes.fill(0);}
  const uploadedWrites=f.server.writes;
  const interrupted=await encodeProtectedTemplatePayload(record,'protected-template:interrupted-owner-review');
  const stale=await encodeProtectedTemplatePayload(record,'protected-template:stale-owner-review');
  await client.stageMembershipTemplateRekeyFile(payload.intentId,interrupted,anchor);
  let release,paused;
  const gate=new Promise(resolve=>release=resolve),atCipherRead=new Promise(resolve=>paused=resolve);
  const vault=f.device.vault,read=vault.read.bind(vault);
  vault.read=async(domain,objectId)=>{
   if(domain==='outbox'&&objectId.includes(':cipher:')){
    vault.read=read;
    paused();
    await gate;
   }
   return read(domain,objectId);
  };
  const pending=client.uploadStagedMembershipTemplateRekeyFile(payload.intentId,interrupted.reference,anchor);
  const refused=assert.rejects(pending,/E2EE_DIRECTORY_CONFLICT/);
  const durable=f.device.ensureDurableKeys.bind(f.device);
  try{
   await Promise.race([atCipherRead,pending.then(()=>assert.fail('Expected a pause before uploading'))]);
   f.device.ensureDurableKeys=async()=>{
    f.device.ensureDurableKeys=durable;
    (await f.rotate()).fill(0);
    await client.refresh();
    return durable();
   };
   await assert.rejects(client.stageMembershipTemplateRekeyFile(payload.intentId,stale,anchor),/E2EE_DIRECTORY_CONFLICT/);
   assert.equal(await client.readDraft('shared-project',stale.reference.objectId),null);
  }finally{
   release();
   vault.read=read;
   interrupted.bytes.fill(0);
   stale.bytes.fill(0);
   await refused;
  }
  await assert.rejects(client.prepareMembershipTemplateConsent(payload,anchor,hash),/E2EE_MEMBERSHIP_STALE/);
  assert.equal(f.server.writes,uploadedWrites);
 }finally{f.device.lock();f.raw.fill(0);}
});
test('template fingerprint supports real column names and text and excludes only the manifest reference',()=>{
 const {bodyFingerprint:{body,expected}}=JSON.parse(readFileSync(new URL('./fixtures/e2ee/template-owner-review-v1.json',import.meta.url),'utf8'));
 assert.equal(membershipTemplateBodyFingerprint(body),expected);
 assert.equal(membershipTemplateBodyFingerprint({...body,record:{...body.record,manifest_json:'{"successor":2}'}}),expected);
 assert.notEqual(membershipTemplateBodyFingerprint({...body,record:{...body.record,project_count:1}}),expected);
 assert.throws(()=>membershipTemplateBodyFingerprint({...body,record:{...body.record,title:'\ud800'}}),/E2EE_MEMBERSHIP_REVIEW_MISMATCH/);
});
test('template consent reads the exact prepared product version and requires the verified replacement file',async()=>{
 const f=await fixture({kind:'project'}),client=f.make(),directory=await client.refresh();
 try{
  const {scopeId,resourceId:projectId,ownerId,checkpoint}=directory;
  const hash='A'.repeat(43),templateId='staged-template',entityId='template:'+templateId;
  const prior={objectId:'protected-template:original',revision:1,size:128,sha256:hash};
  const next={objectId:'protected-template:replacement',revision:2,size:192,sha256:hash};
  const originalReference={format:'genesis-protected-shared-template-ref-v1',objectId:prior.objectId,size:prior.size,sha256:prior.sha256};
  const successorReference={format:'genesis-protected-shared-template-ref-v2',...next};
  const plan={templateId,libraryScopeId:scopeId,revision:1,payloadHash:hash,priorRosterHash:hash,nextRosterHash:hash,
   directories:[{scopeId,projectId,ownerId,generation:1,directoryRevision:checkpoint.revision,checkpointHash:checkpoint.hash}],auditEventIds:[]};
  const review={intentId:'replace-template',planHash:hash,rosterChangesHash:hash,templatePlans:[plan]};
  const templateBody=(reference,title='Шаблон ☀')=>({format:'genesis-shared-record-v1',kind:'template',scopeKind:'project',
   scopeId,resourceId:projectId,table:'shared_templates',execution:'live',related:{},
   record:{id:templateId,project_id:projectId,title,manifest_json:JSON.stringify(reference),deleted_at:null,project_count:0}});
  const originals={templateRecords:[{templateId,libraryScopeId:scopeId,revision:1,payloadHash:hash,reference:originalReference,
   bodyFingerprint:membershipTemplateBodyFingerprint(templateBody(originalReference))}],auditRecords:[]};
  const proof={format:'genesis-protected-template-rekey-proof-v1',templateId,eventId:null,previous:prior,successor:next,rosterHash:hash};
  const files=[{...proof,fingerprint:membershipAtomicDigest(proof)}];
  const uploads=[{scopeId,objectId:next.objectId,revision:1,payloadHash:hash}];
  const model=new E2eeSharedProduct({scopeId,kind:'project',device:f.device,client,assertCurrent:()=>f.device.requireOpen(),
   validateBody:(_kind,body)=>body});
  const stage=async(intentId,reference,title)=>{
   const body=templateBody(reference,title);
   await model.stageForMembership([{action:'update',kind:'template',entityId,expectedRevision:1,parentId:null,metadata:{protocol:1},body}],
    review.intentId,intentId);
   return (await model.prepare(intentId))[0];
  };
  const correct=await stage('correct-update',successorReference),stale=await stage('stale-update',originalReference);
  const edited=await stage('content-update',successorReference,'Different template title');
  const open=id=>{assert.equal(id,scopeId);return model;};
  const approve=operation=>membershipTemplateOwnerReviewFingerprint(review,originals,files,[{scopeId,operation}],uploads,open);
  const reviewFingerprint=await approve(correct);
  const binding={intentId:review.intentId,planHash:hash,rosterChangesHash:hash,reviewFingerprint};
  const replacement={proof:files[0],upload:uploads[0],operation:correct};
  const publication=await client.prepareMembershipTemplatePublication(binding,replacement,plan.directories[0],reviewFingerprint);
  assert.deepEqual(await client.prepareMembershipTemplatePublication(binding,replacement,plan.directories[0],reviewFingerprint),publication);
  const command=await verifyE2eeCommand(publication,f.keys.signing.publicKey);
  assert.equal(command.action,'membership-template-publication');
  assert.equal(command.payload.reviewFingerprint,reviewFingerprint);
  assert.equal(membershipAtomicDigest(command.payload.operation),membershipAtomicDigest(correct));
  const page={kind:'template-replacements',items:[{...replacement,publication}]};
  assert.equal(membershipAtomicDigest(validateMembershipAtomicPage(page)),membershipAtomicDigest(page));
  const modified=structuredClone(page);
  modified.items[0].upload.payloadHash='B'.repeat(42)+'A';
  assert.throws(()=>validateMembershipAtomicPage(modified),/E2EE_MEMBERSHIP_ATOMIC_INVALID/);
  await assert.rejects(client.prepareMembershipTemplatePublication(binding,replacement,plan.directories[0],hash),
   /E2EE_MEMBERSHIP_FINGERPRINT_REQUIRED/);
  const auditProof={...proof,eventId:'audit-event'};
  const audit={proof:{...auditProof,fingerprint:membershipAtomicDigest(auditProof)},upload:uploads[0],operation:null};
  const auditPublication=await client.prepareMembershipTemplatePublication(binding,audit,plan.directories[0],reviewFingerprint);
  assert.equal((await verifyE2eeCommand(auditPublication,f.keys.signing.publicKey)).payload.operation,null);
  validateMembershipAtomicPage({kind:'template-replacements',items:[{...audit,publication:auditPublication}]});
  assert.throws(()=>validateMembershipAtomicPage({kind:'template-replacements',items:[{...audit,publication}]}),
   /E2EE_MEMBERSHIP_ATOMIC_INVALID/);
  await assert.rejects(approve(stale),/E2EE_MEMBERSHIP_REVIEW_MISMATCH/);
  await assert.rejects(approve(edited),/E2EE_MEMBERSHIP_REVIEW_MISMATCH/);
  await assert.rejects(approve({...correct,payloadHash:stale.payloadHash}),/E2EE_MANIFEST_MISMATCH/);

  await assert.rejects(client.verifyServiceProof(publication),/E2EE_PRODUCT_PROOF_INVALID/);
  const signedAudit={...audit,publication:auditPublication};
  await assert.rejects(client.verifyTemplateAuditPublication(signedAudit,templateId,'audit-event',originalReference),/E2EE_PRODUCT_PROOF_INVALID/);
  const baselineCommand={...command,action:'product-bootstrap-complete',operationId:'template-baseline',
   payload:{intentId:'template-baseline',bootstrapId:'template-baseline',expectedCount:1,
    parts:[{partIndex:0,proofHash:hash}]}};
  const baseline=await signE2eeCommand(baselineCommand,f.keys.signing.privateKey);
  const proofRows=await Promise.all([baseline,publication].map(async packet=>({proofHash:await e2eeCommandHash(packet.command),packet:JSON.stringify(packet)})));
  const {action,expectedRevision,proposalId,...reference}=correct;
  assert.equal(action,'update');assert.equal(proposalId,null);
  const entity={...reference,revision:expectedRevision+1,authorId:ownerId,deleted:false,updatedAt:'2026-12-04T00:00:00Z'};
  const read=f.transport.read;
  let auditNext=null;
  f.transport.read=async packet=>{
   const command=packet.command,checkpointHash=command.checkpointHash,directoryRevision=command.expectedRevision;
   if(command.action==='product-index')return{checkpointHash,directoryRevision,
    entities:[entity],heads:[{entityId,revision:entity.revision,proofHash:proofRows[1].proofHash}],proofs:proofRows,
    attestations:[],proposals:[],bootstrapProofHash:proofRows[0].proofHash};
   if(command.action==='template-audit-publications'){
    assert.deepEqual({...command.payload},{templateId,eventId:'audit-event',after:1});
    return{checkpointHash,directoryRevision,templateId,eventId:'audit-event',replacements:[signedAudit],next:auditNext};
   }
   return read(packet);
  };
  await assert.rejects(model.versions(),/E2EE_PRODUCT_PROOF_INVALID/);
  await assert.rejects(client.readTemplateAuditPublicationPage(templateId,'audit-event',originalReference),/E2EE_PRODUCT_PROOF_INVALID/);
  (await f.rotate(membershipTemplateRotationHash(hash,reviewFingerprint))).fill(0);
  const cold=await f.reopen();
  const reader=new E2eeSharedProduct({scopeId,kind:'project',device:f.device,client:cold,assertCurrent:()=>f.device.requireOpen(),
   validateBody:(_kind,body)=>body});
  assert.equal((await reader.versions())[0].body.record.manifest_json,JSON.stringify(successorReference));
  assert.deepEqual((await cold.verifyTemplateAuditPublication(signedAudit,templateId,'audit-event',originalReference)).reference,successorReference);
  await assert.rejects(cold.verifyTemplateAuditPublication(signedAudit,templateId,'another-event',originalReference),/E2EE_PRODUCT_PROOF_INVALID/);
  assert.deepEqual(structuredClone(await cold.readTemplateAuditPublicationPage(templateId,'audit-event',originalReference)),
   {reference:successorReference,upload:uploads[0],next:null});
  auditNext=2;
  await assert.rejects(cold.readTemplateAuditPublicationPage(templateId,'audit-event',originalReference),/E2EE_PRODUCT_PROOF_INVALID/);
  entity.payloadHash=hash;
  await assert.rejects(reader.versions(),/E2EE_PRODUCT_PROOF_INVALID/);
 }finally{f.device.lock();f.raw.fill(0);}
});
test('custody retains the real shared-trust key-check upload without authorizing or rewriting it',async()=>{
  const f=await fixture(),client=f.make();await client.refresh();
  await client.prepare('key-check','personal-shared-trust-live-v1',bytes(JSON.stringify({protocol:1,ownerId:f.device.ownerId,document:{scopes:[]},base:{scopes:[]}})),0);
  const frame=await f.device.savedDirectory(f.rootContext.scopeId),claims=new Map(),before=JSON.stringify([...f.storage.rows]);
  try{
    const options={vault:f.device.vault,actor:{ownerId:f.device.ownerId,deviceId:f.device.deviceId},
      receivingKey:f.keys.receiving.privateKey,selfKeys:await publicDeviceKeys(f.keys),assertCurrent:()=>f.device.requireOpen(),
      outbox:(await f.device.vault.listMigrationPlanOutputs()).remote,copies:[],jobHistory:[],controlHistory:[],personalScopeId:f.rootContext.scopeId,
      claimed:(domain,id)=>claims.has(domain+'\0'+id),claim:(domain,id,scopeId,role)=>claims.set(domain+'\0'+id,{scopeId,role}),
      directory:async(scopeId,select)=>{assert.equal(scopeId,frame.scopeId);assert(select(frame));return frame;}};
    await inspectRetainedProductCustody(options);
    assert([...claims.values()].some(row=>row.role==='product-job'));
    assert([...claims.values()].some(row=>row.role==='product-cipher'));
    for(const actor of [{ownerId:'another-owner',deviceId:f.device.deviceId},{ownerId:f.device.ownerId,deviceId:'another-device'}]){
      claims.clear();await assert.rejects(inspectRetainedProductCustody({...options,actor}),/E2EE_PRODUCT_CUSTODY_REVIEW_REQUIRED/);
    }
    assert.equal(JSON.stringify([...f.storage.rows]),before);assert.equal(f.server.writes,0);
  }finally{f.device.lock();}
});

test('normal save atomically protects draft/ciphertext before network; restart reuses exact acknowledged request',async()=>{
  const f=await fixture({crashAfterPut:true});let client=f.make();await client.refresh();
  await client.prepare('workspace','workspace',bytes('PRIVATE QUEUED OFFLINE EDIT'),0);assert.equal(f.server.writes,0);
  assert.ok(!JSON.stringify([...f.storage.rows]).includes('PRIVATE QUEUED'));assert.equal(text(await client.readDraft('workspace','workspace')),'PRIVATE QUEUED OFFLINE EDIT');
  await assert.rejects(client.flush('workspace','workspace'),/PROCESS_DEATH/);
  client=await f.reopen();await client.refresh();assert.equal(await client.flush('workspace','workspace'),1);assert.equal(f.server.writes,2);
  assert.equal(text((await client.read('workspace','workspace')).bytes),'PRIVATE QUEUED OFFLINE EDIT');
});
test('disk full accepts neither a new save nor a network request; pending edits cannot be overwritten',async()=>{
  const f=await fixture(),client=f.make();await client.refresh();f.storage.fail=true;
  await assert.rejects(client.prepare('diary','note',bytes('private'),0),/DISK_FULL/);assert.equal(f.server.writes,0);
  f.storage.fail=false;await client.prepare('diary','note',bytes('private'),0);
  await assert.rejects(client.prepare('diary','note',bytes('replacement'),0),/PENDING_SAVE_REQUIRED/);
  assert.equal(text(await client.readDraft('diary','note')),'private');
});
test('a confirmed local write pins its head even before first download; server rollback cannot look empty',async()=>{
  const f=await fixture(),client=f.make();await client.refresh();await client.prepare('workspace','one',bytes('private'),0);await client.flush('workspace','one');
  f.server.objects.delete('workspace\0one');await assert.rejects(client.read('workspace','one'),/REMOTE_ROLLBACK/);
});

test('concurrent authenticated reads reuse an identical durable floor without rewriting it',async()=>{
  const f=await fixture(),client=f.make();await client.refresh();
  await client.prepare('workspace','parallel-read',bytes('PARALLEL PRIVATE CONTENT'),0);await client.flush('workspace','parallel-read');
  const before=JSON.stringify([...f.storage.rows]),read=f.transport.read;let arrived=0,release;
  const together=new Promise(resolve=>{release=resolve;});
  f.transport.read=async packet=>{
    const response=await read(packet);
    if(packet.command.action==='get'&&packet.command.payload.domain==='workspace'&&packet.command.payload.objectId==='parallel-read'){
      if(++arrived===2)release();await together;
    }
    return response;
  };
  try{
    const opened=await Promise.all([client.read('workspace','parallel-read'),client.read('workspace','parallel-read')]);
    try{for(const result of opened)assert.equal(text(result.bytes),'PARALLEL PRIVATE CONTENT');}
    finally{for(const result of opened)result.bytes.fill(0);}
    assert.equal(JSON.stringify([...f.storage.rows]),before,'identical reads must not publish fresh checkpoint revisions');
  }finally{release();f.device.lock();}
});

test('concurrent first opens share one authenticated scope client and keep the first reader usable',async()=>{
  const f=await fixture({kind:'project'});await f.make().refresh();
  const account=new WebPrivateAccount(f.device.ownerId,f.device,f.transport,()=>{}),directory=f.transport.directory;
  let release,calls=0;const held=new Promise(resolve=>{release=resolve;});
  f.transport.directory=async(...args)=>{calls++;await held;return directory(...args);};
  const target={scopeId:f.rootContext.scopeId,kind:'project',resourceId:'scope-resource',state:'active'};
  try{
    const first=account.openScope(target,f.device.authorityPin,f.device.ownerId),second=account.openScope(target,f.device.authorityPin,f.device.ownerId);
    release();const [left,right]=await Promise.all([first,second]);
    assert.equal(calls,1);assert.equal(left.client,right.client);assert.equal(account.shared(target.scopeId,'project','scope-resource').client,left.client);
    assert.equal(await left.client.read('shared-project','missing'),null);
  }finally{release();account.close();}
});

test('a pending scope open cannot be joined under another resource or authority',async()=>{
  const f=await fixture({kind:'project'});await f.make().refresh();
  const account=new WebPrivateAccount(f.device.ownerId,f.device,f.transport,()=>{}),directory=f.transport.directory;
  let release,calls=0;const held=new Promise(resolve=>{release=resolve;});
  f.transport.directory=async(...args)=>{calls++;await held;return directory(...args);};
  const target={scopeId:f.rootContext.scopeId,kind:'project',resourceId:'scope-resource',state:'active'},pin=f.device.authorityPin;
  const first=account.openScope(target,pin,f.device.ownerId);
  try{
    const attempts=[account.openScope({...target,resourceId:'another-resource'},pin,f.device.ownerId),
      account.openScope(target,{...pin,signingKey:'another-authority'},f.device.ownerId),
      account.openScope(target,pin,'another-owner')].map(task=>assert.rejects(task,/E2EE_SCOPE_BINDING_MISMATCH/));
    release();await Promise.all([...attempts,first]);assert.equal(calls,1);
  }finally{release();await first.catch(()=>{});account.close();}
});

test('closing the account retires all callers waiting for the first verified scope',async()=>{
  const f=await fixture({kind:'project'});await f.make().refresh();
  const account=new WebPrivateAccount(f.device.ownerId,f.device,f.transport,()=>{}),directory=f.transport.directory;
  let release;const held=new Promise(resolve=>{release=resolve;});
  f.transport.directory=async(...args)=>{await held;return directory(...args);};
  const target={scopeId:f.rootContext.scopeId,kind:'project',resourceId:'scope-resource',state:'active'};
  const tasks=[account.openScope(target,f.device.authorityPin,f.device.ownerId),account.openScope(target,f.device.authorityPin,f.device.ownerId)];
  try{
    const refused=tasks.map(task=>assert.rejects(task,/E2EE_UNLOCK_REQUIRED/));account.close();release();await Promise.all(refused);
    assert.throws(()=>account.shared(target.scopeId,'project',target.resourceId),/E2EE_UNLOCK_REQUIRED/);
  }finally{release();account.close();}
});

test('two readers establish missing authenticated floors atomically and converge after CAS',async()=>{
  const f=await fixture(),client=f.make();await client.refresh();
  await client.prepare('workspace','new-floor',bytes('SAME VERIFIED VERSION'),0);await client.flush('workspace','new-floor');
  for(const [key,row]of f.storage.rows)if(/^(floor:|confirmed:)/.test(row.envelope.context.objectId))f.storage.rows.delete(key);
  let release,arrived=0;const together=new Promise(resolve=>{release=resolve;}),read=f.transport.read;
  f.transport.read=async packet=>{const response=await read(packet);if(packet.command.action==='get'&&packet.command.payload.domain==='workspace'){
    if(++arrived===2)release();await together;
  }return response;};
  try{
    const opened=await Promise.all([client.read('workspace','new-floor'),client.read('workspace','new-floor')]);
    try{for(const result of opened)assert.equal(text(result.bytes),'SAME VERIFIED VERSION');}finally{opened.forEach(result=>result.bytes.fill(0));}
    const floors=[...f.storage.rows.values()].filter(row=>/^(floor:|confirmed:)/.test(row.envelope.context.objectId));
    assert.equal(floors.length,3);assert(floors.every(row=>row.serial===1));
  }finally{release();f.device.lock();}
});

test('an older in-flight read refuses a newer durable floor without overwriting it',async()=>{
  const f=await fixture(),client=f.make();await client.refresh();
  await client.prepare('workspace','changed-during-read',bytes('OLD VERSION'),0);await client.flush('workspace','changed-during-read');
  let release,observed;const held=new Promise(resolve=>{release=resolve;}),arrived=new Promise(resolve=>{observed=resolve;}),read=f.transport.read;
  f.transport.read=async packet=>{const response=await read(packet);if(packet.command.action==='get'&&packet.command.payload.domain==='workspace'){
    observed();await held;
  }return response;};
  const pending=client.read('workspace','changed-during-read');
  try{
    await arrived;await client.prepare('workspace','changed-during-read',bytes('NEW VERSION'),1);await client.flush('workspace','changed-during-read');
    const retained=JSON.stringify([...f.storage.rows]);release();
    await assert.rejects(pending,/E2EE_REMOTE_ROLLBACK/);assert.equal(JSON.stringify([...f.storage.rows]),retained);
  }finally{release();await pending.catch(()=>{});f.device.lock();}
});

test('read checkpoint CAS retries are bounded and preserve all original records',async()=>{
  const f=await fixture(),client=f.make();await client.refresh();
  await client.prepare('workspace','contended-floor',bytes('RETAINED VERSION'),0);await client.flush('workspace','contended-floor');
  for(const [key,row]of f.storage.rows)if(row.envelope.context.objectId.startsWith('floor:'))f.storage.rows.delete(key);
  const original=JSON.stringify([...f.storage.rows]),commit=f.storage.commit.bind(f.storage);let attempts=0;
  f.storage.commit=async(changes,signal)=>{if(changes.some(row=>row.value?.envelope.context.objectId.startsWith('floor:'))){attempts++;throw new Error('E2EE_LOCAL_CONFLICT');}return commit(changes,signal);};
  try{await assert.rejects(client.read('workspace','contended-floor'),/E2EE_LOCAL_CONFLICT/);assert.equal(attempts,4);assert.equal(JSON.stringify([...f.storage.rows]),original);}
  finally{f.device.lock();}
});
test('rotation keeps authentic history readable but rejects new ciphertext forged under an old epoch',async()=>{
  const f=await fixture(),client=f.make();await client.refresh();await client.prepare('workspace','one',bytes('AUTHENTIC BEFORE ROTATION'),0);await client.flush('workspace','one');
  const original=f.server.objects.get('workspace\0one');await f.rotate();await client.refresh();
  assert.equal(text((await client.read('workspace','one')).bytes),'AUTHENTIC BEFORE ROTATION');
  const forged=await sealE2eeEnvelope(await importE2eeRoot(f.raw),f.keys.signing.privateKey,{...original.context,operationId:'forged-old-epoch'},bytes('FORGED LATER'));
  f.server.objects.set('workspace\0one',forged);await assert.rejects(client.read('workspace','one'),/REMOTE_ROLLBACK|UNSEALED_HISTORY/);
});
test('unsent old-epoch draft remains recoverable and requires explicit rebase after rotation',async()=>{
  const f=await fixture(),client=f.make();await client.refresh();await client.prepare('diary','draft',bytes('UNSENT PRIVATE DRAFT'),0);
  await f.rotate();await client.refresh();await assert.rejects(client.flush('diary','draft'),/DRAFT_REBASE_REQUIRED/);
  assert.equal(text(await client.readDraft('diary','draft')),'UNSENT PRIVATE DRAFT');assert.equal(f.server.writes,0);
  assert.equal(await client.rebase('diary','draft',0),'rebased');assert.equal(await client.flush('diary','draft'),1);
  assert.equal(text((await client.read('diary','draft')).bytes),'UNSENT PRIVATE DRAFT');
});
test('signed existence rejects an empty server response on a new local floor',async()=>{
  const f=await fixture(),client=f.make();await client.refresh();await client.prepare('workspace','one',bytes('PRIVATE'),0);await client.flush('workspace','one');
  await f.rotate();await client.refresh();
  for(const [key,value]of f.storage.rows)if(value.envelope.context.objectId.startsWith('floor:'))f.storage.rows.delete(key);
  f.server.objects.delete('workspace\0one');await assert.rejects(client.read('workspace','one'),/REMOTE_ROLLBACK/);
});
test('signed head is a minimum revision for current-epoch reads and saves on a clean local floor',async()=>{
  const f=await fixture(),client=f.make();await client.refresh();
  for(const expected of [0,1]){await client.prepare('workspace','one',bytes(`revision-${expected+1}`),expected);await client.flush('workspace','one');}
  const original=f.server.objects.get('workspace\0one'),newRoot=await f.rotate();await client.refresh();
  for(const [key,value]of f.storage.rows)if(value.envelope.context.objectId.startsWith('floor:'))f.storage.rows.delete(key);
  await assert.rejects(client.prepare('workspace','one',bytes('STALE SAVE'),0),/OBJECT_CONFLICT/);
  const stale=await sealE2eeFile(await importE2eeRoot(newRoot),f.keys.signing.privateKey,
    {...original.context,cryptoEpoch:2,securityEpoch:2,keyId:'root-two',revision:1,operationId:'stale-current-epoch'},bytes('STALE BUT AUTHENTIC'),{filename:'',mediaType:'application/json'});
  f.server.objects.set('workspace\0one',stale.manifest);
  for(const chunk of stale.chunks)f.server.objects.set(`attachment\0${chunk.context.objectId}`,chunk);
  await assert.rejects(client.read('workspace','one'),/REMOTE_ROLLBACK/);
});
test('rebase preserves filename and media type in the durable encrypted job',async()=>{
  const f=await fixture();let client=f.make();await client.refresh();
  await client.prepare('attachment','photo',bytes('SYNTHETIC IMAGE BYTES'),0,{filename:'private-photo.png',mediaType:'image/png'});
  await f.rotate();client=await f.reopen();await client.refresh();await client.rebase('attachment','photo',0);await client.flush('attachment','photo');
  const opened=await client.read('attachment','photo');assert.equal(opened.filename,'private-photo.png');assert.equal(opened.mediaType,'image/png');
  assert.equal(text(opened.bytes),'SYNTHETIC IMAGE BYTES');assert.ok(!JSON.stringify([...f.storage.rows]).includes('private-photo.png'));
});
test('offline unlock opens durable drafts and accepts edits without any network; sync requires explicit refresh',async()=>{
  const f=await fixture();let client=f.make();await client.refresh();await client.prepare('diary','one',bytes('SAVED BEFORE OFFLINE'),0);
  client=await f.reopen();let network=0;
  for(const name of ['directory','read','command'])f.transport[name]=async()=>{network++;throw new Error('SYNTHETIC_OFFLINE');};
  assert.equal(text(await client.readDraft('diary','one')),'SAVED BEFORE OFFLINE');
  await client.hydrateOffline();await client.prepare('diary','two',bytes('NEW OFFLINE DRAFT'),0);
  assert.equal(text(await client.readDraft('diary','two')),'NEW OFFLINE DRAFT');assert.equal(network,0);
  await assert.rejects(client.flush('diary','two'),/REFRESH_REQUIRED/);assert.equal(network,0);
  assert.ok(!JSON.stringify([...f.storage.rows]).includes('OFFLINE DRAFT'));
});
test('editor keeps later offline edits while the first upload awaits a lost ACK, including restart and full disk',async()=>{
  const f=await fixture({crashAfterPut:true});let client=f.make();await client.refresh();
  let editor=new E2eeEditorQueue(f.device,client,f.rootContext.scopeId,'diary','one');
  const first=await editor.stage(bytes('FIRST EDIT'),null,0);await editor.stage(bytes('SECOND EDIT'),first,0);
  await assert.rejects(editor.flush(),/PROCESS_DEATH/);
  let saved=await editor.load();await editor.stage(bytes('THIRD EDIT WHILE PENDING'),saved.serial,0);
  f.storage.fail=true;saved=await editor.load();await assert.rejects(editor.stage(bytes('MUST NOT REPLACE'),saved.serial,0),/DISK_FULL/);f.storage.fail=false;
  client=await f.reopen();await client.hydrateOffline();editor=new E2eeEditorQueue(f.device,client,f.rootContext.scopeId,'diary','one');
  assert.equal(text((await editor.load()).bytes),'THIRD EDIT WHILE PENDING');
  await client.refresh();assert.equal(await editor.flush(),2);
  assert.equal(text((await client.read('diary','one')).bytes),'THIRD EDIT WHILE PENDING');assert.equal((await editor.load()).pending,false);
  assert.ok(!JSON.stringify([...f.storage.rows]).includes('THIRD EDIT'));
});
test('a new edit created during acknowledgement remains queued and a stale second tab cannot overwrite it',async()=>{
  const f=await fixture(),client=f.make();await client.refresh();const editor=new E2eeEditorQueue(f.device,client,f.rootContext.scopeId,'diary','one');
  const oldSerial=await editor.stage(bytes('INITIAL'),null,0),original=f.transport.command;let edited=false;
  f.transport.command=async packet=>{
    const result=await original(packet);
    if(packet.command.action==='put'&&packet.command.payload.envelope.context.domain==='diary'&&!edited){edited=true;const state=await editor.load();await editor.stage(bytes('EDIT DURING ACK'),state.serial,state.remoteRevision);}
    return result;
  };
  assert.equal(await editor.flush(),2);assert.equal(text((await client.read('diary','one')).bytes),'EDIT DURING ACK');
  const secondTab=new E2eeEditorQueue(f.device,client,f.rootContext.scopeId,'diary','one');
  await assert.rejects(secondTab.stage(bytes('STALE TAB'),oldSerial,0),/LOCAL_CONFLICT/);
  assert.equal(text((await secondTab.load()).bytes),'EDIT DURING ACK');
});
test('crash after scope receipt but before editor acknowledgement reconciles locally without another remote write',async()=>{
  const f=await fixture(),client=f.make();await client.refresh();const editor=new E2eeEditorQueue(f.device,client,f.rootContext.scopeId,'diary','one');
  await editor.stage(bytes('PRIVATE FINAL EDIT'),null,0);const commit=f.storage.commit.bind(f.storage);let crashed=false;
  f.storage.commit=async(changes,signal)=>{
    if(f.server.writes===2&&!crashed&&changes.some(change=>change.value?.envelope.context.objectId.startsWith('editor:'))){crashed=true;throw new Error('SYNTHETIC_PROCESS_DEATH');}
    return commit(changes,signal);
  };
  await assert.rejects(editor.flush(),/PROCESS_DEATH/);assert.equal((await client.localJob('diary','one')).complete,true);
  const writes=f.server.writes;assert.equal(await editor.flush(),1);assert.equal(f.server.writes,writes);assert.equal((await editor.load()).pending,false);
});
test('editor does not acknowledge a new edit after durable device keys disappear',async()=>{
  const f=await fixture(),client=f.make();await client.refresh();const editor=new E2eeEditorQueue(f.device,client,f.rootContext.scopeId,'diary','one');
  const serial=await editor.stage(bytes('PRESERVED'),null,0);f.keyStorage.rows.clear();
  await assert.rejects(editor.stage(bytes('NEW UNSAFE EDIT'),serial,0),/DEVICE_KEY_UNAVAILABLE/);assert.equal(text((await editor.load()).bytes),'PRESERVED');
});
test('editor cannot expose plaintext through the async continuation after lock',async()=>{
  const f=await fixture(),client=f.make();await client.refresh();const editor=new E2eeEditorQueue(f.device,client,f.rootContext.scopeId,'diary','one');
  await editor.stage(bytes('PRIVATE LOCK CANARY'),null,0);const check=f.device.vault.assertUnlocked.bind(f.device.vault);let scheduled=false;
  f.device.vault.assertUnlocked=()=>{check();if(!scheduled){scheduled=true;queueMicrotask(()=>f.device.lock());}};
  await assert.rejects(editor.load(),/UNLOCK_REQUIRED/);
});
test('editor acknowledges the actual revision if a second worker completes a rebased job first',async()=>{
  const f=await fixture({crashBeforePut:true}),client=f.make();await client.refresh();const editor=new E2eeEditorQueue(f.device,client,f.rootContext.scopeId,'diary','one');
  await editor.stage(bytes('LOCAL EDIT'),null,0);await assert.rejects(editor.flush(),/PROCESS_DEATH/);
  const context={...f.server.lastPut.command.payload.envelope.context,domain:'diary',objectId:'one',revision:5,operationId:'other-device-head'};
  const remote=await sealE2eeFile(await importE2eeRoot(f.raw),f.keys.signing.privateKey,context,bytes('OTHER DEVICE EDIT'),{filename:'',mediaType:'application/json'});
  f.server.objects.set('diary\0one',remote.manifest);for(const chunk of remote.chunks)f.server.objects.set(`attachment\0${chunk.context.objectId}`,chunk);
  const rebase=client.rebase.bind(client);client.rebase=async(...args)=>{
    await rebase(...args);const job=await client.localJob('diary','one');await client.flush('diary','one',job.originId);return rebase(...args);
  };
  assert.equal(await editor.rebasePending(5),'already-confirmed');const saved=await editor.load();assert.equal(saved.remoteRevision,6);assert.equal(saved.pending,false);
  await editor.stage(bytes('NEXT EDIT'),saved.serial,6);
});
test('editor rejects a scope or device mismatch before accepting any personal text',async()=>{
  const f=await fixture(),client=f.make();
  assert.throws(()=>new E2eeEditorQueue(f.device,client,'project:wrong-scope','mindmap','one'),/SCOPE_BINDING_MISMATCH/);
  assert.throws(()=>new E2eeEditorQueue({vault:f.device.vault,ensureDurableKeys:()=>Promise.resolve()},client,f.rootContext.scopeId,'mindmap','one'),/SCOPE_BINDING_MISMATCH/);
  assert.equal(f.storage.rows.size,0);assert.equal(f.server.writes,0);
});
for(const dirty of [false,true])test(`editor reconciles a verified update from another device while retaining old snapshots (dirty: ${dirty})`,async()=>{
  const f=await fixture(),client=f.make();await client.refresh();const editor=new E2eeEditorQueue(f.device,client,f.rootContext.scopeId,'diary','one');
  await editor.stage(bytes('INITIAL'),null,0);await editor.flush();let saved=await editor.load();
  if(dirty){await editor.stage(bytes('UNSENT LOCAL'),saved.serial,1);saved=await editor.load();}
  await client.prepare('diary','one',bytes('REMOTE UPDATE'),1);await client.flush('diary','one');await client.read('diary','one');
  if(dirty)await assert.rejects(editor.flush(),/OBJECT_CONFLICT/);
  saved=await editor.load(); // A failed flush still durably records its upload origin.
  await assert.rejects(editor.reconcile(bytes('UNVERIFIED'),saved.serial,3),/VERIFIED_REMOTE_REQUIRED/);
  const retained=f.storage.rows.size;
  await editor.reconcile(bytes(dirty?'MERGED LOCAL AND REMOTE':'REMOTE UPDATE'),saved.serial,2,{filename:'',mediaType:'application/json'},dirty?'merge':'cache');
  assert.ok(f.storage.rows.size>retained);saved=await editor.load();assert.equal(saved.remoteRevision,2);assert.equal(saved.pending,dirty);
  if(dirty){assert.equal(await editor.flush(),3);assert.equal(text((await client.read('diary','one')).bytes),'MERGED LOCAL AND REMOTE');}
  else {await editor.stage(bytes('NEXT EDIT'),saved.serial,2);assert.equal(await editor.flush(),3);}
});
test('reconciliation after lost editor ACK preserves a newer verified remote base while consuming the older receipt',async()=>{
  const f=await fixture(),client=f.make();await client.refresh();const editor=new E2eeEditorQueue(f.device,client,f.rootContext.scopeId,'diary','one');
  await editor.stage(bytes('LOCAL A'),null,0);const commit=f.storage.commit.bind(f.storage);let crashed=false;
  f.storage.commit=async(changes,signal)=>{
    if(f.server.writes===2&&!crashed&&changes.some(change=>change.value?.envelope.context.objectId.startsWith('editor:'))){crashed=true;throw new Error('SYNTHETIC_PROCESS_DEATH');}
    return commit(changes,signal);
  };
  await assert.rejects(editor.flush(),/PROCESS_DEATH/);assert.equal((await client.localJob('diary','one')).complete,true);
  const original=f.server.objects.get('diary\0one'),remote=await sealE2eeFile(await importE2eeRoot(f.raw),f.keys.signing.privateKey,
    {...original.context,revision:2,operationId:'remote-after-crash'},bytes('REMOTE B'),{filename:'',mediaType:'application/json'});
  f.server.objects.set('diary\0one',remote.manifest);for(const chunk of remote.chunks)f.server.objects.set(`attachment\0${chunk.context.objectId}`,chunk);
  await client.read('diary','one');const saved=await editor.load();await editor.reconcile(bytes('MERGED A AND B'),saved.serial,2);
  assert.equal(await editor.flush(),3);assert.equal((await editor.load()).remoteRevision,3);assert.equal(text((await client.read('diary','one')).bytes),'MERGED A AND B');
});
for(const manifestAccepted of [false,true])test(`rebase resolves lost ACK before rotation (manifest accepted: ${manifestAccepted})`,async()=>{
  const f=await fixture({crashAfterPut:true,crashAtWrite:manifestAccepted?2:1});let client=f.make();await client.refresh();
  await client.prepare('workspace','one',bytes('DURABLE PRIVATE EDIT'),0);await assert.rejects(client.flush('workspace','one'),/PROCESS_DEATH/);
  await f.rotate();client=await f.reopen();await client.refresh();
  assert.equal(await client.rebase('workspace','one',0),manifestAccepted?'already-confirmed':'rebased');
  if(!manifestAccepted)await client.flush('workspace','one');
  assert.equal(text((await client.read('workspace','one')).bytes),'DURABLE PRIVATE EDIT');
});
test('durable cancel tombstone blocks a delayed original put; crash during cancel preserves the draft',async()=>{
  const f=await fixture({crashBeforePut:true,crashAfterCancel:true});let client=f.make();await client.refresh();
  await client.prepare('diary','one',bytes('PRESERVED DURING REBASE'),0);await assert.rejects(client.flush('diary','one'),/PROCESS_DEATH/);
  const delayed=f.server.lastPut;await f.rotate();await client.refresh();await assert.rejects(client.rebase('diary','one',0),/PROCESS_DEATH/);
  client=await f.reopen();await client.refresh();assert.equal(await client.rebase('diary','one',0),'rebased');
  assert.deepEqual(await f.transport.command(delayed),{cancelled:true});assert.equal(f.server.writes,0);
  await client.flush('diary','one');assert.equal(text((await client.read('diary','one')).bytes),'PRESERVED DURING REBASE');
});

test('parameterless product reads send a signed versioned payload without weakening the command codec',async()=>{
  const f=await fixture(),client=f.make(),seen=[];
  const methods=[['readTransitionCandidates','resource-transition-candidates'],['readProductContext','product-context'],
    ['readStoicheionState','stoicheion-state'],['readAdvicePolicy','advice-policy'],['sharedReadHistory','shared-read-history']];
  const original=f.transport.read.bind(f.transport);
  f.transport.read=async packet=>{
    const command=await verifyE2eeCommand(packet,f.keys.signing.publicKey);
    if(!methods.some(([,action])=>command.action===action))return original(packet);
    assert.deepEqual(command.payload,{protocol:1});seen.push(command.action);
    const base={checkpointHash:command.checkpointHash,directoryRevision:command.expectedRevision};
    return command.action==='shared-read-history'?{...base,history:{ownerId:command.ownerId,readFlags:{},watching:{}}}:base;
  };
  try{await client.refresh();for(const [method]of methods)await client[method]();
    assert.deepEqual(seen,methods.map(([,action])=>action));assert.equal(f.server.writes,0);
  }finally{f.device.lock();}
});

test('bootstrap discovery signs an initial null cursor and every supported nonnegative part index',async()=>{
  const f=await fixture(),client=f.make(),seen=[],original=f.transport.read.bind(f.transport);
  f.transport.read=async packet=>{
    const command=await verifyE2eeCommand(packet,f.keys.signing.publicKey);
    if(command.action!=='product-bootstrap-state')return original(packet);
    seen.push(command.payload.afterPart);
    return{checkpointHash:command.checkpointHash,directoryRevision:command.expectedRevision,bootstrap:null,part:null};
  };
  try{
    await client.refresh();await client.readBootstrapState();for(const part of [-1,0,255,256,4095])await client.readBootstrapState(part);
    assert.deepEqual(seen,[null,null,0,255,256,4095]);
    for(const part of [-2,4096,1.5])await assert.rejects(client.readBootstrapState(part),/E2EE_INVALID_LIMIT/);
    assert.equal(f.server.writes,0);
  }finally{f.device.lock();}
});

test('template origins are returned only for the exact template, library, space and directory checkpoint',async()=>{
  const f=await fixture({kind:'project'}),client=f.make(),library='scope-resource';
  const original=f.transport.read.bind(f.transport);
  const sources={templateId:'template',projectId:library,spaceId:'space',sourceProjectIds:['a','b']};
  let responseSources=sources,stale=false;
  f.transport.read=async packet=>{
    const command=await verifyE2eeCommand(packet,f.keys.signing.publicKey);
    if(command.action!=='product-context')return original(packet);
    assert.deepEqual(command.payload,{protocol:3,templateId:'template'});
    return {checkpointHash:command.checkpointHash,directoryRevision:command.expectedRevision+(stale?1:0),templateSources:responseSources};
  };
  try{
    await client.refresh();
    assert.deepEqual(await client.readProductTemplateSources('template',library,'space'),['a','b']);
    await assert.rejects(client.readProductTemplateSources('template','other-library','space'),/E2EE_SCOPE_BINDING_MISMATCH/);
    await assert.rejects(client.readProductTemplateSources('template',library,'other-space'),/E2EE_SCOPE_BINDING_MISMATCH/);
    for(const sourceProjectIds of [['b','a'],['a','a'],Array.from({length:51},(_,index)=>'source-'+index)]){
      responseSources={...sources,sourceProjectIds};
      await assert.rejects(client.readProductTemplateSources('template',library,'space'),/E2EE_SHARED_DOMAIN_INVALID/);
    }
    responseSources=sources;stale=true;
    await assert.rejects(client.readProductTemplateSources('template',library,'space'),/E2EE_DIRECTORY_CONFLICT/);
    assert.equal(f.server.writes,0);
  }finally{f.device.lock();}
});

test('one checkpoint-bound batch opens separately stored protected templates in request order',async()=>{
  const f=await fixture({kind:'project'}),client=f.make(),projectId='scope-resource',spaceId='space';
  const requireCurrent=()=>f.device.requireOpen();
  const transportRead=f.transport.read;
  const lineages=[],entries=[],content=[];
  let batchReads=0,fileReads=0,reverse=false;
  f.transport.read=async packet=>{
    const command=await verifyE2eeCommand(packet,f.keys.signing.publicKey);
    if(command.action!=='product-context'){
      if(command.action==='get')fileReads++;
      return transportRead(packet);
    }
    batchReads++;
    assert.deepEqual(command.payload,{protocol:4,templateIds:entries.map(entry=>entry.templateId)});
    return{checkpointHash:command.checkpointHash,directoryRevision:command.expectedRevision,
      templateSources:reverse?lineages.toReversed():lineages};
  };
  try{
    const directory=await client.refresh();
    const source={...directory,resourceId:'source'};
    for(const templateId of ['second','first']){
      const lineage={templateId,projectId,spaceId,sourceProjectIds:['source']},scopeId='template:'+templateId;
      const revision=templateId==='second'?2:1;
      const context={cryptoProtocol:1,suite:E2EE_SUITE,ownerId:directory.ownerId,scopeId,domain:'shared-project',
        objectId:scopeId,schemaVersion:1,dataGeneration:1,writerProtocol:9,cryptoEpoch:revision,securityEpoch:1,
        revision,keyId:'protected-'+templateId,deviceId:f.device.deviceId,operationId:'seal-'+templateId};
      const body={title:templateId,manifest:sharedPublicTemplateStarters('en')[1].manifest,notices:[]};
      const record=await sealProtectedTemplateRecord({lineage,context,content:body,libraryDirectory:directory,
        sourceDirectories:[source],signingKey:f.keys.signing.privateKey,requireCurrent});
      const {reference,bytes}=await encodeProtectedTemplatePayload(record,'protected-template:'+templateId);
      try{
        const outer=await sealE2eeFile(await importE2eeRoot(f.raw),f.keys.signing.privateKey,
          {...context,scopeId:directory.scopeId,objectId:reference.objectId,keyId:directory.keyId,revision:1,cryptoEpoch:1},
          bytes,{filename:'',mediaType:'application/json'});
        for(const envelope of [outer.manifest,...outer.chunks])f.server.objects.set(envelope.context.domain+'\0'+envelope.context.objectId,envelope);
      }finally{bytes.fill(0);}
      content.push(body); lineages.push(lineage); entries.push({templateId,revision,record:reference});
    }
    assert.deepEqual(await client.openProductProtectedTemplates(entries,projectId,spaceId),content);
    assert.equal(batchReads,1);
    const reads=fileReads;
    await assert.rejects(client.openProductProtectedTemplates([{...entries[0],revision:1}],projectId,spaceId),
      /E2EE_TEMPLATE_SOURCE_CONTEXT_MISMATCH/);
    assert.equal(batchReads,1);
    assert.equal(fileReads,reads);
    reverse=true;
    await assert.rejects(client.openProductProtectedTemplates(entries,projectId,spaceId),/E2EE_SCOPE_BINDING_MISMATCH/);
    assert.equal(fileReads,reads);
    assert.equal(f.server.writes,0);
  }finally{f.device.lock();}
});

test('ordinary audit reading follows the owner-signed replacement after a cold directory read',async()=>{
 const f=await fixture({kind:'project'}),client=f.make();
 try{
  const directory=await client.refresh(),projectId=directory.resourceId,spaceId='space',templateId='template-audit-owner',eventId='reviewed-event';
  const hash='A'.repeat(43),lineage={templateId,projectId,spaceId,sourceProjectIds:['source']},details={objectTitle:'Synthetic retained activity'};
  const prepare=async revision=>{
   const context={...f.rootContext,ownerId:directory.ownerId,scopeId:'template:'+templateId,domain:'shared-project',
    objectId:'template-audit:'+eventId,cryptoProtocol:1,suite:E2EE_SUITE,schemaVersion:1,dataGeneration:1,writerProtocol:9,
    securityEpoch:1,cryptoEpoch:revision,revision,keyId:'audit-root-'+revision,deviceId:f.device.deviceId,operationId:'audit-revision-'+revision};
   delete context.recipientId;
   const record=await sealProtectedTemplateAudit({lineage,eventId,context,details,libraryDirectory:directory,
    sourceDirectories:[{...directory,resourceId:'source'}],signingKey:f.keys.signing.privateKey,requireCurrent:()=>f.device.requireOpen()});
   const {reference,bytes}=await encodeProtectedTemplatePayload(record,'protected-template:event-'+revision);
   try{await client.prepare('shared-project',reference.objectId,bytes,0);await client.flush('shared-project',reference.objectId);}
   finally{bytes.fill(0);}
   return reference;
  };
  const initial=await prepare(1),latest=await prepare(2);
  const coords=({objectId,size,sha256,revision=1})=>({objectId,size,sha256,revision});
  const proof={format:'genesis-protected-template-rekey-proof-v1',templateId,eventId,previous:coords(initial),successor:coords(latest),rosterHash:hash};
  proof.fingerprint=membershipAtomicDigest(proof);
  const object=await client.objectReference('shared-project',latest.objectId);
  const upload={scopeId:directory.scopeId,objectId:latest.objectId,revision:1,payloadHash:object.payloadHash};
  const anchor={scopeId:directory.scopeId,projectId,ownerId:directory.ownerId,generation:directory.generation,
   directoryRevision:directory.checkpoint.revision,checkpointHash:directory.checkpoint.hash};
  const replacement={proof,upload,operation:null};
  const publication=await client.prepareMembershipTemplatePublication({intentId:'audit-review',planHash:hash,rosterChangesHash:hash,reviewFingerprint:hash},replacement,anchor,hash);
  const read=f.transport.read,reads=[];
  f.transport.read=async packet=>{
   const command=packet.command,checkpointHash=command.checkpointHash,directoryRevision=command.expectedRevision;
   if(command.action==='product-context')return{checkpointHash,directoryRevision,templateSources:[lineage]};
   if(command.action==='template-audit-publications')return{checkpointHash,directoryRevision,templateId,eventId,replacements:[{...replacement,publication}],next:null};
   if(command.action==='get')reads.push(command.payload.objectId);
   return read(packet);
  };
  (await f.rotate(membershipTemplateRotationHash(hash,hash))).fill(0);
  const cold=await f.reopen();
  await cold.refresh();
  assert.deepEqual(await cold.openProductProtectedTemplates([{templateId,eventId,revision:1,record:initial}],projectId,spaceId),[details]);
  assert(reads.includes(latest.objectId));
  assert(!reads.includes(initial.objectId));
 }finally{f.device.lock();f.raw.fill(0);}
});
