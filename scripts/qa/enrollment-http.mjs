// Real API and SQLite with disposable identities, device signatures and a local OIDC issuer.
import assert from 'node:assert/strict';
import {execFileSync, spawn} from 'node:child_process';
import {createHash, randomUUID} from 'node:crypto';
import {mkdtempSync, readFileSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join, resolve} from 'node:path';
import {createServer} from 'node:net';
import {resolveBackendPhp, backendPhpEnvironment} from './backend-php.mjs';
import {createRecoveryKit, freshSecret, generateDeviceKeys, publicDeviceKeys, sealRoot} from '../../app/e2ee/keys.ts';
import {canonicalE2eeValue, e2eeCommandHash, signE2eeCommand} from '../../app/e2ee/commands.ts';
import {E2EE_SUITE,importE2eeRoot,sealE2eeEnvelope} from '../../app/e2ee/envelope.ts';
import {e2eeWirePath} from '../../app/e2ee/http-response.ts';

const php=await resolveBackendPhp(), folder=mkdtempSync(join(tmpdir(),'genesis-enrollment-http-'));
const dir=join(folder,'fixture').replaceAll('\\','/'), run='enrollment-'+randomUUID().slice(0,8);
const reservation=createServer();await new Promise(r=>reservation.listen(0,'127.0.0.1',r));
const port=reservation.address().port;await new Promise(r=>reservation.close(r));
const origin='http://127.0.0.1:'+port, api=origin+'/api/';
const env={...process.env,...backendPhpEnvironment(php),GENESIS_FULL_QA:'isolated',GENESIS_FULL_QA_DIR:dir};
const proc=(args)=>execFileSync(php,args,{encoding:'utf8',env});
const checks=[];
let server;
async function stopServer(){
  if(server&&server.exitCode===null){const exited=new Promise(r=>server.once('exit',r));server.kill();await exited;}
  server=null;
}
async function startServer(tree,ownedDirectory){
  server=spawn(php,['-d','disable_functions=curl_exec,mail','-S','127.0.0.1:'+port,'scripts/qa/backend-router.php'],
    {cwd:tree,env:{...env,GENESIS_FULL_QA_DIR:ownedDirectory},stdio:'ignore',windowsHide:true});
  for(let n=0;n<100;n++){
    try {const ready=await fetch(api+'qa/identity');if(ready.ok)return;}
    catch { /* The loopback server can still be binding its socket. */ }
    await new Promise(r=>setTimeout(r,60));
  }
  throw new Error('Isolated API startup timed out');
}
function policy(mode) {
  // Only this test's newly created directory is ever eligible for a fixture policy change.
  const marker=JSON.parse(readFileSync(join(dir,'owner.json')));
  assert.equal(marker.runId,run);assert.equal(marker.synthetic,true);assert.equal(resolve(marker.directory),resolve(dir));
  proc(['scripts/qa/set-fixture-enrollment.php',dir,run,mode]);
}
function client(initialSession){
  let cookie=initialSession?'GENESISSESSID='+initialSession:'',csrf='';
  async function req(path,body,expected=200){
    const response=await fetch(api+path,{method:body===undefined?'GET':'POST',redirect:'manual',headers:{Origin:origin,Cookie:cookie,'X-CSRF-Token':csrf,'Content-Type':'application/json'},body:body===undefined?undefined:JSON.stringify(body)});
    const next=response.headers.getSetCookie().find(s=>s.startsWith('GENESISSESSID='));
    if(next)cookie=next.split(';')[0];
    if(response.status===302){assert.equal(expected,302);return new URL(response.headers.get('location'));}
    const value=await response.json();assert.equal(response.status,expected,path+' '+String(value.error??''));return value;
  }
  async function session(){const s=await req('session');csrf=s.csrf;return s;}
  return {req,session,login:async tier=>{await req('qa/login?tier='+tier);return (await session()).user.uid;}};
}
async function setup(owner,kind='personal',resourceId=owner,identity=null){
  identity??={device:await generateDeviceKeys(),recovery:await createRecoveryKit(owner)};
  const {device,recovery}=identity,keys=await publicDeviceKeys(device),root=freshSecret(),scopeId=kind+':'+resourceId,keyId='root:'+randomUUID(),deviceId='test-device';
  const recipient={ownerId:owner,scopeId,keyId,cryptoEpoch:1};
  const payload={kind,resourceId,keyId,generation:1,recoveryKit:recovery.kit,deviceKeys:keys,
    deviceCapsule:await sealRoot(root,keys.receivingKey,{...recipient,recipientId:deviceId}),
    recoveryCapsule:await sealRoot(root,recovery.kit.authority.receivingKey,{...recipient,recipientId:'recovery'})};
  const rootKey=await importE2eeRoot(root);root.fill(0);
  const base={protocol:1,ownerId:owner,scopeId,deviceId,securityEpoch:1},command={...base,action:'bootstrap',operationId:randomUUID(),expectedRevision:0,checkpointHash:'genesis',payload};
  payload.selfProof=(await signE2eeCommand(command,device.signing.privateKey)).signature;
  const packet=await signE2eeCommand(command,recovery.keys.signing.privateKey);
  return {packet,scopeId,identity,rootKey,issue:(state,action,payload,operationId=randomUUID())=>signE2eeCommand({...base,expectedRevision:state.directoryRevision,checkpointHash:state.checkpointHash,action,payload,operationId},device.signing.privateKey)};
}
async function confirm(c,intent,recent=true){
  const challenge=await c.req('auth/google/native/e2ee-challenge',{intent});
  const {idToken}=await c.req('qa/enrollment-provider',{nonce:challenge.nonce,recent});
  const result=await c.req('auth/google/native/e2ee-confirm',{intent,idToken},recent?200:403);
  assert.equal(recent?result.confirmed:result.error,recent?true:'GOOGLE_FRESH_AUTH_NOT_PROVEN');
}
try{
  const previous=process.argv.find(v=>v.startsWith('--previous-tree='))?.slice('--previous-tree='.length);
  if(previous){
    const tree=resolve(previous),revision=execFileSync('git',['rev-parse','HEAD'],{cwd:tree,encoding:'utf8'}).trim();
    assert.equal(revision,'4ba929dcc18b3fb3ad73113f2a86d2e231d07ce4');
    const oldDir=join(folder,'prior').replaceAll('\\','/');
    execFileSync(php,['scripts/qa/backend-fixture.php','--dir='+oldDir,'--origin='+origin,'--run-id='+run,'--e2ee'],{cwd:tree,env,stdio:'ignore'});
    await startServer(tree,oldDir);
    const legacy=client(),uid=await legacy.login('business'),probe=await setup(uid);
    assert((await legacy.req('e2ee/v1/status')).pilotAllowed);
    assert.equal((await legacy.req('e2ee/v1'+e2eeWirePath('/bootstrap',probe.packet),probe.packet,404)).error,'NOT_FOUND');
    assert.equal((await legacy.req('e2ee/v1/status')).scopes.length,0);
    checks.push('new client enrollment wire path on real 3.4.2 API returns 404 and creates zero scopes');
    await stopServer();
  }
  proc(['scripts/qa/backend-fixture.php','--dir='+dir,'--origin='+origin,'--run-id='+run,'--e2ee']);
  await startServer(process.cwd(),dir);
  const c=client(),other=client(),fresh=client(),anon=client(),owner=await c.login('business'),outsider=await other.login('outsider');
  await fresh.login('free');
  policy('all');
  if(process.argv.includes('--historical')){
    const historical=(...args)=>JSON.parse(proc(['scripts/qa/enrollment-history.php',args[0],run,...args.slice(1)]));
    const publicHistory=historical('session'),publicBrowser=client(publicHistory.session);
    assert.equal((await publicBrowser.session()).user,null);
    await publicBrowser.req('e2ee/v1/status',undefined,401);
    checks.push('public Google-only configuration ends a retained historical Yandex session before E2EE discovery');
    assert.equal(historical('historical-channel').googleOnly,false);
    const history=historical('session'),browser=client(history.session);
    assert.equal((await browser.session()).user.uid,history.userId);
    const initial=await browser.req('e2ee/v1/status');assert(initial.pilotAllowed);assert.deepEqual(initial.scopes,[]);
    const target=await setup(history.userId),path='e2ee/v1'+e2eeWirePath('/bootstrap',target.packet);
    const gate=await browser.req(path,target.packet,403);assert.equal(gate.error,'E2EE_REAUTH_REQUIRED');
    async function googleConfirmation(expected){
      const {nonce}=await browser.req('auth/google/native/e2ee-challenge',{intent:gate.intent});
      const {idToken}=historical('token',history.session,nonce);
      return browser.req('auth/google/native/e2ee-confirm',{intent:gate.intent,idToken},expected);
    }
    assert.equal((await googleConfirmation(403)).error,'GOOGLE_IDENTITY_NOT_LINKED');
    assert.deepEqual((await browser.req('e2ee/v1/status')).scopes,[]);
    assert(historical('existing-link',history.session).existingLink);
    assert.deepEqual((await browser.req('e2ee/v1/status')).scopes,[]);
    assert((await googleConfirmation(200)).confirmed);
    assert.deepEqual((await browser.req('e2ee/v1/status')).scopes,[]);
    const created=await browser.req(path,target.packet);assert.equal(created.state,'preparing');
    assert.deepEqual(await browser.req(path,target.packet),created);
    assert.equal((await browser.req('e2ee/v1/status')).scopes.length,1);
    checks.push('compatible nonpublic Yandex channel: all mode offers transfer, same-email unlinked Google denied; pre-existing active linked Google permits scoped step-up; only explicit retry creates one scope');
    assert.equal(historical('public-channel').googleOnly,true);
  }
  const ch=await fresh.req('auth/google/native/challenge',{});
  const signed=await fresh.req('qa/enrollment-provider',{nonce:ch.nonce,recent:true,newAccount:true});
  assert.equal((await fresh.req('auth/google/native',signed)).googleLinkAction,'created');const registered=(await fresh.session()).user.uid;
  assert.deepEqual((await fresh.req('e2ee/v1/status')).scopes,[]);checks.push('new Google account, all mode, zero automatic scopes');
  const newPersonal=await setup(registered);
  const guest=client();await guest.login('premium4life');const guestUser=(await guest.session()).user;
  const ordinarySpace=(await c.req('shared/spaces',{title:'QA space'},201)).space;
  const project=(await c.req('shared/spaces/'+ordinarySpace.id+'/projects',{title:'QA project',layout:'board'},201)).project;
  const invite=(await c.req('shared/projects/'+project.id+'/invitations',{email:guestUser.email,role:'member'},201)).invitation;
  await guest.req('shared/invitations/accept',{id:invite.id});
  const memberProposal=await setup(guestUser.uid,'project',project.id);
  const ownerProposal=await setup(owner,'project',project.id);
  for(const mode of ['off','list','all']){
    policy(mode);
    await anon.req('e2ee/v1/status',undefined,401);
    for(const [browser,allowed] of [[c,mode!=='off'],[other,mode==='all'],[fresh,mode==='all'],[guest,mode==='all']]){
      const state=await browser.req('e2ee/v1/status');
      assert.equal(state.pilotAllowed,allowed);assert.equal(state.scopes.length,0);
    }
    const ownerDecision=await c.req('e2ee/v1/enrollment-bootstrap',ownerProposal.packet,mode==='off'?503:403);
    assert.equal(ownerDecision.error,mode==='off'?'E2EE_PILOT_DISABLED':'E2EE_REAUTH_REQUIRED');
    assert.equal(Boolean(ownerDecision.intent),mode!=='off');
    const memberDecision=await guest.req('e2ee/v1/enrollment-bootstrap',memberProposal.packet,403);
    assert(!memberDecision.intent);
    const registrationDecision=await fresh.req('e2ee/v1/enrollment-bootstrap',newPersonal.packet,mode==='all'?403:503);
    assert.equal(registrationDecision.error,mode==='all'?'E2EE_REAUTH_REQUIRED':'E2EE_PILOT_DISABLED');
    assert.equal((await c.req('e2ee/v1/status')).scopes.length,0);
    checks.push(mode+' anonymous, existing owner, new account, outside account and invited non-manager: visibility, authorization, zero scopes');
  }
  checks.push('accepted invitation creates no scope and project member has no management permission in any mode');
  policy('list');assert.equal((await fresh.req('e2ee/v1/bootstrap',newPersonal.packet,503)).error,'E2EE_PILOT_DISABLED');
  policy('all');await confirm(fresh,(await fresh.req('e2ee/v1/bootstrap',newPersonal.packet,403)).intent);
  const newReceipt=await fresh.req('e2ee/v1'+e2eeWirePath('/bootstrap',newPersonal.packet),newPersonal.packet);
  const newSource=await fresh.req('e2ee/v1/source',{scopeId:newPersonal.scopeId});
  const newCommand=async(action,payload)=>{const packet=await newPersonal.issue(newReceipt,action,payload);return fresh.req('e2ee/v1'+e2eeWirePath('/command',packet),packet);};
  const firstLease=await newCommand('migration-start',{migrationId:'fresh-initial',sourceHash:newSource.sourceHash});
  const empty=createHash('sha256').update(canonicalE2eeValue([])).digest('base64url');
  const firstProof={migrationId:'fresh-initial',fence:firstLease.fence,objectCount:0,manifestHash:empty,verifiedCheckpoint:newSource.sourceHash};
  await newCommand('migration-verify',firstProof);
  const delayed=await newPersonal.issue(newReceipt,'migration-commit',{...firstProof,generation:firstLease.generation});
  const delayedId=delayed.command.operationId,delayedHash=await e2eeCommandHash(delayed.command);
  const renewal=await newPersonal.issue(newReceipt,'migration-resume',{migrationId:firstProof.migrationId,fence:firstLease.fence,sourceHash:newSource.sourceHash,pendingOperationId:delayedId,pendingHash:delayedHash});
  const sendFresh=(packet,expected=200)=>fresh.req('e2ee/v1'+e2eeWirePath('/command',packet),packet,expected);
  const renewed=await sendFresh(renewal);assert.equal(renewed.fence,firstLease.fence+1);assert.equal(renewed.pendingReceipt,null);
  const cancelAfterRenewal=await newPersonal.issue(newReceipt,'migration-cancel',{migrationId:firstProof.migrationId,fence:firstLease.fence,
    pendingCommitId:delayedId,pendingCommitHash:delayedHash,pendingResumeId:renewal.command.operationId});
  policy('off');assert.deepEqual(await sendFresh(cancelAfterRenewal),{state:'preparing'});assert.deepEqual(await sendFresh(cancelAfterRenewal),{state:'preparing'});
  policy('all');assert.equal((await sendFresh(delayed,409)).error,'E2EE_MIGRATION_FENCED');
  assert.equal((await fresh.req('e2ee/v1/directory',{scopeId:newPersonal.scopeId})).state,'preparing');
  checks.push('lost renewal and unsent commit: signed cancellation remains possible with admission off and a late delivery leaves the scope preparing');
  const freshStart=await newPersonal.issue(newReceipt,'migration-start',{migrationId:'fresh-account',sourceHash:newSource.sourceHash});
  await confirm(fresh,(await sendFresh(freshStart,403)).intent);
  const newLease=await sendFresh(freshStart);
  const newProof={migrationId:'fresh-account',fence:newLease.fence,objectCount:0,manifestHash:empty,verifiedCheckpoint:newSource.sourceHash};
  await newCommand('migration-verify',newProof);
  assert.equal((await newCommand('migration-commit',{...newProof,generation:newLease.generation})).state,'active');
  checks.push('new account outside list is refused, opt-in and explicit empty-scope commit succeed in all mode');
  await c.login('business');assert.equal((await c.req('e2ee/v1/status')).scopes.length,0);checks.push('existing account relogin, zero automatic scopes');
  const personal=await setup(owner), status=()=>c.req('e2ee/v1/status'), bootstrap=()=>c.req('e2ee/v1/bootstrap',personal.packet);
  const refused=await c.req('e2ee/v1/bootstrap',personal.packet,403);assert.equal(refused.error,'E2EE_REAUTH_REQUIRED');
  assert.equal((await status()).scopes.length,0);await other.req('auth/google/native/e2ee-challenge',{intent:refused.intent},409);
  const concurrent=client();await concurrent.login('business');await concurrent.req('auth/google/native/e2ee-challenge',{intent:refused.intent},409);
  const oauth=await c.req('auth/google/start?purpose=e2ee-confirm&intent='+refused.intent,undefined,302);
  assert.equal(oauth.hostname,'accounts.google.com');assert.equal(oauth.searchParams.get('max_age'),'0');assert(oauth.searchParams.get('nonce'));assert.equal(oauth.searchParams.get('access_type'),'online');
  assert.deepEqual(JSON.parse(oauth.searchParams.get('claims')), {id_token:{auth_time:{essential:true}}});
  const normalLogin=await client().req('auth/google/start',undefined,302);
  assert.equal(normalLogin.searchParams.has('claims'),false);
  await confirm(c,refused.intent,false);assert.equal((await status()).scopes.length,0);await confirm(c,refused.intent);
  if(process.argv.includes('--expire')){
    await new Promise(resolve=>setTimeout(resolve,301000));
    const elapsed=await c.req('e2ee/v1/enrollment-bootstrap',personal.packet,403);
    assert.equal(elapsed.error,'E2EE_REAUTH_REQUIRED');assert.equal((await status()).scopes.length,0);
    await confirm(c,elapsed.intent);checks.push('accepted confirmation expires on the real server clock before bootstrap despite the unchanged session');
  }
  const receipt=await bootstrap();assert.equal(receipt.state,'preparing');assert.deepEqual(await bootstrap(),receipt);
  const {sourceHash}=await c.req('e2ee/v1/source',{scopeId:personal.scopeId});
  const start=await personal.issue(receipt,'migration-start',{migrationId:'attempt-a',sourceHash});
  const command=(packet,expected=200)=>c.req('e2ee/v1'+e2eeWirePath('/command',packet),packet,expected);
  const lease=await command(start);assert.equal(lease.fence,1);policy('off');
  assert.deepEqual(await command(start),lease);assert.deepEqual(await bootstrap(),receipt);
  const resume=await personal.issue(receipt,'migration-resume',{migrationId:'attempt-a',sourceHash,fence:lease.fence,pendingOperationId:start.command.operationId,pendingHash:await e2eeCommandHash(start.command)});
  assert.equal((await command(resume,503)).error,'E2EE_PILOT_DISABLED');policy('list');
  const continued=await concurrent.req('e2ee/v1/command',resume);assert.deepEqual(continued.pendingReceipt.result,lease);
  assert.equal(continued.fence,lease.fence+1);policy('off');assert.deepEqual(await command(resume),continued);
  checks.push('existing attempt resumes without starting another transfer, prior receipt survives readmission and another session');
  await c.req('e2ee/v1/directory',{scopeId:personal.scopeId});
  const cancelled=await command(await personal.issue(receipt,'migration-cancel',{migrationId:'attempt-a',fence:continued.fence}));assert.equal(cancelled.state,'preparing');
  const next=await personal.issue(receipt,'migration-start',{migrationId:'attempt-b',sourceHash});
  assert.equal((await command(next,503)).error,'E2EE_PILOT_DISABLED');
  checks.push('verified fresh intent, first bootstrap and start, exact lost-response retries after closure, directory and cancellation');
  policy('list');const needed=await command(next,403);assert.notEqual(needed.intent,refused.intent);await confirm(c,needed.intent);
  const restarted=await command(next);assert.equal(restarted.fence,continued.fence+1);assert.deepEqual(await command(next),restarted);
  const proof={migrationId:'attempt-b',fence:restarted.fence,objectCount:0,manifestHash:createHash('sha256').update(canonicalE2eeValue([])).digest('base64url'),verifiedCheckpoint:sourceHash};
  assert.equal((await command(await personal.issue(receipt,'migration-verify',proof))).state,'verified');
  const commit=await personal.issue(receipt,'migration-commit',{...proof,generation:restarted.generation});
  const active=await command(commit);assert.equal(active.state,'active');assert.deepEqual(await command(commit),active);checks.push('cancelled previous attempt requires new step-up, new fence, single activation receipt');
  const resolveCommit=await personal.issue(receipt,'migration-cancel',{migrationId:proof.migrationId,fence:proof.fence,
    pendingCommitId:commit.command.operationId,pendingCommitHash:await e2eeCommandHash(commit.command)});
  assert.deepEqual(await command(resolveCommit),active);assert.deepEqual(await command(resolveCommit),active);
  assert.equal((await c.req('e2ee/v1/directory',{scopeId:personal.scopeId})).directoryRevision,active.directoryRevision);
  checks.push('accepted commit: conditional cancellation recovers its exact active receipt on repeated requests without a directory change');
  const resource=randomUUID(),space=await setup(owner,'space',resource,personal.identity);
  const prepare=await personal.issue(active,'resource-create-prepare',{intentId:'create-space',bootstrap:space.packet});
  policy('off');assert.equal((await command(prepare,503)).error,'E2EE_PILOT_DISABLED');assert.equal((await status()).scopes.length,1);
  await c.req('e2ee/v1/directory',{scopeId:personal.scopeId});assert.deepEqual(await command(commit),active);
  policy('all');const internal=await command(prepare,403);assert.equal((await status()).scopes.length,1);await confirm(c,internal.intent);
  const created=await command(prepare);assert.equal(created.resourceId,resource);assert.equal(created.state,'preparing');assert.equal((await status()).scopes.length,2);
  policy('off');assert.deepEqual(await command(prepare),created);checks.push('nested space bootstrap gated, atomic preparation and idempotent retry while active parent remains readable');
  policy('all');const foreign=await setup(outsider,'space',resource);
  const denial=await other.req('e2ee/v1/bootstrap',foreign.packet,404);assert(!denial.intent);checks.push('other actor cannot prepare foreign space');
  const inSpace=async(action,payload,operationId)=>command(await space.issue(created,action,payload,operationId));
  const spaceSource=await c.req('e2ee/v1/source',{scopeId:space.scopeId});
  const spaceLease=await inSpace('migration-start',{migrationId:'create-space',sourceHash:spaceSource.sourceHash});
  const objectId='product-version:'+randomUUID(),operationId=randomUUID(),domain='shared-project';
  const envelope=await sealE2eeEnvelope(space.rootKey,space.identity.device.signing.privateKey,{cryptoProtocol:1,suite:E2EE_SUITE,
    ownerId:owner,scopeId:space.scopeId,domain,objectId,schemaVersion:1,dataGeneration:spaceLease.generation,writerProtocol:9,
    cryptoEpoch:1,securityEpoch:1,revision:1,keyId:space.packet.command.payload.keyId,deviceId:space.packet.command.deviceId,operationId},new TextEncoder().encode('{"title":"Fixture"}'));
  const saved=await inSpace('put',{envelope,expectedObjectRevision:0,migrationId:'create-space',fence:spaceLease.fence},operationId);
  const head={domain,objectId,revision:1,payloadHash:saved.payloadHash};
  const digest=createHash('sha256').update(canonicalE2eeValue([head])).digest('base64url');
  const spaceProof={migrationId:'create-space',fence:spaceLease.fence,objectCount:1,manifestHash:digest,verifiedCheckpoint:spaceSource.sourceHash};
  await inSpace('migration-verify',spaceProof);const spaceActive=await inSpace('migration-commit',{...spaceProof,generation:spaceLease.generation});
  const activeSpace=(action,payload)=>space.issue(spaceActive,action,payload).then(packet=>command(packet));
  const bootstrapId='space-product';
  await activeSpace('product-bootstrap-start',{intentId:'begin-product',bootstrapId,sourceManifestHash:digest,expectedCount:1});
  const operation={action:'create',entityId:space.scopeId,kind:'space',expectedRevision:0,domain,objectId,payloadHash:head.payloadHash,parentId:null,metadata:{protocol:1},proposalId:null};
  const part=await activeSpace('product-bootstrap-stage',{intentId:'stage-product',bootstrapId,partIndex:0,items:[{operation,authorId:owner}]});
  await activeSpace('product-bootstrap-complete',{intentId:'finish-product',bootstrapId,parts:[{partIndex:0,proofHash:part.proofHash}],expectedCount:1});
  const target=await setup(owner,'project',randomUUID(),personal.identity);
  const spaceAnchor={scopeId:space.scopeId,entityId:space.scopeId,generation:spaceLease.generation,directoryRevision:spaceActive.directoryRevision,
    checkpointHash:spaceActive.checkpointHash,revision:1,payloadHash:head.payloadHash};
  const topology={spaceId:resource,parentId:null,categoryId:null,boardStatusId:null,kind:'project',layout:'list',spaceAnchor,parentAnchor:null,categoryAnchor:null,statusAnchor:null,reviewedMembers:[{userId:owner,role:'owner'}]};
  const nested=await personal.issue(active,'resource-create-prepare',{intentId:'create-project',bootstrap:target.packet,topology});
  policy('off');assert.equal((await command(nested,503)).error,'E2EE_PILOT_DISABLED');policy('all');
  const projectGate=await command(nested,403);assert.equal((await status()).scopes.length,2);await confirm(c,projectGate.intent);
  const newProject=await command(nested);assert.equal(newProject.kind,'project');assert.equal(newProject.resourceId,target.packet.command.payload.resourceId);
  assert.deepEqual(await command(nested),newProject);
  assert.equal((await status()).scopes.length,3);checks.push('nested project under verified active space, same topology/intent, one preparation and receipt');
  console.log(JSON.stringify({passed:checks.length,checks,api:'loopback PHP/SQLite',identity:'synthetic RSA OIDC, real nonce/signature/auth_time verifier'},null,2));
}finally{
  await stopServer();
  rmSync(folder,{recursive:true,force:true});
}
