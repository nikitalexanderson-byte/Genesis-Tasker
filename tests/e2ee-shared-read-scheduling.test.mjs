import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import test from 'node:test';
import {setImmediate} from 'node:timers/promises';
import {SharedLiveModel} from '../app/e2ee/shared-live.ts';
import {SharedClientExecution} from '../app/e2ee/shared-client-execution.ts';
import {SharedContentRestore} from '../app/e2ee/shared-content-restore.ts';
import {sharedRestoreArchiveSource} from '../app/e2ee/shared-content-restore-archive.ts';
import {sharedBodyMetadata,sharedBodyParent,sharedRecordKey} from '../app/e2ee/shared-domain.ts';
import {SharedAggregateModel,seedPersonalSharedLayouts,validatePersonalSharedState} from '../app/e2ee/shared-aggregate.ts';
import {sharedPublicTemplateStarters} from '../app/e2ee/shared-template-catalog.ts';
import sourceCatalogue from '../contracts/e2ee/private-path-sources-v1.json' with {type:'json'};

const deferred=()=>{let resolve;const promise=new Promise(done=>{resolve=done;});return{promise,resolve};};
const binding={scopeId:'project:read-scheduling',kind:'project',resourceId:'project'};
const context={ownerId:'owner',spaceId:'space',role:'owner',spaceRole:'owner',members:[],invitations:[],
 permissions:{createProjects:true,editTasks:true,organizeTasks:true,comment:true,manageProjects:true,inviteMembers:true}};
function liveFixture(){
 let open=true,observations=0;const order=[];
 const ports={binding,actorId:'owner',online:true,current(){if(!open)throw Error('E2EE_UNLOCK_REQUIRED');},
  context:async()=>{observations++;order.push('snapshot');return structuredClone(context);},versions:async()=>[],
  stage:async()=>{throw Error('Unexpected write');},flush:async()=>{throw Error('Unexpected upload');},
  loadRequest:async()=>{order.push('write-load');return null;},saveRequest:async()=>{order.push('write-save');return 1;}};
 return{ports,model:new SharedLiveModel(ports),order,close(){open=false;},observations:()=>observations};
}

test('encrypted project, workflow and field catalogue keep trusted workspace definitions and falsy task values',async()=>{
 const fixture=liveFixture();
 const workspace={scopeId:'space:read-scheduling',kind:'space',resourceId:'space'};
 function version(scope,kind,table,input,related={}){
  const columns=sourceCatalogue.tables.find(row=>row.table===table).columns;
  const record={...Object.fromEntries(columns.map(key=>[key,null])),revision:1,...input};
  const body={format:'genesis-shared-record-v1',kind,scopeId:scope.scopeId,scopeKind:scope.kind,
   resourceId:scope.resourceId,table,record,related,execution:'live'};
  return{protocol:1,scopeId:scope.scopeId,entityId:sharedRecordKey(kind,record),kind,revision:1,
   parentId:sharedBodyParent(body),metadata:sharedBodyMetadata(body),deleted:false,body};
 }
 const project=version(binding,'project','shared_projects',{id:'project',space_id:'space',title:'Project',tags_json:'[]',
  kind:'project',layout:'board',is_inbox:0});
 const field=(scope,id,type,position,archived_at=null)=>version(scope,'custom-field','shared_custom_fields',{
  id,space_id:'space',project_id:scope.kind==='project'?'project':null,type,position,archived_at,
  definition_json:JSON.stringify({title:id,options:[]}),required:0,show_card:1,show_list:0});
 const projectField=field(binding,'local','text',3);
 const zero=field(workspace,'zero','number',1),unchecked=field(workspace,'unchecked','checkbox',2);
 const archived=field(workspace,'archived','number',4,'2026-12-03T10:00:00Z');
 const task=version(binding,'task','shared_tasks',{id:'task',project_id:'project',entry_type:'task',
  title:'Retained task',description:'',priority:0,position:0,tags_json:'[]',checklists_json:'[]'},
  {shared_custom_field_values:[{task_id:'task',field_id:'zero',value_json:'0'},{task_id:'task',field_id:'unchecked',value_json:'false'}]});
 fixture.ports.versions=async()=>[project,projectField,task];
 fixture.ports.context=async()=>({...structuredClone(context),members:[{userId:'owner',displayName:'Owner'}]});
 fixture.ports.workspaceFields=async spaceId=>{
  assert.equal(spaceId,'space');
  return{binding:workspace,versions:[unchecked,archived,zero]};
 };
 const snapshot=await fixture.model.request('GET','');
 assert.deepEqual(snapshot.customFieldDefinitions.map(field=>field.id),['zero','unchecked','local','archived']);
 assert.deepEqual(snapshot.tasks[0].customFields,{zero:0,unchecked:false});
 const workflow=await fixture.model.request('GET','workflow');
 assert.deepEqual(workflow.context.customFieldDefinitions,snapshot.customFieldDefinitions);
 const active=await fixture.model.request('GET','custom-fields?spaceId=space');
 assert.deepEqual(active.fields.map(field=>field.id),['zero','unchecked','local']);
 const preview=await fixture.model.request('POST','automations/preview',{ownerId:'owner',taskId:'task',definition:{
  schemaVersion:1,trigger:{type:'created'},conditions:[{field:'custom',fieldId:'unchecked',operator:'eq',value:true}],
  actions:[{type:'custom',fieldId:'zero',value:1}],calendarMode:'profane',
  calendarContext:{version:2,timeZone:'UTC',gregorianYearStart:'march'}}});
 assert.equal(preview.matches,false);
 const capture=await fixture.model.request('GET','execution/capture');
 assert.deepEqual(capture.versions.map(row=>row.scopeId),[binding.scopeId,binding.scopeId,binding.scopeId]);
 await assert.rejects(fixture.model.request('GET','custom-fields?spaceId=other-space'),/E2EE_SCOPE_BINDING_MISMATCH/);
 fixture.ports.workspaceFields=async()=>({binding:workspace,versions:[field(workspace,'local','number',0)]});
 await assert.rejects(fixture.model.request('GET',''),/E2EE_SHARED_DOMAIN_INVALID/);
 fixture.ports.workspaceFields=async()=>({binding:{...workspace,resourceId:'other-space'},versions:[zero]});
 await assert.rejects(fixture.model.request('GET',''),/E2EE_SCOPE_BINDING_MISMATCH/);
 fixture.ports.workspaceFields=async()=>{throw Error('E2EE_REFRESH_REQUIRED');};
 await assert.rejects(fixture.model.request('GET',''),/E2EE_REFRESH_REQUIRED/);
 fixture.ports.workspaceFields=async()=>{throw Error('E2EE_REVOKED_DEVICE');};
 await assert.rejects(fixture.model.request('GET',''),/E2EE_REVOKED_DEVICE/);
 fixture.ports.workspaceFields=async()=>null;
 const projectOnly=await fixture.model.request('GET','');
 assert.deepEqual(projectOnly.customFieldDefinitions.map(field=>field.id),['local']);
 assert.equal(projectOnly.tasks[0].title,'Retained task');
});

test('overlapping shared queries use one freshly authorized observation and independent results',async()=>{
 const f=liveFixture();const [first,second]=await Promise.all([f.model.request('GET','tasks'),f.model.request('GET','tasks?sort=title')]);
 assert.equal(f.observations(),1);assert.equal(first.total,0);assert.equal(second.total,0);
 first.tasks.push({id:'local-only-change'});assert.deepEqual(second.tasks,[]);
 await f.model.request('GET','tasks');assert.equal(f.observations(),2,'A later read requires a new observation');
});

test('a widget arriving during unfinished scope IO shares that observation, but a settled read does not',async()=>{
 const f=liveFixture(),entered=deferred(),finish=deferred(),original=f.ports.context;
 f.ports.context=async()=>{entered.resolve();await finish.promise;return original();};
 const first=f.model.request('GET','tasks');await entered.promise;
 const second=f.model.request('GET','tasks?sort=title');finish.resolve();
 const results=await Promise.all([first,second]);assert.equal(f.observations(),1);
 results[0].tasks.push({id:'one-widget-only'});assert.deepEqual(results[1].tasks,[]);
 await f.model.request('GET','tasks');assert.equal(f.observations(),2);
});

test('a mutation queued during scope IO separates a later widget from the unfinished read batch',async()=>{
 const f=liveFixture(),entered=deferred(),finish=deferred(),original=f.ports.context;
 f.ports.context=async()=>{entered.resolve();await finish.promise;return original();};
 const first=f.model.request('GET','tasks');await entered.promise;
 const sibling=f.model.request('GET','tasks?sort=title');
 const refused=assert.rejects(f.model.request('POST','unsupported',{requestId:'mutation-after-scope-io'}),/E2EE_/);
 const next=f.model.request('GET','tasks');finish.resolve();await Promise.all([first,sibling,refused,next]);
 assert.equal(f.observations(),3);assert.deepEqual(f.order,['snapshot','write-load','write-save','snapshot','snapshot']);
});

test('failed scope IO rejects every staggered selector and the next read acquires a new observation',async()=>{
 const f=liveFixture(),entered=deferred(),finish=deferred(),original=f.ports.context;let failedObservations=0;
 f.ports.context=async()=>{failedObservations++;entered.resolve();await finish.promise;throw Error('E2EE_REFRESH_REQUIRED');};
 const first=assert.rejects(f.model.request('GET','tasks'),/E2EE_REFRESH_REQUIRED/);await entered.promise;
 const second=assert.rejects(f.model.request('GET','tasks?sort=title'),/E2EE_REFRESH_REQUIRED/);finish.resolve();await Promise.all([first,second]);
 assert.equal(failedObservations,1);f.ports.context=original;assert.equal((await f.model.request('GET','tasks')).total,0);assert.equal(f.observations(),1);
});

test('a queued mutation separates shared read observations even when that mutation is refused',async()=>{
 const f=liveFixture(),first=f.model.request('GET','tasks');
 const refused=assert.rejects(f.model.request('POST','unsupported',{requestId:'mutation'}),/E2EE_/);
 const next=f.model.request('GET','tasks');await Promise.all([first,refused,next]);
 assert.equal(f.observations(),3);assert.deepEqual(f.order,['snapshot','write-load','write-save','snapshot','snapshot']);
});

test('locking during a shared observation rejects every waiting selector',async()=>{
 const f=liveFixture(),entered=deferred(),finish=deferred();
 f.ports.context=async()=>{entered.resolve();await finish.promise;return structuredClone(context);};
 const first=assert.rejects(f.model.request('GET','tasks'),/E2EE_UNLOCK_REQUIRED/);
 const second=assert.rejects(f.model.request('GET','tasks?sort=title'),/E2EE_UNLOCK_REQUIRED/);
 await entered.promise;f.close();finish.resolve();await Promise.all([first,second]);
});

test('shared task creation without a board uses the verified project inbox status',async()=>{
 const fixture=liveFixture();
 const statusColumns=sourceCatalogue.tables.find(row=>row.table==='shared_project_statuses').columns;
 const status=(id,position,done,chaos)=>{
  const record={...Object.fromEntries(statusColumns.map(column=>[column,null])),id,project_id:'project',
   title:id,position,is_done:done,is_chaos:chaos,revision:1};
  const body={format:'genesis-shared-record-v1',kind:'status',scopeId:binding.scopeId,scopeKind:binding.kind,
   resourceId:binding.resourceId,table:'shared_project_statuses',record,related:{},execution:'live'};
  return{protocol:1,scopeId:binding.scopeId,entityId:'status:'+id,kind:'status',revision:1,
   parentId:sharedBodyParent(body),metadata:sharedBodyMetadata(body),deleted:false,body};
 };
 const board=status('open-board',0,0,0), inbox=status('chaos-open:project',-2,0,1);
 fixture.ports.versions=async()=>[board,inbox];
 const staged=[];
 fixture.ports.stage=async edits=>{staged.push(...edits);};
 fixture.ports.flush=async()=>{};
 const create=input=>fixture.model.request('POST','tasks',{title:'Synthetic shared task',...input});
 for(const input of [{},{statusId:''},{statusId:'open-board'}]){
  const expected=input.statusId||'chaos-open:project';
  assert.equal((await create(input)).task.statusId,expected);
  assert.equal(staged.at(-1).body.record.status_id,expected);
 }
 await assert.rejects(create({statusId:'other-project-board'}),/E2EE_PRODUCT_WORKFLOW_STATUS/);
 fixture.ports.versions=async()=>[board];
 await assert.rejects(create({statusId:''}),/E2EE_PRODUCT_WORKFLOW_STATUS/);
 assert.equal(staged.length,3);
});

test('enabling a retained creation rule does not process tasks saved while it was disabled',async()=>{
 const definition={schemaVersion:1,trigger:{type:'created'},conditions:[],actions:[{type:'priority',value:2}],
  calendarMode:'profane',calendarContext:{version:2,timeZone:'UTC',gregorianYearStart:'march'}};
 const target={kind:'automation',deleted:false,body:{id:'rule',ownerId:'owner',revision:2,enabled:true,deleted:false,
  definition,createdAt:'2026-11-25T10:00:00Z',updatedAt:'2026-11-25T10:05:00.500Z'}};
 const task=(id,createdAt)=>({kind:'task',deleted:false,body:{id,createdAt,updatedAt:createdAt,revision:1,archivedAt:null}});
 const original=task('retained-task','2026-11-25T10:00:00Z');
 const whileDisabled=task('task-before-enabling','2026-11-25T10:05:00Z');
 const whileEnabled=task('task-after-enabling','2026-11-25T10:05:00.600Z');
 const ready=(rule,tasks)=>new SharedClientExecution({binding,actorId:'owner',context,versions:[rule,...tasks],
  row:version=>version.body}).ready('2026-11-25T10:06:00Z');
 assert.equal((await ready(target,[original,whileDisabled])).automation,false);
 assert.equal((await ready(target,[original,whileDisabled,whileEnabled])).automation,true);
 assert.equal((await ready({...target,body:{...target.body,enabled:false}},[whileEnabled])).automation,false);
});

test('a signed bootstrap task head is not a new creation for a retained active rule',async()=>{
 const definition={schemaVersion:1,trigger:{type:'created'},conditions:[],actions:[{type:'priority',value:2}],
  calendarMode:'profane',calendarContext:{version:2,timeZone:'UTC',gregorianYearStart:'march'}};
 const rule={kind:'automation',deleted:false,body:{id:'rule',ownerId:'owner',revision:1,enabled:true,deleted:false,
  definition,createdAt:'2026-11-25T10:00:00Z',updatedAt:'2026-11-25T10:00:00Z'}};
 const task=id=>({kind:'task',entityId:'task:'+id,deleted:false,body:{id,revision:1,archivedAt:null,
  createdAt:'2026-11-25T10:05:00Z',updatedAt:'2026-11-25T10:05:00Z'}});
 const migrated=task('migrated'),fresh=task('fresh');
 const read=tasks=>new SharedClientExecution({binding,actorId:'owner',context,versions:[rule,...tasks],
  bootstrapTaskIds:new Set([migrated.entityId]),row:version=>version.body}).ready('2026-11-25T10:06:00Z');
 assert.equal((await read([migrated])).automation,false);
 assert.equal((await read([migrated,fresh])).automation,true);
});

const automationCreatedAt='2026-11-25T10:00:00Z';
function retainedAutomation(id,deletedAt=null){
 const at=automationCreatedAt,columns=sourceCatalogue.tables.find(row=>row.table==='shared_automation_rules').columns;
 const record={...Object.fromEntries(columns.map(column=>[column,null])),id,project_id:'project',owner_id:'owner',
  title:'Retained rule',enabled:0,revision:3,created_at:at,updated_at:at,deleted_at:deletedAt,
  definition_json:JSON.stringify({schemaVersion:1,trigger:{type:'created'},conditions:[],actions:[{type:'priority',value:2}],
   calendarMode:'profane',calendarContext:{version:2,timeZone:'UTC',gregorianYearStart:'march'}})};
 const body={format:'genesis-shared-record-v1',kind:'automation',scopeId:binding.scopeId,scopeKind:binding.kind,
  resourceId:binding.resourceId,table:'shared_automation_rules',record,related:{},execution:'live'};
 return {protocol:1,scopeId:binding.scopeId,entityId:'automation:'+id,kind:'automation',
  revision:1,parentId:sharedBodyParent(body),metadata:sharedBodyMetadata(body),deleted:false,body};
}

test('encrypted rule reads match the strict automation contract and paginate summaries',async()=>{
 const fixture=liveFixture(),at=automationCreatedAt;
 fixture.ports.versions=async()=>[retainedAutomation('archived',at),
  ...Array.from({length:51},(_,index)=>retainedAutomation('rule-'+String(index).padStart(2,'0'))).reverse()];
 const first=await fixture.model.request('GET','automations');
 const summary={id:'rule-00',projectId:'project',ownerId:'owner',title:'Retained rule',enabled:false,
  revision:1,deleted:false,canManage:true,createdAt:at,updatedAt:at};
 assert.deepEqual(first.rules[0],summary);
 assert.equal(first.rules.length,50);
 assert.equal(first.nextCursor,'rule-49');
 const second=await fixture.model.request('GET','automations?cursor='+first.nextCursor);
 assert.deepEqual(second.rules,[{...summary,id:'rule-50'}]);
 assert.equal(second.nextCursor,null);
 const archived=await fixture.model.request('GET','automations?deleted=true');
 assert.deepEqual(archived.rules,[{...summary,id:'archived',deleted:true}]);
 const detail=await fixture.model.request('GET','automations/archived');
 assert.deepEqual(detail.rule,{...archived.rules[0],definition:JSON.parse(retainedAutomation('archived',at).body.record.definition_json)});
});

test('live automation history and retry use the originating rule revision',async()=>{
 const run={kind:'automation-run',entityId:'automation-run:run',deleted:false,body:{id:'run',ruleId:'rule',ruleRevision:3,
  taskId:null,state:'failed',attempts:1,retryCount:0,errorCode:'AUTOMATION_ACTION_REJECTED',
  result:null,payload:{},createdAt:automationCreatedAt,finishedAt:automationCreatedAt}};
 const rule={kind:'automation',entityId:'automation:rule',deleted:false,body:{id:'rule',revision:4}};
 const model=new SharedClientExecution({binding,actorId:'owner',context,versions:[run,rule],row:version=>version.body});
 assert.equal(model.automationRuns('rule').runs[0].revision,3);
 const request=expectedRevision=>({id:'retry-operation',path:'automations/rule/runs/run/retry',
  createdAt:automationCreatedAt,body:{operationId:'retry-operation',expectedRevision}});
 await assert.rejects(model.automation(request(1)),/AUTOMATION_CONFLICT/);
 await assert.rejects(model.automation(request(4)),/AUTOMATION_STALE/);
});

test('shared automation history displays migrated runs without making them executable',async()=>{
 const fixture=liveFixture(),at=automationCreatedAt;
 fixture.ports.versions=async()=>[retainedAutomation('rule')];
 const run={id:'old-run',rule_id:'rule',rule_revision:3,task_id:null,state:'failed',attempts:1,retry_count:0,
  error_code:'AUTOMATION_ACTION_REJECTED',result_json:null,created_at:at,finished_at:at};
 fixture.ports.sourceTable=async table=>{
  assert.equal(table,'shared_automation_runs');
  return [run,{...run,id:'other-run',rule_id:'other-rule'}];
 };
 const history=await fixture.model.request('GET','automations/rule/runs');
 assert.deepEqual(history.runs.map(row=>[row.id,row.state,row.historyOnly]),[['old-run','failed',true]]);
 assert.equal(history.nextCursor,null);
 await assert.rejects(fixture.model.request('POST','automations/rule/runs/old-run/retry',
  {operationId:'retry-old-run',expectedRevision:1}),/E2EE_PRODUCT_ENTITY_MISSING/);
});

const state=()=>({protocol:1,ownerId:'owner',views:[],requests:[],readFlags:{},watching:{}});
function aggregateFixture(){
 let document=state(),seedReads=0,writes=0;const project={id:'project',spaceId:'space',archivedAt:null};
 const view=()=>({document:structuredClone(document),base:structuredClone(document),pending:false,remoteRevision:1,conflict:null});
 const ports={actorId:'owner',current(){},bindings:async()=>[binding,{scopeId:'space:read-scheduling',kind:'space',resourceId:'space'}],
  request:async(_scope,_method,path)=>path===''?{project,members:[]}:{tasks:[],queryVersion:'verified-empty'},
  layoutSeed:async()=>{seedReads++;return[{user_id:'owner',space_id:'space',expanded_json:'["project","retired-project"]',updated_at:'2026-11-23T00:00:00Z'}];},
  personal:{read:async()=>view(),write:async value=>{document=validatePersonalSharedState(structuredClone(value),'owner');writes++;return view();},flush:async()=>view(),resolve:async()=>{throw Error('Unexpected conflict');}}};
 return{ports,model:new SharedAggregateModel(ports),document:()=>structuredClone(document),writes:()=>writes,seedReads:()=>seedReads};
}

test('mixed search and activity merge authorized project rows while query and read flags stay local',async()=>{
 const {ports,model,document}=aggregateFixture();
 const a={id:'a',spaceId:'s',title:'Private needle',description:'',kind:'project',parentId:null,isInbox:0};
 const b={id:'b',spaceId:'s',title:'Ordinary needle',description:'',kind:'project',parentId:null,isInbox:0};
 const privateTask={id:'ta',projectId:'a',spaceId:'s',title:'Private needle',tags:[],statusId:'open',completedAt:null};
 const ordinaryTask={id:'tb',projectId:'b',title:'Ordinary needle',tags:[],completedAt:null};
 ports.bindings=async()=>[{scopeId:'scope-a',kind:'project',resourceId:'a'}];
 ports.request=async(_binding,_method,path)=>path===''?{project:a,members:[]}:path==='events'?
  {project:a,members:[],tasks:[privateTask],comments:[],events:[]}:{tasks:[privateTask],queryVersion:'v'};
 const event={id:'event-b',action:'task.created',projectId:'b',spaceId:'s',taskId:'tb',createdAt:'2026-01-01T00:00:00Z',isRead:0};
 const calls=[];
 const read=async(collection,resource,page)=>{
  calls.push([collection,resource,page]);
  if(collection==='search')return{ownerId:'owner',spaceId:'s',available:true,page,version:'v',projects:[b],tasks:[ordinaryTask],more:false};
  return{ownerId:'owner',version:'v',spaces:['s'],projects:[{...b,tasks:1,completedTasks:0}],notifications:[event],nextCursor:null};
 };
 const search=await model.request('GET','/shared/spaces/s/search?q=needle',{},read);
 assert.deepEqual(search.projects.map(row=>row.id),['a','b']);
 assert.deepEqual(search.tasks.map(row=>row.id),['ta','tb']);
 assert.deepEqual(calls,[['search','s',0]]);
 const overview=(await model.request('GET','/shared/overview?spaceId=s',{},read)).overview;
 assert.equal(overview.projects,2);assert.equal(overview.tasks,2);assert.equal(overview.newTasks,1);
 assert.equal((await model.request('GET','/shared/inbox?unread=1',{},read)).notifications[0].id,'event-b');
 await model.request('POST','/shared/inbox/read',{eventIds:['event-b'],read:true},read);
 assert.equal(document().readFlags['event-b'],true);
 assert.equal((await model.request('GET','/shared/inbox?unread=1',{},read)).notifications.length,0);
 assert(calls.slice(1).every(row=>JSON.stringify(row)===JSON.stringify(['activity','',0])));
 await assert.rejects(model.request('GET','/shared/spaces/s/search?q=needle',{},async()=>({
  ownerId:'owner',spaceId:'s',available:true,page:0,version:'v',projects:[a],tasks:[],more:false
 })),/E2EE_SCOPE_BINDING_MISMATCH/);
});

test('mixed task board and calendar apply the protected filter on this device',async()=>{
 const {model,ports}=aggregateFixture();
 const logged=[];
 const day='2026-12-11',task={id:'ordinary-task',projectId:'b',spaceId:'s',title:'needle',description:'',tags:[],
  statusId:'doing',position:1,archivedAt:null,completedAt:null,dueDate:day};
 const read=async(collection,resource,page)=>{
  logged.push([collection,resource,page]);
  return{ownerId:'owner',page,version:'v',projects:[{id:'b',spaceId:'s'}],tasks:[task,{...task,id:'done',completedAt:day}],more:false};
 };
 ports.request=async()=>({project:{id:'project'},tasks:[],queryVersion:'v'});
 const filter=encodeURIComponent(JSON.stringify({q:'needle',projectIds:['b'],completion:'open'}));
 const board=await model.request('GET','/shared/tasks?filter='+filter,{},read);
 assert.deepEqual(board.tasks.map(row=>row.id),['ordinary-task']);
 assert.equal(board.statusCounts.doing,1);
 const rendered=await model.request('GET','/shared/calendar/previews?from='+day+'&to='+day+'&filter='+encodeURIComponent(JSON.stringify({projectIds:['b']})),{},read);
 assert.deepEqual(rendered.tasks.map(row=>row.id),['ordinary-task']);assert.deepEqual(rendered.dateCounts,{[day]:1});
 assert.deepEqual(logged,[['tasks','',0],['tasks','',0]]);
 await assert.rejects(model.request('GET','/shared/tasks?filter='+filter,{},async()=>({
  ownerId:'owner',page:0,version:'v',projects:[{id:'project',spaceId:'space'}],tasks:[],more:false
 })),/E2EE_SCOPE_BINDING_MISMATCH/);
});

test('a project awaiting device admission cannot hide the ordinary board or supply legacy copies of a pinned project',async()=>{
 const {model,ports}=aggregateFixture();
 const pinned=[{scopeId:'scope-a',kind:'project',resourceId:'a'}];
 ports.bindings=async()=>{throw Error('E2EE_SHARED_FINGERPRINT_REQUIRED');};
 ports.visibleBindings=async()=>({available:[],pinned});
 const read=async()=>({ownerId:'owner',page:0,version:'v',projects:[{id:'b',spaceId:'s'}],
   tasks:[{id:'tb',projectId:'b',spaceId:'s',title:'B',tags:[],statusId:'open'}],more:false});
 const result=await model.request('GET','/shared/tasks',{},read);
 assert.deepEqual(result.tasks.map(row=>row.id),['tb']);
 await assert.rejects(model.request('GET','/shared/tasks',{},async()=>({
   ...await read(),projects:[{id:'a',spaceId:'s'}]
 })),/E2EE_SCOPE_BINDING_MISMATCH/);
});

test('an encrypted workspace template library keeps its response contract and refuses blocked sources',async()=>{
 const fixture=liveFixture();
 const aggregate=aggregateFixture();
 function version(kind,table,values){
  const columns=sourceCatalogue.tables.find(row=>row.table===table).columns;
  const record={...Object.fromEntries(columns.map(key=>[key,null])),revision:1,...values};
  const body={format:'genesis-shared-record-v1',kind,scopeId:binding.scopeId,scopeKind:binding.kind,
   resourceId:binding.resourceId,table,record,related:{},execution:'live'};
  return{protocol:1,scopeId:binding.scopeId,entityId:sharedRecordKey(kind,record),kind,revision:1,
   parentId:sharedBodyParent(body),metadata:sharedBodyMetadata(body),deleted:false,body};
 }
 const root=version('project','shared_projects',{id:'project',space_id:'space',title:'Project',tags_json:'[]',
  kind:'project',layout:'board',is_inbox:0});
 const {manifest}=sharedPublicTemplateStarters('ru')[1];
 const template=(id,title,deleted_at=null)=>version('template','shared_templates',{id,title,owner_id:'owner',
  project_id:'project',space_id:'space',kind:'task',project_count:1,task_count:3,deleted_at,updated_at:'2026-12-03T10:00:00Z',
  manifest_json:JSON.stringify(manifest),source_notices_json:'[]'});
 fixture.ports.versions=async()=>[root,template('kept','Kept template'),template('blocked','Blocked template'),
  template('archived','Archived template','2026-12-03T10:00:00Z')];
 fixture.ports.context=async()=>({...structuredClone(context),members:[{userId:'owner',displayName:'Owner'}]});
 fixture.ports.templateAccess=async()=>({spaceId:'space',blockedTemplateIds:['blocked']});
 aggregate.ports.request=(_scope,method,path)=>fixture.model.request(method,path);
 const list='/shared/spaces/space/templates?language=en&deleted=';
 const page=await aggregate.model.request('GET',list+'false');
 assert.deepEqual(page.templates.map(row=>row.id),['kept']);
 assert.deepEqual([page.total,page.hasMore,page.nextCursor],[1,false,null]);
 assert.equal(page.systemTemplates.length,4);
 assert.equal(page.systemTemplates[1].id,'system:publication');
 assert.notEqual(page.systemTemplates[1].title,sharedPublicTemplateStarters('ru')[1].title);
 assert.equal(Object.hasOwn(page.templates[0],'manifest'),false);
 const retained=await aggregate.model.request('GET','/shared/templates/kept?language=en&deleted=false');
 assert.deepEqual(retained.template.manifest,manifest);
 assert.deepEqual((await aggregate.model.request('GET',list+'true')).templates.map(row=>row.id),['archived']);
 await assert.rejects(aggregate.model.request('GET','/shared/templates/blocked'),/E2EE_PRODUCT_ENTITY_MISSING/);
 const blockedDefinition={
  schemaVersion:1,trigger:{type:'created'},conditions:[],actions:[{type:'createTemplate',templateId:'blocked'}],
  calendarMode:'profane',calendarContext:{version:2,timeZone:'UTC',gregorianYearStart:'march'}};
 await assert.rejects(fixture.model.request('POST','automations/preview',{ownerId:'owner',taskId:'task',definition:blockedDefinition}),/AUTOMATION_TASK_TEMPLATE_REQUIRED/);
 const rule=version('automation','shared_automation_rules',{id:'blocked-rule',project_id:'project',owner_id:'owner',
  title:'Retained rule',enabled:1,definition_json:JSON.stringify(blockedDefinition)});
 const previousVersions=fixture.ports.versions;
 fixture.ports.versions=async()=>[...await previousVersions(),rule];
 const edits=[];
 fixture.ports.stage=async staged=>{edits.push(...staged);};
 fixture.ports.flush=async()=>{};
 const stopped=await fixture.model.request('PATCH','automations/blocked-rule',{expectedRevision:1,enabled:false});
 assert.equal(stopped.rule.enabled,false);
 assert.equal(edits[0].body.record.definition_json,rule.body.record.definition_json);
 await assert.rejects(fixture.model.request('PATCH','automations/blocked-rule',{expectedRevision:1,enabled:true}),/AUTOMATION_TASK_TEMPLATE_REQUIRED/);
 await assert.rejects(fixture.model.request('PATCH','automations/blocked-rule',{
  expectedRevision:1,enabled:false,definition:blockedDefinition}),/AUTOMATION_TASK_TEMPLATE_REQUIRED/);
 assert.equal(edits.length,1);
 await assert.rejects(aggregate.model.request('GET','/shared/spaces/foreign/templates'),/E2EE_SHARED_SCOPE_FORBIDDEN/);
 fixture.ports.templateAccess=async()=>({spaceId:'foreign',blockedTemplateIds:[]});
 await assert.rejects(aggregate.model.request('GET',list+'false'),/E2EE_SCOPE_BINDING_MISMATCH/);
 const encoded={format:'genesis-protected-shared-template-ref-v1',objectId:'protected-template:synthetic',size:1,sha256:'A'.repeat(43)};
 const restricted=version('template','shared_templates',{id:'restricted',title:'',owner_id:'owner',
  project_id:'project',space_id:'space',kind:manifest.kind,project_count:manifest.projects.length,
  task_count:manifest.tasks.length,manifest_json:JSON.stringify(encoded),source_notices_json:'[]'});
 const originalVersions=fixture.ports.versions;
 fixture.ports.versions=async()=>[...await originalVersions(),restricted];
 fixture.ports.templateAccess=async()=>({spaceId:'space',blockedTemplateIds:[]});
 await assert.rejects(fixture.model.request('GET','templates/restricted'),/E2EE_TEMPLATE_KEY_UNAVAILABLE/);
 let opened=0;
 fixture.ports.openProtectedTemplate=async(id,spaceId,revision,record)=>{
  assert.deepEqual([id,spaceId,revision,record],['restricted','space',1,encoded]);
  opened++;
  return{title:'Restricted title',manifest,notices:[]};
 };
 assert.equal((await fixture.model.request('GET','templates/restricted')).template.title,'Restricted title');
 assert.equal((await fixture.model.request('GET','templates/restricted')).template.canEdit,false);
 fixture.ports.openProtectedTemplates=async(entries,spaceId)=>{
  assert.deepEqual([entries,spaceId],[[{templateId:'restricted',revision:1,record:encoded}],'space']);
  return[{title:'Batch title',manifest,notices:[]}];
 };
 assert.equal((await fixture.model.request('GET','templates/restricted')).template.title,'Batch title');
 fixture.ports.versions=async()=>[...await originalVersions(),{...restricted,revision:2}];
 await assert.rejects(fixture.model.request('GET','templates/restricted'),/E2EE_SHARED_HEADER_MISMATCH/);
 const updatedReference={...encoded,format:'genesis-protected-shared-template-ref-v2',revision:2};
 const updated=structuredClone({...restricted,revision:2});
 updated.body.record.manifest_json=JSON.stringify(updatedReference);
 fixture.ports.versions=async()=>[...await originalVersions(),updated];
 const originalBatch=fixture.ports.openProtectedTemplates;
 fixture.ports.openProtectedTemplates=async(entries)=>{
  assert.deepEqual(entries,[{templateId:'restricted',revision:2,record:updatedReference}]);
  return[{title:'Updated template',manifest,notices:[]}];
 };
 assert.equal((await fixture.model.request('GET','templates/restricted')).template.title,'Updated template');
 fixture.ports.openProtectedTemplates=originalBatch;
 fixture.ports.versions=async()=>[...await originalVersions(),restricted];
 await assert.rejects(fixture.model.request('PATCH','templates/restricted',{expectedRevision:1,title:'New title'}),
  /E2EE_TEMPLATE_WRITE_REVIEW_REQUIRED/);
 fixture.ports.templateAccess=async()=>({spaceId:'space',blockedTemplateIds:['restricted']});
 await assert.rejects(fixture.model.request('GET','templates/restricted'),/E2EE_PRODUCT_ENTITY_MISSING/);
 assert.equal(opened,2);
});

test('a protected template in an archive requires review before any record can be restored',async()=>{
 const manifest=sharedPublicTemplateStarters('en')[1].manifest;
 const columns=sourceCatalogue.tables.find(row=>row.table==='shared_templates').columns;
 const archiveValue=(id,bytes)=>({id,encoding:'base64url',bytes:bytes.toString('base64url'),
  sha256:createHash('sha256').update(bytes).digest('base64url'),size:bytes.length,filename:'',mediaType:'application/json'});
 const originalPayload=archiveValue('original',Buffer.from('original protected ciphertext'));
 const reference={format:'genesis-protected-shared-template-ref-v1',objectId:'protected-template:archive',
  size:originalPayload.size,sha256:originalPayload.sha256};
 const body={format:'genesis-shared-record-v1',kind:'template',scopeId:binding.scopeId,scopeKind:'project',
  resourceId:'project',table:'shared_templates',execution:'history-only',related:{},record:{
   ...Object.fromEntries(columns.map(name=>[name,null])),id:'archive-template',title:'',owner_id:'owner',space_id:'space',
   project_id:'project',kind:manifest.kind,project_count:manifest.projects.length,task_count:manifest.tasks.length,
   revision:1,manifest_json:JSON.stringify(reference),source_notices_json:'[]',
  }};
 const ordinary=structuredClone(body);
 Object.assign(ordinary.record,{id:'ordinary-template',title:'Ordinary template',manifest_json:JSON.stringify(manifest)});
 const scope={...binding,ownerId:'owner'},at='2026-12-03T00:00:00Z';
 const selected={scope,placement:'remote',domain:'shared-project',objectId:'private-shared-record',pending:false,
  current:archiveValue('current',Buffer.from(JSON.stringify({records:[ordinary,body]}))),history:[]};
 const file={...selected,objectId:reference.objectId,history:[originalPayload],
  current:archiveValue('current',Buffer.from('different protected ciphertext'))};
 const foreign={...file,scope:{...scope,ownerId:'other'}};
 const archive={schema:1,backupId:'e247c904-b011-4601-8c48-3c7f781f9340',source:'server_snapshot',ownerId:'owner',
  createdAt:at,client:'web',billingEvidence:null,sections:[{id:'shared-drafts',source:'server',count:3,pending:0,
   notices:[],completeness:'available',capturedAt:at,revision:null,
   data:{format:'genesis-content-only-v1',execution:'history-only',entries:[selected,foreign,file]}}]};
 const {source}=await sharedRestoreArchiveSource('owner',archive,0,0,'current',()=>{});
 assert.deepEqual(source.files,[{objectId:reference.objectId,value:originalPayload}]);
 const withoutBoundFile=structuredClone(archive);
 withoutBoundFile.sections[0].data.entries[2].history=[];
 const incomplete=(await sharedRestoreArchiveSource('owner',withoutBoundFile,0,0,'current',()=>{})).source;
 assert.deepEqual(incomplete.files,[]);
 const saved=new Map();
 let writes=0;
 const restore=new SharedContentRestore({ownerId:'owner',current:()=>{},
  load:async id=>saved.get(id)??null,
  save:async (id,value,expected)=>{
   assert.equal(saved.get(id)?.serial??null,expected);
   const serial=(expected??0)+1;
   saved.set(id,{value:structuredClone(value),serial});return serial;
  },
  list:async()=>[...saved.keys()],
  capture:async()=>({binding,context,versions:[]}),
  request:async()=>{writes++;throw new Error('Unexpected shared write');},
 });
 const id=await restore.create(archive.backupId,source);
 await assert.rejects(restore.preview(id),/E2EE_TEMPLATE_WRITE_REVIEW_REQUIRED/);
 await assert.rejects(restore.apply(id),/E2EE_RESTORE_REVIEW_REQUIRED/);
 const incompleteId=await restore.create(archive.backupId,incomplete);
 await assert.rejects(restore.preview(incompleteId),/E2EE_RESTORE_FILE_REQUIRED/);
 assert.deepEqual((await restore.inspect(incompleteId)).source.records,[ordinary,body]);
 const retained=await restore.inspect(id);
 assert.deepEqual(retained.source.records,[ordinary,body]);
 assert.deepEqual(retained.source.files,source.files);
 assert.equal(retained.proposal,null);
 assert.equal(writes,0);
});

test('independent shared queries overlap while an intervening write remains a barrier',{timeout:5000},async()=>{
 const f=aggregateFixture(),both=deferred(),release=deferred();let calls=0,bindings=0;
 const list=f.ports.bindings;f.ports.bindings=async()=>{bindings++;return list();};
 f.ports.request=async()=>{calls++;if(calls===2)both.resolve();await release.promise;return{tasks:[],queryVersion:'verified-empty'};};
 const first=f.model.request('GET','/shared/tasks?filter={}'),second=f.model.request('GET','/shared/tasks?filter={}&sort=title');
 await both.promise;
 const refused=assert.rejects(f.model.request('POST','/shared/unsupported'),/E2EE_SHARED_OPERATION_REVIEW_REQUIRED/);
 const next=f.model.request('GET','/shared/tasks?filter={}');await setImmediate();
 assert.equal(bindings,2,'The write and its later read must wait for existing readers');
 release.resolve();await Promise.all([first,second,refused,next]);assert.equal(calls,3);assert.equal(bindings,4);
});

test('private layout reads preserve the captured source and explicit saves stay in the personal document',async()=>{
 const f=aggregateFixture(),before=f.document();
 assert.deepEqual(await f.model.request('GET','/shared/spaces/space/ui'),{expandedIds:['project']});
 assert.deepEqual(f.document(),before);assert.equal(f.writes(),0,'Reading history must not upload or activate it');
 assert.deepEqual(await f.model.request('PUT','/shared/spaces/space/ui',{expandedIds:['project']}),{expandedIds:['project']});
 assert.deepEqual(f.document().layouts,{space:['project']});assert.equal(f.writes(),1);
 const retained=f.document();await assert.rejects(f.model.request('PUT','/shared/spaces/space/ui',{expandedIds:['another-space-project']}),/INVALID_SHARED_UI_STATE/);
 assert.deepEqual(f.document(),retained);
 assert.deepEqual(await f.model.request('GET','/shared/spaces/space/ui'),{expandedIds:['project']});assert.equal(f.seedReads(),2);
});

test('ordinary space tree uses verified workspace rows and stores expanded projects in personal E2EE',async()=>{
 const f=aggregateFixture(),calls=[];
 const a={scopeId:'scope-a',kind:'project',resourceId:'a'};
 f.ports.visibleBindings=async()=>({available:[a],pinned:[a]});
 f.ports.request=async()=>({project:{id:'a',spaceId:'s',archivedAt:null},members:[]});
 const read=async(collection,spaceId,page)=>{
  calls.push([collection,spaceId,page]);
  const rows=collection==='space-layout'?[{id:'b',parentId:null}]:[{id:'tag-b',title:'Ordinary B',color:'#abcdef',position:0,revision:1}];
  return {ownerId:'owner',spaceId,collection,available:true,rows};
 };
 for(const [path,key] of [['labels','labels'],['project-categories','categories']]){
  assert.equal((await f.model.request('GET','/shared/spaces/s/'+path,{},read))[key][0].title,'Ordinary B');
 }
 const route='/shared/spaces/s/ui';
 assert.deepEqual(await f.model.request('PATCH',route,{expandedIds:['a','b']},read),{expandedIds:['a','b']});
 assert.deepEqual(f.document().layouts.s,['a','b']);
 assert.deepEqual(await f.model.request('GET',route,{},read),{expandedIds:['a','b']});
 assert.equal(calls.every(([,id,page])=>id==='s'&&page===0),true);
 await assert.rejects(f.model.request('PATCH',route,{expandedIds:['foreign']},read),/INVALID_SHARED_UI_STATE/);
 f.ports.visibleBindings=async()=>({available:[],pinned:[{scopeId:'scope-s',kind:'space',resourceId:'s'}]});
 await assert.rejects(f.model.request('GET','/shared/spaces/s/labels',{},()=>assert.fail('read unavailable pin')),/E2EE_SHARED_SCOPE_FORBIDDEN/);
 f.ports.visibleBindings=async()=>({available:[],pinned:[]});
 await assert.rejects(f.model.request('GET','/shared/spaces/s/labels',{},async()=>({ownerId:'foreign',spaceId:'s',collection:'space-labels',available:true,rows:[]})),/E2EE_SCOPE_BINDING_MISMATCH/);
});

test('foreign or malformed layout history refuses without manufacturing an empty replacement',()=>{
 assert.throws(()=>seedPersonalSharedLayouts([{user_id:'other',space_id:'space',expanded_json:'[]',updated_at:'2026-11-23'}],'owner'),/E2EE_SCOPE_BINDING_MISMATCH/);
 assert.throws(()=>seedPersonalSharedLayouts([{user_id:'owner',space_id:'space',expanded_json:'["project","project"]',updated_at:'2026-11-23'}],'owner'),/INVALID_SHARED_UI_STATE/);
 assert.throws(()=>validatePersonalSharedState({...state(),layouts:{space:['project','project']}},'owner'),/INVALID_SHARED_UI_STATE/);
 assert.throws(()=>validatePersonalSharedState(null,'owner'));
});

function workflowPageFixture() {
 const f=liveFixture(),entityId='workflow:project';
 const createdAt='2026-11-25T06:00:00Z';
 const definition=limit=>JSON.stringify({statuses:[{statusId:'open',wipLimit:limit,requiredFields:[]}],transitions:[]});
 const version=(revision,originalRevision,limit)=>{
  const record={project_id:'project',enabled:0,revision:originalRevision,definition_json:definition(limit),updated_at:createdAt,updated_by:'owner'};
  const body={format:'genesis-shared-record-v1',kind:'workflow',scopeId:binding.scopeId,scopeKind:binding.kind,resourceId:binding.resourceId,
   table:'shared_project_workflows',record,related:{},execution:'live'};
  return{protocol:1,scopeId:binding.scopeId,entityId,kind:'workflow',revision,deleted:false,parentId:sharedBodyParent(body),metadata:sharedBodyMetadata(body),body};
 };
 const origin=(row,bootstrap=false)=>({entityId:row.entityId,revision:row.revision,bootstrap});
 const current=version(3,3,9),older=version(2,2,8),bootstrap=version(1,2,5);
 f.ports.versions=async()=>[current];
 f.ports.history=async(id,before)=>{
  assert.equal(id,entityId);
  if(before===2)return{versions:[bootstrap],origins:[origin(bootstrap,true)],nextBefore:1};
  assert.equal(before,Number.MAX_SAFE_INTEGER);
  return{versions:[current,older],origins:[origin(current),origin(older)],nextBefore:2};
 };
 const archived=[{project_id:'project',revision:1,enabled:0,definition_json:definition(2),created_at:createdAt,actor_id:null},
  {project_id:'project',revision:2,enabled:0,definition_json:definition(5),created_at:createdAt,actor_id:'owner'}];
 f.ports.sourceTable=async table=>{assert.equal(table,'shared_project_workflow_versions');return archived;};
 return{...f,archived};
}

test('workflow history preserves both migrated revisions after the live pages and omits the repeated bootstrap',async()=>{
 const f=workflowPageFixture();let sourceReads=0;
 const sourceTable=f.ports.sourceTable;f.ports.sourceTable=table=>{sourceReads++;return sourceTable(table);};
 const live=await f.model.request('GET','workflow/history');
 assert.deepEqual(live.versions.map(row=>row.revision),[3,2]);
 assert.deepEqual(live.archivedVersions,[]);assert.equal(sourceReads,0);assert.equal(live.nextCursor,2);
 const archived=await f.model.request('GET','workflow/history?before='+live.nextCursor);
 assert.deepEqual(archived.versions,[]);assert.equal(archived.nextCursor,null);
 assert.deepEqual(archived.archivedVersions.map(row=>[row.revision,row.statuses[0].wipLimit]),[[2,5],[1,2]]);
 assert.equal(archived.archivedVersions[1].actorId,null);
 assert.equal(sourceReads,1);
});

test('workflow history refuses a foreign project row and conflicting archived revision',async()=>{
 const foreign=workflowPageFixture();foreign.archived[0].project_id='another-project';
 await assert.rejects(foreign.model.request('GET','workflow/history?before=2'),/E2EE_SCOPE_BINDING_MISMATCH/);
 const conflict=workflowPageFixture();conflict.archived[1].definition_json=conflict.archived[0].definition_json;
 await assert.rejects(conflict.model.request('GET','workflow/history?before=2'),/E2EE_PRODUCT_HISTORY_INVALID/);
});

test('map history returns each archived version once and retains later edits with overlapping revision numbers',async()=>{
 const f=liveFixture(),id='map',entityId='mindmap:map',updatedAt='2026-11-25T06:00:00Z';
 const document=label=>({schemaVersion:1,id,title:'Map',pinned:false,archived:false,projectId:'project',
  nodes:[{id:'root',parentId:null,kind:'idea',text:label,note:''}],links:[]});
 const entity=(revision,content)=>{
  const body={format:'genesis-shared-record-v1',kind:'mindmap',scopeId:binding.scopeId,scopeKind:binding.kind,resourceId:binding.resourceId,
   table:'shared_mindmaps',record:{id,space_id:'space',project_id:'project',revision:2,updated_at:updatedAt,content:JSON.stringify(document(content))},
   related:{},execution:'live'};
  return{scopeId:binding.scopeId,entityId,revision,kind:'mindmap',deleted:false,parentId:sharedBodyParent(body),metadata:sharedBodyMetadata(body),body};
 };
 const migrated=entity(1,'Migrated latest'),current=entity(2,'Edited after migration');
 f.ports.versions=async()=>[current];
 f.ports.history=async()=>({versions:[current,migrated],nextBefore:1,
  origins:[{entityId,revision:2,bootstrap:false},{entityId,revision:1,bootstrap:true}]});
 const versions=[{map_id:id,space_id:'space',project_id:'project',revision:1,updated_at:updatedAt,content:JSON.stringify(document('Migrated earlier'))},
  {map_id:id,space_id:'space',project_id:'project',revision:2,updated_at:updatedAt,content:JSON.stringify(document('Migrated latest'))}];
 f.ports.sourceTable=async table=>{assert.equal(table,'shared_mindmap_versions');return versions;};
 const result=await f.model.request('GET','mindmaps/map/history');
 assert.equal(result.nextCursor,null);
 assert.deepEqual(result.versions.map(row=>[row.revision,row.historyOrigin??'current',row.document.nodes[0].text]),[
  [2,'current','Edited after migration'],[2,'migration','Migrated latest'],[1,'migration','Migrated earlier'],
 ]);
 versions[1].content=versions[0].content;
 await assert.rejects(f.model.request('GET','mindmaps/map/history'),/E2EE_PRODUCT_HISTORY_INVALID/);
});

test('private project import history pages only previously visible records within the current project',async()=>{
 const f=liveFixture();
 const row=(number,visibleInHistory=true)=>({project_id:'project',kind:'history',target_id:null,visibleInHistory,
  payload_json:JSON.stringify({actorTitle:'Synthetic importer',number})});
 const rows=[row(0,false),{...row(0),target_id:'missing-task'},...Array.from({length:51},(_,index)=>row(index+1))];
 f.ports.sourceTable=async table=>{assert.equal(table,'shared_data_import_records');return rows;};
 const first=await f.model.request('GET','data-history');
 assert.deepEqual(first.records.map(value=>value.source.number),Array.from({length:50},(_,index)=>index+1));
 const last=await f.model.request('GET','data-history?cursor='+first.nextCursor);
 assert.deepEqual(last.records.map(value=>value.source.number),[51]);
 assert.equal(last.nextCursor,null);
 await assert.rejects(f.model.request('GET','data-history?cursor=1000'),/DATA_CURSOR_INVALID/);
 await assert.rejects(f.model.request('GET','data-history?taskId=missing-task'),/E2EE_PRODUCT_ENTITY_MISSING/);
 rows[2].project_id='another-project';
 await assert.rejects(f.model.request('GET','data-history'),/E2EE_SCOPE_BINDING_MISMATCH/);
 rows[2].project_id='project';delete rows[2].visibleInHistory;
 await assert.rejects(f.model.request('GET','data-history'),/E2EE_SHARED_HISTORY_READER_REQUIRED/);
});

test('private activity pages project events and preserves role changes without cross-project labels',async()=>{
 const f=liveFixture();
 f.ports.context=async()=>({...context,members:[{userId:'owner',displayName:'Test owner'}]});
 f.ports.eventCache={load:async()=>null,save:async()=>{}};
 f.ports.history=async()=>{throw Error('No live entities in this fixture');};
 const rows=Array.from({length:51},(_,index)=>({
  id:'event-'+index,project_id:'project',actor_id:'owner',action:'member.role_changed',object_id:'member',
  created_at:new Date(1795500000000+index*1000).toISOString(),task_id:null,board_id:null,
  details_json:JSON.stringify({changes:{role:{from:'manager',to:'viewer'},projectId:{from:'foreign title',to:'project'}}}),
 }));
 rows.push({...rows[0],id:'observed',action:'task.observed'});
 f.ports.sourceTable=async table=>{assert.equal(table,'shared_audit_events');return rows;};
 const first=await f.model.request('GET','activity');
 assert.equal(first.events.length,50);
 assert.equal(first.events[0].actorName,'Test owner');
 assert.deepEqual(first.events[0].details,{changes:{role:{from:'manager',to:'viewer'}}});
 const last=await f.model.request('GET','activity?before='+first.nextCursor);
 assert.deepEqual(last.events.map(event=>event.id),['event-0']);
 assert.equal(last.nextCursor,null);
 await assert.rejects(f.model.request('GET','activity?before=missing'),/INVALID_ACTIVITY_CURSOR/);
 rows[0].project_id='foreign-project';
 await assert.rejects(f.model.request('GET','activity'),/E2EE_SCOPE_BINDING_MISMATCH/);
});

test('protected activity opens only authorized events on the visible page and caches no protected details',async()=>{
 const f=liveFixture(),reference={format:'genesis-protected-shared-template-ref-v1',
  objectId:'protected-template:history',size:1,sha256:'A'.repeat(43)};
 const rows=Array.from({length:51},(_,index)=>({id:'protected-event-'+index,project_id:'project',
  actor_id:'owner',action:'template.updated',object_id:'protected-template',
  created_at:new Date(1795500000000+index*1000).toISOString(),task_id:null,board_id:null,
  details_json:JSON.stringify(index===50?{...reference,format:'genesis-protected-shared-template-ref-v2',revision:2}:reference)}));
 let cached,blocked=[],opened=[];
 f.ports.eventCache={load:async()=>cached,save:async events=>{cached=structuredClone(events);}};
 f.ports.history=async()=>({versions:[],origins:[],nextBefore:null});
 f.ports.sourceTable=async()=>rows;
 f.ports.templateAccess=async()=>({spaceId:'space',blockedTemplateIds:blocked});
 f.ports.openProtectedTemplates=async(entries,spaceId)=>{
  assert.equal(spaceId,'space');
  opened=entries;
  return entries.map(()=>({objectTitle:'Private title'}));
 };
 const first=await f.model.request('GET','activity');
 assert.equal(first.events[0].details.objectTitle,'Private title');
 assert.equal(opened.length,50);
 assert.equal(opened[0].eventId,'protected-event-50');
 assert.deepEqual(opened.slice(0,2).map(row=>row.revision),[2,1]);
 assert(!JSON.stringify(cached).includes('Private title'));
 assert(!cached.some(event=>event.protectedAudit));
 blocked=['protected-template'];opened=[];
 const denied=await f.model.request('GET','activity');
 assert.deepEqual(denied.events[0].details,{});
 assert.equal(opened.length,0);
});

test('private month and year counts include every open task and preview ranks three tasks per date', async () => {
 const fixture = aggregateFixture();
 const later = '2026-12-20', day = '2026-12-02';
 const task = (id, dueDate, startTime, position) => ({
  id, dueDate, startTime, position, projectId: 'project', title: id, spaceId: 'space',
  projectTitle: 'Visible project', isInbox: 0, completedAt: null, entryType: 'meeting', statusId: 'open',
 });
 const tasks = [task('untimed',day,null,0),task('b',day,'08:00',2),task('a',day,'08:00',1),
  task('afternoon',day,'12:00',0),task('later',later,null,0)];
 let reads = 0;
 fixture.ports.request = async (scope, method, path) => {
  reads++;assert.equal(scope.resourceId,'project');assert.equal(method,'GET');
  const filter = JSON.parse(new URL(path,'https://fixture.invalid').searchParams.get('filter'));
  assert.equal(filter.completion,'open');
  return {project:{id:'project'},tasks};
 };
 for (const period of ['from=2026-12-01&to=2026-12-31','from=2026-01-01&to=2026-12-31']) {
  const result=await fixture.model.request('GET','/shared/calendar/tasks?'+period);
  assert.deepEqual(result.dateCounts,{[day]:4,[later]:1});assert.equal(result.total,5);
 }
 const preview=await fixture.model.request('GET','/shared/calendar/previews?from=2026-12-01&to=2026-12-31');
 assert.deepEqual(preview.dateCounts,{[day]:4,[later]:1});
 assert.deepEqual(preview.tasks.map(row=>row.id),['a','b','afternoon','later']);
 assert.equal(preview.tasks[0].projectTitle,'Visible project');
 assert.equal(reads,3);
 fixture.ports.bindings=async()=>{throw new Error('E2EE_SHARED_SCOPE_REVALIDATION_REQUIRED');};
 await assert.rejects(fixture.model.request('GET','/shared/calendar/previews?from=2026-12-01&to=2026-12-31'),/REVALIDATION_REQUIRED/);
});

test('private calendar excludes archived projects and rejects oversized preview ranges before reading projects',async()=>{
 const fixture=aggregateFixture();let reads=0;
 fixture.ports.request=async()=>{reads++;return{project:{id:'project',archivedAt:'2026-12-01'},tasks:[{id:'archived'}]};};
 await assert.rejects(fixture.model.request('GET','/shared/calendar/previews?from=2026-10-01&to=2026-12-31'),/INVALID_SHARED_CALENDAR_RANGE/);
 assert.equal(reads,0);
 const result=await fixture.model.request('GET','/shared/calendar/tasks?from=2026-12-01&to=2026-12-31');
 assert.deepEqual(result.dateCounts,{});assert.deepEqual(result.tasks,[]);
});
