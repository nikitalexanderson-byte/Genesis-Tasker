import assert from 'node:assert/strict';
import {chromium} from 'playwright';
import {startWebServer} from './web-server.mjs';

const [apiPort,space,project] = process.argv.slice(2);
assert(/^\d{4,5}$/.test(apiPort) && [space,project].every(id=>/^[a-f0-9-]{36}$/.test(id)));
const server=await startWebServer({port:0,apiPort:Number(apiPort)});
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
      const pageErrors=[];
      page.on('pageerror',()=>pageErrors.push('uncaught exception'));
      const snapshot=page.waitForResponse(resp=>new URL(resp.url()).pathname===`/api/shared/projects/${project}`&&resp.ok());
      void snapshot.catch(()=>{});
      await page.goto(`/?affairs=shared&space=${space}&project=${project}&projectView=board#projects`);
      await snapshot;
      await page.locator('.workspace-startup-gate').waitFor({state:'hidden'});
      await page.getByText('Manager edit',{exact:true}).filter({visible:true}).first().waitFor({state:'visible'});
      assert.equal(await page.getByText('Synthetic A',{exact:true}).count(),0);
      assert.deepEqual(pageErrors,[]);
      console.log('PASS compiled web project B for '+tier);
    }finally{await context.close();}
  }
}finally{
  await browser.close();
  server.closeAllConnections();
  await new Promise(resolve=>server.close(resolve));
}

