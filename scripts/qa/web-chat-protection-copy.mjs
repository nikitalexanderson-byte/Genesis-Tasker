import assert from 'node:assert/strict';
import {readFileSync, writeFileSync} from 'node:fs';
import path from 'node:path';
import {chromium} from 'playwright';

const origin=process.env.GENESIS_QA_WEB_ORIGIN, output=process.env.GENESIS_QA_WEB_OUTPUT;
assert.match(origin ?? '', /^http:\/\/127\.0\.0\.1:\d+$/);
const languageCopy=JSON.parse(readFileSync('app/messenger-copy.json','utf8'));
const browser=await chromium.launch();
const report={browser:browser.version(), cases:[], status:'RUNNING'};
const save=()=>writeFileSync(path.join(output,'chat-labels.json'),JSON.stringify(report,null,2));
try {
  const context=await browser.newContext({baseURL:origin,viewport:{width:1440,height:1000}});
  await context.route(/^https?:/, route=>new URL(route.request().url()).origin===origin ? route.continue() : route.abort());
  const peer=await browser.newContext({baseURL:origin});
  assert((await peer.request.get('/api/qa/login?tier=premium4life')).ok());
  const peerIdentity=await (await peer.request.get('/api/session')).json();
  await peer.close();
  assert((await context.request.get('/api/qa/login?tier=business')).ok());
  const session=await (await context.request.get('/api/session')).json();
  const headers={Origin:origin,'X-CSRF-Token':session.csrf};
  async function post(url,data) {
    const response=await context.request.post('/api/'+url,{headers,data});
    const result=await response.json();
    assert(response.ok(), url+' '+response.status()+' '+String(result.error??''));
    return result;
  }
  const space=(await post('shared/spaces',{title:'QA working space'})).space;
  const project=(await post('shared/spaces/'+space.id+'/projects',{title:'QA project chat',layout:'board'})).project;
  const chats=[
    await post('shared/messenger/conversations',{kind:'group',id:crypto.randomUUID(),title:'QA group chat',emails:[peerIdentity.user.email]}),
    await post('shared/messenger/conversations',{kind:'project',id:crypto.randomUUID(),projectId:project.id})
  ];
  assert.deepEqual(chats.map(chat=>chat.kind),['group','project']);
  const page=await context.newPage();
  for (const [language,labels] of Object.entries(languageCopy)) {
    for (const theme of ['standart','standart-dark']) {
      const current=await (await context.request.get('/api/session')).json();
      const updated=await context.request.put('/api/account/preferences',{headers,
        data:{language,theme,expectedThemeRevision:current.user.themeRevision}});
      assert(updated.ok());
      await page.goto('about:blank');
      await page.goto('/?lang='+language+'#today');
      await page.waitForFunction(t=>document.documentElement.dataset.genesisTheme===t,theme);
      const toggle=page.locator('.notification-dock-toggle').filter({visible:true}).first();
      await toggle.waitFor();
      if(await toggle.getAttribute('aria-expanded')!=='true')await toggle.click();
      await page.locator('.notification-pane-tabs > button').nth(1).click();
      const messenger=page.locator('.messenger').filter({visible:true}).first();
      for (const chat of chats) {
        await messenger.locator('.messenger-list button').filter({hasText:chat.title}).first().click();
        const label=messenger.locator('.messenger-help > summary');
        await label.waitFor();
        assert((await label.innerText()).includes(labels.serverReadable),language+' '+chat.kind);
        for(const width of [360,390,768,1440]){
          await page.setViewportSize({width,height:1000});
          await page.evaluate(()=>document.fonts.ready);
          const overflow=await label.evaluate(el=>Math.max(el.scrollWidth-el.clientWidth,document.documentElement.scrollWidth-document.documentElement.clientWidth));
          assert(overflow<=1,language+' '+width+' '+chat.kind+' label overflow');
          const record={language,theme,kind:chat.kind,width,overflow};
          if(['ru','en'].includes(language)&&[360,1440].includes(width)){
            record.file=[language,theme,chat.kind,width].join('-')+'.png';
            await page.screenshot({path:path.join(output,record.file),animations:'disabled'});
          }
          report.cases.push(record);
        }
        await messenger.getByRole('button',{name:labels.back,exact:true}).click();
        save();
      }
    }
  }
  assert.equal(report.cases.length,Object.keys(languageCopy).length*2*2*4);
  report.status='PASS';
}catch(error){report.status='FAIL';report.error=error.message;throw error;}
finally{save();await browser.close();}
