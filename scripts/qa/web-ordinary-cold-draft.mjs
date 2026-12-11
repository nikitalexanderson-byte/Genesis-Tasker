import assert from 'node:assert/strict';
import {mkdirSync,writeFileSync} from 'node:fs';
import path from 'node:path';
import {chromium} from 'playwright';
import {cleanupBackendRuntime} from './backend-cleanup.mjs';

export function persistentDraftProfile(output,options) {
 const directory=path.resolve(output,'ordinary-draft-browser');
 mkdirSync(directory,{recursive:false});
 writeFileSync(path.join(directory,'owner.json'),JSON.stringify({synthetic:true,directory:directory.replaceAll('\\','/')}));
 return {
  launch:()=>chromium.launchPersistentContext(path.join(directory,'profile'),{...options,headless:true}),
  cleanup:()=>cleanupBackendRuntime(directory,output),
 };
}

export async function checkOrdinaryColdDraft({page,context,baseURL,fixture,login,unlock,restart,report,save}){
 const {space,project,task}=fixture;
 const routePath='/api/shared/projects/'+project.id+'/tasks/'+task.id;
 const target=new URL('/',baseURL);
 target.search=new URLSearchParams({affairs:'shared',space:space.id,project:project.id,projectView:'board'}).toString();target.hash='projects';
 const enter=async(view)=>{
  await view.goto(target.href);await view.reload();
  await unlock(view.locator('.private-vault-dialog'));
  await view.locator('.workspace-startup-gate').waitFor({state:'hidden'});
 };
 const edit=async(view,title)=>{
  const card=view.locator('[data-shared-task-id="'+task.id+'"]').first();
  await card.getByRole('button',{name:/^(Edit task|Редактировать задачу)/i}).click();
  await view.locator('#shared-task-edit-form textarea').first().fill(title);
  await view.getByRole('dialog').getByRole('button',{name:/save task|сохранить задачу|^save$|^сохранить$/i}).filter({visible:true}).first().click();
 };
 const rows=report.coldOrdinaryDrafts=[];
 const cleanBrowser=await chromium.launch();const clean=await cleanBrowser.newContext({baseURL});
 try{
  await login(clean);
  for(const phase of ['before-commit','after-commit']){
   await enter(page);
   const title='Cold ordinary draft '+phase;
   const previous=(await(await clean.request.get(routePath)).json()).task;
   const state={phase,beforeRevision:previous.revision};rows.push(state);
   let requestId,number=0,resolveAttempt;
   const attempt=new Promise(resolve=>{resolveAttempt=resolve;});
   const intercept=async route=>{
    if(route.request().method()!=='PATCH')return route.continue();
    const id=route.request().postDataJSON().requestId;
    if(!number)requestId=id;
    assert.equal(id,requestId);
    number++;
    if(phase==='after-commit'&&number===1){
     const result=await route.fetch();assert.equal(result.status(),200);
     const {task:stored}=await result.json();assert.equal(stored.writeReceipt.requestId,requestId);
    }
    await route.abort('failed');resolveAttempt();
   };
   await page.route('**'+routePath,intercept);
   await edit(page,title);
   await Promise.race([attempt,page.waitForTimeout(10000).then(()=>{throw Error('Missing ordinary PATCH attempt');})]);
   await page.waitForFunction(()=>!document.querySelector('button[form=shared-task-edit-form]')?.disabled);
   const visible=await page.locator('body').innerText();
   state.savedLocally=/сохранено на устройстве|saved on this device/i.test(visible);
   state.shownAsSynced=/Задача сохранена\.|Task saved\./i.test(visible);
   state.formRetainsText=(await page.locator('#shared-task-edit-form textarea').first().inputValue().catch(()=>''))===title;
   state.requestId=requestId;
   const seen=(await(await clean.request.get(routePath)).json()).task;
   assert.equal(seen.revision,previous.revision+(phase==='after-commit'?1:0));
   state.beforeRestartRevision=seen.revision;save();
   const fresh=await restart();context=fresh.context;page=fresh.page;
   const retried=[];
   page.on('request',req=>{if(new URL(req.url()).pathname===routePath&&req.method()==='PATCH')retried.push(req.postDataJSON().requestId);});
   await login(context);await enter(page);
   const after=async()=>(await(await clean.request.get(routePath)).json()).task;
   const deadline=Date.now()+15000;
   let committed=await after();
   while(Date.now()<deadline&&(committed.title!==title||!retried.length)){await page.waitForTimeout(300);committed=await after();}
   state.repeatedOriginal=!!retried.length&&retried.every(id=>id===requestId);
   state.afterRestartRevision=committed.revision;
   state.afterRestartContent=committed.title===title;
   const receipt=await clean.request.get('/api/shared/projects/'+project.id+'/task-write-receipts/'+requestId);
   state.receiptStatus=receipt.status();save();
   assert(state.savedLocally&&!state.shownAsSynced,'The editor must distinguish local custody from a server receipt');
   assert(state.repeatedOriginal&&state.afterRestartContent,'The cold process must restore the local ordinary draft and replay its original identity');
   assert.equal(committed.revision,previous.revision+1);
   assert.equal((await receipt.json()).receipt.acceptedRevision,committed.revision);
  }
 }finally{await clean.close();await cleanBrowser.close();}
}

