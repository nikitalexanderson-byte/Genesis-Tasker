import {E2eeDeviceDocument} from './device-document.ts';
import {assertTechnical,exactKeys} from './keys.ts';
import type {WebPrivateAccount} from './product-session.ts';

export type OrdinaryTaskDraft={
 requestId:string;projectId:string;taskId:string;body:string;title:string;dueDate:string|null;queuedAt:string;error:string|null;
};
type DraftDocument=Pick<E2eeDeviceDocument<OrdinaryTaskDraft[]>,'load'|'save'>;

function validateDrafts(value:unknown):OrdinaryTaskDraft[]{
 if(!Array.isArray(value))throw new Error('E2EE_CORRUPT_OUTBOX');
 const tasks=new Set<string>(),requests=new Set<string>();
 for(const row of value){
  exactKeys(row,['requestId','projectId','taskId','body','title','dueDate','queuedAt','error']);
  assertTechnical(row.requestId);
  if(typeof row.projectId!=='string'||typeof row.taskId!=='string'||![row.projectId,row.taskId].every(id=>/^[A-Za-z0-9_-]{1,160}$/.test(id)))throw new Error('E2EE_CORRUPT_OUTBOX');
  if(typeof row.body!=='string'||typeof row.title!=='string'||typeof row.queuedAt!=='string'||!Number.isFinite(Date.parse(row.queuedAt))
    ||row.dueDate!==null&&typeof row.dueDate!=='string'||row.error!==null&&(typeof row.error!=='string'||!/^[A-Z][A-Z0-9_]{0,80}$/.test(row.error)))throw new Error('E2EE_CORRUPT_OUTBOX');
  const body:Record<string,unknown>=JSON.parse(row.body);
  if(body?.requestId!==row.requestId||!Number.isSafeInteger(body.expectedRevision)||Number(body.expectedRevision)<1||Number(body.expectedRevision)>=Number.MAX_SAFE_INTEGER
    ||requests.has(row.requestId)||tasks.has(row.taskId))throw new Error('E2EE_CORRUPT_OUTBOX');
  requests.add(row.requestId);tasks.add(row.taskId);
 }
 return value as OrdinaryTaskDraft[];
}

export function ordinaryTaskReceiptMatches(item:OrdinaryTaskDraft,receipt:unknown){
 if(!receipt||typeof receipt!=='object')return false;
 const row=receipt as Record<string,unknown>,body=JSON.parse(item.body);
 return row.state==='committed'&&row.projectId===item.projectId&&row.taskId===item.taskId&&row.requestId===item.requestId&&
  body.requestId===item.requestId&&Number.isSafeInteger(body.expectedRevision)&&body.expectedRevision>0&&row.acceptedRevision===body.expectedRevision+1;
}

/** One encrypted device document keeps the original command bytes under CAS.
 * Delivery and access checks stay in the shared HTTP adapter. */
export class OrdinaryTaskDrafts {
 constructor(private readonly document:DraftDocument,private readonly changed:()=>void){}
 async list(){return (await this.document.load())?.value??[];}
 private async update(edit:(rows:OrdinaryTaskDraft[])=>OrdinaryTaskDraft[]|null){
  for(let attempt=0;;attempt++){
   const prior=await this.document.load();
   const next=edit(prior?.value??[]);
   if(next===null)return;
   try{await this.document.save(next,prior?.serial??null);this.changed();return;}
   catch(error){if(attempt>=4||!(error instanceof Error)||error.message!=='E2EE_LOCAL_CONFLICT')throw error;}
  }
 }
 async stage(draft:OrdinaryTaskDraft){
  await this.update(rows=>{
   if(rows.some(row=>row.taskId===draft.taskId||row.requestId===draft.requestId))throw new Error('SHARED_TASK_PENDING');
   return [...rows,draft];
  });
 }
 finish(item:OrdinaryTaskDraft,receipt:unknown){
  if(!ordinaryTaskReceiptMatches(item,receipt))throw new Error('E2EE_INVALID_RECEIPT');
  return this.update(rows=>rows.some(row=>row.requestId===item.requestId&&row.body===item.body)
   ?rows.filter(row=>row.requestId!==item.requestId):null);
 }
 review(item:OrdinaryTaskDraft,error:string){return this.update(rows=>rows.some(row=>row.requestId===item.requestId&&row.body===item.body&&!row.error)
  ?rows.map(row=>row.requestId===item.requestId?{...row,error}:row):null);}
 discard(requestId:string){return this.update(rows=>{
  if(!rows.some(row=>row.requestId===requestId&&row.error))throw new Error('SHARED_DRAFT_NOT_FOUND');
  return rows.filter(row=>row.requestId!==requestId);
 });}
}

export function ordinaryTaskDrafts(account:WebPrivateAccount){
 return new OrdinaryTaskDrafts(new E2eeDeviceDocument(account.device,'ordinary-shared-task-edits-v1',validateDrafts,()=>account.requireOpen()),
  ()=>window.dispatchEvent(new Event('genesis-shared-offline-change')));
}
