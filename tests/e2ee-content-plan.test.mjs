import assert from 'node:assert/strict';
import test from 'node:test';
import {readFile} from 'node:fs/promises';
import {ProtectedMigrationContentPlan,openMigrationContentPlan,inspectMigrationContentPlanAttempt,retainedMigrationPlanValues,migrationPlanCapacity,verifyMigrationContentPlanReadback} from '../app/e2ee/content-plan.ts';
import {UnlockedE2eeVault} from '../app/e2ee/storage.ts';
import {freshSecret,generateDeviceKeys} from '../app/e2ee/keys.ts';
import {E2EE_SUITE,encodeE2eeBytes,importE2eeRoot} from '../app/e2ee/envelope.ts';
import {E2EE_CHUNK_BYTES,openE2eeFileStream} from '../app/e2ee/files.ts';
import {openMigrationLocalContent} from '../app/e2ee/migration-local.ts';
import {requiredPrivatePaths} from '../app/e2ee/migration-sources.ts';
import {parseE2eeContentPlanJson,parseE2eeFileManifestJson} from '../app/e2ee/file-manifest-json.ts';

class Memory {
 rows=new Map();writes=0;beforeCommit;
 async get(key){return structuredClone(this.rows.get(key)??null);}
 async list(prefix){return [...this.rows.keys()].filter(key=>key.startsWith(prefix));}
 async commit(changes,signal){
  await this.beforeCommit?.(changes);if(signal?.aborted)throw new Error('E2EE_UNLOCK_REQUIRED');
  for(const row of changes)assert.equal(this.rows.get(row.key)?.serial??null,row.expected);
  const next=new Map(this.rows);for(const row of changes)if(row.value===null)next.delete(row.key);else next.set(row.key,structuredClone(row.value));this.rows=next;this.writes++;
 }
}
const digest=async bytes=>encodeE2eeBytes(new Uint8Array(await crypto.subtle.digest('SHA-256',bytes)));
function source(bytes,late){return(async function*(){try{for(let at=0;at<bytes.length;at+=65536){const part=bytes.slice(at,at+65536);try{yield part;}finally{part.fill(0);}}if(late)throw new Error(late);}finally{/* Source retains its own original. */}})();}
async function fixture(kind='personal'){
 const storage=new Memory(),keys=await generateDeviceKeys(),raw=freshSecret(),root=await importE2eeRoot(raw);raw.fill(0);
 const vault=new UnlockedE2eeVault(storage,{ownerId:'actor-owner',scopeId:'device:content-plan',deviceId:'plan-device',generation:1,cryptoEpoch:1,securityEpoch:1,keyId:'local-root',
  signingKey:keys.signing.privateKey,roots:new Map([['local-root',root]]),trustedSigner:id=>id==='plan-device'?keys.signing.publicKey:undefined});
 const context={cryptoProtocol:1,suite:E2EE_SUITE,ownerId:'content-owner',scopeId:kind+':content-plan',domain:'workspace',objectId:'plan-context',schemaVersion:1,
  dataGeneration:2,writerProtocol:9,cryptoEpoch:1,securityEpoch:1,revision:1,keyId:'content-root',deviceId:'plan-device',operationId:crypto.randomUUID()};
 let live=true,sourceComplete=true;
 const options={vault,root,signingKey:keys.signing.privateKey,signer:keys.signing.publicKey,context,target:{ownerId:context.ownerId,scopeId:context.scopeId,kind},
  migrationId:crypto.randomUUID(),sourceHash:await digest(new Uint8Array([7])),paths:requiredPrivatePaths(kind).map(path=>path.id),
  capacity:{maximumBytes:128*1024*1024,maximumEnvelopes:8000,maximumLocalParts:8000},admit:async()=>{},ensureDurableKeys:async()=>{},
  assertCurrent:()=>{if(!live)throw new Error('E2EE_ACCOUNT_CHANGED');},assertSourceComplete:async()=>{if(!sourceComplete)throw new Error('E2EE_SOURCE_STAGE_EOF_REQUIRED');}};
 const coverage=options.paths.map(domain=>({domain,complete:true}));
 return{storage,vault,root,keys,options,coverage,retire:()=>{live=false;},incomplete:()=>{sourceComplete=false;}};
}
const record=(bytes,objectId='record',placement='remote')=>({placement,domain:'workspace',objectId,size:bytes.length,source:source(bytes),filename:'\ufeff\ud800-\udfff-α',mediaType:'application/json'});
const reopen=(f,reference)=>openMigrationContentPlan({...f.options,reference});
const inspect=(f,attemptId,reference=null)=>inspectMigrationContentPlanAttempt({...f.options,attemptId,reference});
async function envelope(vault,id){const row=await vault.read('outbox',id);assert.ok(row);try{return JSON.parse(new TextDecoder().decode(row.value));}finally{row.value.fill(0);}}

test('reserved plan discovery authenticates missing partial and complete roles without changing retained rows',async()=>{
 const f=await fixture(),attemptId=crypto.randomUUID();assert.equal((await inspect(f,attemptId)).phase,'missing');
 const stage=await ProtectedMigrationContentPlan.create({...f.options,attemptId});assert.equal(stage.attemptId,attemptId);
 const before=structuredClone(f.storage.rows),empty=await inspect(f,attemptId);assert.equal(empty.phase,'writing');assert.equal(empty.records,1);assert.deepEqual(f.storage.rows,before);
 await stage.append('personal.local-work',record(new Uint8Array([3,4]),'local','local'));
 const partial=await inspect(f,attemptId);assert.equal(partial.phase,'writing');assert.equal(partial.records,2);assert.ok(partial.bytes>2);
 const reference=await stage.finish(f.coverage),saved=structuredClone(f.storage.rows),complete=await inspect(f,attemptId,reference);
 assert.equal(complete.phase,'complete');assert.deepEqual(complete.reference,reference);assert.equal(complete.records,3);assert.deepEqual(f.storage.rows,saved);
 await assert.rejects(inspect(f,attemptId,{...reference,manifestHash:await digest(new Uint8Array([0]))}),/CORRUPT_CONTENT_PLAN/);
});

test('interrupted encrypted remote and local prefixes stay discoverable but cannot provide a complete plan',async()=>{
 for(const placement of ['remote','local']){
  const f=await fixture(),stage=await ProtectedMigrationContentPlan.create(f.options),value=new Uint8Array(E2EE_CHUNK_BYTES*2+1).fill(8);
  await assert.rejects(stage.append('personal.workspace',{...record(value,'partial',placement),source:source(value,'SYNTHETIC_LOST_SOURCE_EOF')}),/LOST_SOURCE_EOF/);
  const saved=structuredClone(f.storage.rows),found=await inspect(f,stage.attemptId);assert.equal(found.phase,'writing');assert.ok(found.records>=3);assert.equal(found.reference,null);assert.deepEqual(f.storage.rows,saved);
  await assert.rejects(inspect(f,stage.attemptId,{attemptId:stage.attemptId,manifestHash:await digest(value)}));value.fill(0);
 }
});

test('missing journal never legitimizes orphan outputs and partial roles reject wrong source or extra records',async()=>{
 for(const mode of ['orphan','extra','source','serial']){
  const f=await fixture(),stage=await ProtectedMigrationContentPlan.create(f.options);await stage.append('personal.workspace',record(new Uint8Array([1,2])));
  if(mode==='orphan')f.storage.rows.delete([...f.storage.rows.keys()].find(key=>key.endsWith(`content-plan:${stage.attemptId}:journal`)));
  if(mode==='extra')await f.vault.write([{domain:'outbox',objectId:stage.attemptId+':unknown',value:new Uint8Array([9]),expected:null}]);
  if(mode==='serial'){const key=[...f.storage.rows.keys()].find(key=>key.endsWith(stage.attemptId+':upload:0'));f.storage.rows.get(key).serial++;}
  const saved=structuredClone(f.storage.rows);
  await assert.rejects(inspectMigrationContentPlanAttempt({...f.options,sourceHash:mode==='source'?await digest(new Uint8Array([8])):f.options.sourceHash,attemptId:stage.attemptId,reference:null}));
  assert.deepEqual(f.storage.rows,saved);
 }
});

test('content plan encrypts records as bounded streams and publishes only after complete remote/local readback',async()=>{
 const f=await fixture(),stage=await ProtectedMigrationContentPlan.create(f.options),bytes=new Uint8Array(E2EE_CHUNK_BYTES*3+17);for(let i=0;i<bytes.length;i++)bytes[i]=(i*37)&255;
 await stage.append('personal.workspace',record(bytes));const local=new Uint8Array([9,8,7]);await stage.append('personal.local-work',record(local,'local-record','local'));
 const ref=await stage.finish(f.coverage),writes=f.storage.writes,opened=await reopen(f,ref);
 assert.equal(f.storage.writes,writes);assert.equal(opened.attemptId,ref.attemptId);assert.equal(opened.plan.length,5);assert.equal(opened.logical.length,1);assert.equal(opened.local.length,1);
 assert.equal(opened.logical[0].plaintextHash,await digest(bytes));assert.ok(Object.isFrozen(opened)&&Object.isFrozen(opened.plan));
 const manifest=await envelope(f.vault,opened.logical[0].manifestRecordId),lookup=new Map(opened.plan.map(row=>[row.objectId,row.recordId]));let at=0,borrowed;
 const metadata=await openE2eeFileStream({root:f.root,signer:f.keys.signing.publicKey,expectedContext:manifest.context,manifestEnvelope:manifest,
  fetchChunk:id=>envelope(f.vault,lookup.get(id)),assertCurrent:f.options.assertCurrent,writeQuarantinedPlaintext:async part=>{assert.deepEqual(part,bytes.subarray(at,at+part.length));at+=part.length;borrowed=part;}});
 assert.equal(at,bytes.length);assert.equal(metadata.filename,'\ufeff\ud800-\udfff-α');assert.ok(borrowed.every(value=>value===0));
 const saved=await openMigrationLocalContent(f.vault,opened.local[0]);try{assert.deepEqual(saved.bytes,local);}finally{saved.bytes.fill(0);}
 bytes.fill(0);local.fill(0);
});
test('late source authentication failure preserves inert encrypted prefixes and never returns a complete plan',async()=>{
 const f=await fixture(),stage=await ProtectedMigrationContentPlan.create(f.options),bytes=new Uint8Array(E2EE_CHUNK_BYTES+1).fill(31);
 await assert.rejects(stage.append('personal.workspace',{...record(bytes),source:source(bytes,'E2EE_OLD_TAG_INVALID')}),/OLD_TAG_INVALID/);
 assert.ok(f.storage.rows.size>1);await assert.rejects(stage.finish(f.coverage),/E2EE_/);assert.ok(bytes.every(value=>value===31));bytes.fill(0);
});
test('paged local manifests survive a lost commit response and reject a missing authenticated page',async()=>{
 const f=await fixture(),stage=await ProtectedMigrationContentPlan.create({...f.options,capacity:{...f.options.capacity,pagedManifest:true,pagedJournal:true}});
 const original=new Uint8Array([9,8,7]);
 for(let index=0;index<72;index++){
  await stage.append('personal.local-work',{...record(original,'entry-'+index,'local'),filename:'Ж'.repeat(480)});
 }
 const commit=f.storage.commit.bind(f.storage);
 f.storage.commit=async(changes,...rest)=>{
  await commit(changes,...rest);
  if(changes.some(row=>row.key.endsWith(':manifest:1')))throw new Error('SYNTHETIC_REPLY_LOST');
 };
 await assert.rejects(stage.finish(f.coverage),/SYNTHETIC_REPLY_LOST/);
 f.storage.commit=commit;
 const found=await inspect(f,stage.attemptId);
 assert.equal(found.phase,'complete');assert.equal((await reopen(f,found.reference)).local.length,72);
 assert.deepEqual(original,new Uint8Array([9,8,7]));
 const page=[...f.storage.rows.keys()].find(key=>key.endsWith(':manifest:1'));assert.ok(page);
 const saved=f.storage.rows.get(page);f.storage.rows.delete(page);
 await assert.rejects(reopen(f,found.reference),/E2EE_/);
 await assert.rejects(inspect(f,stage.attemptId,found.reference),/E2EE_/);
 f.storage.rows.set(page,saved);
 assert.equal((await inspect(f,stage.attemptId,found.reference)).reference.manifestHash,found.reference.manifestHash);
 const journalPage=[...f.storage.rows.keys()].find(key=>key.endsWith(':journal:local:0'));assert.ok(journalPage);
 f.storage.rows.delete(journalPage);await assert.rejects(reopen(f,found.reference),/E2EE_/);
});

test('a journal page and the encrypted outbox prefix share one CAS across either side of lost delivery',async()=>{
 for(const side of ['before','after']){
  const f=await fixture('project'),stage=await ProtectedMigrationContentPlan.create({...f.options,capacity:{...f.options.capacity,pagedJournal:true}});
  const comment=i=>({domain:'shared-comment',placement:'remote',objectId:'comment-'+i,size:1,source:source(new Uint8Array([i]))});
  for(let i=0;i<63;i++)await stage.append('project.content',comment(i));
  const commit=f.storage.commit.bind(f.storage);
  f.storage.commit=async(changes,...rest)=>{
   const boundary=changes.some(row=>row.key.endsWith(':journal:plan:0'));
   if(boundary){
    assert.ok(changes.some(row=>row.key.endsWith(':journal')));assert.ok(changes.some(row=>row.key.endsWith(':upload:63')));
    if(side==='before')throw new Error('SYNTHETIC_REPLY_LOST');
   }
   await commit(changes,...rest);
   if(boundary)throw new Error('SYNTHETIC_REPLY_LOST');
  };
  await assert.rejects(stage.append('project.content',comment(63)),/SYNTHETIC_REPLY_LOST/);f.storage.commit=commit;
  const found=await inspect(f,stage.attemptId);assert.equal(found.phase,'writing');assert.equal(found.reference,null);
  assert.equal(found.metadataIds.filter(id=>id.endsWith(':journal:plan:0')).length,side==='after'?1:0);
  assert.equal((await f.vault.listLocal('outbox',stage.attemptId+':')).length,side==='after'?64:63);
  const retained=await retainedMigrationPlanValues({...f.options,attemptId:stage.attemptId,reference:null});
  assert.equal(retained.logical.length,63);assert.equal(retained.plan.length,63);
  if(side==='after'){
   const pageKey=[...f.storage.rows.keys()].find(key=>key.endsWith(':journal:plan:0'));
   f.storage.rows.delete(pageKey);await assert.rejects(inspect(f,stage.attemptId),/E2EE_/);
  }
 }
});

test('completed remote pages survive close and account for every retained row without admitting an extra page',async()=>{
 const f=await fixture('project'),stage=await ProtectedMigrationContentPlan.create({...f.options,capacity:{...f.options.capacity,pagedJournal:true}});
 for(let i=0;i<65;i++)await stage.append('project.content',{domain:'shared-comment',placement:'remote',objectId:'comment-'+i,size:1,source:source(new Uint8Array([i]))});
 const binding={...f.options,attemptId:stage.attemptId,reference:null};
 const writing=await inspect(f,stage.attemptId);assert.equal(writing.phase,'writing');assert.equal(writing.metadataIds.length,3);
 assert.equal((await retainedMigrationPlanValues(binding)).logical.length,65);
 const reference=await stage.finish(f.coverage),opened=await reopen(f,reference);assert.equal(opened.logical.length,65);
 assert.ok((await inspect(f,stage.attemptId,reference)).metadataIds.some(id=>id.endsWith(':journal:logical:0')));
 await f.vault.write([{domain:'local-snapshot',objectId:'content-plan:'+stage.attemptId+':journal:logical:1',value:new TextEncoder().encode('{"rows":[]}'),expected:null}]);
 await assert.rejects(reopen(f,reference),/E2EE_/);
});

if(process.env.GENESIS_QA_LARGE_INITIAL_GUARD==='1')test('full initial envelope budget preserves eight thousand actual encrypted comments on refusal',async t=>{
 const f=await fixture('project'),start=performance.now(),stage=await ProtectedMigrationContentPlan.create({...f.options,capacity:{...f.options.capacity,pagedJournal:true}});
 const original=new Uint8Array([9,8,7]),baseline='large-initial-source';
 await f.vault.write([{domain:'local-snapshot',objectId:baseline,value:original,expected:null}]);
 const append=i=>stage.append('project.content',{domain:'shared-comment',placement:'remote',objectId:'comment-'+i,size:1,source:source(new Uint8Array([i%251]))});
 for(let i=0;i<8000;i++){
  await append(i);
  if((i+1)%1000===0)process.stderr.write('Local encrypted comments recorded: '+(i+1)+'\n');
 }
 const writeMs=Math.round(performance.now()-start);
 await assert.rejects(append(8000),/E2EE_CONTENT_PLAN_CAPACITY/);
 await assert.rejects(stage.finish(f.coverage),/E2EE_CONTENT_PLAN_CLOSED/);
 const found=await inspect(f,stage.attemptId);assert.equal(found.phase,'writing');assert.equal(found.reference,null);
 assert.equal(found.metadataIds.length,251);assert.equal(found.records,8251);
 const retained=await retainedMigrationPlanValues({...f.options,attemptId:stage.attemptId,reference:null});
 assert.equal(retained.plan.length,8000);assert.equal(retained.logical.length,8000);
 for(const i of [0,7999])assert.equal(retained.logical[i].plaintextHash,await digest(new Uint8Array([i%251])));
 const kept=await f.vault.read('local-snapshot',baseline);try{assert.deepEqual(kept.value,original);}finally{kept.value.fill(0);}
 t.diagnostic(JSON.stringify({plannedRemoteEnvelopes:8000,refusedOrdinal:8001,immutableJournalPages:250,phase:found.phase,metadataBytes:found.metadataBytes,
  retainedRows:found.records,originalVerified:true,writeMs,totalMs:Math.round(performance.now()-start),peakRssKiB:process.resourceUsage().maxRSS,transport:'none, encrypted component quarantine'}));
});

test('a failed paged local publication leaves the writing journal and original accessible',async()=>{
 const f=await fixture(),stage=await ProtectedMigrationContentPlan.create({...f.options,capacity:{...f.options.capacity,pagedManifest:true}});
 const bytes=new Uint8Array([5,4,3]);await stage.append('personal.local-work',record(bytes,'pending-local','local'));
 const before=structuredClone(f.storage.rows);f.storage.beforeCommit=async changes=>{
  if(changes.some(row=>row.key.endsWith(':manifest:0')))throw new Error('E2EE_STORAGE_CAPACITY');
 };
 await assert.rejects(stage.finish(f.coverage),/E2EE_STORAGE_CAPACITY/);
 assert.deepEqual(f.storage.rows,before);
 assert.equal((await inspect(f,stage.attemptId)).phase,'writing');
 assert.deepEqual(bytes,new Uint8Array([5,4,3]));
});

if(process.env.GENESIS_QA_SCOPED_LARGE_PLAN==='1')test('an opted-in scoped plan publishes and reopens ten thousand and one encrypted comments',async t=>{
 const f=await fixture('project'),start=performance.now();
 const plan=await ProtectedMigrationContentPlan.create({...f.options,capacity:migrationPlanCapacity(f.options.capacity.maximumBytes,true)});
 const count=10001;
 for(let i=0;i<count;i++){
  await plan.append('project.content',{domain:'shared-comment',placement:'remote',objectId:'comment-'+i,size:1,source:source(Uint8Array.of(i%251))});
  if((i+1)%1000===0)process.stderr.write('Local encrypted comments recorded: '+(i+1)+'\n');
 }
 const writeMs=Math.round(performance.now()-start),reference=await plan.finish(f.coverage);
 const publishedMs=Math.round(performance.now()-start);plan.close();
 const manifest=await reopen(f,reference);
 assert.equal(manifest.plan.length,count);assert.equal(manifest.logical.length,count);assert.equal(manifest.local.length,0);
 for(const i of [0,63,64,9999,10000]){
  assert.equal(manifest.logical[i].objectId,'comment-'+i);
  assert.equal(manifest.logical[i].plaintextHash,await digest(Uint8Array.of(i%251)));
 }
 let walks=0,mode='valid';
 const port={
  async forEachEnvelope(consume,maximum){
   assert.equal(maximum,count);walks++;
   for(const [index,item] of manifest.plan.entries()){
    const value=await envelope(f.vault,item.recordId);
    if(walks===2&&index===0){
     if(mode==='signature')value.signature=(value.signature[0]==='A'?'B':'A')+value.signature.slice(1);
     if(mode==='retire')f.retire();
    }
    await consume(value);
   }
   return count;
  },
  async getEnvelope(){assert.fail('Large plans must not do per-object reads');}
 };
 const verify=()=>verifyMigrationContentPlanReadback({...f.options,reference},port);
 const receipt=await verify();assert.equal(receipt.envelopes,count);assert.equal(receipt.remoteRecords,count);assert.equal(walks,2);
 walks=0;mode='signature';await assert.rejects(verify(),/E2EE_/);assert.equal(walks,2);
 walks=0;mode='retire';await assert.rejects(verify(),/E2EE_ACCOUNT_CHANGED/);assert.equal(walks,2);
 t.diagnostic(JSON.stringify({plannedRemoteEnvelopes:count,verifiedLogicalRecords:receipt.remoteRecords,
  writeMs,publishedMs,totalMs:Math.round(performance.now()-start),peakRssKiB:process.resourceUsage().maxRSS,transport:'none, encrypted component quarantine'}));
});

test('quota refusal retains protected originals and no partial attempt becomes a complete source',async()=>{
 const f=await fixture(),original=new Uint8Array([3,2,1]);await f.vault.write([{domain:'local-snapshot',objectId:'original-source',value:original,expected:null}]);
 const before=structuredClone(f.storage.rows);let admitted=0;f.options.admit=async()=>{if(++admitted===3)throw new Error('E2EE_NO_SPACE');};
 const stage=await ProtectedMigrationContentPlan.create(f.options),bytes=new Uint8Array(E2EE_CHUNK_BYTES*2).fill(5);
 await assert.rejects(stage.append('personal.workspace',record(bytes)),/NO_SPACE/);await assert.rejects(stage.finish(f.coverage),/E2EE_/);
 for(const[key,row]of before)assert.deepEqual(f.storage.rows.get(key),row);bytes.fill(0);
});
test('missing or duplicate coverage and incomplete original input block final publication',async()=>{
 for(const mode of ['missing','duplicate','original']){
  const f=await fixture(),stage=await ProtectedMigrationContentPlan.create(f.options);await stage.append('personal.workspace',record(new Uint8Array([1])));
  if(mode==='original')f.incomplete();const coverage=mode==='missing'?f.coverage.slice(0,1):mode==='duplicate'?[...f.coverage,f.coverage[0]]:f.coverage;
  await assert.rejects(stage.finish(coverage),/E2EE_/);
 }
});
test('actor retirement and late encrypted corruption cannot produce an authenticated plan',async()=>{
 const f=await fixture(),stage=await ProtectedMigrationContentPlan.create(f.options),bytes=new Uint8Array(E2EE_CHUNK_BYTES+1).fill(2);
 await stage.append('personal.workspace',record(bytes));const ref=await stage.finish(f.coverage),opened=await reopen(f,ref),last=opened.plan[opened.plan.length-2];
 const key=[...f.storage.rows.keys()].find(key=>key.endsWith(last.recordId));assert.ok(key);const row=f.storage.rows.get(key);row.envelope.ciphertext=(row.envelope.ciphertext[0]==='A'?'B':'A')+row.envelope.ciphertext.slice(1);
 await assert.rejects(reopen(f,ref),/E2EE_/);f.retire();await assert.rejects(reopen(f,ref),/ACCOUNT_CHANGED/);bytes.fill(0);
});
test('record admission refuses wrong paths domains duplicate identities and oversized comments before opening the new source',async()=>{
 const f=await fixture(),stage=await ProtectedMigrationContentPlan.create(f.options);await stage.append('personal.workspace',record(new Uint8Array([1])));
 for(const changed of [{path:'project.content'},{domain:'shared-project'},{objectId:'record'},{domain:'shared-comment',objectId:'comment',size:65537}]){
  let reads=0;const entry={...record(new Uint8Array([2]),'different'),...changed,source:{async *[Symbol.asyncIterator](){reads++;yield new Uint8Array([2]);}}};
  await assert.rejects(stage.append(changed.path??'personal.workspace',entry),/E2EE_/);assert.equal(reads,0);
 }
});
test('full registry is required before durable keys or initial storage mutation',async()=>{
 const f=await fixture();let keys=0;f.options.ensureDurableKeys=async()=>{keys++;};
 await assert.rejects(ProtectedMigrationContentPlan.create({...f.options,paths:f.options.paths.slice(1)}),/SOURCE_ADAPTER_REQUIRED/);assert.equal(keys,0);assert.equal(f.storage.writes,0);
});
test('record metadata and iterator callbacks are captured before capacity awaits',async()=>{
 const f=await fixture(),stage=await ProtectedMigrationContentPlan.create(f.options);let release,hit;const reached=new Promise(resolve=>{hit=resolve;});
 f.storage.beforeCommit=async()=>{f.storage.beforeCommit=undefined;hit();await new Promise(resolve=>{release=resolve;});};
 let at=0;const iterator={async next(){return at++===0?{done:false,value:new Uint8Array([4,5])}:{done:true};},async return(){return{done:true};}};
 const item={...record(new Uint8Array([4,5])),source:{[Symbol.asyncIterator]:()=>iterator}},pending=stage.append('personal.workspace',item);await reached;
 iterator.next=async()=>{throw new Error('REPLACED_PULL');};item.objectId='replaced';item.filename='replaced';release();await pending;
 const opened=await reopen(f,await stage.finish(f.coverage));assert.equal(opened.logical[0].objectId,'record');assert.equal(opened.logical[0].size,2);
});
test('an in-flight append bounds concurrency and actor retirement prevents completion',async()=>{
 const f=await fixture(),stage=await ProtectedMigrationContentPlan.create(f.options);let release,hit;const reached=new Promise(resolve=>{hit=resolve;});
 const item={...record(new Uint8Array([7])),source:{async *[Symbol.asyncIterator](){hit();await new Promise(resolve=>{release=resolve;});yield new Uint8Array([7]);}}};
 const pending=stage.append('personal.workspace',item);await reached;await assert.rejects(stage.append('personal.workspace',record(new Uint8Array([8]),'second')),/CONTENT_PLAN_BUSY/);
 f.retire();release();await assert.rejects(pending,/ACCOUNT_CHANGED/);await assert.rejects(stage.finish(f.coverage),/E2EE_/);
});
test('authenticated empty files local empty values and shared comments keep their distinct formats',async()=>{
 const f=await fixture(),stage=await ProtectedMigrationContentPlan.create(f.options);await stage.append('personal.workspace',record(new Uint8Array()));await stage.append('personal.local-work',record(new Uint8Array(),'empty-local','local'));
 const opened=await reopen(f,await stage.finish(f.coverage));assert.equal(opened.plan.length,1);assert.equal(opened.local[0].parts,0);assert.equal(opened.logical[0].plaintextHash,await digest(new Uint8Array()));
 const g=await fixture('project'),other=await ProtectedMigrationContentPlan.create(g.options),bytes=new Uint8Array(65536).fill(3);
 await assert.rejects(other.append('project.content',{placement:'remote',domain:'shared-comment',objectId:'large-comment',size:65537,source:source(bytes)}),/INVALID_SOURCE_RESULT/);
 await other.append('project.content',{placement:'remote',domain:'shared-comment',objectId:'comment',size:bytes.length,source:source(bytes)});
 const accepted=await reopen(g,await other.finish(g.coverage));assert.equal(accepted.plan.length,1);assert.equal(accepted.logical[0].size,65536);bytes.fill(0);
});
test('an extra unbound part under a complete attempt is explicit corruption and is retained',async()=>{
 const f=await fixture(),stage=await ProtectedMigrationContentPlan.create(f.options);await stage.append('personal.workspace',record(new Uint8Array([1])));const reference=await stage.finish(f.coverage);
 await f.vault.write([{domain:'local-snapshot',objectId:reference.attemptId+':private:unknown:0',value:new Uint8Array([2]),expected:null}]);const writes=f.storage.writes;
 await assert.rejects(reopen(f,reference),/CORRUPT_CONTENT_PLAN/);assert.equal(f.storage.writes,writes);
});
test('a source opened before reservation is closed on refusal without hiding the original failure',async()=>{
 for(const throws of [false,true]){
  const f=await fixture();let admits=0,reads=0,closed=0;f.options.admit=async()=>{if(++admits===2)throw new Error('E2EE_NO_SPACE');};const stage=await ProtectedMigrationContentPlan.create(f.options);
  const iterator={async next(){reads++;return{done:true};},async return(){closed++;if(throws)throw new Error('E2EE_SOURCE_CLOSE_FAILED');return{done:true};}};
  await assert.rejects(stage.append('personal.workspace',{...record(new Uint8Array()),source:{[Symbol.asyncIterator]:()=>iterator}}),/E2EE_NO_SPACE/);assert.equal(reads,0);assert.equal(closed,1);
 }
});
test('retirement after an actual metadata read wipes its owned bytes before refusing',async()=>{
 const f=await fixture(),stage=await ProtectedMigrationContentPlan.create(f.options);await stage.append('personal.workspace',record(new Uint8Array([1])));const reference=await stage.finish(f.coverage);let borrowed;
 const port={assertUnlocked:()=>f.vault.assertUnlocked(),localIdentity:()=>f.vault.localIdentity(),listLocal:(...args)=>f.vault.listLocal(...args),async read(...args){const row=await f.vault.read(...args);if(row){borrowed=row.value;f.retire();}return row;}};
 await assert.rejects(openMigrationContentPlan({...f.options,vault:port,reference}),/ACCOUNT_CHANGED/);assert.ok(borrowed.every(value=>value===0));
});
test('a serializer failure also wipes owned local plaintext allocated before journal encoding',async()=>{
 const f=await fixture(),stage=await ProtectedMigrationContentPlan.create(f.options),owned=[],Original=Uint8Array,stringify=JSON.stringify;
 // Observe only newly owned copies of this public synthetic marker. Real
 // typed arrays/crypto still run; the failure is at metadata serialization.
 globalThis.Uint8Array=new Proxy(Original,{construct(target,args){const bytes=Reflect.construct(target,args,target);if(args[0] instanceof Original&&bytes.length===3&&bytes[0]===9&&bytes[1]===8&&bytes[2]===7)owned.push(bytes);return bytes;}});
 JSON.stringify=function(value,...args){if(value?.phase==='writing'&&value.pending?.placement==='local'&&value.pending.parts===1)throw new Error('E2EE_TEST_METADATA_REFUSAL');return Reflect.apply(stringify,JSON,[value,...args]);};
 try{await assert.rejects(stage.append('personal.local-work',record(new Original([9,8,7]),'private-marker','local')),/E2EE_TEST_METADATA_REFUSAL/);}
 finally{globalThis.Uint8Array=Original;JSON.stringify=stringify;}
 assert.ok(owned.length>=2);assert.ok(owned.every(bytes=>bytes.every(value=>value===0)));
});
test('content metadata has a separate strict budget while the original file corpus and limits remain intact',async()=>{
 const corpus=JSON.parse(await readFile(new URL('./fixtures/e2ee/file-manifest-json-v1.json',import.meta.url),'utf8'));
 for(const row of corpus.valid)parseE2eeContentPlanJson(new TextEncoder().encode(row.text));
 for(const row of corpus.invalid)assert.throws(()=>parseE2eeContentPlanJson(row.hex?new Uint8Array(Buffer.from(row.hex,'hex')):new TextEncoder().encode(row.text)),/E2EE_/);
 const big=new TextEncoder().encode('{"rows":['+'0,'.repeat(140000)+'0]}');assert.ok(big.length>256*1024);assert.equal(parseE2eeContentPlanJson(big).rows.length,140001);assert.throws(()=>parseE2eeFileManifestJson(big),/CORRUPT_FILE/);
});
