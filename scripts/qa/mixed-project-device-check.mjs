import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {createServer} from 'node:net';
import {request} from 'playwright';
import {waitForQaBackend} from './backend-ready.mjs';
import {E2eeDeviceAccess} from '../../app/e2ee/device-access.ts';
import {deviceAccessFingerprint} from '../../app/e2ee/device-access-contract.ts';
import {E2eeScopeClient} from '../../app/e2ee/scope-client.ts';
import {freshSecret,sealRoot} from '../../app/e2ee/keys.ts';
import {signE2eeCommand} from '../../app/e2ee/commands.ts';

export async function neighborQaOrigin() {
 const server=createServer();
 await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',resolve);});
 const port=server.address().port;
 await new Promise(resolve=>server.close(resolve));
 return 'http://127.0.0.1:'+port;
}

async function syntheticSession(origin,tier) {
 const context=await request.newContext({baseURL:origin});
 let user,headers;
 const login=async()=>{
  const admitted=await context.get('/api/qa/login?tier='+tier);
  assert(admitted.ok()&&(await admitted.json()).synthetic===true);
  const session=await(await context.get('/api/session')).json();
  user=session.user;headers={Origin:origin,'X-CSRF-Token':session.csrf};
 };
 try{await login();}catch(error){await context.dispose();throw error;}
 const api=async(method,path,data)=>{
  const response=await context.fetch('/api/'+path,{method,headers,data});
  const body=await response.json();
  if(!response.ok())throw new Error((body.error??'HTTP')+' '+response.status()+' '+method+' '+path.split('?')[0]);
  return body;
 };
 const post=(path,data)=>api('POST','e2ee/v1/'+path,data);
 const transport={directory:scopeId=>post('directory',{scopeId}),command:packet=>post('command',packet),read:packet=>post('read',packet)};
 return {login,user,api,post,transport,close:()=>context.dispose()};
}

async function createNeighbor(owner,users,spaceId) {
 const project=(await owner.api('POST','shared/spaces/'+spaceId+'/projects',{title:'Ordinary B',layout:'board'})).project;
 const board='shared/projects/'+project.id;
 const snapshot=await owner.api('GET',board);
 const task=(await owner.api('POST',board+'/tasks',{title:'Ordinary B initial',statusId:snapshot.statuses[0].id})).task;
 // Explicit project invitations give both recipients the ordinary project grant.
 for(const user of users){
  const inv=(await owner.api('POST',board+'/invitations',{email:user.user.email,role:'member'})).invitation;
  await user.api('POST','shared/invitations/accept',{id:inv.id});
 }
 return {board,task};
}

async function enrollMember(owner,member,ownerSession,memberSession,target,ownerClient,memberClient) {
 const createAccess=(user,session,client)=>new E2eeDeviceAccess({
  ownerId:user.device.ownerId,mode:'online',device:user.device,requireOpen:()=>user.device.requireOpen(),
 },{
  target:async id=>{assert.equal(id,target.scopeId);return target;},
  client:async()=>client,
  directory:session.transport.directory,
  challenge:(value,deviceId,keys,requestId)=>session.post('challenge',{scopeId:value.scopeId,deviceId,keys,requestId}),
  command:session.transport.command,
  open:async()=>{await client.refresh();},
 });
 const initiator=createAccess(member,memberSession,memberClient),approver=createAccess(owner,ownerSession,ownerClient);
 const intent=await initiator.create(target.scopeId);
 const local=await initiator.request(intent);
 const fingerprint=await deviceAccessFingerprint(local.request);
 const imported=JSON.parse(JSON.stringify(local.request));
 assert.equal(await deviceAccessFingerprint(imported),fingerprint);
 await assert.rejects(approver.approve(imported,'synthetic-mismatch'),/E2EE_DEVICE_FINGERPRINT_REQUIRED/);
 const reviewed=await approver.approve(imported,fingerprint);
 await initiator.stageApproval(intent,reviewed.approval);
 assert.equal((await initiator.submit(intent)).complete,true);
}

export async function checkMixedDevice({root,runtime,php,origin,runId,owner,member,setup,store,seedScope,check,report}) {
 const child=spawn(php,['-d','disable_functions=curl_exec,mail','-S',new URL(origin).host,'scripts/qa/backend-router.php'],
  {cwd:root,windowsHide:true,env:{...process.env,GENESIS_FULL_QA:'isolated',GENESIS_FULL_QA_DIR:runtime.replaceAll('\\','/')},stdio:'ignore'});
 const ended=new Promise(resolve=>child.once('close',resolve));
 const sessions=[],clients=[];
 const connect=async tier=>{const session=await syntheticSession(origin,tier);sessions.push(session);return session;};
 try{
  await waitForQaBackend(child,origin,runId);
  const ownerSession=await connect('business'),overlap=await connect('premium'),ordinary=await connect('premium4life');
  assert.equal(overlap.user.uid,member.device.ownerId);
  const separate=(await ownerSession.api('POST','shared/spaces',{title:'Independent space B'})).space;
  const boards=[];
  for(const spaceId of [setup.spaceId,separate.id])boards.push(await createNeighbor(ownerSession,[overlap,ordinary],spaceId));
  await seedScope('personal',setup.ownerId);
  await seedScope('project',setup.projectId);
  const scopeId='project:'+setup.projectId;
  const target={ownerId:setup.ownerId,scopeId,kind:'project',resourceId:setup.projectId,authority:owner.authority.kit.authority};
  const scopeClient=(device,session)=>{const client=new E2eeScopeClient(device,setup.ownerId,scopeId,target.authority,session.transport);clients.push(client);return client;};
  const ownerClient=scopeClient(owner.device,ownerSession),memberClient=scopeClient(member.device,overlap);
  await ownerClient.refresh();
  const writePrivate=async(id,body)=>{await ownerClient.prepare('shared-project',id,new TextEncoder().encode(body),0);await ownerClient.flush('shared-project',id);};
  const readPrivate=async(client,id)=>{const value=await client.read('shared-project',id);try{return new TextDecoder().decode(value.bytes);}finally{value.bytes.fill(0);}};
  const old='History before independent authorization';
  await writePrivate('neighbor-history',old);
  await check('a different account independently compares its device request, accepts a signed grant and reads protected A history',async()=>{
   await enrollMember(owner,member,ownerSession,overlap,target,ownerClient,memberClient);
   assert.equal(await readPrivate(memberClient,'neighbor-history'),old);
  });
  const editNeighbors=async title=>{
   for(const {board,task} of boards){
    const path=board+'/tasks/'+task.id;
    const before=(await overlap.api('GET',path)).task;
    const edit={requestId:crypto.randomUUID(),expectedRevision:before.revision,title};
    const stored=(await overlap.api('PATCH',path,edit)).task;
    assert.equal(stored.revision,before.revision+1);
    assert.equal(stored.writeReceipt.acceptedRevision,stored.revision);
    assert.equal((await ordinary.api('GET',path)).task.title,title);
    assert.deepEqual((await overlap.api('GET',board+'/task-write-receipts/'+edit.requestId)).receipt,stored.writeReceipt);
   }
  };
  await check('B is writable in each arrangement and a B-only member reads the accepted revision',async()=>{
   await assert.rejects(ordinary.api('GET','shared/projects/'+setup.projectId),/SHARED_PROJECT_NOT_FOUND 404/);
   await editNeighbors('Neighbor before role change');
  });
  await check('changing B role to manager preserves A history and ordinary collaboration',async()=>{
   for(const {board} of boards){
    await ownerSession.api('PATCH',board+'/members/'+overlap.user.uid,{role:'manager'});
    assert.equal((await overlap.api('GET',board)).project.role,'manager');
   }
   assert.equal(await readPrivate(memberClient,'neighbor-history'),old);
   await editNeighbors('Neighbor after role change');
  });
  let epoch;
  await check('owner signs a device-only rotation of A and opens its new content',async()=>{
   const before=await ownerClient.refresh();
   const manifest=store('manifest',{},'business',scopeId);
   const remaining=[...before.devices.values()].filter(row=>!row.revoked&&row.deviceId!==member.device.deviceId);
   assert.equal(remaining.length,1);assert.equal(remaining[0].deviceId,owner.device.deviceId);
   const key=freshSecret(),keyId=crypto.randomUUID();epoch=before.cryptoEpoch+1;
   const wrap=(recipientId,publicKey)=>sealRoot(key,publicKey,{ownerId:setup.ownerId,scopeId,cryptoEpoch:epoch,keyId,recipientId});
   try{
    const capsules=[];
    for(const device of remaining)capsules.push({deviceId:device.deviceId,capsule:await wrap(device.deviceId,device.receivingKey)});
    const payload={revokedDeviceIds:[member.device.deviceId],cryptoEpoch:epoch,securityEpoch:before.securityEpoch+1,keyId,capsules,
     recoveryCapsule:await wrap('recovery',target.authority.receivingKey),retiredManifestHash:manifest.manifestHash,retiredObjectCount:manifest.objectCount};
    const command={protocol:1,ownerId:setup.ownerId,scopeId,deviceId:owner.device.deviceId,action:'rotate',expectedRevision:before.checkpoint.revision,
     checkpointHash:before.checkpoint.hash,securityEpoch:before.securityEpoch,operationId:crypto.randomUUID(),payload};
    const receipt=await ownerSession.transport.command(await signE2eeCommand(command,owner.device.keys().signing.privateKey));
    assert.equal(receipt.cryptoEpoch,epoch);assert.equal(receipt.signInRequired,true);
   }finally{key.fill(0);}
   await ownerClient.refresh();
   await writePrivate('neighbor-future','New content after device-only revocation');
   assert.equal(await readPrivate(ownerClient,'neighbor-future'),'New content after device-only revocation');
  });
  await check('after the required login the revoked A device cannot read the new epoch and ordinary B still accepts edits',async()=>{
   await overlap.login();
   await assert.rejects(readPrivate(memberClient,'neighbor-future'),error=>{
    const code=error.message.split(' ')[0];
    assert(['E2EE_REVOKED_DEVICE','E2EE_DIRECTORY_CONFLICT','E2EE_STALE_EPOCH','E2EE_REFRESH_REQUIRED'].includes(code));
    report.warmDeviceReadRefusal=code;return true;
   });
   const reopened=scopeClient(member.device,overlap);
   await assert.rejects(reopened.refresh(),/E2EE_REVOKED_DEVICE/);
   await assert.rejects(readPrivate(reopened,'neighbor-future'),/E2EE_DIRECTORY_REQUIRED/);
   await editNeighbors('Neighbor after device revocation');
  });
  report.mixedDevice={separateAccounts:true,requestFingerprintCompared:true,cryptoEpoch:epoch,arrangements:['same-space','separate-space'],ordinaryWritesPerProject:3};
 }finally{
  for(const client of clients)client.close();
  await Promise.all(sessions.map(session=>session.close()));
  child.kill();await ended;
 }
}

