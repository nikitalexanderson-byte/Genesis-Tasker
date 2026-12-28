import {e2eeCommandHash,verifyE2eeCommand,type SignedE2eeCommand} from './commands.ts';
import {E2eeDeviceDocument} from './device-document.ts';
import type {UnlockedWebDevice} from './device-vault.ts';
import {verifyDeviceDirectory} from './directory.ts';
import {decodeE2eeBytes,encodeE2eeBytes} from './envelope.ts';
import {assertTechnical,exactKeys} from './keys.ts';
import {verifyRecoveryReplacement,type buildRecoveryReplacementSubmission} from './recovery-replacement-plan.ts';

type Submission=Awaited<ReturnType<typeof buildRecoveryReplacementSubmission>>;
type Receipt={protocol:2;operationId:string;planHash:string;scopes:{scopeId:string;directoryRevision:number;checkpointHash:string}[]};
type Phase='prepared'|'submitted'|'confirmed'|'cancelled'|'refused';
type State={protocol:2;phase:Phase;submission:Submission;receipt:Receipt|null};
export class RecoveryReplacementRefused extends Error {}
const encoder=new TextEncoder();
const invalid=():never=>{throw new Error('E2EE_RECOVERY_REPLACEMENT_INVALID');};

/** Durable confirmation state for exactly one owner operation. The same signed
 * submission remains available after transport failure or process retirement. */
export class RecoveryReplacementOperation {
 #serial:Promise<unknown>=Promise.resolve();
 constructor(private readonly device:UnlockedWebDevice,private readonly send:(submission:Submission)=>Promise<unknown>,
  private readonly directory:(scopeId:string)=>Promise<{events:SignedE2eeCommand[]}>,private readonly current:()=>void){}
 #check(){this.current();this.device.requireOpen();}
 #run<T>(operation:()=>Promise<T>){
  const task=this.#serial.catch(()=>undefined).then(()=>{this.#check();return operation();});this.#serial=task;return task;
 }
 #store(){
  return new E2eeDeviceDocument<State>(this.device,'recovery-replacement:current-v2',value=>{
   exactKeys(value,['protocol','phase','submission','receipt']);
   if(value.protocol!==2||!['prepared','submitted','confirmed','cancelled','refused'].includes(String(value.phase))||
    (value.phase==='confirmed')!==(value.receipt!==null))invalid();
   const state=value as State;
   if(state.submission?.plan?.ownerId!==this.device.ownerId||
    state.submission.authorization?.command?.deviceId!==this.device.deviceId)invalid();
   assertTechnical(state.submission.plan.operationId);
   return state;
  },()=>this.#check());
 }
 status(){return this.#run(async()=>{
  const saved=await this.#store().load();this.#check();
  return saved?{operationId:saved.value.submission.plan.operationId,phase:saved.value.phase}:null;
 });}
 async #authenticate(request:Submission){
  const plan=request.plan;
  const result=await verifyRecoveryReplacement(plan,request.proofs,plan.previousAuthority,plan.replacementKit.authority,()=>this.#check());
  const command=await verifyE2eeCommand(request.authorization,this.device.keys().signing.publicKey);this.#check();
  exactKeys(command.payload,['planHash']);
  if(command.action!=='commit-recovery-replacement-v2'||command.operationId!==plan.operationId||command.ownerId!==this.device.ownerId||
   command.scopeId!==`personal:${this.device.ownerId}`||command.deviceId!==this.device.deviceId||command.payload.planHash!==result.hash||
   request.scopes.length!==plan.scopes.length)invalid();
  return result.hash;
 }
 prepare(request:Submission){
  const prepared=structuredClone(request);
  return this.#run(async()=>{
   const store=this.#store(),saved=await store.load();this.#check();
   if(saved?.value.phase==='prepared'||saved?.value.phase==='submitted')throw new Error('E2EE_RECOVERY_REPLACEMENT_PENDING');
   await this.#authenticate(prepared);this.#check();
   await store.save({protocol:2,phase:'prepared',submission:prepared,receipt:null},saved?.serial??null);
  });
 }
 cancel(operationId:string){return this.#run(async()=>{
  const store=this.#store(),saved=await store.load();this.#check();
  if(!saved||saved.value.submission.plan.operationId!==operationId||saved.value.phase!=='prepared')throw new Error('E2EE_RECOVERY_REPLACEMENT_PENDING');
  await store.save({...saved.value,phase:'cancelled'},saved.serial);
 });}
 submit(operationId:string){return this.#run(async()=>{
  const store=this.#store();let saved=await store.load();this.#check();
  if(!saved||saved.value.submission.plan.operationId!==operationId||
   saved.value.phase==='cancelled'||saved.value.phase==='refused')return invalid();
  if(saved.value.receipt)return saved.value.receipt;
  const request=saved.value.submission;
  const planHash=await this.#authenticate(request);this.#check();
  if(saved.value.phase==='prepared')saved=await store.save({...saved.value,phase:'submitted'},saved.serial);
  this.#check();let response:unknown;
  try{response=await this.send(structuredClone(request));}
  catch(error){
   this.#check();
   if(error instanceof RecoveryReplacementRefused)await store.save({...saved.value,phase:'refused'},saved.serial);
   throw error;
  }
  this.#check();
  exactKeys(response,['protocol','operationId','planHash','scopes']);
  if(response.protocol!==2||response.operationId!==operationId||response.planHash!==planHash||
   !Array.isArray(response.scopes)||response.scopes.length!==request.scopes.length)return invalid();
  for(const [index,row] of response.scopes.entries()){
   exactKeys(row,['scopeId','directoryRevision','checkpointHash']);
   const anchor=request.plan.scopes[index],event=request.scopes[index].directoryEvent.command;
   const previous=anchor.checkpointHash;
   decodeE2eeBytes(previous,32);
   const eventHash=await e2eeCommandHash(event);
   const checkpointHash=encodeE2eeBytes(new Uint8Array(await crypto.subtle.digest('SHA-256',encoder.encode(`${previous}\0${eventHash}`))));
   this.#check();
   if(row.scopeId!==anchor.scopeId||row.directoryRevision!==anchor.directoryRevision+1||row.checkpointHash!==checkpointHash)return invalid();
   const observed=await this.directory(anchor.scopeId);this.#check();
   await verifyDeviceDirectory(this.device.ownerId,anchor.scopeId,anchor.genesisAuthority,observed.events,
    {revision:anchor.directoryRevision+1,hash:checkpointHash});this.#check();
  }
  const receipt=response as Receipt;
  await store.save({...saved.value,phase:'confirmed',receipt},saved.serial);
  return receipt;
 });}
}
