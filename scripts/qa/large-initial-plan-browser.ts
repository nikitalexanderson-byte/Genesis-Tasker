import {ProtectedMigrationContentPlan,inspectMigrationContentPlanAttempt,openMigrationContentPlan,type MigrationContentPlanOptions} from '../../app/e2ee/content-plan.ts';
import {IndexedDbE2eeStorage,UnlockedE2eeVault} from '../../app/e2ee/storage.ts';
import {E2EE_SUITE,encodeE2eeBytes,importE2eeRoot,type E2eeContext} from '../../app/e2ee/envelope.ts';
import {freshSecret} from '../../app/e2ee/keys.ts';
import {requiredPrivatePaths} from '../../app/e2ee/migration-sources.ts';
import {openMigrationLocalContent} from '../../app/e2ee/migration-local.ts';

type Fixture={signing:CryptoKeyPair;root:CryptoKey;deviceRoot:CryptoKey;attempt:string;context:E2eeContext;migrationId:string};
const owner='synthetic-initial-plan',scopeId='personal:'+owner,deviceId='browser-plan-device';
const report:{status:string;phase:string;rows?:number;pages?:number;journalPages?:number;rootBytes?:number[];lostAck?:boolean;originalVerified?:boolean}={status:'FAIL',phase:new URL(location.href).searchParams.get('phase')??''};
function check(ok:unknown){if(!ok)throw new Error('SYNTHETIC_PAGED_PLAN_CHECK_FAILED');}

// Only this disposable Chromium test profile retains the non-exportable fixture
// handles across an actual document reload. No raw key enters application rows.
async function fixture(write?:Fixture):Promise<Fixture>{
 const db=await new Promise<IDBDatabase>((resolve,reject)=>{
  const request=indexedDB.open('genesis-test-paged-plan-handles',1);
  request.onupgradeneeded=()=>request.result.createObjectStore('fixture');
  request.onsuccess=()=>resolve(request.result);request.onerror=()=>reject(request.error);
 });
 try{return await new Promise<Fixture>((resolve,reject)=>{
  const tx=db.transaction('fixture',write?'readwrite':'readonly'),store=tx.objectStore('fixture');
  const operation=write?store.put(write,'case'):store.get('case');
  tx.oncomplete=()=>resolve(write??operation.result as Fixture);
  tx.onerror=()=>reject(tx.error);tx.onabort=()=>reject(tx.error);
 });}finally{db.close();}
}
async function createFixture(){
 const signing=await crypto.subtle.generateKey({name:'ECDSA',namedCurve:'P-256'},false,['sign','verify']),raw=freshSecret(),local=freshSecret();
 try{
  const root=await importE2eeRoot(raw),deviceRoot=await importE2eeRoot(local),attempt=crypto.randomUUID();
  const context:E2eeContext={cryptoProtocol:1,suite:E2EE_SUITE,ownerId:owner,scopeId,deviceId,keyId:'scope-root',domain:'workspace',objectId:'plan-context',
   dataGeneration:1,cryptoEpoch:1,securityEpoch:1,schemaVersion:1,writerProtocol:9,revision:1,operationId:crypto.randomUUID()};
  return await fixture({signing,root,deviceRoot,attempt,context,migrationId:crypto.randomUUID()});
 }finally{raw.fill(0);local.fill(0);}
}
try{
 check(location.hostname==='127.0.0.1'&&isSecureContext&&indexedDB&&crypto.subtle);
 const writing=report.phase==='write';check(writing||report.phase==='read');
 const f=writing?await createFixture():await fixture();
 const storage=new IndexedDbE2eeStorage();
 const vault=new UnlockedE2eeVault(storage,{ownerId:owner,scopeId:'device:initial-plan',deviceId,generation:1,cryptoEpoch:1,securityEpoch:1,keyId:'device-root',
  signingKey:f.signing.privateKey,roots:new Map([['device-root',f.deviceRoot]]),trustedSigner:id=>id===deviceId?f.signing.publicKey:undefined});
 const paths=requiredPrivatePaths('personal').map(path=>path.id);
 const options:MigrationContentPlanOptions={vault,root:f.root,signingKey:f.signing.privateKey,signer:f.signing.publicKey,context:f.context,
  target:{ownerId:owner,scopeId,kind:'personal'},migrationId:f.migrationId,attemptId:f.attempt,sourceHash:encodeE2eeBytes(new Uint8Array(32)),paths,
  capacity:{maximumBytes:128*1024*1024,maximumEnvelopes:8000,maximumLocalParts:8000,pagedManifest:true,pagedJournal:true},admit:async()=>{},ensureDurableKeys:async()=>{},assertCurrent:()=>vault.assertUnlocked(),assertSourceComplete:async()=>{}};
 const original=new Uint8Array([9,8,7]);
 if(writing){
  const writer=await ProtectedMigrationContentPlan.create(options);
  report.rootBytes=[];
  for(let i=0;i<72;i++){
   await writer.append('personal.local-work',{placement:'local',domain:'workspace',objectId:'entry-'+i,size:original.length,
    source:(async function*(){yield new Uint8Array(original);})(),filename:'Ж'.repeat(480),mediaType:'application/json'});
   if(i===62||i===63||i===71){
    const root=await vault.read('local-snapshot','content-plan:'+f.attempt+':journal');check(root);
    try{const row=JSON.parse(new TextDecoder().decode(root!.value));check(row.local.length===(i+1)%64);report.rootBytes.push(root!.value.length);}
    finally{root!.value.fill(0);}
   }
  }
  check(report.rootBytes[1]<report.rootBytes[0]/10&&report.rootBytes[2]<report.rootBytes[0]);
  const commit=storage.commit.bind(storage);
  storage.commit=async(...args)=>{
   await commit(...args);
   if(args[0].some(row=>row.key.endsWith(':manifest:1')))throw new Error('SYNTHETIC_COMMITTED_WITHOUT_REPLY');
  };
  try{await writer.finish(paths.map(domain=>({domain,complete:true})));}
  catch(error){report.lostAck=(error as Error).message==='SYNTHETIC_COMMITTED_WITHOUT_REPLY';}
  check(report.lostAck);
 }else{
  const inspection=await inspectMigrationContentPlanAttempt({...options,attemptId:f.attempt,reference:null});
  check(inspection.phase==='complete'&&inspection.reference);
  const reference=inspection.reference!;
  const opened=await openMigrationContentPlan({...options,reference});
  report.rows=opened.local.length;
  report.pages=inspection.metadataIds.filter(id=>/:\bmanifest:\d+$/.test(id)).length;
  report.journalPages=inspection.metadataIds.filter(id=>/:journal:local:\d+$/.test(id)).length;
  const restored=await openMigrationLocalContent(vault,opened.local[opened.local.length-1]);
  try{report.originalVerified=restored.bytes.length===original.length&&restored.bytes.every((byte,i)=>byte===original[i]);}
  finally{restored.bytes.fill(0);}
  check(report.rows===72&&report.pages!>=2&&report.journalPages===1&&report.originalVerified);
 }
 vault.lock();report.status='PASS';
}catch{/* The test report contains technical outcomes only. */}
document.querySelector('#result')!.textContent=JSON.stringify(report);
document.title=report.status+' GENESIS paged plan';
