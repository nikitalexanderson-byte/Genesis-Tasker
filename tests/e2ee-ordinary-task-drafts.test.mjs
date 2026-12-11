import assert from 'node:assert/strict';
import test from 'node:test';
import {OrdinaryTaskDrafts,ordinaryTaskReceiptMatches} from '../app/e2ee/ordinary-task-drafts.ts';

const record=(overrides={})=>({requestId:crypto.randomUUID(),projectId:'project-b',taskId:'task-b',
 body:'',title:'Local B edit',dueDate:null,queuedAt:new Date().toISOString(),error:null,...overrides});
function draft(overrides){const item=record(overrides);item.body=JSON.stringify({title:item.title,requestId:item.requestId,expectedRevision:4});return item;}
function disk(){
 let saved=null;
 return {load:async()=>structuredClone(saved),save:async(value,expected)=>{
  if((saved?.serial??null)!==expected)throw Error('E2EE_LOCAL_CONFLICT');
  saved={serial:(expected??0)+1,value:structuredClone(value)};return structuredClone(saved);
 }};
}
const open=store=>new OrdinaryTaskDrafts(store,()=>{});
test('cold ordinary queue retains the exact request and removes only its identified receipt',async()=>{
 const store=disk(),item=draft(),started=open(store);
 await started.stage(item);
 const cold=open(store);assert.deepEqual(await cold.list(),[item]);
 const receipt={state:'committed',requestId:item.requestId,projectId:item.projectId,taskId:item.taskId,acceptedRevision:5};
 for(const wrong of [{requestId:'another'},{taskId:'another'},{projectId:'another'},{state:'queued'},{acceptedRevision:6}])
  assert.equal(ordinaryTaskReceiptMatches(item,{...receipt,...wrong}),false);
 assert(ordinaryTaskReceiptMatches(item,receipt));
 assert.throws(()=>cold.finish(item,{...receipt,requestId:'another'}),/E2EE_INVALID_RECEIPT/);
 assert.deepEqual(await cold.list(),[item]);
 await cold.finish(item,receipt);assert.deepEqual(await started.list(),[]);
});
test('simultaneous ordinary drafts retain different tasks and preserve conflicting drafts for explicit review',async()=>{
 const store=disk(),left=open(store),right=open(store),one=draft(),two=draft({taskId:'other-task'});
 await Promise.all([left.stage(one),right.stage(two)]);
 assert.deepEqual(new Set((await left.list()).map(row=>row.taskId)),new Set(['task-b','other-task']));
 await assert.rejects(right.stage(draft()),/SHARED_TASK_PENDING/);
 await left.review(one,'SHARED_ACCESS_CHANGED');
 assert.equal((await right.list()).find(row=>row.taskId===one.taskId).body,one.body);
 await assert.rejects(left.discard(two.requestId),/SHARED_DRAFT_NOT_FOUND/);
 await right.discard(one.requestId);assert.deepEqual(await left.list(),[two]);
});
