/** Only the HTTP adapter may turn an actual bounded Retry-After into this
 * technical error. It contains no response body or authentication material. */
export class E2eeReadRateError extends Error {
 readonly seconds:number;
 constructor(seconds:number){
  super('E2EE_HTTP_ERROR');
  if(!Number.isInteger(seconds)||seconds<0||seconds>600)throw new Error('E2EE_INVALID_RETRY_AFTER');
  this.seconds=seconds;
 }
}
export class E2eeMigrationRateError extends Error {
 readonly seconds:number;
 constructor(seconds:number){
  super('E2EE_HTTP_ERROR');
  if(!Number.isInteger(seconds)||seconds<1||seconds>600)throw new Error('E2EE_INVALID_RETRY_AFTER');
  this.seconds=seconds;
 }
}
export function isRateRetryableMigrationCommand(packet:unknown):boolean{
 const command=(packet as {command?:{action?:unknown;payload?:{migrationId?:unknown}}}|undefined)?.command;
 return typeof command?.payload?.migrationId==='string' &&
  ['put','migration-resume','migration-verify','migration-commit'].some(action=>action===command.action);
}
type RetryTiming={now?:()=>number;sleep?:(ms:number)=>Promise<void>};
/** The same immutable read is retried. Source observations and mutations use
 * their existing explicit protocols. Every timer is bounded to1s and checks
 * lock/owner again before another request. Wall-clock changes cannot extend it. */
export function retryE2eeRead<T>(read:()=>Promise<T>,current:()=>void,ports:RetryTiming={}){
 return retryRateLimited(read,current,error=>error instanceof E2eeReadRateError?error.seconds:null,ports);
}
export function retryE2eeMigrationCommand<T>(send:()=>Promise<T>,current:()=>void,ports:RetryTiming={}){
 return retryRateLimited(send,current,error=>error instanceof E2eeMigrationRateError?error.seconds:null,ports);
}
async function retryRateLimited<T>(request:()=>Promise<T>,current:()=>void,secondsFor:(error:unknown)=>number|null,ports:RetryTiming){
 const now=ports.now??(()=>performance.now()),sleep=ports.sleep??(ms=>new Promise(resolve=>setTimeout(resolve,ms)));
 for(let attempt=0;attempt<3;attempt++){
  current();
  try{const result=await request();current();return result;}
  catch(error){
   current();const seconds=secondsFor(error);if(seconds===null||attempt===2)throw error;
   if(!Number.isInteger(seconds)||seconds<0||seconds>600)throw new Error('E2EE_INVALID_RETRY_AFTER');
   const until=now()+seconds*1000;
   while(now()<until){current();await sleep(Math.min(1000,until-now()));current();}
  }
 }
 throw new Error('E2EE_HTTP_ERROR');
}
