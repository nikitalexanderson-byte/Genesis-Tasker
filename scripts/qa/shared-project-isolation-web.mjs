import assert from 'node:assert/strict';
import {chromium} from 'playwright';
import {startWebServer} from './web-server.mjs';

const [apiPort,space,project,task] = process.argv.slice(2);
assert(/^\d{4,5}$/.test(apiPort) && [space,project,task].every(id=>/^[a-f0-9-]{36}$/.test(id)));
const server=await startWebServer({port:0,apiPort:Number(apiPort),directory:process.env.GENESIS_QA_WEB_DIST});
const origin=`http://127.0.0.1:${server.address().port}`;
const browser=await chromium.launch();
try{
  for(const tier of ['business','premium4life','premium']){
    const context=await browser.newContext({baseURL:origin,serviceWorkers:'block',viewport:{width:1440,height:1000}});
    try{
      await context.route('**/*',route=>{
        const url=new URL(route.request().url());
        return url.origin===origin||['data:','blob:'].includes(url.protocol)?route.continue():route.abort();
      });
      const login=await context.request.get('/api/qa/login?tier='+tier);
      assert(login.ok()&&(await login.json()).synthetic);
      const page=await context.newPage();
      const pageErrors=[],httpErrors=[];
      page.on('response',resp=>{const url=new URL(resp.url());if(resp.status()>=400&&url.origin===origin)httpErrors.push([resp.status(),url.pathname.replace(/[a-f0-9-]{36}/g,'id')]);});
      page.on('pageerror',()=>pageErrors.push('uncaught exception'));
      const snapshot=page.waitForResponse(resp=>new URL(resp.url()).pathname===`/api/shared/projects/${project}`&&resp.ok());
      void snapshot.catch(()=>{});
      await page.goto(`/?affairs=shared&space=${space}&project=${project}&projectView=board#projects`);
      await snapshot;
      await page.locator('.workspace-startup-gate').waitFor({state:'hidden'});
      await page.getByText('Manager edit',{exact:true}).filter({visible:true}).first().waitFor({state:'visible'});
      assert.equal(await page.getByText('Synthetic A',{exact:true}).count(),0);
      if(tier==='premium4life'){
        const card=page.locator(`[data-shared-task-id="${task}"]`).first();
        const diagnostics=async()=>console.error(JSON.stringify({http: [...new Set(httpErrors.map(v=>v.join(' ')))],card:await card.count(),buttons:await card.getByRole('button').allTextContents(),headings:await page.getByRole('heading').allTextContents()}));
        await card.getByRole('button',{name:/^(Edit task|Редактировать задачу)/i}).click({timeout:8000}).catch(async error=>{await diagnostics();throw error;});
        await page.locator('#shared-task-edit-form textarea').first().fill('Edited in Chromium');
        const saved=page.waitForResponse(resp=>new URL(resp.url()).pathname===`/api/shared/projects/${project}/tasks/${task}`&&['POST','PATCH'].includes(resp.request().method()));
        void saved.catch(()=>{});
        await page.getByRole('dialog').getByRole('button',{name:/save task|сохранить задачу|^save$|^сохранить$/i}).filter({visible:true}).first().click();
        const response=await saved;
        assert.equal(response.status(),200);
        const updated=(await response.json()).task;
        assert.equal(updated.id,task);
        assert.equal(updated.title,'Edited in Chromium');
        assert.equal(updated.writeReceipt.acceptedRevision,updated.revision);
      }
      if(tier==='premium')await page.getByText('Edited in Chromium',{exact:true}).filter({visible:true}).first().waitFor();
      assert.deepEqual(pageErrors,[]);
      console.log('PASS compiled web project B for '+tier);
    }finally{await context.close();}
  }
}finally{
  await browser.close();
  server.closeAllConnections();
  await new Promise(resolve=>server.close(resolve));
}

