// Mounted product migration against the real loopback PHP/SQLite API.
// Only identity/provider delivery is supplied by the isolated QA fixture.
import assert from 'node:assert/strict';
import {mkdirSync, readFileSync, writeFileSync,readdirSync} from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {chromium} from 'playwright';
import {trackPrivateMarkers} from './web-private-surfaces.mjs';
import {interruptMigrationCommit} from './web-migration-commit-loss.mjs';
import {openBackup} from '../../app/backup-format.ts';
import {checkPrivateDeviceAccess} from './web-private-device-access.mjs';
import {templateCutoverPeer} from './web-protected-template-peer.mjs';
import {seedSharedRecords,readSharedRecords,seedProjectImportHistory,readProjectImportHistory,readProjectActivity,checkProjectAutomation} from './web-private-shared-records.mjs';

const baseURL=process.env.GENESIS_QA_WEB_ORIGIN;
assert(/^http:\/\/127\.0\.0\.1:\d+$/.test(baseURL??''));
const output=process.env.GENESIS_QA_WEB_OUTPUT;
assert(output);mkdirSync(output,{recursive:true});
const migration=JSON.parse(readFileSync('contracts/e2ee/migration-copy-v1.json','utf8')).ru;
const vault=JSON.parse(readFileSync('contracts/e2ee/vault-copy-v1.json','utf8')).ru;
const report={synthetic:true,scope:'mounted web product + real PHP/SQLite',status:'RUNNING',checks:[],apiErrors:[],pageErrors:[],caughtCodes:[],caughtFrames:[],storageFailures:[],migrationRefusals:[],migrationErrorFrames:[],networkFailures:[],networkRetries:[],historyGuards:[],rateLimits:[],rateRetries:[],custodyFrames:[],custodyPredicates:[],transferredScopes:[]};
report.qaSourceSha256=createHash('sha256').update(readFileSync(fileURLToPath(import.meta.url))).digest('hex');
report.keyBundleRefusals=[];
const browser=await chromium.launch({headless:true,args:process.env.GENESIS_QA_FOLLOWUP_SCOPE==='large-initial'?['--disable-gpu']:[]});report.browser=browser.version();
let page,secret,kit,backupKey,serverBackupKey,deviceLocalCode,fixtureOwnerId;
const diagnostics=process.env.GENESIS_QA_FOLLOWUP_SCOPE==='diagnostics';
const largeInitial=process.env.GENESIS_QA_FOLLOWUP_SCOPE==='large-initial';
const uploadRateProbe=process.env.GENESIS_QA_FOLLOWUP_SCOPE==='upload-rate';
const mapHistory=largeInitial||process.env.GENESIS_QA_FOLLOWUP_SCOPE==='map-history';
const postActivationRateProbe=process.env.GENESIS_QA_POST_ACTIVATION_RATE==='true';
const largeWindow=4*60*60*1000;
const initialPuts=new Set();
const linkPreviewJourney=process.env.GENESIS_QA_FOLLOWUP_SCOPE==='link-previews';
const profileOnly=process.env.GENESIS_QA_FOLLOWUP_SCOPE==='profile';
const membershipRetryJourney=process.env.GENESIS_QA_FOLLOWUP_SCOPE==='membership-retry';
const protectedMembershipJourney=process.env.GENESIS_QA_FOLLOWUP_SCOPE==='protected-membership';
const protectedTemplatesJourney=protectedMembershipJourney||process.env.GENESIS_QA_FOLLOWUP_SCOPE==='protected-templates';
const mixedOfflineJourney=process.env.GENESIS_QA_FOLLOWUP_SCOPE==='mixed-offline';
const mixedSameSpace=process.env.GENESIS_QA_FOLLOWUP_SCOPE==='mixed-same-space';
const mixedProjectsJourney=mixedSameSpace||process.env.GENESIS_QA_FOLLOWUP_SCOPE==='mixed-projects';
const sharedJourney=mixedProjectsJourney||membershipRetryJourney||protectedTemplatesJourney||['shared','shared-locales','content','files','membership','shared-records','import-history','activity','automation','shared-local-work'].includes(process.env.GENESIS_QA_FOLLOWUP_SCOPE);
const sharedRecordsJourney=process.env.GENESIS_QA_FOLLOWUP_SCOPE==='shared-records';
const importHistoryJourney=process.env.GENESIS_QA_FOLLOWUP_SCOPE==='import-history';
const activityJourney=process.env.GENESIS_QA_FOLLOWUP_SCOPE==='activity';
const automationJourney=process.env.GENESIS_QA_FOLLOWUP_SCOPE==='automation';
const sharedLocalWorkJourney=process.env.GENESIS_QA_FOLLOWUP_SCOPE==='shared-local-work';
const localWorkJourney=sharedLocalWorkJourney||process.env.GENESIS_QA_FOLLOWUP_SCOPE==='local-work';
const membershipJourney=membershipRetryJourney||process.env.GENESIS_QA_FOLLOWUP_SCOPE==='membership';
const membershipCopy=JSON.parse(readFileSync('contracts/e2ee/membership-review-copy-v2.json','utf8')).ru;
const sharedFilesJourney=['content','files'].includes(process.env.GENESIS_QA_FOLLOWUP_SCOPE);
const localeJourney=['locales','shared-locales'].includes(process.env.GENESIS_QA_FOLLOWUP_SCOPE);
const backupAppearance=process.env.GENESIS_QA_FOLLOWUP_SCOPE==='backup-appearance';
const backupJourney=localWorkJourney||backupAppearance||['backup','content'].includes(process.env.GENESIS_QA_FOLLOWUP_SCOPE);
const legacyStorageJourney=process.env.GENESIS_QA_FOLLOWUP_SCOPE==='legacy-storage';
const sharedCopy=JSON.parse(readFileSync('contracts/e2ee/shared-security-copy-v1.json','utf8')).ru;
const sharedMigration=JSON.parse(readFileSync('contracts/e2ee/shared-migration-copy-v1.json','utf8')).ru;
const canary='PRIVATE-PRODUCT-'+crypto.randomUUID();
const cacheCanary='PRIVATE-CACHE-'+crypto.randomUUID();
const privateMarkers={task:canary, ...(sharedFilesJourney?{attachment:'PRIVATE-FILE-'+crypto.randomUUID()}:{}),
 ...(sharedRecordsJourney?{comment:'PRIVATE-COMMENT-'+crypto.randomUUID()}:{})};
let sharedFixture,protectedPeer,activeCheck='';
let recoveryDirectory;
function retainRecoveryMaterial(extra = {}){
 if(recoveryDirectory||process.env.GENESIS_QA_PRESERVE_SYNTHETIC!=='true'||!fixtureOwnerId||!secret||!kit)return;
 const directory=path.resolve(output,'client-state');mkdirSync(directory,{recursive:false,mode:0o700});
 writeFileSync(path.join(directory,'owner.json'),JSON.stringify({synthetic:true,directory:directory.replaceAll('\\','/'),origin:baseURL}),{mode:0o600,flag:'wx'});
 writeFileSync(path.join(directory,'recovery.private.json'),JSON.stringify({ownerId:fixtureOwnerId,secret,kit,...extra}),{mode:0o600,flag:'wx'});
 recoveryDirectory=directory;
}
const redactPrivateText=value=>[secret,backupKey,serverBackupKey,deviceLocalCode].filter(Boolean).reduce((text,key)=>text.replaceAll(key,'[redacted synthetic secret]'),String(value));
const save=()=>writeFileSync(`${output}/private-product-results.json`,JSON.stringify(report,null,2)+'\n');
const check=async(name,operation)=>{
 if((mixedOfflineJourney||mixedProjectsJourney||membershipJourney||protectedTemplatesJourney||sharedFilesJourney||sharedRecordsJourney||importHistoryJourney||activityJourney||automationJourney||backupJourney)&&['offline unlock restores encrypted preferences and the edited task','clean browser cannot open content using identity alone or a wrong secret'].includes(name)){
  (report.notRepeated??=[]).push({name,acceptedEvidence:'output/playwright/security336-legacy-retirement42-1124',reason:'Unchanged personal recovery path; this focused run covers shared membership or content and preserves its live owner context.'});save();return;
 }
 activeCheck=name;
 try{await operation();report.checks.push({name,status:'PASS'});console.log('PASS private-product '+name);save();}
 catch(error){report.checks.push({name,status:'FAIL',error:redactPrivateText(error.message)});throw error;}
 finally{activeCheck='';}
};
const options={baseURL,viewport:{width:1440,height:1000},locale:'ru-RU',timezoneId:'Europe/Moscow',acceptDownloads:true};
const coldDraft=mixedOfflineJourney?await import('./web-ordinary-cold-draft.mjs'):null;
const draftProfile=coldDraft?.persistentDraftProfile(output,options);
let context=await browser.newContext(options);
const inspectSurfaces=process.env.GENESIS_QA_MARKER_SCAN==='true'?trackPrivateMarkers(context,privateMarkers):null;
async function checkLinkPreview(protectedAccount) {
 const resource='https://example.invalid/a%23b?q=%23part', link=resource+'#reader-section';
 const endpoint=baseURL+'/api/private-services/task-link-preview', requests=[];
 await page.route(endpoint, async route=>{
  requests.push(route.request().postDataJSON());
  await route.fulfill({json:{preview:{title:'Preview fixture',description:'',image:null}}});
 });
 try {
  await page.getByRole('button',{name:'Создать задачу',exact:true}).first().click();
  const dialog=page.getByRole('dialog',{name:'Создать · Личное дело',exact:true});
  const description=dialog.getByRole('textbox',{name:'Дополнительная информация',exact:true});
  await description.fill(link);
  if (protectedAccount) {
   const consent=dialog.getByRole('button',{name:'Загрузить предпросмотр',exact:true});
   await consent.waitFor();
   // Allow the ordinary automatic preview debounce to elapse before giving consent.
   await page.waitForTimeout(1000);
   assert.deepEqual(requests,[]);
   await description.fill('');
   await consent.waitFor({state:'hidden'});
   await description.fill(link);
   await consent.waitFor();
   assert.deepEqual(requests,[]);
   await consent.click();
  }
  const card=dialog.getByRole('link',{name:/Preview fixture/});
  await card.waitFor();
  assert.deepEqual(requests,[{url:resource,mode:protectedAccount?'private-v1':'public'}]);
  assert.equal(await card.getAttribute('href'),link);
  assert.equal(await description.inputValue(),link);
  await description.fill('');
  if (protectedAccount) {
   await card.waitFor({state:'hidden'});
   await description.fill(link);
   await dialog.getByRole('button',{name:'Загрузить предпросмотр',exact:true}).waitFor();
   await page.waitForTimeout(1000);
   assert.equal(requests.length,1,'Reopening the link requires a new consent');
   await description.fill('');
  }
  await dialog.getByRole('button',{name:'Закрыть',exact:true}).click();
  await dialog.waitFor({state:'hidden'});
 } finally {await page.unroute(endpoint);}
}
await context.route(/https?:\/\//,route=>new URL(route.request().url()).origin===baseURL?route.continue():route.abort());
const googleCopyJourney=process.env.GENESIS_QA_FOLLOWUP_SCOPE==='google-copy';
const syntheticGoogleAccount='qa-google-copy-account';
if(googleCopyJourney)await context.route('**/api/session',async route=>{
 const response=await route.fetch(),body=await response.json();
 if(body.user?.email?.endsWith('@example.invalid'))body.user.googleAccounts=[{id:syntheticGoogleAccount,email:'copy@example.invalid',displayName:'Synthetic copy destination',photoURL:null,isPrimary:true,calendarConnected:false,googleTasksImportReady:true}];
 await route.fulfill({response,json:body});
});
async function confirmThroughForm(dialog,checkHiddenCredentials=true){
 const pattern='**/api/auth/google/start?*';
 const confirm=dialog.getByRole('button',{name:migration.reauth,exact:true});
 await confirm.waitFor();
 if(checkHiddenCredentials){
  await page.evaluate(()=>{
   const previous=Object.getOwnPropertyDescriptor(document,'visibilityState');
   Object.defineProperty(document,'visibilityState',{configurable:true,value:'hidden'});
   try{document.dispatchEvent(new Event('visibilitychange'));}
   finally{
    if(previous)Object.defineProperty(document,'visibilityState',previous);
    else delete document.visibilityState;
   }
   document.dispatchEvent(new Event('visibilitychange'));
  });
  await confirm.waitFor({timeout:3000});
  assert.equal(await dialog.locator('input[type=file]').inputValue(),'','A hidden tab discards its chosen recovery file');
  assert.equal(await dialog.locator('input[type=password]').inputValue(),'','A hidden tab discards its recovery secret');
 }
 let delivered=false;
 const provider=async route=>{
  const url=new URL(route.request().url()),intent=url.searchParams.get('intent');assert.equal(url.searchParams.get('purpose'),'e2ee-confirm');assert.match(intent,/^[a-f0-9]{48}$/);
  const start=await route.fetch({maxRedirects:0});assert.equal(start.status(),302);
  const google=new URL(start.headers().location);assert.equal(google.hostname,'accounts.google.com');assert.equal(google.searchParams.get('max_age'),'0');assert(google.searchParams.get('nonce'));
  const target=new URL(url.searchParams.get('return_to'),baseURL);assert.equal(target.origin,baseURL);
  const session=await(await context.request.get('/api/session')).json();
  const proof=await context.request.post('/api/qa/identity-confirmation',{headers:{Origin:baseURL,'X-CSRF-Token':session.csrf},data:{confirmed:true,intent}});
  assert(proof.ok()&&(await proof.json()).synthetic);
  delivered=true;await route.fulfill({status:302,headers:{location:target.href}});
 };
 await page.route(pattern,provider);
 try{await Promise.all([page.waitForNavigation({waitUntil:'domcontentloaded'}),confirm.click()]);}
 finally{await page.unroute(pattern,provider);}
 assert(delivered,'Explicit confirmation must reach the scoped provider flow');
}
await context.addInitScript(()=>localStorage.setItem('genesis-language-v1','ru'));
await context.addInitScript(()=>{
 const original=IDBDatabase.prototype.transaction;
 IDBDatabase.prototype.transaction=function(...args){
  const transaction=original.apply(this,args);
  for(const event of ['error','abort'])transaction.addEventListener(event,value=>{
   const name=value.target?.error?.name??transaction.error?.name??null;
   console.info('GENESIS_QA_IDB_FAILURE '+JSON.stringify({event,stores:Array.from(transaction.objectStoreNames),mode:transaction.mode,error:typeof name==='string'&&/^[A-Za-z]+Error$/.test(name)?name:null}));
  });
  return transaction;
 };
});
const login=async target=>{const response=await target.request.get('/api/qa/login?tier=business');assert(response.ok()&&(await response.json()).synthetic);};
const downloadBytes=async download=>{const stream=await download.createReadStream();assert(stream);const parts=[];for await(const chunk of stream)parts.push(chunk);return Buffer.concat(parts);};
const recoveryInput=async(dialog,wrong=false)=>{
 await dialog.locator('input[type=file]').setInputFiles({name:'synthetic-recovery.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify(kit))});
 await dialog.locator('input[type=password]').fill(wrong?'A'.repeat(43):secret);
};
const continueMigration=async(dialog,button,label)=>{
 for(let attempt=0;attempt<3;attempt++){
  const failures=report.networkFailures.length;await recoveryInput(dialog);
  await dialog.getByRole('button',{name:button,exact:true}).click();
  const timeout=largeInitial?largeWindow:1200000;
  const outcome=await Promise.race([dialog.waitFor({state:'hidden',timeout}).then(()=>'active'),dialog.getByRole('alert').waitFor({timeout}).then(()=>'refused')]);
  if(outcome==='active')return outcome;
  await page.waitForTimeout(100);const failure=report.networkFailures.at(-1),refusal=report.migrationRefusals.at(-1);
  if(attempt===2||report.networkFailures.length===failures||!failure||refusal&&refusal!=='NON_TECHNICAL_ERROR'
    ||!['net::ERR_NETWORK_CHANGED','net::ERR_INTERNET_DISCONNECTED','net::ERR_CONNECTION_RESET','net::ERR_CONNECTION_CLOSED','net::ERR_CONNECTION_REFUSED','net::ERR_CONNECTION_FAILED','net::ERR_FAILED'].includes(failure.code))return outcome;
  report.networkRetries.push({label,attempt:attempt+1,code:failure.code,policy:'Explicit retry through the existing form with the same saved recovery kit; no scope, journal or request reset'});save();
  await page.waitForTimeout(1000);
  button=await dialog.getByRole('button',{name:migration.resume,exact:true}).count()?migration.resume:migration.begin;
 }
 throw new Error('Migration network retry budget exhausted');
};
const recordRateLimit=async(response,action=null)=>{
 const observedAt=Date.now(),header=await response.headerValue('retry-after'),seconds=/^[0-9]{1,3}$/.test(header??'')?Number(header):600;
 report.rateLimits.push({path:new URL(response.url()).pathname,action,observedAt,retryAfterSeconds:seconds>=1&&seconds<=600?seconds:600});save();
};
const withRateRetry=async(label,operation,beforeRetry,firstObservation=report.rateLimits.length)=>{
 for(let attempt=0;attempt<4;attempt++){
  const previous=attempt===0?firstObservation:report.rateLimits.length;
  try{return await operation();}catch(error){
   await page.waitForTimeout(100);
   const limited=report.rateLimits.at(-1);if(report.rateLimits.length===previous||!limited||attempt===3)throw error;
   const until=limited.observedAt+limited.retryAfterSeconds*1000+1000;
   report.rateRetries.push({label,attempt:attempt+1,until,policy:'Actual Retry-After boundary; no rate table reset or larger budget'});save();
   console.log('WAIT private-product rate boundary '+label+' '+Math.max(0,until-Date.now())+'ms');
   while(Date.now()<until){assert(!page.isClosed());await page.waitForTimeout(Math.min(5000,until-Date.now()));}
   await beforeRetry?.();
  }
 }
};
const proveSignedMembershipRetry=async(label,apply)=>{
 const url=baseURL+'/api/e2ee/v1/membership-atomic-commit',commits=[];
 const retryAfterSeconds=2,limitStart=report.rateLimits.length;
 const rateLimitFirstCommit=async route=>{
  const request=route.request(),body=request.postDataBuffer(),packet=request.postDataJSON();
  assert.equal(request.method(),'POST');
  assert.equal(packet?.authorization?.command?.action,'membership-atomic-commit');
  assert(body?.length);
  commits.push({at:Date.now(),sha256:createHash('sha256').update(body).digest('hex')});
  if(commits.length===1){
   await route.fulfill({status:429,contentType:'application/json',headers:{'Retry-After':String(retryAfterSeconds)},
    body:JSON.stringify({error:'API_RATE_LIMIT'})});
  }else await route.continue();
 };
 await page.route(url,rateLimitFirstCommit);
 try{await withRateRetry(label,apply);}
 finally{await page.unroute(url,rateLimitFirstCommit);}
 assert(commits.length>=2,'The client must submit again after the rate refusal');
 assert(commits[1].at-commits[0].at>=retryAfterSeconds*1000,'Respect the received Retry-After');
 assert.equal(new Set(commits.map(commit=>commit.sha256)).size,1,'Every POST must retain the exact signed bytes');
 assert(report.rateLimits.slice(limitStart).some(rate=>rate.path===new URL(url).pathname&&rate.retryAfterSeconds===retryAfterSeconds));
 assert.equal(report.transportCounts[new URL(url).pathname+':directory-or-status:200'],1);
 return{firstResponse:'synthetic 429 before forwarding to PHP',retryAfterSeconds,commits,successfulServerResponses:1};
};
try{
 await login(context);page=await context.newPage();page.setDefaultTimeout(20000);
 if(mapHistory){
  const runtime=path.resolve(process.env.GENESIS_QA_BACKEND_RUNTIME),owner=JSON.parse(readFileSync(path.join(runtime,'owner.json'),'utf8'));
  assert.equal(owner.synthetic,true);assert.equal(path.resolve(owner.directory),runtime);assert.equal(owner.origin,baseURL);
  const source=JSON.parse(readFileSync(path.join(runtime,'initial-plan-source.json'),'utf8'));assert.equal(source.seededE2eeObjects,0);
  report.mapHistory={source};
  if(largeInitial)report.largeInitial={source,observedUniquePuts:0};
 }
 if(largeInitial){
  const runtime=path.resolve(process.env.GENESIS_QA_BACKEND_RUNTIME);
  await page.route(baseURL+'/api/e2ee/v1/directory',async route=>{
   const scopeId=route.request().postDataJSON()?.scopeId;
   if(typeof scopeId==='string'&&/^personal:[a-f0-9-]{36}$/.test(scopeId)){
    const file=path.join(runtime,'initial-plan-scopes.json'),allowed=JSON.parse(readFileSync(file,'utf8'));
    if(!allowed.length)writeFileSync(file,JSON.stringify([scopeId]));else assert.deepEqual(allowed,[scopeId]);
   }
   await route.continue();
  });
  page.on('response',response=>{
   if(!response.ok()||response.url()!==baseURL+'/api/e2ee/v1/command')return;
   const command=response.request().postDataJSON()?.command;
   if(command?.action==='put'){
    initialPuts.add(command.operationId);
    if(initialPuts.size%250===0){report.largeInitial.observedUniquePuts=initialPuts.size;save();}
   }
  });
 }
 const debug=await context.newCDPSession(page);await debug.send('Debugger.enable');
 if(process.env.GENESIS_QA_DIAGNOSTIC_BUNDLE){
  // A false conditional logpoint observes only public refusal codes without
  // pausing the event loop inside live IndexedDB transactions.
  const assets=path.join(process.env.GENESIS_QA_DIAGNOSTIC_BUNDLE,'assets');
  const pattern=/\b(?:let|const|var)\s+([\w$]+)=([\w$]+)=>\{(?:let|const|var)\s+([\w$]+)=\2 instanceof Error\?\2.message:(?:``|"");return \3===`(?:E2EE_REAUTH_REQUIRED|E2EE_ENROLLMENT_SERVER_UPDATE)`/;
  const candidates=readdirSync(assets).filter(name=>/^private-security-ui-[\w-]+\.js$/.test(name)).map(file=>{const source=readFileSync(path.join(assets,file),'utf8');return{file,source,found:pattern.exec(source)};}).filter(row=>row.found);
  assert(candidates.length>0,'Compiled diagnostic refusal mapper');
  // Immutable bundles retain older chunks for offline clients. Register inert
  // logpoints on each matching URL; only an actually loaded chunk can emit.
  for(const {file,source,found} of candidates){
   const at=found.index+found[0].indexOf('return '+found[3]+'===');
   const before=source.slice(0,at),lineNumber=before.split('\n').length-1,columnNumber=at-before.lastIndexOf('\n')-1;
   const condition=`(()=>{const qaFailure=${found[2]},message=qaFailure instanceof Error?qaFailure.message:'',technical=/^E2EE_[A-Z_]+$/.test(message);console.info('GENESIS_QA_MIGRATION_REFUSAL '+(technical?message:'NON_TECHNICAL_ERROR'));if(${largeInitial}||message==='E2EE_PRODUCT_CUSTODY_REVIEW_REQUIRED'||message==='E2EE_CORRUPT_FILE'||!technical){const frames=(typeof qaFailure?.stack==='string'?qaFailure.stack:'').split(String.fromCharCode(10)).slice(1,9).flatMap(frame=>{const match=/[/]assets[/]([a-zA-Z0-9_.-]+[.]js):([0-9]+):([0-9]+)/.exec(frame);return match?[{artifact:match[1],line:Number(match[2]),column:Number(match[3])}]:[];});if(technical)console.info('GENESIS_QA_MIGRATION_FRAMES '+JSON.stringify(frames));else console.info('GENESIS_QA_MIGRATION_ERROR '+JSON.stringify({name:typeof qaFailure?.name==='string'&&/^[A-Za-z]+$/.test(qaFailure.name)?qaFailure.name:typeof qaFailure,frames}));}return false;})()`;
   await debug.send('Debugger.setBreakpointByUrl',{url:baseURL+'/assets/'+file,lineNumber,columnNumber,condition});
  }
  for(const artifact of readdirSync(assets).filter(name=>/^private-security-ui-[\w-]+\.js$/.test(name))){
   const content=readFileSync(path.join(assets,artifact),'utf8');let offset=-1,ordinal=0;
   // Exact compiled guard from the failing immutable candidate. The expression
   // only reports booleans and fixed protocol enums and never pauses IndexedDB.
   const custodyGuard='p&&p.userId===e.actor.ownerId&&u.ownerId===f.ownerId&&u.deviceId===e.actor.deviceId&&u.writerProtocol===9&&u.schemaVersion===1&&pe(f.kind).some(e=>e.domains.includes(u.domain))';
   const custodyAt=content.indexOf(custodyGuard);
   if(custodyAt>=0){
    const preceding=content.slice(0,custodyAt),lineNumber=preceding.split('\n').length-1,columnNumber=custodyAt-preceding.lastIndexOf('\n')-1;
    const condition="(()=>{const value={devicePresent:!!p,sameActor:p?.userId===e.actor.ownerId,sameOwner:u.ownerId===f.ownerId,sameDevice:u.deviceId===e.actor.deviceId,writer9:u.writerProtocol===9,schema1:u.schemaVersion===1,domainAllowed:pe(f.kind).some(path=>path.domains.includes(u.domain)),kind:['personal','project','space'].includes(f.kind)?f.kind:'other',domain:['workspace','diary','dream-journal','mindmap','physis','aurora','stoicheion','attachment','local-snapshot','outbox','draft','key-check','shared-project','shared-comment'].includes(u.domain)?u.domain:'other'};if(Object.values(value).some(item=>item===false))console.info('GENESIS_QA_CUSTODY_PREDICATES '+JSON.stringify(value));return false;})()";
    await debug.send('Debugger.setBreakpointByUrl',{url:baseURL+'/assets/'+artifact,lineNumber,columnNumber,condition});
   }
   while((offset=content.indexOf('E2EE_SOURCE_HISTORY_CHANGED',offset+1))!==-1){
    ordinal++;const statement=content.lastIndexOf('throw Error(',offset);if(statement<0||offset-statement>25)continue;
    const previous=content.slice(0,statement),lineNumber=previous.split('\n').length-1,columnNumber=statement-previous.lastIndexOf('\n')-1;
    let details='';
    if(content.slice(Math.max(0,statement-110),statement).includes('t.value.length!==e.bytes'))details=",domain:e.domain,family:e.id.split(':')[0],missing:!t,sameSerial:t?.serial===e.serial,sameSize:t?.value.length===e.bytes";
    const metadata=`artifact:${JSON.stringify(artifact)},ordinal:${ordinal}`;
    const condition=`(()=>{try{console.info('GENESIS_QA_HISTORY_GUARD '+JSON.stringify({${metadata}${details}}));}catch{console.info('GENESIS_QA_HISTORY_GUARD '+JSON.stringify({${metadata}}));}return false;})()`;
    await debug.send('Debugger.setBreakpointByUrl',{url:baseURL+'/assets/'+artifact,lineNumber,columnNumber,condition});
   }
  }
  // Observe only source coordinates at the strict validator, without pausing
  // live IDB transactions or inspecting any key, argument or decrypted value.
  for(const artifact of readdirSync(assets).filter(name=>/^[\w-]+\.js$/.test(name))){
   const source=readFileSync(path.join(assets,artifact),'utf8');
   for(const match of source.matchAll(/throw (?:new )?Error\([`'"]E2EE_INVALID_KEY_BUNDLE[`'"]\)/g)){
    const at=match.index,before=source.slice(0,at),lineNumber=before.split('\n').length-1,columnNumber=at-before.lastIndexOf('\n')-1;
    const condition="(()=>{const frames=(new globalThis.Error()).stack.split(String.fromCharCode(10)).slice(1,10).flatMap(frame=>{const match=/[/]assets[/]([a-zA-Z0-9_.-]+[.]js):([0-9]+):([0-9]+)/.exec(frame);return match?[{artifact:match[1],line:Number(match[2]),column:Number(match[3])}]:[];});console.info('GENESIS_QA_KEY_BUNDLE_REFUSAL '+JSON.stringify(frames));return false;})()";
    await debug.send('Debugger.setBreakpointByUrl',{url:baseURL+'/assets/'+artifact,lineNumber,columnNumber,condition});
   }
  }
  report.diagnosticLogpoint={artifacts:candidates.map(row=>row.file),pauses:false};
  if(membershipJourney||protectedMembershipJourney){
   let points=0;
   let failurePoints=0;
   for(const artifact of readdirSync(assets).filter(name=>/^private-security-ui-[\w-]+\.js$/.test(name))){
    const source=readFileSync(path.join(assets,artifact),'utf8'),pattern=/\b(?:let|const|var)\s+([\w$]+)=([\w$]+) instanceof Error\?\2.message:(?:``|"");return \1===`E2EE_BROWSER_EXPORT_LIMIT`/,found=pattern.exec(source);if(!found)continue;
    const at=source.indexOf('return '+found[1]+'===`E2EE_BROWSER_EXPORT_LIMIT`',found.index);assert(at>=0);
    const preceding=source.slice(0,at),condition=`(()=>{const reason=${found[2]},message=reason instanceof Error?reason.message:'',code=/^E2EE_[A-Z_]+$/.test(message)?message:'NON_TECHNICAL_ERROR',frames=(typeof reason?.stack==='string'?reason.stack:'').split(String.fromCharCode(10)).slice(1,9).flatMap(frame=>{const match=/[/]assets[/]([a-zA-Z0-9_.-]+[.]js):([0-9]+):([0-9]+)/.exec(frame);return match?[{artifact:match[1],line:Number(match[2]),column:Number(match[3])}]:[];});console.info('GENESIS_QA_MEMBERSHIP_REFUSAL '+JSON.stringify({code,frames}));return false;})()`;
    await debug.send('Debugger.setBreakpointByUrl',{url:baseURL+'/assets/'+artifact,lineNumber:preceding.split('\n').length-1,columnNumber:at-preceding.lastIndexOf('\n')-1,condition});failurePoints++;
   }
   assert(failurePoints>0,'Actual membership refusal mapper observed without pausing');report.membershipFailureLogpoints=failurePoints;
   for(const artifact of readdirSync(assets).filter(name=>/^shared-web-live-[\w-]+\.js$/.test(name))){
    const source=readFileSync(path.join(assets,artifact),'utf8'),start=source.indexOf('membership:async(');if(start<0)continue;
    const end=source.indexOf(',loadRequest:',start);assert(end>start,'Actual membership callback boundary');const body=source.slice(start,end);
    const markers=[['callback-enter',/membership:async\([^)]*\)=>\{/],['durable-intent-follow',/let [\w$]+=await [\w$]+\.follow\(/],
     ['completed-operation-inspection',/let [\w$]+=await [\w$]+\.completedCurrentPrivateMembershipOperation\(/],['modal-request',/await [\w$]+\([\w$]+\.ownerId,[^;]*\.intentId\)/]];
    for(const [label,pattern]of markers){const match=pattern.exec(body);assert(match,'Actual membership diagnostic marker '+label);let at=start+match.index;if(label==='callback-enter')at+=match[0].length;
     const preceding=source.slice(0,at),condition=`(()=>{console.info('GENESIS_QA_MEMBERSHIP_PHASE '+${JSON.stringify(JSON.stringify({label,artifact}))});return false;})()`;
     await debug.send('Debugger.setBreakpointByUrl',{url:baseURL+'/assets/'+artifact,lineNumber:preceding.split('\n').length-1,columnNumber:at-preceding.lastIndexOf('\n')-1,condition});points++;
    }
   }
   assert(points>=4,'Non-pausing membership phase observation required');report.membershipDiagnosticLogpoints=points;
  }
 }
 debug.on('Debugger.paused',event=>{
  const code=event.data?.description?.match(/(?:E2EE|BACKUP)_[A-Z_]+/)?.[0];
  if(code&&!report.caughtCodes.includes(code)){report.caughtCodes.push(code);report.caughtFrames.push({code,functions:event.callFrames.slice(0,8).map(frame=>frame.functionName)});console.log('DIAGNOSTIC '+code);}
  if(!code&&event.data?.description){const message=event.data.description.split('\n')[0].slice(0,160);if(message!=='Promise'&&!message.startsWith('Error: Minified React error #460'))console.log('SYNTHETIC CAUGHT '+redactPrivateText(message));}
  void debug.send('Debugger.resume').catch(()=>{});
 });
 page.on('pageerror',error=>{
  report.pageErrors.push(redactPrivateText(error.message));
  const frames=String(error.stack??'').match(/\/assets\/[a-zA-Z0-9_-]+\.js:\d+:\d+/g)??[];
  (report.pageErrorFrames??=[]).push({check:activeCheck,frames:frames.slice(0,12)});
 });
 page.on('console',message=>{const prefix='GENESIS_QA_KEY_BUNDLE_REFUSAL ';if(message.text().startsWith(prefix)){report.keyBundleRefusals.push(JSON.parse(message.text().slice(prefix.length)));console.log(message.text());save();}});
 page.on('console',message=>{const prefix='GENESIS_QA_MEMBERSHIP_PHASE ';if(message.text().startsWith(prefix)){const value=JSON.parse(message.text().slice(prefix.length));(report.membershipDiagnostics??=[]).push({...value,observedAt:Date.now()});console.log(message.text());save();}});
 page.on('console',message=>{const prefix='GENESIS_QA_MEMBERSHIP_REFUSAL ';if(message.text().startsWith(prefix)){(report.membershipRefusals??=[]).push(JSON.parse(message.text().slice(prefix.length)));console.log(message.text());save();}});
 page.on('requestfailed',request=>{const url=new URL(request.url());if(url.origin!==baseURL||!/^\/api\/e2ee\/v1\/[a-z-]+$/.test(url.pathname))return;
  const reason=request.failure()?.errorText??'';const code=/^net::ERR_[A-Z_]+$/.test(reason)?reason:'UNKNOWN_NETWORK_FAILURE';
  report.networkFailures.push({path:url.pathname,code});save();
 });
 page.on('console',message=>{const prefix='GENESIS_QA_IDB_FAILURE ',refusal='GENESIS_QA_MIGRATION_REFUSAL ',history='GENESIS_QA_HISTORY_GUARD ',frames='GENESIS_QA_MIGRATION_FRAMES ',predicates='GENESIS_QA_CUSTODY_PREDICATES ',failure='GENESIS_QA_MIGRATION_ERROR ';if(message.text().startsWith(prefix)){report.storageFailures.push(JSON.parse(message.text().slice(prefix.length)));save();}else if(message.text().startsWith(refusal)){report.migrationRefusals.push(message.text().slice(refusal.length));console.log(message.text());save();}else if(message.text().startsWith(history)){report.historyGuards.push(JSON.parse(message.text().slice(history.length)));console.log(message.text());save();}else if(message.text().startsWith(frames)){report.custodyFrames.push(JSON.parse(message.text().slice(frames.length)));console.log(message.text());save();}else if(message.text().startsWith(predicates)){report.custodyPredicates.push(JSON.parse(message.text().slice(predicates.length)));console.log(message.text());save();}else if(message.text().startsWith(failure)){report.migrationErrorFrames.push(JSON.parse(message.text().slice(failure.length)));console.log(message.text());save();}});
 page.on('response',async response=>{
  if(response.url()===baseURL+'/api/bootstrap'){const body=await response.json().catch(()=>null);console.log('BOOTSTRAP '+JSON.stringify({status:response.status(),keyMode:body?.workspace?.keyMode,keyPresent:!!body?.workspace?.key}));}
  if(response.url().startsWith(baseURL+'/api/e2ee/v1/')){
   const path=new URL(response.url()).pathname;
   const packet=response.request().postDataJSON();const action=packet?.command?.action;
   console.log('TRANSPORT '+path+' '+(typeof action==='string'?action:'')+' '+response.status());
   const key=path+':'+(typeof action==='string'?action:'directory-or-status')+':'+response.status();report.transportCounts??={};report.transportCounts[key]=(report.transportCounts[key]??0)+1;
   if(response.status()===429)await recordRateLimit(response,typeof action==='string'?action:null);
  }
  if(response.url().startsWith(baseURL+'/api/')&&response.status()>=400){const body=await response.json().catch(()=>null);report.apiErrors.push({path:new URL(response.url()).pathname,status:response.status(),code:typeof body?.error==='string'&&/^[A-Z0-9_]+$/.test(body.error)?body.error:null});}
 });
 await check('synthetic pilot and ordinary account',async()=>{
  const status=await(await context.request.get('/api/e2ee/v1/status')).json();assert.equal(status.pilotAllowed,true);assert.equal(status.scopes.length,0);
  const session=await(await context.request.get('/api/session')).json();assert.equal(session.user.isAdmin,false);assert(session.user.email.endsWith('@example.invalid'));assert(session.user.uid.startsWith('qa-'));fixtureOwnerId=session.user.uid;
 });
 await check('legacy personal task survives reload before transfer',async()=>{
  await page.goto('/?lang=ru#today');
  // Local previews intentionally do not auto-register a service worker. Install
  // the exact production worker, including its real precache and client fence.
  await page.evaluate(async()=>{await navigator.serviceWorker.register('/sw.js',{scope:'/'});await navigator.serviceWorker.ready;});
  await page.reload();await page.waitForFunction(()=>!!navigator.serviceWorker.controller);
  await page.getByRole('button',{name:'Создать задачу',exact:true}).first().click();
  const dialog=page.getByRole('dialog',{name:'Создать · Личное дело',exact:true});
  await dialog.getByRole('textbox',{name:'Новая задача',exact:true}).fill(canary);await dialog.getByRole('button',{name:'Добавить задачу',exact:true}).click();
  await dialog.waitFor({state:'hidden'});await page.reload();await page.getByRole('button',{name:`Завершить задачу «${canary}»`,exact:true}).waitFor();
 });
 if(linkPreviewJourney)await check('ordinary preview sends only the resource URL',()=>checkLinkPreview(false));
 await check('ordinary legacy workspace project is saved before encryption',async()=>{
  if(diagnostics)await debug.send('Debugger.setPauseOnExceptions',{state:'all'});
  await page.getByRole('button',{name:'Дела',exact:true}).first().click();await page.getByRole('button',{name:'Создать проект',exact:true}).click();
  const dialog=page.getByRole('dialog',{name:'Новый проект',exact:true});await dialog.getByRole('textbox',{name:'Новый проект или подпроект',exact:true}).fill('Private workspace project');
  const saved=page.waitForResponse(response=>new URL(response.url()).pathname==='/api/workspace'&&response.request().method()==='PUT',{timeout:20000});void saved.catch(()=>{});
  await dialog.getByRole('button',{name:/^(Сохранить|Создать проект)$/}).click();assert((await saved).ok());await debug.send('Debugger.setPauseOnExceptions',{state:'none'});
 });
 if(sharedJourney||localWorkJourney||mixedOfflineJourney)await check('ordinary owner has real legacy shared space project and task content before transfer',async()=>{
  const session=await(await context.request.get('/api/session')).json(),headers={Origin:baseURL,'X-CSRF-Token':session.csrf};
  const post=async(path,data)=>{const response=await context.request.post('/api/'+path,{headers,data});assert(response.ok(),path+': '+response.status());return response.json();};
  const space=(await post('shared/spaces',{title:'PRIVATE SHARED SPACE '+canary})).space;
  const project=(await post(`shared/spaces/${space.id}/projects`,{title:'PRIVATE SHARED PROJECT '+canary,layout:'board'})).project;
  let member,inbox;
  if(membershipJourney||sharedLocalWorkJourney||protectedMembershipJourney||mixedOfflineJourney){
   const guest=await browser.newContext({baseURL});
   try{
    await guest.route(/https?:\/\//,route=>new URL(route.request().url()).origin===baseURL?route.continue():route.abort());
    const admitted=await guest.request.get('/api/qa/login?tier=premium4life');assert(admitted.ok());
    const target=(await(await guest.request.get('/api/session')).json());member={uid:target.user.uid,name:target.user.name,email:target.user.email};
    const invitation=(await post(`shared/projects/${project.id}/invitations`,{email:member.email,role:'member'})).invitation;
    const accepted=await guest.request.post('/api/shared/invitations/accept',{headers:{Origin:baseURL,'X-CSRF-Token':target.csrf},data:{id:invitation.id}});
    assert(accepted.ok(),'Synthetic invite acceptance: '+accepted.status()+' '+String((await accepted.json()).error??''));
    const elevated=await context.request.patch(`/api/shared/spaces/${space.id}/members/${member.uid}`,{headers,data:{role:'member'}});assert(elevated.ok());
    const projects=await(await context.request.get(`/api/shared/spaces/${space.id}/projects`)).json();inbox=projects.projects.find(row=>row.isInbox);assert(inbox);
   }finally{await guest.close();}
  }
  const body=await(await context.request.get(`/api/shared/projects/${project.id}`)).json(),status=body.statuses.find(row=>!row.isDone);assert(status);
  const file=sharedFilesJourney?Buffer.alloc(1300*1024,'SYNTHETIC PRIVATE FILE\n'):null;
  if(file)file.write(privateMarkers.attachment+'\n');
  const image=sharedFilesJourney?Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl6lWQAAAAASUVORK5CYII=','base64'):null;
  const task=(await post(`shared/projects/${project.id}/tasks`,{title:'PRIVATE SHARED TASK '+canary,description:'Retained shared task body '+canary,statusId:status.id,requestId:crypto.randomUUID(),
   ...file?{attachments:[{name:'retained-private-file.txt',data:'data:text/plain;base64,'+file.toString('base64')}],imageData:'data:image/png;base64,'+image.toString('base64')}:{}})).task;
  sharedFixture={space,project,task,file,image,member,inbox};
  if(mixedProjectsJourney){
   const otherSpace=mixedSameSpace?space:(await post('shared/spaces',{title:'Ordinary space B'})).space;
   const category=(await post(`shared/spaces/${otherSpace.id}/project-categories`,{title:'Ordinary B category'})).category;
   const otherProject=(await post(`shared/spaces/${otherSpace.id}/projects`,{title:'Ordinary project B',layout:'board',categoryId:category.id})).project;
   await post(`shared/projects/${otherProject.id}/comments`,{body:'Ordinary B discussion',mentionIds:[]});
   const otherSnapshot=await(await context.request.get('/api/shared/projects/'+otherProject.id)).json();
   const otherTask=(await post(`shared/projects/${otherProject.id}/tasks`,{title:'Ordinary edit target B',statusId:otherSnapshot.statuses[0].id})).task;
   sharedFixture.neighbor={space:otherSpace,project:otherProject,task:otherTask,category};
   const guest=await browser.newContext({baseURL});
   try{
    await guest.request.get('/api/qa/login?tier=premium4life');
    const target=await(await guest.request.get('/api/session')).json();
    for(const id of [project.id,otherProject.id]){
     const invitation=(await post(`shared/projects/${id}/invitations`,{email:target.user.email,role:'member'})).invitation;
     assert((await guest.request.post('/api/shared/invitations/accept',{headers:{Origin:baseURL,'X-CSRF-Token':target.csrf},data:{id:invitation.id}})).ok());
    }
   }finally{await guest.close();}
  }
  if(protectedTemplatesJourney){
   const title='PRIVATE TEMPLATE '+canary;
   const libraryProjectId=protectedMembershipJourney?inbox.id:project.id;
   if(protectedMembershipJourney)assert.notEqual(libraryProjectId,project.id,'Protected rotation requires a distinct source project');
   const template=await post(`shared/spaces/${space.id}/templates`,{
    operationId:crypto.randomUUID(),title,projectId:libraryProjectId,sourceProjectId:project.id,sourceTaskId:task.id,
    capture:{calendarMode:'profane',calendarContext:{version:2,timeZone:'Europe/Moscow',gregorianYearStart:'january'},anchorDate:'2026-01-15'},
   });
   const original=await context.request.get(`/api/shared/templates/${template.id}?language=ru`);
   assert(original.ok(),'Legacy template capture must open before migration');
   const {manifest,projectId:storedLibraryId}=(await original.json()).template;
   assert.equal(storedLibraryId,libraryProjectId);
   assert.deepEqual(manifest.tasks.map(row=>row.title),[task.title]);
   sharedFixture.template={id:template.id,title,libraryProjectId};
  }
  if(activityJourney){
   const response=await context.request.get(`/api/shared/projects/${project.id}/activity?taskId=${task.id}`);
   assert(response.ok());
   const {events}=await response.json();
   assert(events.some(event=>event.action==='task.created'&&event.objectId===task.id));
  }
  if(automationJourney){
   const title=canary+' retained priority rule';
   const definition={schemaVersion:1,trigger:{type:'created'},conditions:[],actions:[{type:'priority',value:2}],calendarMode:'profane',
    calendarContext:{version:2,timeZone:'UTC',gregorianYearStart:'march'}};
   const rulePath=`shared/projects/${project.id}/automations`;
   const {rule}=await post(rulePath,{operationId:crypto.randomUUID(),title,enabled:true,definition});
   const legacyTaskTitle=canary+' with an existing legacy run';
   const {task:legacyTask}=await post(`shared/projects/${project.id}/tasks`,{title:legacyTaskTitle,statusId:status.id,requestId:crypto.randomUUID()});
   const prior=await context.request.get(`/api/${rulePath}/${rule.id}/runs`);assert(prior.ok());
   const {runs}=await prior.json();assert.equal(runs.length,1);
   assert.equal(runs[0].taskId,legacyTask.id);assert.equal(runs[0].state,'pending');
   sharedFixture.automation={title,legacyTaskTitle,legacyTaskId:legacyTask.id,
    triggeredTitle:canary+' with enabled rule',disabledTitle:canary+' after disabling the rule'};
  }
  if(importHistoryJourney){sharedFixture.importHistory=await seedProjectImportHistory({context,baseURL,space,project,task,canary});report.importHistorySeed=true;}
  if(sharedRecordsJourney){sharedFixture.records=await seedSharedRecords({context,baseURL,space,project,task,canary,comment:privateMarkers.comment});report.sharedRecordsSeed={maps:2,mapVersions:4,disabledAutomation:true,workflowVersions:2,comments:2};}
  if(file){
   assert.equal(task.attachments.length,1);const source=new URL(task.attachments[0].url,baseURL);assert.equal(source.origin,baseURL);
   const response=await context.request.get(source.href);assert(response.ok());assert.deepEqual(await response.body(),file);
   report.sharedFile={bytes:file.length,legacyReadback:true};
  }
 });
 if(localWorkJourney)await check('a closed workflow editor retains its unsent numeric draft in the legacy device journal',async()=>{
  const {project,space}=sharedFixture;
  const target=new URL('/',baseURL);
  for(const [key,value]of Object.entries({lang:'ru',affairs:'shared',space:space.id,project:project.id,projectView:'board'}))target.searchParams.set(key,value);
  target.hash='projects';
  await page.goto(target.href);
  await page.locator('.workspace-startup-gate').waitFor({state:'hidden',timeout:60000});
  await page.locator('[data-planning-trigger]').click();
  const planning=page.locator('.shared-planning-dialog'),workflow=planning.locator('[data-workflow-panel]');
  await workflow.locator(':scope > summary').click();
  await workflow.getByRole('button',{name:'Настроить',exact:true}).click();
  const value=713921;
  await workflow.getByRole('textbox',{name:'Лимит незавершённых задач',exact:true}).first().fill(String(value));
  const prefix=`genesis-shared-work-drafts-v1:${fixtureOwnerId}:${project.id}:workflow:`;
  await page.waitForFunction(prefix=>Object.keys(localStorage).some(key=>key.startsWith(prefix)),prefix);
  await planning.getByRole('button',{name:'Закрыть',exact:true}).click();
  await planning.waitFor({state:'hidden'});
  if(sharedLocalWorkJourney){
   await page.getByRole('button',{name:'Команда и приглашения',exact:true}).click();
   const access=page.locator('.shared-team-permissions').locator(`[data-project-access-user-id="${sharedFixture.member.uid}"]`);
   await access.locator(':scope > summary').click();
   const allProjects=access.getByRole('checkbox',{name:'Все проекты пространства, включая будущие',exact:true});
   await allProjects.waitFor();
   if(await allProjects.isChecked())await allProjects.uncheck();
   const rule=access.locator(`[data-access-project-id="${project.id}"]`).getByRole('combobox',{name:'Правило доступа',exact:true});
   await rule.selectOption('viewer');
   const draftCopy=JSON.parse(readFileSync('app/workflow-draft-translations.json','utf8')).ru;
   await access.getByRole('status').filter({hasText:draftCopy.saved}).waitFor();
   await page.waitForFunction(prefix=>Object.keys(localStorage).some(key=>key.startsWith(prefix)),
    `genesis-shared-work-drafts-v1:${fixtureOwnerId}:${space.id}:project-access:`);
  }
  await page.goto('/?lang=ru#today');
  const workflowState=await (await context.request.get(`/api/shared/projects/${project.id}/workflow`)).json();
  assert(!workflowState.config.statuses.some(status=>status.wipLimit===value));
  report.localWorkDraft={legacyJournalPresent:true,liveDefinitionUnchanged:true,value};
 });
 await check('mounted migration creates and requires both recovery downloads',async()=>{
  await page.evaluate(marker=>{
   const user=JSON.parse(localStorage.getItem('genesis-last-user-v2'));if(!user?.uid)throw Error('Missing ordinary cached owner');
   user.syncRouting={mode:'category',defaultAccountIds:[user.uid],categoryAccountIds:{[marker]:[user.uid]}};
   localStorage.setItem('genesis-last-user-v2',JSON.stringify(user));
  },cacheCanary);
  await page.getByRole('button',{name:'Открыть личный кабинет и настройки',exact:true}).click();
  await page.locator('[data-settings-tab=account]').click();await page.getByRole('button',{name:migration.title,exact:true}).click();
  const dialog=page.locator('.private-migration-dialog');await dialog.getByRole('button',{name:migration.generate,exact:true}).click();
  assert(await dialog.getByRole('button',{name:migration.saved,exact:true}).isDisabled());
  const fileDownload=page.waitForEvent('download');await dialog.getByRole('button',{name:migration.saveFile,exact:true}).click();
  kit=JSON.parse((await downloadBytes(await fileDownload)).toString('utf8'));
  assert(await dialog.getByRole('button',{name:migration.saved,exact:true}).isDisabled());
  const secretDownload=page.waitForEvent('download');await dialog.getByRole('button',{name:migration.saveSecret,exact:true}).click();
  secret=(await downloadBytes(await secretDownload)).toString('utf8').trim();assert.match(secret,/^[A-Za-z0-9_-]{43}$/);
  if(largeInitial)retainRecoveryMaterial();
  await dialog.getByRole('button',{name:migration.saved,exact:true}).click();assert(await dialog.getByRole('button',{name:migration.begin,exact:true}).isDisabled());
 });
 await check('recovery confirmation has no horizontal overflow at all required widths',async()=>{
  for(const width of [360,390,768,1440]){
   await page.setViewportSize({width,height:1000});
   const size=await page.locator('.private-migration-dialog').evaluate(element=>({scroll:element.scrollWidth,width:element.clientWidth}));assert(size.scroll<=size.width+1);
   await page.screenshot({path:`${output}/migration-confirm-${width}.png`,fullPage:true,animations:'disabled'});
  }
 });
 const compatibility=process.env.GENESIS_QA_FOLLOWUP_SCOPE;
 if(compatibility==='enrollment-old-client'||compatibility==='enrollment-old-api'){
  await check('mixed-version transfer leaves legacy data intact and creates zero scopes',async()=>{
   const dialog=page.locator('.private-migration-dialog'),oldClient=compatibility==='enrollment-old-client';
   await recoveryInput(dialog);
   const response=page.waitForResponse(r=>new URL(r.url()).pathname==='/api/e2ee/v1/'+(oldClient?'bootstrap':'enrollment-bootstrap')&&r.request().method()==='POST');
   await dialog.getByRole('button',{name:migration.begin,exact:true}).click();
   assert.equal((await response).status(),oldClient?403:404);
   await dialog.getByRole('alert').filter({hasText:oldClient?migration.reauthRequired:migration.serverUpdate}).waitFor();
   if(oldClient){
    let standardLogin=false;
    await page.route('**/api/auth/google/start?*',async route=>{
     const url=new URL(route.request().url());assert.equal(url.searchParams.get('purpose'),'login');
     standardLogin=true;await login(context);await route.fulfill({status:302,headers:{location:baseURL+'/?lang=ru#today'}});
    });
    await Promise.all([page.waitForNavigation({waitUntil:'domcontentloaded'}),dialog.getByRole('button',{name:migration.reauth,exact:true}).click()]);
    assert(standardLogin);
   }else await page.reload();
   const status=await(await context.request.get('/api/e2ee/v1/status')).json();
   assert.equal(status.scopes.length,0);
   await page.getByRole('button',{name:`Завершить задачу «${canary}»`,exact:true}).waitFor();
  });
 }else{
 await check('explicit personal transfer requires the scoped provider confirmation and retains the original intent',async()=>{
  const dialog=page.locator('.private-migration-dialog');await recoveryInput(dialog);
  await dialog.getByRole('button',{name:migration.begin,exact:true}).click();
  await dialog.getByRole('alert').filter({hasText:migration.reauthRequired}).waitFor();
  assert.equal((await(await context.request.get('/api/e2ee/v1/status')).json()).scopes.length,0);
  await confirmThroughForm(dialog);
  await page.getByRole('button',{name:'Открыть личный кабинет и настройки',exact:true}).click();
  await page.locator('[data-settings-tab=account]').click();await page.getByRole('button',{name:migration.title,exact:true}).click();
  await dialog.getByRole('button',{name:migration.begin,exact:true}).waitFor();
 });
 if(profileOnly){
  await check('profiled transfer pauses without activating its scope',async()=>{
   const dialog=page.locator('.private-migration-dialog');await recoveryInput(dialog);
   await debug.send('Profiler.enable');await debug.send('Profiler.start');
   await dialog.getByRole('button',{name:migration.begin,exact:true}).click();
   await new Promise(resolve=>setTimeout(resolve,45000));
   const {profile}=await debug.send('Profiler.stop');
   const counts=new Map();for(const id of profile.samples??[])counts.set(id,(counts.get(id)??0)+1);
   const hot=profile.nodes.map(node=>({function:node.callFrame.functionName,url:node.callFrame.url,line:node.callFrame.lineNumber,column:node.callFrame.columnNumber,samples:counts.get(node.id)??0}))
    .filter(node=>node.samples).sort((a,b)=>b.samples-a.samples);
   writeFileSync(`${output}/migration-cpu-profile.json`,JSON.stringify({synthetic:true,durationMicroseconds:profile.endTime-profile.startTime,samples:profile.samples?.length,hot},null,2));
   await dialog.getByRole('button',{name:migration.stop,exact:true}).click();await dialog.locator('input[type=password]').waitFor({timeout:60000});
   const status=await(await context.request.get('/api/e2ee/v1/status')).json();assert(status.scopes.length>0&&status.scopes.every(scope=>scope.state!=='active'));
  });
 }else if(compatibility==='commit-cancel'||compatibility==='commit-cancel-after'){
  const alreadyAccepted=compatibility==='commit-cancel-after';
  await check(alreadyAccepted?'cancelling an already accepted commit resolves its exact receipt and keeps the scope active':'cancelling an undelivered commit preserves the original and never activates the scope',async()=>{
   const copyPath='contracts/e2ee/migration-cancel-copy-v1.json';
   const compiledRevision=process.env.GENESIS_QA_WEB_REVISION;
   if(compiledRevision)assert(/^[a-f0-9]{40}$/.test(compiledRevision));
   const copyBytes=compiledRevision?execFileSync('git',['show',compiledRevision+':'+copyPath]):readFileSync(copyPath);
   const copy=JSON.parse(copyBytes).ru;
   report.cancelCopySha256=createHash('sha256').update(copyBytes).digest('hex');
   const dialog=page.locator('.private-migration-dialog');
   const interrupted=await interruptMigrationCommit({page,context,baseURL,when:alreadyAccepted?'after':'before',reload:!alreadyAccepted,dialog,start:async()=>{
    await recoveryInput(dialog);await dialog.getByRole('button',{name:migration.begin,exact:true}).click();
   }});
   const actions=[];
   page.on('request',request=>{
    if(request.method()==='POST'&&new URL(request.url()).pathname==='/api/e2ee/v1/command')
      actions.push(request.postDataJSON()?.command?.action);
   });
   await recoveryInput(dialog);await dialog.getByRole('checkbox',{name:copy.confirm,exact:true}).check();
   let resolverReceipt;
   const endpoint=baseURL+'/api/e2ee/v1/command';
   const captureReceipt=async route=>{
    const command=route.request().postDataJSON()?.command;
    if(command?.action!=='migration-cancel')return route.continue();
    const reply=await route.fetch({maxRetries:0});
    resolverReceipt={status:reply.status(),result:await reply.json()};
    await route.fulfill({response:reply});
   };
   if(alreadyAccepted)await page.route(endpoint,captureReceipt);
   try{
    await dialog.getByRole('button',{name:copy.action,exact:true}).click();
    if(alreadyAccepted){
     await dialog.waitFor({state:'hidden',timeout:90000});
     assert.equal(resolverReceipt?.status,200);
     assert.deepEqual(resolverReceipt.result,interrupted.observedReceipt);
     report.resolvedAfterCommit={...await interrupted.acknowledge({repeatCommand:false}),receivedIdenticalReceipt:true};
    }
   }finally{if(alreadyAccepted)await page.unroute(endpoint,captureReceipt);}
   if(alreadyAccepted){
    await page.getByRole('button',{name:`Завершить задачу «${canary}»`,exact:true}).waitFor();
   }else{
    await dialog.getByText(copy.done,{exact:true}).waitFor({timeout:90000});
    await dialog.getByRole('button',{name:migration.close,exact:true}).click();
    const restoredState=()=>page.evaluate(({uid,marker})=>{
     const last=JSON.parse(localStorage.getItem('genesis-last-user-v2')||'null');
     const workspace=JSON.parse(localStorage.getItem('genesis-calendar-v2:'+uid)||'null');
     const restoredTask=workspace?.tasks?.find(task=>task.title===marker);
     return {profileOwnerMatches:last?.uid===uid,privateProfile:last?.privatePreferencesMode==='e2ee',
      workspacePresent:workspace!==null,workspaceTasks:workspace?.tasks?.length??null,
      workspaceHasTask:Boolean(restoredTask),taskId:restoredTask?.id,done:restoredTask?.done,
      dueDate:restoredTask?.dueDate,otherStoresWithTask:Object.entries(localStorage)
       .filter(([,value])=>value.includes(marker)).map(([key])=>key.split(':')[0]),
      localTaskPresent:Object.values(localStorage).some(value=>value.includes(marker))};
    },{uid:fixtureOwnerId,marker:canary});
    report.cancelledProfileBeforeReload=await restoredState();save();
    assert.equal(report.cancelledProfileBeforeReload.privateProfile,false);
    await page.getByRole('button',{name:`Завершить задачу «${canary}»`,exact:true}).waitFor();
    await page.reload();
    try{await page.getByRole('button',{name:`Завершить задачу «${canary}»`,exact:true}).waitFor();}
    finally{report.cancelledProfileAfterReload=await restoredState();save();}
    report.originalTaskVisibleAfterCancelReload=true;
    assert.equal(report.cancelledProfileAfterReload.taskId,report.cancelledProfileBeforeReload.taskId);
    assert.equal(report.cancelledProfileAfterReload.workspaceHasTask,true);
   }
   const scopes=(await(await context.request.get('/api/e2ee/v1/status')).json()).scopes.filter(scope=>scope.kind==='personal');
   const retained=await page.evaluate(marker=>Object.values(localStorage).some(value=>value.includes(marker)),canary);
   report.cancelPendingCommit={actions,state:scopes[0]?.state,scopes:scopes.length,retained};save();
   assert.equal(scopes.length,1);assert.equal(scopes[0].state,alreadyAccepted?'active':'preparing');if(!alreadyAccepted)assert.equal(retained,true);
   assert.equal(actions.filter(action=>action==='migration-cancel').length,1);assert(!actions.includes('migration-commit'));
  });
 }else{
 let personalStart=migration.begin;
 const commitLoss=['commit-before','commit-after'].includes(compatibility)?compatibility.slice('commit-'.length):null;
 let cutCommit;
 if(commitLoss)await check('a lost migration commit response survives a cold browser restart',async()=>{
  const dialog=page.locator('.private-migration-dialog');
  cutCommit=await interruptMigrationCommit({page,context,baseURL,when:commitLoss,dialog,
   start:async()=>{await recoveryInput(dialog);await dialog.getByRole('button',{name:migration.begin,exact:true}).click();}});
  if(commitLoss==='before')personalStart=migration.resume;
 });
 if(largeInitial||process.env.GENESIS_QA_FOLLOWUP_SCOPE==='interruption')await check('restart resumes a partially uploaded personal migration with the original recovery kit',async()=>{
  const endpoint=baseURL+'/api/e2ee/v1/command';
  const isPart=request=>request.url()===endpoint && request.postDataJSON()?.command?.action==='put';
  let accepted=0,disconnected=false;
  const observe=response=>{if(response.ok() && isPart(response.request()))accepted++;};
  const cut=async route=>{
   if(accepted>(largeInitial?63:0) && !disconnected && isPart(route.request())){
    disconnected=true;
    await context.setOffline(true);
    await route.abort('internetdisconnected');
   }else await route.continue();
  };
  page.on('response',observe);
  await page.route(endpoint,cut);
  try{
   const dialog=page.locator('.private-migration-dialog');
   await recoveryInput(dialog);
   const interrupted=page.waitForEvent('requestfailed',{predicate:r=>disconnected && isPart(r),timeout:largeInitial?largeWindow:180000});
   const earlyError=dialog.getByRole('alert').waitFor({timeout:largeInitial?largeWindow:180000}).then(async()=>{
    if(!disconnected)throw new Error('Migration refused before the interruption: '+await dialog.getByRole('alert').innerText());
    return interrupted;
   });
   await Promise.all([Promise.race([interrupted,earlyError]),dialog.getByRole('button',{name:migration.begin,exact:true}).click()]);
   await dialog.getByRole('alert').waitFor({timeout:60000});
  }finally{
   await page.unroute(endpoint,cut);
   page.off('response',observe);
   await context.setOffline(false);
  }
  const status=await(await context.request.get('/api/e2ee/v1/status')).json();
  assert(accepted>0 && disconnected);
  assert(status.scopes.some(scope=>scope.kind==='personal' && scope.state!=='active'));
  await page.reload();
  const reopened=page.locator('.private-migration-dialog');
  await reopened.getByRole('button',{name:migration.resume,exact:true}).waitFor({timeout:60000});
  report.interruptedMigration={confirmedWritesBeforeLoss:accepted,networkFailure:true,reloaded:true,activatedBeforeResume:false};
  personalStart=migration.resume;
 });
 await check('all personal sources transfer and activate through the mounted controller',async()=>{
  const dialog=page.locator('.private-migration-dialog');
  const commandRoute=/\/api\/e2ee\/v1\/command$/;
  const uploadAttempts=[];
  let firstUpload=null;
  const limitFirstUpload=async route=>{
   const request=route.request(),command=request.postDataJSON()?.command;
   if(command?.action!=='put'||!command.payload?.migrationId||firstUpload&&firstUpload!==command.operationId){
    await route.fallback();return;
   }
   firstUpload=command.operationId;
   uploadAttempts.push({at:Date.now(),sha256:createHash('sha256').update(request.postDataBuffer()).digest('hex')});
   if(uploadAttempts.length===1){
    await route.fulfill({status:429,contentType:'application/json',headers:{'Retry-After':'2'},
     body:JSON.stringify({error:'API_RATE_LIMIT'})});
   }else await route.continue();
  };
  if(diagnostics)await debug.send('Debugger.setPauseOnExceptions',{state:'all'});
  if(uploadRateProbe)await page.route(commandRoute,limitFirstUpload);
  const gate=page.locator('.private-vault-dialog:not(.private-migration-dialog)');
  if(commitLoss==='after')await page.locator('.private-vault-dialog:visible, .private-migration-dialog:visible').first().waitFor({timeout:60000});
  try{
   if(commitLoss==='after'&&await gate.isVisible()){
    await recoveryInput(gate);await gate.getByRole('button',{name:vault.unlock,exact:true}).click();await gate.waitFor({state:'hidden',timeout:60000});
   }else if(await continueMigration(dialog,commitLoss==='after'?migration.resume:personalStart,'personal')!=='active')throw new Error('Product migration refused: '+report.caughtCodes.join(', ')+'; '+await dialog.getByRole('alert').innerText());
  }finally{
   if(uploadRateProbe)await page.unroute(commandRoute,limitFirstUpload);
  }
  if(uploadRateProbe){
   assert.equal(uploadAttempts.length,2);
   assert.equal(uploadAttempts[0].sha256,uploadAttempts[1].sha256);
   assert(uploadAttempts[1].at-uploadAttempts[0].at>=2000);
   report.uploadRateProbe={syntheticFirstResponse:true,retryAfterSeconds:2,attempts:uploadAttempts};
  }
  if(cutCommit)report.commitRecovery=await cutCommit.acknowledge();
  await debug.send('Debugger.setPauseOnExceptions',{state:'none'});
  const status=await(await context.request.get('/api/e2ee/v1/status')).json();assert(status.scopes.some(scope=>scope.kind==='personal'&&scope.state==='active'));
  if(largeInitial){assert(initialPuts.size>10000);report.largeInitial.observedUniquePuts=initialPuts.size;save();}
  const session=await(await context.request.get('/api/session')).json();assert.equal(session.user.privatePreferencesMode,'e2ee');
  // privateVault is a client-derived routing flag. The identity response is
  // deliberately not an independent cryptographic authority or key export.
  const bootstrap=await context.request.get('/api/bootstrap');assert.equal(bootstrap.status(),409);
  assert.equal((await bootstrap.json()).error,'E2EE_UPGRADE_REQUIRED');
 });
 if(legacyStorageJourney)await check('activated account leaves neither its legacy raw key nor original private task in ordinary browser storage',async()=>{
  const result=await page.evaluate(({ownerId,marker})=>({
   rawKeyPresent:localStorage.getItem('genesis-workspace-device-key-v2:'+ownerId)!==null,
   privateTextPresent:Object.values(localStorage).some(value=>value.includes(marker))
  }),{ownerId:fixtureOwnerId,marker:canary});
  assert.deepEqual(result,{rawKeyPresent:false,privateTextPresent:false});
 });
 await check('activated account keeps private preferences out of the ordinary profile cache',async()=>{
  const result=await page.evaluate(marker=>{
   const user=JSON.parse(localStorage.getItem('genesis-last-user-v2'));
   return{mode:user?.privatePreferencesMode,fields:['advicePreferences','uiVisibility','syncRouting'].filter(name=>Object.hasOwn(user,name)),leaked:JSON.stringify(Object.entries(localStorage)).includes(marker)};
  },cacheCanary);
  assert.deepEqual(result,{mode:'e2ee',fields:[],leaked:false});
 });
 if(compatibility==='enrollment-closed')await check('owner closes enrollment for new transfers after activation',async()=>{
  const runtime=process.env.GENESIS_QA_BACKEND_RUNTIME,marker=JSON.parse(readFileSync(path.join(runtime,'owner.json')));
  assert.equal(marker.synthetic,true);assert.equal(marker.origin,baseURL);
  execFileSync(process.env.GENESIS_QA_PHP,['scripts/qa/set-fixture-enrollment.php',runtime,marker.runId,'off'],{windowsHide:true});
  const state=await(await context.request.get('/api/e2ee/v1/status')).json();
  assert.equal(state.pilotAllowed,false);assert(state.scopes.some(s=>s.kind==='personal'&&s.state==='active'));
 });
 await check('normal encrypted reader retains the original task',async()=>{
  const firstObservation=report.rateLimits.length;
  const readRoute=/\/api\/e2ee\/v1\/read$/;
  const retryAfterSeconds=3;
  let limitedAt=0,retriedAt=0,limitedObject;
  const limitFirstActiveGet=async route=>{
   const command=route.request().postDataJSON()?.command;
   if(command?.action!=='get')return route.fallback();
   if(limitedAt){
    if(command.payload?.objectId===limitedObject&&!retriedAt)retriedAt=Date.now();
    return route.fallback();
   }
   limitedAt=Date.now();limitedObject=command.payload?.objectId;
   await route.fulfill({status:429,contentType:'application/json',headers:{'Retry-After':String(retryAfterSeconds)},
    body:JSON.stringify({error:'API_RATE_LIMIT'})});
  };
  if(postActivationRateProbe)await page.route(readRoute,limitFirstActiveGet);
  try{
   await page.reload();const gate=page.locator('.private-vault-dialog');await gate.waitFor();await recoveryInput(gate);
   await gate.getByRole('button',{name:vault.unlock,exact:true}).click();await gate.waitFor({state:'hidden',timeout:largeInitial?largeWindow:60000});
   const startup=page.locator('.workspace-startup-gate');
   await withRateRetry('workspace becomes interactive after activation',async()=>{
    await page.getByRole('button',{name:`Завершить задачу «${canary}»`,exact:true}).waitFor();
    await startup.waitFor({state:'hidden'});
   },async()=>{
    const retry=startup.getByRole('button',{name:'Повторить',exact:true});
    if(await retry.isVisible())await retry.click();
   },firstObservation);
   if(postActivationRateProbe){
    assert(limitedAt>0&&retriedAt-limitedAt>=retryAfterSeconds*1000,'The protected get must honor Retry-After');
    report.postActivationRateProbe={syntheticFirstResponse:true,retryAfterSeconds,waitMilliseconds:retriedAt-limitedAt};save();
   }
  }finally{if(postActivationRateProbe)await page.unroute(readRoute,limitFirstActiveGet);}
 });
 if(linkPreviewJourney)await check('private preview requires consent and keeps the fragment on the client',()=>checkLinkPreview(true));
 await check('normal product edits persist through encrypted queue and reload',async()=>{
  // The first reload deliberately races the network write. Durability is local;
  // a fresh device must wait for the real retried ciphertext acknowledgement.
  const acknowledged=page.waitForResponse(response=>{
   if(new URL(response.url()).pathname!=='/api/e2ee/v1/command'||!response.ok())return false;
   const packet=response.request().postDataJSON();return packet?.command?.action==='put'&&packet.command.payload?.envelope?.context?.objectId==='personal-product-live-v1';
  },{timeout:90000});void acknowledged.catch(()=>{});
  await page.getByRole('button',{name:`Завершить задачу «${canary}»`,exact:true}).click();
  await page.getByRole('button',{name:`Вернуть задачу «${canary}»`,exact:true}).waitFor();
  await acknowledged;
  await page.reload();const gate=page.locator('.private-vault-dialog');await recoveryInput(gate);await gate.getByRole('button',{name:vault.unlock,exact:true}).click();await gate.waitFor({state:'hidden'});
  await page.getByRole('button',{name:`Вернуть задачу «${canary}»`,exact:true}).waitFor();
 });
 if(googleCopyJourney)await check('saved Google Tasks copy only checks delivery after response loss and reload',async()=>{
  const copy=JSON.parse(readFileSync(new URL('../../contracts/e2ee/google-copy-copy-v1.json',import.meta.url),'utf8')).ru;
  const operations={send:[],reconcile:[]};
  await page.route('**/api/private-services/google/copy',async route=>{
   const operation=route.request().postDataJSON();assert.equal(operation.accountId,syntheticGoogleAccount);assert.equal(operation.provider,'google-tasks');
   operations.send.push(operation.operationId);await route.abort('failed');
  });
  await page.route('**/api/private-services/google/copy/reconcile',async route=>{
   const operation=route.request().postDataJSON();assert.equal(operation.accountId,syntheticGoogleAccount);assert.equal(operation.provider,'google-tasks');
   operations.reconcile.push(operation.operationId);
   await route.fulfill({json:{operationId:operation.operationId,provider:'google-tasks',state:'complete',externalId:'synthetic-google-task'}});
  });
  const openCopy=async()=>{
   await page.getByRole('button',{name:`Редактировать задачу «${canary}»`,exact:true}).click();
   const panel=page.locator('.private-google-copy');
   await panel.locator('summary').click();
   await panel.getByRole('combobox').filter({has:page.getByRole('option',{name:'copy@example.invalid'})}).selectOption(syntheticGoogleAccount);
   return panel;
  };
  let panel=await openCopy();
  await panel.getByRole('checkbox').check();
  await panel.getByRole('button',{name:copy.send,exact:true}).click();
  await panel.getByRole('alert').waitFor();
  assert.equal(operations.send.length,1);

  await page.reload();
  const gate=page.locator('.private-vault-dialog');await recoveryInput(gate);
  await gate.getByRole('button',{name:vault.unlock,exact:true}).click();await gate.waitFor({state:'hidden'});
  panel=await openCopy();
  await panel.getByRole('button',{name:copy.pending,exact:true}).click();
  await panel.getByRole('button',{name:new RegExp('^'+copy.review+':')}).click();
  const checkDelivery=panel.getByRole('button',{name:copy.checkDelivery,exact:true});
  assert.equal(await checkDelivery.isDisabled(),true);
  await panel.getByRole('checkbox').check();await checkDelivery.click();
  await panel.getByRole('status').filter({hasText:copy.complete}).waitFor();
  assert.deepEqual(operations.reconcile,operations.send);

  await panel.getByRole('button',{name:copy.newCopy,exact:true}).click();
  const newSend=panel.getByRole('button',{name:copy.send,exact:true});
  assert.equal(await newSend.isDisabled(),true);
  await panel.getByRole('checkbox').check();await newSend.click();
  await panel.getByRole('alert').waitFor();
  assert.equal(operations.send.length,2);
  assert.notEqual(operations.send[1],operations.send[0]);
 });
 if(process.env.GENESIS_QA_FOLLOWUP_SCOPE==='calendar-direction-exit')await check('a direction exit retains the completed protected task and requires the same vault unlock',async()=>{
  const initial=(await(await context.request.get('/api/session')).json()).user;
  await page.locator('button.account-open').click();
  await page.locator('button[data-settings-tab=account]').click();
  page.once('dialog',dialog=>dialog.accept());
  await page.getByRole('button',{name:'Выйти для смены направления',exact:true}).click();
  await page.locator('button.google-login-primary').waitFor();
  assert.equal((await(await context.request.get('/api/session')).json()).user,null);
  assert.equal(await page.getByText(canary,{exact:true}).count(),0);
  const reopened=await context.request.get('/api/qa/login?tier=business&calendar_direction=sunna');
  assert(reopened.ok());
  const session=await(await context.request.get('/api/session')).json();
  assert.equal(session.user.uid,initial.uid);
  assert.equal(session.calendarDirection,'sunna');
  await page.goto('/sunna?lang=ru#today');
  const gate=page.locator('.private-vault-dialog');
  await gate.waitFor();
  assert.equal(await page.getByText(canary,{exact:true}).count(),0);
  await recoveryInput(gate);
  await gate.getByRole('button',{name:vault.unlock,exact:true}).click();
  await gate.waitFor({state:'hidden',timeout:60000});
  await page.locator('main[data-calendar-direction=sunna][aria-busy=false]').waitFor();
  const task=page.getByRole('button',{name:'Вернуть задачу «'+canary+'»',exact:true});
  await task.waitFor();
  assert.equal(await task.count(),1);
 });
 if(process.env.GENESIS_QA_FOLLOWUP_SCOPE==='personal-conflict')await check('two independent devices resolve a conflicting task through the locked workspace',async()=>{
  const otherContext=await browser.newContext(options);
  const endpoint='**/api/e2ee/v1/command';
  const personalPut=(request,objectId)=>{
   if(new URL(request.url()).pathname!=='/api/e2ee/v1/command'||request.method()!=='POST')return false;
   const value=request.postDataJSON()?.command;
   return value?.action==='put'&&value.payload?.envelope?.context?.objectId===objectId;
  };
  const taskPut=request=>personalPut(request,'personal-product-live-v1');
  const preferencePut=request=>personalPut(request,'personal-preferences-live-v1');
  const unlock=async target=>{
   const gate=target.locator('.private-vault-dialog');await recoveryInput(gate);
   await gate.getByRole('button',{name:vault.unlock,exact:true}).click();
  };
  const edit=async(target,original,replacement)=>{
   await target.getByRole('button',{name:'Редактировать задачу «'+original+'»',exact:true}).click();
   const editor=target.getByRole('dialog',{name:'Задача и её контекст',exact:true});
   await editor.getByRole('textbox',{name:'Название',exact:true}).fill(replacement);
   await editor.getByRole('button',{name:/^Сохранить(?: задачу)?$/}).click();
  };
  const completed=(target,title)=>target.getByRole('button',{name:'Вернуть задачу «'+title+'»',exact:true});
  const ready=async(target,title)=>{
   await completed(target,title).waitFor();
   const gate=target.locator('.workspace-startup-gate');
   const retry=gate.getByRole('button',{name:'Повторить',exact:true});
   if(await retry.isVisible())await retry.click();
   await gate.waitFor({state:'hidden',timeout:45000});
  };
  try{
   await otherContext.route(/https?:\/\//,route=>new URL(route.request().url()).origin===baseURL?route.continue():route.abort());
   await otherContext.addInitScript(()=>localStorage.setItem('genesis-language-v1','ru'));
   await login(otherContext);
   const other=await otherContext.newPage();other.setDefaultTimeout(45000);
   const preferenceModule=other.waitForResponse(response=>{
    const url=new URL(response.url());return response.ok()&&url.origin===baseURL&&/^\/assets\/preferences-product-[\w-]+\.js$/.test(url.pathname);
   },{timeout:45000});void preferenceModule.catch(()=>{});
   await other.goto('/?lang=ru#today');await unlock(other);await ready(other,canary);
   console.log('CONFLICT_QA second-open');
   // The second device confirms its initialized preferences while the first
   // browser still holds the same seed in its encrypted local queue.
   const initialized=other.waitForResponse(response=>response.ok()&&preferencePut(response.request()),{timeout:45000});void initialized.catch(()=>{});
   await other.evaluate(async url=>{
    const session=await(await fetch('/api/session',{cache:'no-store'})).json();
    const {privatePreferences}=await import(url);
    await privatePreferences(session.user.uid).update({});
   },(await preferenceModule).url());
   await initialized;
   const reconciledPreferences=page.waitForResponse(response=>response.ok()&&preferencePut(response.request())
    &&response.request().postDataJSON().command.payload.expectedObjectRevision===1,{timeout:45000});void reconciledPreferences.catch(()=>{});
   await page.bringToFront();await page.reload();await unlock(page);await ready(page,canary);
   await reconciledPreferences;
   console.log('CONFLICT_QA first-open');
   const local=canary+' local',remote=canary+' remote';
   let blocked=0;
   await page.route(endpoint,route=>{
    if(!taskPut(route.request()))return route.fallback();
    blocked++;return route.abort('failed');
   });
   const failed=page.waitForEvent('requestfailed',{predicate:taskPut,timeout:45000});void failed.catch(()=>{});
   await edit(page,canary,local);await failed;assert(blocked>=1);
   console.log('CONFLICT_QA first-draft');
   await page.reload();await page.locator('.private-vault-dialog').waitFor();await page.unroute(endpoint);
   await other.bringToFront();
   if(await other.locator('.private-vault-dialog').isVisible())await unlock(other);
   await ready(other,canary);
   const remoteReceipt=other.waitForResponse(response=>response.ok()&&taskPut(response.request()),{timeout:45000});void remoteReceipt.catch(()=>{});
   await edit(other,canary,remote);await remoteReceipt;await ready(other,remote);
   console.log('CONFLICT_QA second-write');
   await page.bringToFront();await unlock(page);
   const dialog=page.getByRole('dialog',{name:'Сравнить изменения',exact:true});
   await dialog.waitFor({timeout:45000});
   console.log('CONFLICT_QA review-open');
   const saveChoice=dialog.getByRole('button',{name:'Сохранить выбор',exact:true});
   assert(await saveChoice.isDisabled());
   assert.equal(await dialog.getByRole('radio').count(),2);
   assert(await dialog.getByText(local,{exact:false}).count()>0);
   assert(await dialog.getByText(remote,{exact:false}).count()>0);
   const previousTheme=await page.locator('html').getAttribute('data-genesis-theme');
   for(const theme of ['standart','standart-dark']){
    await page.evaluate(value=>document.documentElement.setAttribute('data-genesis-theme',value),theme);
    for(const width of [360,390,768,1440]){
     await page.setViewportSize({width,height:900});
     assert(await saveChoice.isVisible());
     const bounds=await dialog.boundingBox();assert(bounds&&bounds.x>=0&&bounds.x+bounds.width<=width+1);
     await dialog.screenshot({path:output+'/task-conflict-'+theme+'-'+width+'.png',animations:'disabled'});
    }
   }
   await page.evaluate(value=>document.documentElement.setAttribute('data-genesis-theme',value),previousTheme);
   await dialog.getByRole('radio',{name:/^На этом устройстве/}).check();
   assert(await saveChoice.isEnabled());
   const accepted=page.waitForResponse(response=>response.ok()&&taskPut(response.request()),{timeout:45000});void accepted.catch(()=>{});
   await saveChoice.click();await accepted;await completed(page,local).waitFor();
   await other.bringToFront();await other.reload();await unlock(other);await ready(other,local);
   await page.bringToFront();
   if(await page.locator('.private-vault-dialog').isVisible())await unlock(page);
   await ready(page,local);
   const restored=page.waitForResponse(response=>response.ok()&&taskPut(response.request()),{timeout:45000});void restored.catch(()=>{});
   await edit(page,local,canary);await restored;await completed(page,canary).waitFor();
   await otherContext.close();
   let idleWrites=0,idleReads=0;
   const countWrite=request=>{if(taskPut(request))idleWrites++;};
   const personalRead=response=>{
    const request=response.request();
    if(!response.ok()||new URL(request.url()).pathname!=='/api/e2ee/v1/read'||request.method()!=='POST')return false;
    const command=request.postDataJSON()?.command;
    return command?.action==='get'&&command.payload?.objectId==='personal-product-live-v1';
   };
   const countRead=response=>{if(personalRead(response))idleReads++;};
   page.on('request',countWrite);
   page.on('response',countRead);
   try{
    const refreshed=page.waitForResponse(personalRead,{timeout:45000});void refreshed.catch(()=>{});
    await page.evaluate(()=>window.dispatchEvent(new Event('focus')));
    await refreshed;
    await page.waitForLoadState('networkidle',{timeout:15000});
    assert.equal(idleWrites,0,'An unchanged rendered snapshot must never upload a new revision');
    idleReads=0;
    // Both protected observers poll every 30 seconds. Observe two cycles
    // after foreground reads have settled, with no synthetic refresh events.
    await new Promise(resolve=>setTimeout(resolve,65000));
    await page.waitForLoadState('networkidle',{timeout:15000});
    assert(idleReads>=2,'The protected workspace must actually be read while idle');
    assert.equal(idleWrites,0,'Background reads must not attempt a personal workspace write');
   }finally{page.off('request',countWrite);page.off('response',countRead);}
   report.personalConflict={explicitChoice:true,acceptedSignedWrite:true,otherDeviceReadback:true,identicalPreferencesConfirmed:true,idleReads,idleWrites,layouts:8};
  }finally{await otherContext.close();}
 });
 await check('offline unlock restores encrypted preferences and the edited task',async()=>{
  await context.setOffline(true);
  try{
   await page.reload();const gate=page.locator('.private-vault-dialog');await gate.waitFor();
   await gate.locator('input[type=password]').fill(secret);await gate.getByRole('button',{name:vault.offline,exact:true}).click();
   await gate.waitFor({state:'hidden'});await page.getByRole('button',{name:`Вернуть задачу «${canary}»`,exact:true}).waitFor();
   const fields=await page.evaluate(()=>Object.keys(JSON.parse(localStorage.getItem('genesis-last-user-v2'))).filter(key=>['advicePreferences','uiVisibility','syncRouting'].includes(key)));
   assert.deepEqual(fields,[]);await page.screenshot({path:`${output}/offline-private-workspace.png`,fullPage:true,animations:'disabled'});
  }finally{await context.setOffline(false);}
 });
 if(compatibility==='recovery-replacement'){
  const copy=JSON.parse(readFileSync('contracts/e2ee/recovery-replacement-copy-v2.json','utf8')).ru;
  const dialog=page.getByRole('dialog',{name:copy.title,exact:true});
  const press=(name)=>dialog.getByRole('button',{name,exact:true}).click();
  const status=(message)=>dialog.getByRole('status').filter({hasText:message}).waitFor();
  const open=async(firstRateObservation)=>{
   const startup=page.locator('.workspace-startup-gate');
   await withRateRetry('recovery replacement opens the account after workspace startup',
    ()=>startup.waitFor({state:'hidden',timeout:20000}),async()=>{
     const retry=startup.getByRole('button',{name:'Повторить',exact:true});
     if(await retry.isVisible())await retry.click();
    },firstRateObservation);
   await page.getByRole('button',{name:'Открыть личный кабинет и настройки',exact:true}).click();
   await page.locator('[data-settings-tab=account]').click();
   await page.getByRole('button',{name:copy.open,exact:true}).click();
   await dialog.getByText(copy.compatibility,{exact:true}).waitFor({state:'visible'});
   await press(copy.load);
  };
  const upload=(label,value)=>dialog.getByRole('group',{name:label,exact:true}).locator('input[type=file]')
   .setInputFiles({name:'qa-kit.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify(value))});
  const enter=(label,value)=>dialog.getByRole('group',{name:label,exact:true}).locator('input[type=password]').fill(value);
  let replacement;
  const unlockAndOpen=async(firstRateObservation)=>{
   const gate=page.locator('.private-vault-gate .private-vault-dialog');
   await gate.locator('input[type=password]').fill(secret);
   await gate.getByRole('button',{name:vault.unlock,exact:true}).click();
   await gate.waitFor({state:'hidden',timeout:60000});
   await open(firstRateObservation);
  };
  const coldOpen=async()=>{
   const firstRateObservation=report.rateLimits.length;
   await page.reload();
   await unlockAndOpen(firstRateObservation);
  };
  const prepare=async()=>{
   await press(migration.generate);
   const file=page.waitForEvent('download');await press(migration.saveFile);
   const nextKit=JSON.parse((await downloadBytes(await file)).toString('utf8'));
   const password=page.waitForEvent('download');await press(migration.saveSecret);
   replacement={kit:nextKit,secret:(await downloadBytes(await password)).toString('utf8').trim()};
   await press(migration.saved);
   await upload(copy.previous,kit);await enter(copy.previous,secret);
   await upload(copy.replacement,replacement.kit);await enter(copy.replacement,replacement.secret);
   await debug.send('Debugger.setPauseOnExceptions',{state:'all'});
   try{
    await press(copy.review);
    const heading=dialog.getByRole('heading',{name:copy.coverage,exact:true}),alert=dialog.getByRole('alert');
    await heading.or(alert).waitFor({timeout:60000});
    assert(await heading.isVisible(),'Recovery kit review refused: '+report.caughtCodes.join(', '));
   }finally{await debug.send('Debugger.setPauseOnExceptions',{state:'none'});}
   await debug.send('Debugger.setPauseOnExceptions',{state:'all'});
   try{
    await press(copy.confirm);
    const prepared=dialog.getByRole('status').filter({hasText:copy.prepared}),alert=dialog.getByRole('alert');
    await prepared.or(alert).waitFor({timeout:180000});
    assert(await prepared.isVisible(),'Recovery kit confirmation refused: '+report.caughtCodes.join(', '));
   }finally{await debug.send('Debugger.setPauseOnExceptions',{state:'none'});}
  };
  await check('replacement requires saved credentials and can be cancelled before delivery',async()=>{
   const firstRateObservation=report.rateLimits.length;
   await page.goto('/?lang=ru#today');
   await unlockAndOpen(firstRateObservation);
   let writes=0;const observe=r=>{if(r.url().endsWith('/api/e2ee/v1/recovery-replace'))writes++;};
   page.on('request',observe);
   try{await prepare();await press(copy.cancel);await status(copy.cancelled);assert.equal(writes,0);}
   finally{page.off('request',observe);}
  });
  await check('replacement reconciles the same signed operation after interruptions before and after acceptance',async()=>{
   await prepare();
   const endpoint='**/api/e2ee/v1/recovery-replace';
   const ids=[],remember=request=>ids.push(request.postDataJSON().plan.operationId);
   const before=async route=>{remember(route.request());await route.abort('failed');};
   await page.route(endpoint,before);
   try{await press(copy.apply);await status(copy.pending);}
   finally{await page.unroute(endpoint,before);}
   await coldOpen();await status(copy.pending);await press(copy.reconcile);
   const confirmCurrent=async()=>{
    await dialog.getByRole('alert').filter({hasText:copy.reauthRequired}).waitFor();
    const firstRateObservation=report.rateLimits.length;
    await confirmThroughForm(dialog,false);
    await unlockAndOpen(firstRateObservation);await status(copy.pending);
   };
   const reconcile=async(interrupt)=>{
    let resolveDelivery,rejectDelivery;
    const delivery=new Promise((resolve,reject)=>{resolveDelivery=resolve;rejectDelivery=reject;});
    const observe=async route=>{
     try{
      remember(route.request());const response=await route.fetch(),body=await response.json();
      if(interrupt&&response.ok())await route.abort('failed');
      else await route.fulfill({response});
      resolveDelivery({status:response.status(),body});
     }catch(error){rejectDelivery(error);await route.abort('failed').catch(()=>{});}
    };
    await page.route(endpoint,observe);
    const timeout=setTimeout(()=>rejectDelivery(new Error('Recovery request did not reach the API')),30000);
    try{
     const [received]=await Promise.all([delivery,press(copy.reconcile)]);
     if(received.status===429)throw new Error('Recovery request reached the API rate limit');
     return received;
    }finally{clearTimeout(timeout);await page.unroute(endpoint,observe);}
   };
   const coldRetry=async()=>{await coldOpen();await status(copy.pending);};
   await confirmCurrent();
   const receipt=await withRateRetry('recovery replacement delivery',async()=>{
    let received=await reconcile(true);
    if(received.status===403&&received.body?.error==='E2EE_REAUTH_REQUIRED'){
     await confirmCurrent();
     received=await reconcile(true);
    }
    assert.equal(received.status,200,'Recovery receipt refused: '+String(received.body?.error??received.status));
    await dialog.getByRole('alert').waitFor();
    return received;
   },coldRetry);
   await coldOpen();await status(copy.pending);
   const repeated=await withRateRetry('recovery replacement receipt',async()=>{
    const received=await reconcile(false);await status(copy.complete);return received;
   },coldRetry);
   assert.deepEqual(repeated,receipt);
   assert.equal(new Set(ids).size,1);assert.equal(ids[0],receipt.body.operationId);
   report.recoveryReplacement={operation:'same-operation',receipt:'same-receipt'};
  });
  await check('superseded kit cannot enroll a clean Web profile',async()=>{
   const clean=await browser.newContext({baseURL,locale:'ru-RU'});
   try{
    await clean.route(/https?:\/\//,route=>new URL(route.request().url()).origin===baseURL?route.continue():route.abort());
    await clean.addInitScript(()=>localStorage.setItem('genesis-language-v1','ru'));await login(clean);
    const fresh=await clean.newPage();await fresh.goto('/?lang=ru#today');
    const gate=fresh.locator('.private-vault-gate .private-vault-dialog');
    await recoveryInput(gate);await gate.getByRole('button',{name:vault.unlock,exact:true}).click();
    await gate.getByRole('alert').waitFor();
    assert.equal(await fresh.getByText(canary,{exact:true}).count(),0);
   }finally{await clean.close();}
  });
  kit=replacement.kit;secret=replacement.secret;
 }
 await check('clean browser cannot open content using identity alone or a wrong secret',async()=>{
  const clean=await browser.newContext({baseURL,locale:'ru-RU'});
  let other;
  try{
   await clean.route(/https?:\/\//,route=>new URL(route.request().url()).origin===baseURL?route.continue():route.abort());
   await clean.addInitScript(()=>localStorage.setItem('genesis-language-v1','ru'));await login(clean);other=await clean.newPage();
   if(report.personalConflict)other.on('response',response=>{
    if(response.status()===429&&response.url().startsWith(baseURL+'/api/e2ee/v1/'))void recordRateLimit(response);
   });
   other.on('pageerror',error=>report.pageErrors.push('clean browser: '+error.message));await other.goto('/?lang=ru#today');
   const gate=other.locator('.private-vault-dialog');await gate.waitFor();assert.equal(await other.getByText(canary,{exact:true}).count(),0);
   if (process.env.GENESIS_QA_VERIFY_RECOVERY_KITS === 'true') {
    const file = gate.locator('input[type=file]');
    const password = gate.locator('input[type=password]');
    const unlock = gate.getByRole('button',{name:vault.unlock,exact:true});
    const choose = value => file.setInputFiles({name:'fixture.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify(value))});
    const {createRecoveryKit} = await import('../../app/e2ee/keys.ts');
    const errorMarker='qa-foreign-kit-'+crypto.randomUUID();
    const foreign = await createRecoveryKit(errorMarker);
    const scanError=inspectSurfaces?trackPrivateMarkers(clean,{rejectedKit:errorMarker}):null;
    let markedRequests=0;
    const watchRejectedInput=request=>{
     if(request.url().includes(errorMarker)||request.postDataBuffer()?.includes(Buffer.from(errorMarker)))markedRequests++;
    };
    try {
     await choose(kit);
     assert(await unlock.isDisabled());
     if(scanError)clean.on('request',watchRejectedInput);
     await choose(foreign.kit);
     await gate.getByRole('alert').waitFor();
     assert.equal(await file.inputValue(), '');
     if(scanError){
      assert(!(await gate.getByRole('alert').innerText()).includes(errorMarker));
      report.rejectedKitSurfaces=await scanError(other,output,'rejected-kit-surfaces.json');
      report.rejectedKitSurfaces.markedRequests=markedRequests;
      assert.equal(markedRequests,0,'Reject a foreign recovery file locally');
      save();
     }
     assert.equal(await other.getByText(canary,{exact:true}).count(),0);
     const damaged = structuredClone(kit);
     const ciphertext = damaged.protectedKeys.ciphertext;
     assert.equal(typeof ciphertext, 'string');
     damaged.protectedKeys.ciphertext = (ciphertext[0]==='A'?'B':'A') + ciphertext.slice(1);
     await choose(damaged);
     await password.fill(secret);
     await unlock.click();
     await gate.getByRole('alert').waitFor();
     assert.equal(await other.getByText(canary,{exact:true}).count(),0);
     report.invalidRecoveryInputs={missingSecret:'disabled',foreignKit:'rejected on selection',damagedKit:'rejected on unlock'};
    } finally {clean.off('request',watchRejectedInput);foreign.secret.fill(0);}
   }
   const verifyWrongSecret=async()=>{
    await recoveryInput(gate,true);await gate.getByRole('button',{name:vault.unlock,exact:true}).click();await gate.getByRole('alert').waitFor();
   };
   const verifyValidSecret=async()=>{
    await recoveryInput(gate);await gate.getByRole('button',{name:vault.unlock,exact:true}).click();
    await gate.waitFor({state:'hidden',timeout:largeInitial?largeWindow:60000});
   };
   if(report.personalConflict){
    const reloadClean=async()=>{await other.reload();await gate.waitFor();};
    await withRateRetry('wrong secret after idle poll',verifyWrongSecret,reloadClean);
    await withRateRetry('valid secret after idle poll',verifyValidSecret,reloadClean);
   }else{
    await verifyWrongSecret();await verifyValidSecret();
   }
   await other.getByRole('button',{name:`Вернуть задачу «${canary}»`,exact:true}).waitFor();
   await other.screenshot({path:`${output}/clean-recovery.png`,fullPage:true,animations:'disabled'});
   if(mapHistory){
    const {verifyMigratedMapImages}=await import('./web-migrated-map-images.mjs');
    const moduleUrl=new URL('./web-migrated-map-images.mjs',import.meta.url);
    report.mapHistory.qaSha256=createHash('sha256').update(readFileSync(moduleUrl)).digest('hex');
    report.mapHistory.cleanBrowser=await verifyMigratedMapImages({page:other,source:report.mapHistory.source,timeout:largeInitial?largeWindow:120000,
     unlock:async dialog=>{await dialog.waitFor();await recoveryInput(dialog);await dialog.getByRole('button',{name:vault.unlock,exact:true}).click();await dialog.waitFor({state:'hidden',timeout:largeInitial?largeWindow:60000});}});
    save();
   }
  }catch(error){
   if(other){await other.screenshot({path:`${output}/clean-recovery-failure.png`,fullPage:true,animations:'disabled',mask:[other.locator('input[type=password],textarea')]}).catch(()=>{});writeFileSync(`${output}/clean-recovery-failure.txt`,redactPrivateText(await other.locator('body').ariaSnapshot().catch(()=>'')));}
   throw error;
  }finally{await clean.close();}
 });
 if(process.env.GENESIS_QA_FOLLOWUP_SCOPE==='devices')await checkPrivateDeviceAccess({browser,page,baseURL,output,login,check,report,canary,rememberSecret:value=>{deviceLocalCode=value;},withRateRetry,ownerRecoveryInput:recoveryInput});
 const checkBackup=async()=>{
  const copy=JSON.parse(readFileSync('contracts/e2ee/content-archive-copy-v1.json','utf8')).ru;
  let archive,selection;
  const openBackups=async()=>{await page.getByRole('button',{name:'Открыть личный кабинет и настройки',exact:true}).click();await page.locator('[data-settings-tab=backups]').click();};
  if(backupAppearance)return check('export key and confirmations clear on lock and account switch',async()=>{
   await openBackups();
   const panel=page.locator('section.backup-panel').filter({has:page.getByRole('heading',{name:copy.serverSnapshot,exact:true})});
   const input=panel.locator('textarea'),confirmations=panel.getByRole('checkbox');
   const action=panel.getByRole('button',{name:copy.serverSnapshot,exact:true});
   await panel.getByRole('button',{name:'Создать ключ',exact:true}).click();
   assert(await input.inputValue());
   for(const checkbox of await confirmations.all())await checkbox.check();
   assert(await action.isEnabled());
   await page.evaluate(()=>{
    Object.defineProperty(document,'visibilityState',{configurable:true,value:'hidden'});
    try{document.dispatchEvent(new Event('visibilitychange'));}finally{delete document.visibilityState;}
   });
   const gate=page.locator('.private-vault-dialog');
   await recoveryInput(gate);await gate.getByRole('button',{name:vault.unlock,exact:true}).click();await gate.waitFor({state:'hidden'});
   if(!await panel.isVisible())await openBackups();
   assert.equal(await input.inputValue(),'');
   for(const checkbox of await confirmations.all())assert.equal(await checkbox.isChecked(),false);
   assert(await action.isDisabled());
   const previousTheme=await page.locator('html').getAttribute('data-genesis-theme');
   const previousViewport=page.viewportSize();
   try{
    for(const theme of ['standart','standart-dark']){
     await page.evaluate(value=>document.documentElement.setAttribute('data-genesis-theme',value),theme);
     for(const width of [360,390,768,1440]){
      await page.setViewportSize({width,height:1000});await page.evaluate(()=>document.fonts.ready);
      const bounds=await panel.evaluate(element=>({width:element.clientWidth,scroll:element.scrollWidth,viewport:document.documentElement.clientWidth,document:document.documentElement.scrollWidth}));
      assert(bounds.scroll<=bounds.width+1&&bounds.document<=bounds.viewport+1,theme+' '+width+' horizontal overflow');
      await panel.screenshot({path:`${output}/backup-${theme}-${width}.png`,animations:'disabled'});
     }
    }
   }finally{
    await page.setViewportSize(previousViewport);
    await page.evaluate(value=>document.documentElement.setAttribute('data-genesis-theme',value),previousTheme);
   }
   await panel.getByRole('button',{name:'Создать ключ',exact:true}).click();
   for(const checkbox of await confirmations.all())await checkbox.check();
   assert(await action.isEnabled());
   const owner=(await(await context.request.get('/api/session')).json()).user.uid;
   await page.locator('[data-settings-tab=account]').click();
   page.once('dialog',dialog=>dialog.accept());
   await page.getByRole('button',{name:'Выйти из аккаунта',exact:true}).click();
   await page.locator('button.google-login-primary').waitFor();
   assert.equal((await(await context.request.get('/api/session')).json()).user,null);
   const next=await context.request.get('/api/qa/login?tier=free');
   assert(next.ok()&&(await next.json()).synthetic);
   assert.notEqual((await(await context.request.get('/api/session')).json()).user.uid,owner);
   await page.goto('/?lang=ru#today',{waitUntil:'domcontentloaded'});
   await openBackups();
   assert.equal(await panel.count(),0,'The second account does not inherit the prepared export');
   report.backupAccountSwitch={differentSessionOwner:true,preparedExportAbsent:true};
  });
  const importPanel=()=>page.locator('section.backup-panel').filter({has:page.getByRole('heading',{name:copy.import,exact:true})});
  const entries=payload=>payload.sections.flatMap(section=>section.data.entries.map((entry,index)=>({section:section.id,index,entry})));
  await check('real device snapshot download decrypts independently and contains the edited private task',async()=>{
   await openBackups();const panel=page.locator('section.backup-panel').filter({has:page.getByRole('heading',{name:copy.deviceSnapshot,exact:true})});
   await panel.getByRole('button',{name:'Создать ключ',exact:true}).click();backupKey=await panel.locator('textarea').inputValue();assert(backupKey.length>=43&&backupKey.length<=64);
   await panel.locator('input[type=checkbox]').nth(0).check();await panel.locator('input[type=checkbox]').nth(1).check();
   for(let attempt=0;attempt<3;attempt++){
    let delivered;const pending=new Promise(resolve=>{delivered=resolve;}),listener=download=>delivered(download);page.on('download',listener);
    try{
     await panel.getByRole('button',{name:copy.deviceSnapshot,exact:true}).click();
     const refused=panel.getByRole('alert').waitFor({timeout:sharedLocalWorkJourney?1200000:120000}).then(async()=>({refused:await panel.getByRole('alert').getAttribute('data-backup-failure')}));
     const outcome=await Promise.race([pending.then(download=>({download})),refused]);
     if(outcome.download){archive=(await downloadBytes(outcome.download)).toString('utf8');break;}
     assert.equal(outcome.refused,'changed','Unexpected backup UI refusal');assert(attempt<2,'Backup content kept changing');
     assert.equal(await panel.locator('textarea').inputValue(),backupKey,'A refused capture preserves its original backup key');
     (report.backupCaptureRetries??=[]).push({attempt:attempt+1,reason:'authenticated content changed',policy:'Explicit existing UI action after a safe refusal; no source reset or partial file accepted'});save();
     await page.waitForTimeout(1000);
    }finally{page.off('download',listener);}
   }
   assert.equal(typeof archive,'string','The actual backup download is required');
   await panel.locator('fieldset:not([disabled])').waitFor();
   assert(await panel.locator('textarea').inputValue()==='','A handed-off backup must clear the visible recovery key');
   for(const checkbox of await panel.locator('input[type=checkbox]').all())assert.equal(await checkbox.isChecked(),false);
   await panel.getByRole('button',{name:'Создать ключ',exact:true}).click();
   assert.equal(await panel.getByRole('button',{name:copy.deviceSnapshot,exact:true}).isEnabled(),false,'A new backup requires fresh confirmations');
   assert.equal(archive.includes(canary),false);assert.equal(archive.includes(secret),false);assert.equal(archive.includes(backupKey),false);
   const payload=await openBackup(archive,backupKey),owner=(await(await context.request.get('/api/session')).json()).user.uid;
   assert.equal(payload.ownerId,owner);assert.equal(payload.source,'device_snapshot');assert.equal(payload.billingEvidence,null);
   for(const section of payload.sections){assert.equal(section.data.format,'genesis-content-only-v1');assert.equal(section.data.execution,'history-only');}
   selection=entries(payload).find(row=>row.entry.objectId==='personal-product-live-v1'&&Buffer.from(row.entry.current.bytes,'base64url').toString('utf8').includes(canary));
   assert(selection,'The actual edited product document belongs to the encrypted archive');
   if(localWorkJourney){
    const {value}=report.localWorkDraft,projectId=sharedFixture.project.id;
    const recovered=entries(payload).some(({entry})=>{
     if(entry.scope?.kind!=='personal')return false;
     const raw=Buffer.from(entry.current.bytes,'base64url').toString('utf8');
     if(!raw.includes('genesis-private-local-work-v1'))return false;
     const row=JSON.parse(raw);
     return row.format==='genesis-private-local-work-v1'&&row.pathId==='personal.local-work'&&row.execution==='history-only'&&
      row.entries.some(entry=>entry.projectId===projectId&&entry.content?.purpose==='workflow'&&
       Object.values(entry.content?.value?.numberInputs??{}).some(input=>JSON.stringify(input).includes(String(value))));
    });
    assert(recovered,'Closed workflow draft was missing from encrypted device backup');
    report.localWorkDraft.retainedContentOnly=true;
   }
   if(sharedLocalWorkJourney){
    const {project,space,member}=sharedFixture;
    const scopedDrafts=entries(payload).flatMap(({entry})=>{
     if(!entry.scope||!['project','space'].includes(entry.scope.kind))return [];
     const raw=Buffer.from(entry.current.bytes,'base64url').toString('utf8');
     if(!raw.includes('genesis-private-local-work-v1'))return [];
     const value=JSON.parse(raw);
     return value.format==='genesis-private-local-work-v1'?[{scope:entry.scope,value}]:[];
    });
    const projectDraft=scopedDrafts.some(({scope,value})=>scope.kind==='project'&&scope.resourceId===project.id&&
     value.pathId==='project.local-work'&&value.execution==='history-only'&&value.entries.some(entry=>
      entry.projectId===project.id&&entry.content?.purpose==='workflow'&&
      Object.values(entry.content.value?.numberInputs??{}).some(input=>JSON.stringify(input).includes(String(report.localWorkDraft.value)))));
    const spaceDraft=scopedDrafts.some(({scope,value})=>scope.kind==='space'&&scope.resourceId===space.id&&
     value.pathId==='space.local-work'&&value.execution==='history-only'&&value.entries.some(entry=>
      entry.spaceId===space.id&&entry.content?.purpose==='project-access'&&entry.content.value?.editor?.targetUserId===member.uid&&
      entry.content.value.editor.draft?.grants.some(grant=>grant.projectId===project.id&&grant.role==='viewer')));
    assert(projectDraft,'The project workflow draft must be in the encrypted project history');
    assert(spaceDraft,'The workspace project-access draft must be in the encrypted workspace history');
    report.sharedLocalWorkReadback={projectDraft,spaceDraft};
   }
   report.contentBackup={backupId:payload.backupId,sections:payload.sections.length,entries:entries(payload).length,byteLength:Buffer.byteLength(archive),execution:'history-only'};
   writeFileSync(`${output}/private-device-content.genesisbackup`,archive);
  });
  if(process.env.GENESIS_QA_FOLLOWUP_SCOPE==='backup')await check('a server snapshot retains one safety archive and preserves the existing local snapshot',async()=>{
   const safetyIds=()=>page.evaluate(()=>new Promise((resolve,reject)=>{
    const request=indexedDB.open('genesis-e2ee-v1',2);
    request.onerror=()=>reject(request.error);
    request.onsuccess=()=>{
     const db=request.result,rows=db.transaction('records','readonly').objectStore('records').getAllKeys();
     rows.onerror=()=>{db.close();reject(rows.error);};
     rows.onsuccess=()=>{db.close();resolve(rows.result.flatMap(key=>typeof key==='string'?key.match(/content-archive-safety:[a-f0-9-]{36}$/)??[]:[]));};
    };
   }));
   const before=await safetyIds();
   assert(before.includes(`content-archive-safety:${report.contentBackup.backupId}`));
   const panel=page.locator('section.backup-panel').filter({has:page.getByRole('heading',{name:copy.serverSnapshot,exact:true})});
   await panel.getByRole('button',{name:'Создать ключ',exact:true}).click();
   serverBackupKey=await panel.locator('textarea').inputValue();
   const confirmations=await panel.getByRole('checkbox').all();
   for(const checkbox of confirmations)await checkbox.check();
   const action=panel.getByRole('button',{name:copy.serverSnapshot,exact:true});
   const captureRoute='**/api/e2ee/v1/read';
   let refusedHeads=0,unexpectedDownloads=0;
   const denyCapture=route=>{
    if(route.request().postDataJSON()?.command?.action!=='content-heads')return route.continue();
    refusedHeads++;
    return route.fulfill({status:503,json:{error:'QA_BACKUP_READ_UNAVAILABLE'}});
   };
   const observeDownload=()=>{unexpectedDownloads++;};
   await page.route(captureRoute,denyCapture);
   page.on('download',observeDownload);
   try{
    await action.click();
    await panel.getByRole('alert').waitFor({timeout:30000});
    assert(refusedHeads>0,'The refusal must happen during the normal server capture');
    assert.equal(unexpectedDownloads,0,'A failed capture cannot hand off a file');
    assert.deepEqual(await safetyIds(),before,'A failed capture cannot retain a new safety copy');
    assert.equal(await panel.locator('textarea').inputValue(),serverBackupKey);
    for(const checkbox of confirmations)assert.equal(await checkbox.isChecked(),true);
    assert(await action.isEnabled(),'The same session can explicitly retry the export');
    report.serverBackupPreparationRefused={preservedKey:true,preservedConfirmations:true,noDownload:true,archivesUnchanged:true};
   }finally{
    page.off('download',observeDownload);
    await page.unroute(captureRoute,denyCapture);
   }
   let download;
   for(let attempt=0;attempt<3;attempt++){
    let deliver;
    const pending=new Promise(resolve=>{deliver=resolve;}),listener=value=>deliver(value);
    page.on('download',listener);
    try{
     await action.click();
     const refused=panel.getByRole('alert').waitFor({timeout:120000}).then(async()=>({code:await panel.getByRole('alert').getAttribute('data-backup-failure')}));
     const outcome=await Promise.race([pending.then(value=>({download:value})),refused]);
     if(outcome.download){download=outcome.download;break;}
     assert.equal(outcome.code,'changed','Unexpected server snapshot refusal');
     assert.deepEqual(await safetyIds(),before,'A refused server snapshot never adds a local safety copy');
     assert(await panel.locator('textarea').inputValue()===serverBackupKey,'A refused server snapshot preserves its recovery key');
     if(attempt<2)await page.waitForTimeout(1000);
    }finally{page.off('download',listener);}
   }
   assert(download,'The server snapshot must succeed once writes settle');
   const payload=await openBackup((await downloadBytes(download)).toString('utf8'),serverBackupKey);
   assert.equal(payload.source,'server_snapshot');
   assert(entries(payload).some(({entry})=>entry.placement==='editor'&&entry.objectId===selection.entry.objectId&&entry.current.sha256===selection.entry.current.sha256));
   const after=await safetyIds();
   assert.deepEqual(after.filter(id=>!before.includes(id)),[`content-archive-safety:${payload.backupId}`]);
   for(const id of before)assert(after.includes(id),'Existing safety snapshots are retained');
  });
  await check('wrong backup key refuses and the same original imports as encrypted history with the right key',async()=>{
   const panel=importPanel();await panel.locator('input[type=file]').setInputFiles({name:'device-content.genesisbackup',mimeType:'application/octet-stream',buffer:Buffer.from(archive)});
   await panel.locator('input[type=password]').fill('A'.repeat(43));await panel.getByRole('button',{name:copy.import,exact:true}).click();await panel.getByRole('alert').filter({hasText:copy.error}).waitFor();
   await panel.locator('input[type=password]').fill(backupKey);await panel.getByRole('button',{name:copy.import,exact:true}).click();await panel.getByRole('status').filter({hasText:copy.saved}).waitFor();
   await panel.getByRole('combobox',{name:copy.history,exact:true}).selectOption(`${selection.section}:${selection.index}:current`);
   assert((await panel.locator('pre').innerText()).includes(canary));
  });
  await check('imported history survives cold unlock and leaves the current edited task intact',async()=>{
   await withRateRetry('backup cold reader',async()=>{
    await page.goto('/?lang=ru&affairs=personal#projects');await page.reload();
    if(localWorkJourney){
     const response=await context.request.get('/api/session'),session=await response.json();
     report.backupColdSession={status:response.status(),sameOwner:session.user?.uid===fixtureOwnerId};save();
    }
    const gate=page.locator('.private-vault-dialog');await gate.waitFor({timeout:60000});await recoveryInput(gate);await gate.getByRole('button',{name:vault.unlock,exact:true}).click();await gate.waitFor({state:'hidden'});
    // The fixture task has no project. Its personal inbox lists tasks across dates.
    const inbox=page.getByRole('region',{name:'Хаос-бокс (личный)',exact:true});
    await inbox.getByRole('button',{name:`Вернуть задачу «${canary}»`,exact:true,pressed:true}).waitFor({timeout:60000});
   });
   await openBackups();const panel=importPanel();await panel.getByRole('button',{name:copy.history,exact:true}).click();await panel.getByRole('button',{name:report.contentBackup.backupId,exact:true}).click();
   await panel.getByRole('combobox',{name:copy.history,exact:true}).selectOption(`${selection.section}:${selection.index}:current`);assert((await panel.locator('pre').innerText()).includes(canary));
   await page.screenshot({path:`${output}/retained-private-backup.png`,fullPage:true,animations:'disabled',mask:[page.locator('input[type=password],textarea')]});
  });
 };
 if(backupJourney&&!sharedLocalWorkJourney)await checkBackup();
 if(localeJourney)await check('real locked vault renders every supported language in both themes at all required widths',async()=>{
  const locales=JSON.parse(readFileSync('contracts/e2ee/vault-copy-v1.json','utf8'));
  report.visualCases=[];
  const preference=async data=>{
   const session=await(await context.request.get('/api/session')).json();
   const result=await context.request.put('/api/account/preferences',{headers:{Origin:baseURL,'X-CSRF-Token':session.csrf},
    data:{...data,expectedThemeRevision:session.user.themeRevision}});
   assert(result.ok(),'Synthetic public language/theme preference: '+result.status());
  };
  for(const [language,copy]of Object.entries(locales))for(const scheme of ['light','dark']){
   const theme=scheme==='dark'?'standart-dark':'standart';await preference({language,theme});
   await page.reload();const gate=page.locator('.private-vault-dialog');await gate.getByRole('heading',{name:copy.title,exact:true}).waitFor();
   await page.waitForFunction(value=>document.documentElement.getAttribute('data-genesis-theme')===value,theme);
   assert.equal(await page.getByText(canary,{exact:true}).count(),0,'Locked account must not render its private task');
   for(const width of [360,390,768,1440]){
    await page.setViewportSize({width,height:1000});await page.evaluate(()=>document.fonts.ready);
    const bounds=await gate.evaluate(element=>({scroll:element.scrollWidth,width:element.clientWidth,documentScroll:document.documentElement.scrollWidth,documentWidth:document.documentElement.clientWidth}));
    assert(bounds.scroll<=bounds.width+1&&bounds.documentScroll<=bounds.documentWidth+1,language+' '+scheme+' '+width+' horizontal overflow');
    const artifact=`vault-${language}-${scheme}-${width}.png`;await page.screenshot({path:`${output}/${artifact}`,fullPage:true,animations:'disabled'});
    report.visualCases.push({language,scheme,width,status:'PASS',bounds,artifact});save();
   }
   // This is a locked-vault visual check. Keep it locked between captures;
   // repeated full workspace unlocks are a different acceptance scope and
   // would needlessly consume the real 600-requests/10-minute API budget.
  }
  assert.equal(report.visualCases.length,Object.keys(locales).length*2*4);await preference({language:'ru',theme:'standart-dark'});
 });
 if(sharedJourney){
  await check('owner can reconfirm sign-in and transfer project and space through mounted controllers',async()=>{
   const identityConfirmation=async (confirmed,intent)=>{
    const session=await(await context.request.get('/api/session')).json();
    const response=await context.request.post('/api/qa/identity-confirmation',{headers:{Origin:baseURL,'X-CSRF-Token':session.csrf},data:{confirmed,intent}});
    assert(response.ok()&&(await response.json()).synthetic,'Owned synthetic provider confirmation');
   };
   const unlock=async()=>{
    const gate=page.locator('.private-vault-dialog');await gate.waitFor();await recoveryInput(gate);
    await gate.getByRole('button',{name:vault.unlock,exact:true}).click();await gate.waitFor({state:'hidden'});
    await page.locator('.workspace-startup-gate').waitFor({state:'hidden'});
   };
   const account=async()=>{await page.getByRole('button',{name:'Открыть личный кабинет и настройки',exact:true}).click();await page.locator('[data-settings-tab=account]').click();};
   const restoreOnlineAccount=async()=>{await page.reload();await unlock();await account();};
   const openTransfer=async(kind,resource)=>withRateRetry(kind+' discovery',async()=>{
    const panel=page.locator('.private-shared-security');await debug.send('Debugger.setPauseOnExceptions',{state:diagnostics?'all':'none'});
    await panel.locator(':scope > button').filter({hasText:sharedCopy.load}).click();
    await Promise.race([panel.getByRole('combobox',{name:sharedMigration.transfer,exact:true}).waitFor(),panel.locator(':scope > [role=status]').waitFor().then(async()=>{throw new Error('Shared discovery refused: '+report.caughtCodes.join(', ')+'; '+await panel.locator(':scope > [role=status]').innerText());})]);
    await panel.getByRole('combobox',{name:sharedMigration.transfer,exact:true}).selectOption(`${kind}:${resource.id}`);
    await panel.getByRole('button',{name:sharedMigration.transfer,exact:true}).first().click();
    const dialog=page.locator('.private-migration-dialog');await recoveryInput(dialog);return dialog;
   },restoreOnlineAccount);
   const reconfirm=async(dialog,kind,resource)=>{
    await confirmThroughForm(dialog);
    report.identityDelivery='Synthetic Google provider completion; no live provider UI claim';
    return withRateRetry(kind+' post-provider entry',async()=>{await restoreOnlineAccount();return openTransfer(kind,resource);});
   };
   // Return from the deliberately offline capability to an online unlocked one.
   await withRateRetry('shared account entry',restoreOnlineAccount);
   for(const [index,[kind,resource]]of [['project',sharedFixture.project],...((membershipJourney||sharedLocalWorkJourney||protectedMembershipJourney)?[['project',sharedFixture.inbox]]:[]),...(mixedSameSpace?[]:[['space',sharedFixture.space]])].entries()){
    let dialog=await openTransfer(kind,resource);
    if(index===0){
     await withRateRetry('expired project identity check',async()=>{
      await identityConfirmation(false);await recoveryInput(dialog);await dialog.getByRole('button',{name:migration.resume,exact:true}).click();
      await dialog.getByRole('alert').filter({hasText:migration.reauthRequired}).waitFor();
      const status=await(await context.request.get('/api/e2ee/v1/status')).json();assert(!status.scopes.some(scope=>scope.kind===kind&&scope.resourceId===resource.id&&scope.state==='active'));
     },async()=>{await restoreOnlineAccount();dialog=await openTransfer(kind,resource);});
     dialog=await reconfirm(dialog,kind,resource);
    }else await identityConfirmation(true);
    await debug.send('Debugger.setPauseOnExceptions',{state:diagnostics?'all':'none'});
    const stagedLibrary=protectedMembershipJourney&&resource.id===sharedFixture.template.libraryProjectId;
    const bootstrapRoute='**/api/e2ee/v1/enrollment-bootstrap';
    const libraryScopeId='project:'+resource.id;
    let fixtureFailure;
    const prepareRecipients=async route=>{
     const command=route.request().postDataJSON().command;
     if(command.scopeId!==libraryScopeId||protectedPeer)return route.continue();
     const response=await route.fetch();
     if(!response.ok())return route.fulfill({response});
     try{
      const peerContext=await browser.newContext({baseURL});
      const peer=await templateCutoverPeer({context:peerContext,baseURL,peerId:sharedFixture.member.uid,ownerId:fixtureOwnerId,kit,secret});
      await peer.enroll('project:'+sharedFixture.project.id,'active');
      await peer.enroll(libraryScopeId,'preparing');
      protectedPeer={peer,context:peerContext};
      report.protectedEnrollment='Existing synthetic member enrolled through signed recovery approval before library cutover';
      save();
      await route.fulfill({response});
     }catch(error){fixtureFailure=error;await route.abort();}
    };
    if(stagedLibrary)await page.route(bootstrapRoute,prepareRecipients);
    try{await withRateRetry(kind+' transfer',async()=>{
     for(let reauth=0;reauth<2;reauth++){
      const outcome=await continueMigration(dialog,migration.resume,kind);
      if(fixtureFailure)throw fixtureFailure;
      if(outcome==='active')return;
      const alert=dialog.getByRole('alert');
      if(await alert.filter({hasText:migration.reauthRequired}).isVisible()){
       dialog=await reconfirm(dialog,kind,resource);
       report.identityRenewalsAfterRefusal=(report.identityRenewalsAfterRefusal??0)+1;save();
       continue;
      }
      throw new Error(kind+' migration refused: '+report.caughtCodes.join(', ')+'; '+await alert.innerText());
     }
     throw new Error('Owned provider reconfirmation did not admit the transfer');
    },async()=>{await restoreOnlineAccount();dialog=await openTransfer(kind,resource);});}
    finally{if(stagedLibrary)await page.unroute(bootstrapRoute,prepareRecipients);}
    await debug.send('Debugger.setPauseOnExceptions',{state:'none'});
    const status=await(await context.request.get('/api/e2ee/v1/status')).json();assert(status.scopes.some(scope=>scope.kind===kind&&scope.resourceId===resource.id&&scope.state==='active'));
    report.transferredScopes.push({kind,state:'active'});save();
   }
  });
  await check('normal shared reader opens transferred task content and refuses the legacy project route',async()=>{
   const legacy=await context.request.get(`/api/shared/projects/${sharedFixture.project.id}`);assert.equal(legacy.status(),409);assert.equal((await legacy.json()).error,'E2EE_UPGRADE_REQUIRED');
   const target=new URL('/',baseURL);target.searchParams.set('affairs','shared');target.searchParams.set('space',sharedFixture.space.id);target.searchParams.set('project',sharedFixture.project.id);target.searchParams.set('projectView','board');target.hash='projects';
   await page.goto(target.href);
   await withRateRetry('normal shared reader',async()=>{
    // A goto to an identical URL with a hash may keep the same document.
    // This check explicitly requires cold entry, including every rate retry.
    await page.reload();const gate=page.locator('.private-vault-dialog');await gate.waitFor();await recoveryInput(gate);await gate.getByRole('button',{name:vault.unlock,exact:true}).click();await gate.waitFor({state:'hidden'});
    await page.locator(`[data-shared-task-id="${sharedFixture.task.id}"]`).getByText(sharedFixture.task.title,{exact:true}).waitFor({timeout:60000});
   });
   await page.screenshot({path:`${output}/private-shared-task-readback.png`,fullPage:true,animations:'disabled'});
  });
  if(mixedProjectsJourney)await check('a personally protected owner searches and edits ordinary B after a signed transfer of A',async()=>{
   const {space,project,task,category}=sharedFixture.neighbor;
   const target=new URL('/',baseURL);target.searchParams.set('affairs','shared');target.searchParams.set('space',space.id);target.searchParams.set('project',project.id);target.searchParams.set('projectView','board');target.hash='projects';
   const searchTerms=[];
   const record=request=>{const url=new URL(request.url());if(url.origin===baseURL&&url.pathname.startsWith('/api/shared/'))searchTerms.push(url.search.includes('Ordinary')||url.search.includes('target'));};
   page.on('request',record);
   try{
    await withRateRetry('ordinary neighbor board and search',async()=>{
     await page.goto(target.href);await page.reload();
     const gate=page.locator('.private-vault-dialog');await recoveryInput(gate);await gate.getByRole('button',{name:vault.unlock,exact:true}).click();
     await gate.waitFor({state:'hidden',timeout:120000});await page.locator('.workspace-startup-gate').waitFor({state:'hidden',timeout:120000});
     const categories=page.locator('.shared-projects-main details.shared-project-categories').first();
     await categories.waitFor({timeout:120000});
     if(await categories.getAttribute('open')===null)await categories.locator('summary h3').click();
     const section=categories.locator('.shared-category-list article').filter({has:page.getByRole('heading',{name:category.title,exact:true})});
     await section.getByRole('button',{name:project.title,exact:true}).click({timeout:120000});
     const preview=page.getByRole('dialog',{name:project.title,exact:true});
     await preview.getByText('Ordinary B discussion',{exact:true}).waitFor({timeout:120000});
     await preview.getByRole('button',{name:/^(Close|Закрыть)$/i}).click();
     await preview.waitFor({state:'hidden'});
     await page.locator(`[data-shared-task-id="${task.id}"]`).getByText(task.title,{exact:true}).waitFor({timeout:120000});
     const search=page.locator('input.shared-workspace-search, .shared-workspace-search input[type=search]').first();
     await search.fill(task.title);
     const match=page.locator('.tag-search-results').getByRole('button').filter({hasText:task.title}).first();
     await match.click({timeout:120000});
    });
    const dialog=page.getByRole('dialog',{name:task.title,exact:true});await dialog.getByRole('button',{name:/^(Edit|Редактировать)$/i}).click();
    await page.locator('#shared-task-edit-form textarea').first().fill('Confirmed ordinary B edit');
    // A read before delivery may wait for the fixture's real Retry-After.
    // Click once: the product must deliver the staged command without a second edit.
    const writes=[];
    const recordWrite=req=>{if(new URL(req.url()).pathname===`/api/shared/projects/${project.id}/tasks/${task.id}`&&req.method()==='PATCH')writes.push(req.postDataJSON().requestId);};
    page.on('request',recordWrite);
    const saved=page.waitForResponse(resp=>new URL(resp.url()).pathname===`/api/shared/projects/${project.id}/tasks/${task.id}`&&resp.request().method()==='PATCH'&&resp.status()===200,{timeout:660000});void saved.catch(()=>{});
    await dialog.getByRole('button',{name:/save task|сохранить задачу|^save$|^сохранить$/i}).filter({visible:true}).first().click();
    const response=await saved;page.off('request',recordWrite);
    const stored=(await response.json()).task;assert.equal(writes.length>0&&writes.every(id=>id===stored.writeReceipt.requestId),true);assert.equal(stored.title,'Confirmed ordinary B edit');assert.equal(stored.writeReceipt.acceptedRevision,stored.revision);
    assert(searchTerms.length&&!searchTerms.some(Boolean));
    const guest=await browser.newContext({baseURL});
    try{
     await guest.request.get('/api/qa/login?tier=premium4life');
     const read=await guest.request.get(`/api/shared/projects/${project.id}/tasks/${task.id}`);assert.equal(read.status(),200);
     assert.equal((await read.json()).task.title,stored.title);
    }finally{await guest.close();}
    report.mixedProjects={ordinaryRead:true,ordinaryCategoryTree:true,ordinaryProjectDiscussion:true,signedProjectTransfer:true,ordinaryWrite:true,otherMemberRead:true,acceptedRevision:stored.revision,searchTextSent:false};save();
   }finally{page.off('request',record);}
  });
  if(protectedTemplatesJourney&&!protectedMembershipJourney)await check('a migrated protected template opens in the ordinary library and the legacy endpoint cannot read it',async()=>{
   const {template,task}=sharedFixture;
   const url=`/api/shared/templates/${template.id}?language=ru`;
   const legacy=await context.request.get(url);
   assert.equal(legacy.status(),409);
   assert.equal((await legacy.json()).error,'E2EE_UPGRADE_REQUIRED');
   await withRateRetry('protected template cold library',async()=>{
    const dialog=page.getByRole('dialog',{name:'Шаблоны',exact:true});
    if(!await dialog.isVisible())await page.getByRole('button',{name:'Шаблоны',exact:true}).click();
    const entry=dialog.getByRole('button').filter({has:page.getByText(template.title,{exact:true})});
    await entry.click({timeout:60000});
    await dialog.locator('.template-overview').getByText(task.title,{exact:true}).waitFor({timeout:60000});
   });
   const dialog=page.getByRole('dialog',{name:'Шаблоны',exact:true});
   await dialog.getByRole('button',{name:'Закрыть',exact:true}).click();
   await dialog.waitFor({state:'hidden'});
   report.protectedTemplate={id:template.id,legacyStatus:legacy.status(),coldLibraryRead:true,closed:true};
   save();
  });
  if(protectedMembershipJourney)await check('protected template publication waits for final confirmation and survives account revocation',async()=>{
   const {template,task,project,member}=sharedFixture;
   const projectUrl=page.url(),scopeId='project:'+project.id;
   const library=page.getByRole('dialog',{name:'Шаблоны',exact:true});
   const legacy=await context.request.get(`/api/shared/templates/${template.id}?language=ru`);
   assert.equal(legacy.status(),409);
   assert.equal((await legacy.json()).error,'E2EE_UPGRADE_REQUIRED');

   assert(protectedPeer,'The existing participant must be enrolled before the template is activated');
   const {peer,context:peerContext}=protectedPeer;
   try{
    const progress=step=>{(report.protectedEnrollmentSteps??=[]).push(step);save();};
    const guestDeviceId=peer.deviceId;
    const peerDirectory=(target=scopeId)=>peer.directory(target);
    assert((await peerDirectory()).ok(),'Enrolled participant must have current directory access');
    const libraryScopeId='project:'+template.libraryProjectId;
    assert((await peerDirectory(libraryScopeId)).ok(),'The same participant must also have library access');
    const allowedTemplate=await peer.templateSources(libraryScopeId,template.id);
    assert(allowedTemplate.ok(),'Enrolled participant must have source access before revocation');
    assert((await allowedTemplate.json()).templateSources.sourceProjectIds.includes(project.id));
    report.protectedMembership={verifiedPeerDevice:true,verifiedSourceAndLibrary:true,preRevocationTemplateStatus:allowedTemplate.status()};save();

    const reopenProject=async()=>{
     await page.goto(projectUrl);await page.reload();
     const gate=page.locator('.private-vault-dialog');await recoveryInput(gate);
     await gate.getByRole('button',{name:vault.unlock,exact:true}).click();await gate.waitFor({state:'hidden'});
     await page.locator(`[data-shared-task-id="${task.id}"]`).getByText(task.title,{exact:true}).waitFor({timeout:60000});
    };
    const closeLibrary=library.getByRole('button',{name:'Закрыть',exact:true});
    const libraryReady=closeLibrary.and(page.locator('button:enabled'));
    const readLibrary=async()=>{
     if(!await library.isVisible())await page.getByRole('button',{name:'Шаблоны',exact:true}).click();
     // An earlier click may still be completing after the server's 600s read window.
     await libraryReady.waitFor({timeout:660000});
     const content=library.locator('.template-overview').getByText(task.title,{exact:true});
     if(!await content.isVisible()){
      await library.getByRole('button').filter({has:page.getByText(template.title,{exact:true})}).click({timeout:660000});
      await content.waitFor({timeout:660000});
     }
     await libraryReady.waitFor({timeout:660000});
    };
    const ownerReadRateStart=report.rateLimits.length;
    await withRateRetry('reopen protected template project',reopenProject);
    await withRateRetry('owner reads initial protected publication',readLibrary);
    await closeLibrary.click();
    await library.waitFor({state:'hidden'});
    report.protectedMembership.ownerReadBeforeRevocation=true;save();
    await page.getByRole('button',{name:'Команда и приглашения',exact:true}).click();
    const access=page.locator('.shared-team-permissions').locator(`[data-project-access-user-id="${member.uid}"]`);
    const dialog=page.locator('.private-membership-dialog');
    const waitForStep=async (control,region=dialog)=>{
     const alert=region.getByRole('alert').first();
     await Promise.race([
      control.waitFor({timeout:1200000}),
      alert.waitFor({timeout:1200000}).then(async()=>{throw new Error('Protected membership review refused: '+await alert.innerText());}),
     ]);
    };
    const allProjects=access.getByRole('checkbox',{name:membershipCopy.allProjects,exact:true});
    await access.locator(':scope > summary').click();
    await waitForStep(allProjects,access);
    await allProjects.uncheck({timeout:1200000});
    const rule=access.locator(`[data-access-project-id="${project.id}"]`).getByRole('combobox',{name:'Правило доступа',exact:true});
    await rule.selectOption('none');
    const libraryRule=access.locator(`[data-access-project-id="${template.libraryProjectId}"]`).getByRole('combobox',{name:'Правило доступа',exact:true});
    await libraryRule.selectOption('member');
    await access.getByRole('button',{name:'Предпросмотр изменений',exact:true}).click();
    const applyAccess=access.getByRole('button',{name:'Применить доступ',exact:true});
    await waitForStep(applyAccess,access);
    const action=(root,name)=>root.getByRole('button',{name,exact:true});
    const ack=(root,name=membershipCopy.ack)=>root.getByRole('checkbox',{name,exact:true});
    const enabledAck=(root,name)=>ack(root,name).and(page.locator('input:enabled'));
    let proposalOpened=false;
    await withRateRetry('read the saved protected membership proposal',async()=>{
     if(!proposalOpened){
      await applyAccess.click({timeout:1200000});
      proposalOpened=true;
     }else{
      await action(dialog,membershipCopy.review).click();
     }
     await waitForStep(enabledAck(dialog,membershipCopy.planAck));
    },undefined,ownerReadRateStart);
    await ack(dialog,membershipCopy.planAck).check();

    const templates=dialog.getByRole('region',{name:'Шаблоны',exact:true});
    const ordinaryReview=dialog.locator(':scope > section').filter({has:page.getByRole('heading',{name:membershipCopy.owners,exact:true})});
    const signedPlanPages=[];
    const observePlanPage=response=>{
     if(new URL(response.url()).pathname!=='/api/e2ee/v1/membership-atomic-page')return;
     const request=response.request(), packet=request.postDataJSON();
     if(packet?.phase!=='plan')return;
     signedPlanPages.push({index:packet.index,status:response.status(),at:Date.now(),
      sha256:createHash('sha256').update(request.postDataBuffer()).digest('hex')});
    };
    page.on('response',observePlanPage);
    try {
     const openProtectedReview=async()=>{
      assert(await ack(dialog,membershipCopy.planAck).isChecked());
      await action(dialog,membershipCopy.confirm).or(action(dialog,membershipCopy.prepare)).click();
      progress('membership-plan-confirmed');
      await Promise.race([
       waitForStep(templates.getByText(template.id,{exact:true})),
       ordinaryReview.waitFor({timeout:1200000}).then(()=>{throw new Error('Cross-project template revocation opened an ordinary membership review');}),
      ]);
     };
     const label='open the same protected membership plan';
     const failureStart=report.networkFailures.length;
     try {
      await withRateRetry(label,openProtectedReview);
     } catch (error) {
      const failure=report.networkFailures.slice(failureStart).at(-1);
      const confirmedConnectionFailure=failure?.path==='/api/e2ee/v1/directory'&&
       ['net::ERR_CONNECTION_FAILED','net::ERR_CONNECTION_RESET','net::ERR_NETWORK_CHANGED'].includes(failure.code);
      if(!confirmedConnectionFailure||!await dialog.isVisible())throw error;
      report.networkRetries.push({label,attempt:1,code:failure.code,
       policy:'Repeat review through the same confirmed dialog and preserve the signed plan'});
      save();
      await withRateRetry(label,openProtectedReview);
     }
    } finally { page.off('response',observePlanPage); }
    for(const denied of signedPlanPages.filter(row=>row.status===429)){
     assert(signedPlanPages.some(row=>row.index===denied.index&&row.at>=denied.at&&row.sha256===denied.sha256&&row.status===200),
      'The refused plan page must be accepted later with identical signed bytes');
    }
    report.protectedMembership.signedPlanPages=signedPlanPages;save();
    progress('protected-template-review-open');
    await waitForStep(enabledAck(templates));
    await ack(templates).check();
    await action(templates,membershipCopy.prepare).click();
    const approval=templates.getByRole('region',{name:membershipCopy.owners,exact:true});
    const recipientDetails=templates.locator(':scope > details');
    await recipientDetails.locator(':scope > summary').click();
    const approvalNavigation=recipientDetails.getByRole('navigation',{name:membershipCopy.scopes,exact:true});
    const nextApproval=action(approvalNavigation,membershipCopy.next);
    const signedScopes=[];
    let hasNextApproval;
    do {
     await waitForStep(enabledAck(approval));
     const signedScope=(await approval.locator('code').innerText()).trim();
     assert(!signedScopes.includes(signedScope),'The review must advance to a different project scope');
     assert(await action(approval,membershipCopy.approve).isDisabled());
     await ack(approval).check();
     await action(approval,membershipCopy.approve).click();
     await waitForStep(action(approval,membershipCopy.exportApproval));
     signedScopes.push(signedScope);
     report.protectedMembership.signedScopes=signedScopes;save();
     hasNextApproval=await nextApproval.isVisible()&&await nextApproval.isEnabled();
     if(hasNextApproval)await nextApproval.click();
    } while (hasNextApproval);
    assert(signedScopes.includes(scopeId)&&signedScopes.includes(libraryScopeId),
     'The source and library must each receive an explicit owner approval');

    const rotations=templates.getByRole('region',{name:membershipCopy.finalReview,exact:true});
    await waitForStep(enabledAck(rotations));
    const rotationNavigation=rotations.getByRole('navigation',{name:membershipCopy.scopes,exact:true});
    const nextRotation=action(rotationNavigation,membershipCopy.next);
    const sourceRotation=rotations.getByText(scopeId,{exact:true});
    const visitedScopes=new Set();
    while(!await sourceRotation.isVisible()){
     const currentScope=(await rotations.locator(':scope > code').last().innerText()).trim();
     assert(!visitedScopes.has(currentScope),'The rotation review must advance to a different scope');
     visitedScopes.add(currentScope);
     assert(await nextRotation.isVisible()&&await nextRotation.isEnabled(),'The reviewed rotation must include the exact source project');
     await nextRotation.click();
    }
    await rotations.getByRole('listitem').filter({hasText:guestDeviceId}).getByText(membershipCopy.noAccess,{exact:true}).waitFor();
    assert(await action(rotations,membershipCopy.prepare).isDisabled());
    await ack(rotations).check();
    await action(rotations,membershipCopy.prepare).click();
    progress('protected-rotation-confirmed');

    const final=dialog.getByRole('region',{name:membershipCopy.apply,exact:true});
    await waitForStep(enabledAck(final,membershipCopy.finalAck));
    assert(await action(final,membershipCopy.apply).isDisabled());
    assert((await peerDirectory()).ok(),'Preparing packages must preserve the participant’s access');
    report.protectedMembership.accessRetainedUntilFinal=true;save();
    await ack(final,membershipCopy.finalAck).check();
    report.protectedMembership.signedRetry=await proveSignedMembershipRetry('protected template membership commit',async()=>{
     await action(final,membershipCopy.apply).click();
     const alert=dialog.getByRole('alert').first();
     await Promise.race([
      dialog.waitFor({state:'hidden',timeout:1200000}),
      alert.waitFor({timeout:1200000}).then(async()=>{throw new Error('Protected membership apply refused: '+await alert.innerText());}),
     ]);
    });
    save();
    const previousSession=await peerDirectory();
    report.protectedMembership.previousSessionStatus=previousSession.status();save();
    assert([401,403,404].includes(previousSession.status()),'The previous participant session must lose access');
    await peer.reauthenticate();
    const refused=await peerDirectory();
    assert([403,404].includes(refused.status()),`Revoked directory access returned ${refused.status()}`);
    report.protectedMembership.revokedStatus=refused.status();save();
    assert((await peerDirectory(libraryScopeId)).ok(),'The participant keeps its unchanged library membership');
    const refusedTemplate=await peer.templateSources(libraryScopeId,template.id);
    assert([403,404].includes(refusedTemplate.status()),`Revoked template source access returned ${refusedTemplate.status()}`);
    report.protectedMembership.revokedTemplateStatus=refusedTemplate.status();save();

    await withRateRetry('verify the published template after cold entry',async()=>{
     await reopenProject();
     await readLibrary();
    });
    report.protectedMembership.coldTemplateRead=true;save();
   }finally{await peerContext.close();}
  });
  if(membershipJourney)await check('normal team role change requires explicit full owner review and survives cold readback',async()=>{
   // Phase logpoints and visible refusal surfaces observe this journey without
   // pausing live IndexedDB transactions in the foreground consent path.
   await debug.send('Debugger.setPauseOnExceptions',{state:'none'});
   const waitForMembership=async(target,label,options={})=>{
    // A scope refresh can be waiting on an actual 600s rate window. Bound the
    // real UI operation, while failing promptly on its visible error surface.
    const alerts=page.locator('.private-membership-dialog [role=alert]:visible,.shared-team-permissions [role=alert]:visible');
    await Promise.race([target.waitFor({...options,timeout:1200000}),alerts.first().waitFor({timeout:1200000}).then(async()=>{throw new Error('Membership '+label+' refused: '+await alerts.first().innerText());})]);
    (report.membershipSteps??=[]).push({label,status:'OBSERVED'});save();
   };
   const openTeam=async label=>withRateRetry(label,async()=>{
    await page.getByRole('button',{name:'Команда и приглашения',exact:true}).click();
    const panel=page.locator('.shared-team-permissions');await panel.waitFor({timeout:60000});
    // Wait for the ordinary authenticated roster before choosing its display
    // name. An empty/loading panel is not evidence that an email is absent.
    await panel.locator('.shared-team-member').first().waitFor({timeout:60000});
    const member=panel.locator('.shared-team-member').filter({hasText:sharedFixture.member.email});
    const row=await member.count()?member:panel.locator('.shared-team-member').filter({hasText:'QA Premium4life'});
    await row.getByRole('combobox',{name:'Доступ к пространству',exact:true}).waitFor();return row;
   },async()=>{
    // Re-enter through the real unlock UI after an observed HTTP rate window;
    // no rate rows, recovery material, drafts or membership intents are reset.
    await page.reload();const gate=page.locator('.private-vault-dialog');await gate.waitFor();await recoveryInput(gate);
    await gate.getByRole('button',{name:vault.unlock,exact:true}).click();await gate.waitFor({state:'hidden'});
    await page.locator(`[data-shared-task-id="${sharedFixture.task.id}"]`).getByText(sharedFixture.task.title,{exact:true}).waitFor({timeout:660000});
   });
   const row=await openTeam('normal membership editor');
   await row.getByRole('combobox',{name:'Доступ к пространству',exact:true}).selectOption('guest');
   (report.membershipSteps??=[]).push({label:'normal role selected',status:'SUBMITTED',observedAt:Date.now()});save();
   const dialog=page.locator('.private-membership-dialog'),planAck=dialog.getByRole('checkbox',{name:membershipCopy.planAck,exact:true});
   await withRateRetry('membership plan preview',async()=>{
    const retry=dialog.getByRole('button',{name:membershipCopy.review,exact:true});if(await retry.isVisible())await retry.click();
    await waitForMembership(planAck.and(dialog.locator('input:enabled')),'loaded plan');
   });
   await dialog.screenshot({path:`${output}/membership-plan-review.png`,animations:'disabled'});
   assert(await dialog.getByRole('button',{name:membershipCopy.confirm,exact:true}).isDisabled());
   await planAck.check({timeout:10000});
   await dialog.getByRole('button',{name:membershipCopy.confirm,exact:true}).click();
   const owners=dialog.getByRole('region',{name:membershipCopy.owners,exact:true});await waitForMembership(owners,'owner review');
   for(let index=0;index<3;index++){
    await waitForMembership(owners.getByRole('checkbox',{name:membershipCopy.ack,exact:true}).and(owners.locator('input:enabled')),'loaded owner scope '+(index+1));
    assert(await owners.getByRole('button',{name:membershipCopy.approve,exact:true}).isDisabled());
    await owners.getByRole('checkbox',{name:membershipCopy.ack,exact:true}).check();
    await owners.getByRole('button',{name:membershipCopy.approve,exact:true}).click();
    await waitForMembership(dialog.getByRole('status').filter({hasText:membershipCopy.approvalSaved}),'owner approval '+(index+1));
    await owners.getByRole('checkbox',{name:membershipCopy.ack,exact:true}).waitFor();
    if(index<2)await owners.getByRole('button',{name:membershipCopy.next,exact:true}).click();
   }
   const final=dialog.getByRole('region',{name:membershipCopy.apply,exact:true});
   await withRateRetry('final membership review',async()=>{
    await owners.getByRole('button',{name:membershipCopy.finalReview,exact:true}).click();
    await waitForMembership(final,'final review');
   });
   await dialog.screenshot({path:`${output}/membership-final-review.png`,animations:'disabled'});
   assert(await final.getByRole('button',{name:membershipCopy.apply,exact:true}).isDisabled());
   await final.getByRole('checkbox',{name:membershipCopy.finalAck,exact:true}).check();
   const apply=async()=>{
    await final.getByRole('button',{name:membershipCopy.apply,exact:true}).click();
    await waitForMembership(dialog,'applied',{state:'hidden'});
   };
   if(membershipRetryJourney){
    report.membershipCommitRetry=await proveSignedMembershipRetry('signed membership commit',apply);
    save();
   }else await apply();
   // Leave time for the protected reader to honour its 600-second read window.
   await withRateRetry('cold membership readback',async()=>{
    await page.reload();const gate=page.locator('.private-vault-dialog');await gate.waitFor();await recoveryInput(gate);await gate.getByRole('button',{name:vault.unlock,exact:true}).click();await gate.waitFor({state:'hidden'});
    await page.locator(`[data-shared-task-id="${sharedFixture.task.id}"]`).getByText(sharedFixture.task.title,{exact:true}).waitFor({timeout:660000});
   });
   const fresh=await openTeam('cold membership editor');
   assert.equal(await fresh.getByRole('combobox',{name:'Доступ к пространству',exact:true}).inputValue(),'guest');
   await page.screenshot({path:`${output}/membership-cold-team-readback.png`,fullPage:true,animations:'disabled'});
   report.membership={operation:'space-role',role:'guest',scopes:3,explicitOwnerConsents:3,coldNormalTaskRead:true,coldNormalTeamRead:true};save();
   await debug.send('Debugger.setPauseOnExceptions',{state:'none'});
  });
  if(sharedRecordsJourney)await check('populated shared comments rules and map titles survive cold normal product entry',async()=>{
   report.sharedRecordsReadback=await readSharedRecords({page,fixture:sharedFixture,output});save();
  });
  if(importHistoryJourney)await check('imported task history remains visible in the authorized task after migration',async()=>{
   if(process.env.GENESIS_QA_IMPORT_HISTORY_DIAGNOSTICS==='true')await debug.send('Debugger.setPauseOnExceptions',{state:'all'});
   try{report.importHistoryReadback=await readProjectImportHistory({page,context,fixture:sharedFixture,output,withRateRetry});save();}
   finally{await debug.send('Debugger.setPauseOnExceptions',{state:'none'});}
  });
  if(activityJourney)await check('ordinary task activity shows its retained creation after cold entry',async()=>{
   report.activityReadback=await readProjectActivity({page,context,fixture:sharedFixture,output,withRateRetry});save();
  });
  if(automationJourney)await check('active rule preserves prior runs, executes once for a new task and stops after disable',async()=>{
   report.automationReadback=await checkProjectAutomation({page,fixture:sharedFixture,output,withRateRetry});save();
  });
  if(sharedFilesJourney)await check('migrated multi-chunk attachment and photo open through the normal authorized task interface',async()=>{
   await page.locator(`[data-shared-task-id="${sharedFixture.task.id}"]`).getByText(sharedFixture.task.title,{exact:true}).click();
   const dialog=page.getByRole('dialog',{name:sharedFixture.task.title,exact:true});await dialog.waitFor();
   const image=dialog.getByRole('img',{name:'Фото, прикреплённое к задаче',exact:true});
   // The normal reader may still be honouring an observed ten-minute rate
   // window. A loading view is not proof of a failed file or a missing image.
   await Promise.race([image.waitFor({timeout:1200000}),dialog.getByText('Фото недоступно. Проверьте подключение и доступ к задаче.',{exact:true}).waitFor({timeout:1200000}).then(()=>{throw new Error('PRIVATE_IMAGE_READ_REFUSED');})]);
   await page.waitForFunction(()=>{const image=document.querySelector('.shared-task-modal[open] .shared-task-image img');return image?.complete&&image.naturalWidth>0;},null,{timeout:60000});
   assert((await image.getAttribute('src')).startsWith('blob:'),'The task displays a locally decrypted image');
   assert.deepEqual(Buffer.from(await image.evaluate(async element=>Array.from(new Uint8Array(await(await fetch(element.src)).arrayBuffer())))),sharedFixture.image);
   const pending=page.waitForEvent('download',{timeout:1200000});void pending.catch(()=>{});await dialog.locator('.shared-task-attachments button').filter({hasText:'retained-private-file.txt'}).click();
   assert.deepEqual(await downloadBytes(await pending),sharedFixture.file);
   const source=new URL(sharedFixture.task.attachments[0].url,baseURL);assert.equal(source.origin,baseURL);
   const legacy=await context.request.get(source.href);assert.equal(legacy.status(),409);assert.equal((await legacy.json()).error,'E2EE_UPGRADE_REQUIRED');
   const outsider=await browser.newContext({baseURL});try{const denied=await outsider.request.get(source.href);assert([401,403].includes(denied.status()));assert.equal((await denied.text()).includes(canary),false);}finally{await outsider.close();}
   report.sharedFile={...report.sharedFile,encryptedReadback:true,legacyDownloadDenied:true,anonymousDownloadDenied:true};
   await dialog.screenshot({path:`${output}/private-task-files.png`,animations:'disabled'});
  });
 }
 if(sharedLocalWorkJourney)await checkBackup();
 }
 }
 if(coldDraft)await check('ordinary B edits retain their original request through a cold Chromium process',async()=>{
  await context.close();context=await draftProfile.launch();
  await context.route(/https?:\/\//,route=>new URL(route.request().url()).origin===baseURL?route.continue():route.abort());
  await context.addInitScript(()=>localStorage.setItem('genesis-language-v1','ru'));
  await login(context);page=await context.newPage();
  await coldDraft.checkOrdinaryColdDraft({page,context,baseURL,fixture:sharedFixture,login,report,save,
   unlock:async gate=>{await recoveryInput(gate);await gate.getByRole('button',{name:vault.unlock,exact:true}).click();await gate.waitFor({state:'hidden'});},
   restart:async()=>{await context.close();context=await draftProfile.launch();
    await context.route(/https?:\/\//,route=>new URL(route.request().url()).origin===baseURL?route.continue():route.abort());
    page=await context.newPage();return {context,page};}});
 });
 if(inspectSurfaces)await check('private markers are absent from browser caches, observed notifications and diagnostic outputs',async()=>{
  report.markerSurfaces=await inspectSurfaces(page,output);
 });
 await check('no unhandled product errors',async()=>assert.deepEqual(report.pageErrors,[]));
 report.status='PASS';
}catch(error){
 report.status='FAIL';report.error=redactPrivateText(error.message);process.exitCode=1;
 if(page){report.finalLocks=await page.evaluate(()=>navigator.locks.query()).catch(()=>null);await page.screenshot({path:`${output}/private-product-failure.png`,fullPage:true,mask:[page.locator('input[type=password],textarea')]}).catch(()=>{});await page.locator('input[type=password]').evaluateAll(inputs=>{for(const input of inputs)input.value='';}).catch(()=>{});
  writeFileSync(`${output}/private-product-failure.txt`,redactPrivateText(await page.locator('body').ariaSnapshot().catch(()=>'')));}
 if(process.env.GENESIS_QA_PRESERVE_SYNTHETIC==='true'&&fixtureOwnerId&&secret&&kit){
  // Explicitly owned throwaway inputs stay outside the backend dump boundary.
  // This file must never be printed, staged or treated as a production design.
  const digest=async bytes=>bytes?Buffer.from(await crypto.subtle.digest('SHA-256',bytes)).toString('hex'):null;
  retainRecoveryMaterial({backupKey,
   shared:sharedFixture?{spaceId:sharedFixture.space.id,projectId:sharedFixture.project.id,taskId:sharedFixture.task.id,title:sharedFixture.task.title,
    fileSha256:await digest(sharedFixture.file),imageSha256:await digest(sharedFixture.image)}:null});
  await context.storageState({path:path.join(recoveryDirectory,'browser.private.json'),indexedDB:true}).catch(()=>{});
  report.clientStatePreserved=true;
 }
 console.error(redactPrivateText(error.message));
}finally{secret=undefined;kit=undefined;backupKey=undefined;deviceLocalCode=undefined;save();await context.close();await browser.close();draftProfile?.cleanup();}
