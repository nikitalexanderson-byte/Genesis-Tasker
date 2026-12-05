import assert from 'node:assert/strict';
import {signE2eeCommand} from '../../app/e2ee/commands.ts';
import {deviceAccessProofBytes} from '../../app/e2ee/device-access-contract.ts';
import {verifyDeviceDirectory} from '../../app/e2ee/directory.ts';
import {decodeE2eeBytes,encodeE2eeBytes} from '../../app/e2ee/envelope.ts';
import {forwardRoot,generateDeviceKeys,publicDeviceKeys,recoverAuthority} from '../../app/e2ee/keys.ts';

/** Provision an existing synthetic member through the real signed enrollment API
 * while the library is preparing. Active templates require a separate rekey
 * before an enrollment can change their recipient intersection. */
export async function templateCutoverPeer({context,baseURL,peerId,ownerId,kit,secret}){
 assert.equal(process.env.GENESIS_QA_PHASE,'isolated');
 assert.match(baseURL,/^http:\/\/127\.0\.0\.1:\d+$/);
 const headers={Origin:baseURL};
 const reauthenticate=async()=>{
  const response=await context.request.get('/api/qa/login?tier=premium4life');
  assert(response.ok()&&(await response.json()).synthetic===true);
  const session=await (await context.request.get('/api/session')).json();
  assert.equal(session.user.uid,peerId);
  headers['X-CSRF-Token']=session.csrf;
 };
 await reauthenticate();
 const post=(path,data)=>context.request.post('/api/e2ee/v1/'+path,{headers,data});
 const recovery=decodeE2eeBytes(secret,32),deviceId=crypto.randomUUID(),device=await generateDeviceKeys();
 let authority;
 try{authority=await recoverAuthority(ownerId,recovery,kit);}finally{recovery.fill(0);}
 const keys=await publicDeviceKeys(device);
 const directory=scopeId=>post('directory',{scopeId});
 const open=async scopeId=>{
  const response=await directory(scopeId);
  assert(response.ok(),'Synthetic member directory returned '+response.status());
  return verifyDeviceDirectory(ownerId,scopeId,kit.authority,(await response.json()).events);
 };
 const packet=(frame,signerId,action,payload,key)=>signE2eeCommand({protocol:1,ownerId,scopeId:frame.scopeId,
  deviceId:signerId,action,expectedRevision:frame.checkpoint.revision,checkpointHash:frame.checkpoint.hash,
  securityEpoch:frame.securityEpoch,operationId:crypto.randomUUID(),payload},key);
 return{
  deviceId,directory,reauthenticate,
  async enroll(scopeId,expectedState){
   const frame=await open(scopeId);
   assert.equal(frame.state,expectedState);
   assert.equal(frame.cryptoEpoch,1,'Fixture enrollment requires the original, unrotated scope');
   const response=await post('challenge',{scopeId,deviceId,keys,requestId:crypto.randomUUID()});
   assert(response.ok(),'Synthetic member challenge returned '+response.status());
   const challenge=await response.json();
   assert.equal(challenge.userId,peerId);
   assert.equal(challenge.deviceId,deviceId);
   const proof=deviceAccessProofBytes(challenge);
   const selfProof=encodeE2eeBytes(new Uint8Array(await crypto.subtle.sign({name:'ECDSA',hash:'SHA-256'},device.signing.privateKey,proof)));
   const root={ownerId,scopeId,cryptoEpoch:frame.cryptoEpoch,keyId:frame.keyId};
   const capsule=await forwardRoot(frame.recoveryCapsule,authority.receiving.privateKey,{...root,recipientId:'recovery'},
    keys.receivingKey,{...root,recipientId:deviceId});
   const approved=await packet(frame,'recovery','enroll',{challenge,capsule,selfProof,historyCapsules:[]},authority.signing.privateKey);
   const result=await post('command',approved);
   assert(result.ok(),'Synthetic member enrollment returned '+result.status());
   const enrolled=(await open(scopeId)).devices.get(deviceId);
   assert(enrolled&&!enrolled.revoked&&enrolled.userId===peerId);
  },
  async templateSources(scopeId,templateId){
   const frame=await open(scopeId);
   const signed=await packet(frame,deviceId,'product-context',{protocol:3,templateId},device.signing.privateKey);
   return post('read',signed);
  },
 };
}
