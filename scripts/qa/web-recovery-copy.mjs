import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import {execFileSync} from 'node:child_process';
import path from 'node:path';
import { chromium } from 'playwright';

const origin = process.env.GENESIS_QA_WEB_ORIGIN;
assert.match(origin ?? '', /^http:\/\/127\.0\.0\.1:\d+$/);
const output = process.env.GENESIS_QA_WEB_OUTPUT;
const priorCopy=process.env.GENESIS_QA_COPY_REVISION;
if(priorCopy)assert.match(priorCopy,/^[a-f0-9]{40}$/);
const copyPath='contracts/e2ee/migration-copy-v1.json';
const copy=JSON.parse(priorCopy?execFileSync('git',['show',priorCopy+':'+copyPath],{encoding:'utf8'}):readFileSync(copyPath,'utf8'));
const reviewedLocales=new Set(['he','ar','nl']);
const baseline = process.env.GENESIS_QA_RECOVERY_BASELINE === '1';
const browser = await chromium.launch();
const result = { browser: browser.version(), baseline, cases: [] };
const save = () => writeFileSync(path.join(output, 'visual.json'), JSON.stringify(result, null, 2));
async function downloadedBytes(page,dialog,button) {
  const pending=page.waitForEvent('download');
  await dialog.getByRole('button',{name:button,exact:true}).click();
  const file=await pending,stream=await file.createReadStream(),parts=[];
  for await(const part of stream)parts.push(part);
  await file.delete();
  return Buffer.concat(parts);
}
async function inspectScreen(language, labels, theme) {
  const context = await browser.newContext({ baseURL: origin, viewport: { width: 1440, height: 980 } });
  await context.route(/^https?:/, route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
  const login = await context.request.get('/api/qa/login?tier=business');
  assert.equal((await login.json()).synthetic, true);
  const page = await context.newPage();
  const session = await (await context.request.get('/api/session')).json();
  const prefs = await context.request.put('/api/account/preferences', {
    headers: { Origin: origin, 'X-CSRF-Token': session.csrf },
    data: { language, theme, expectedThemeRevision: session.user.themeRevision },
  });
  assert(prefs.ok(), 'Synthetic preferences returned ' + prefs.status());
  if(!baseline && reviewedLocales.has(language)){
    // Product startup intentionally skips worker registration on loopback.
    // A real enrollment reaches the API only after the shipped worker owns the page.
    await page.goto('/?lang='+language+'#today');
    await page.evaluate(async()=>{await navigator.serviceWorker.register('/sw.js',{scope:'/',updateViaCache:'none'});await navigator.serviceWorker.ready;});
    await page.reload();await page.waitForFunction(()=>!!navigator.serviceWorker.controller);
  }
  const trace=process.env.GENESIS_QA_COPY_TRACE==='1'?await context.newCDPSession(page):null;
  if(trace){
    await trace.send('Debugger.enable');
    trace.on('Debugger.paused',event=>{
      const code=event.data?.description?.match(/\bE2EE_[A-Z_]+\b/)?.[0]??event.data?.className;
      if(code&&/^[A-Za-z0-9_]{1,80}$/.test(code)){
        const frames=event.callFrames.slice(0,4).map(f=>f.functionName).filter(name=>/^[\w$]{1,80}$/.test(name));
        (result.clientExceptions??=[]).push({code,frames});save();
      }
      void trace.send('Debugger.resume').catch(()=>{});
    });
  }
  page.on('response',async response=>{
    const url=new URL(response.url());
    if(url.origin!==origin||response.status()<400||!url.pathname.startsWith('/api/'))return;
    const code=(await response.json().catch(()=>({}))).error;
    (result.refusals??=[]).push({path:url.pathname,status:response.status(),code:typeof code==='string'&&/^[A-Z_]{1,70}$/.test(code)?code:null});save();
  });
  await page.goto('/?lang=' + language + '#today');
  await page.waitForFunction(t => document.documentElement.dataset.genesisTheme === t, theme);
  await page.locator('.account-chip .account-open').click();
  await page.locator('[data-settings-tab=account]').click();
  await page.getByRole('button', {name: labels.title, exact: true}).click();
  const dialog = page.locator('.private-migration-dialog');
  await dialog.getByText(labels.intro,{exact:true}).waitFor();
  await dialog.getByRole('button', {name: labels.generate, exact: true}).click();
  await dialog.getByRole('button', {name: labels.saved, exact: true}).waitFor();
  if (!baseline) await dialog.getByText(labels.secretNote, {exact: true}).waitFor();
  assert(await dialog.getByRole('button', {name: labels.saved, exact: true}).isDisabled());
  for (const width of [360, 390, 768, 1440]) {
    await page.setViewportSize({width, height: 980});
    await page.evaluate(() => document.fonts.ready);
    const overflow = await dialog.evaluate(el => Math.max(el.scrollWidth - el.clientWidth,
      document.documentElement.scrollWidth - document.documentElement.clientWidth));
    const shot = [language, theme, width].join('-') + '.png';
    const capture=['ru','en'].includes(language)||reviewedLocales.has(language);
    if (capture) await page.screenshot({path: path.join(output, shot), animations: 'disabled'});
    result.cases.push({language, theme, width, overflow, ...( capture ? {shot} : {})});
    save();
    assert(overflow <= 1, 'Horizontal overflow in ' + shot);
  }
  if(reviewedLocales.has(language)){
    const kit=await downloadedBytes(page,dialog,labels.saveFile);
    const secret=await downloadedBytes(page,dialog,labels.saveSecret);
    try {
      await dialog.getByRole('button',{name:labels.saved,exact:true}).click();
      await dialog.locator('input[type=file]').setInputFiles({name:'fixture.json',mimeType:'application/json',buffer:kit});
      await dialog.locator('input[type=password]').fill(secret.toString().trim());
      await trace?.send('Debugger.setPauseOnExceptions',{state:'all'});
      await dialog.getByRole('button',{name:labels.begin,exact:true}).click();
      const alert=dialog.getByRole('alert');
      await alert.waitFor({timeout:60000});
      await trace?.send('Debugger.setPauseOnExceptions',{state:'none'});
      assert.equal(await alert.innerText(),labels.reauthRequired);
      await dialog.getByRole('button',{name:labels.reauth,exact:true}).waitFor();
      for(const width of [360,390,768,1440]){
        await page.setViewportSize({width,height:980});
        const overflow=await dialog.evaluate(el=>Math.max(el.scrollWidth-el.clientWidth,document.documentElement.scrollWidth-document.documentElement.clientWidth));
        const shot=[language,theme,width,'reauth'].join('-')+'.png';
        await page.screenshot({path:path.join(output,shot),animations:'disabled',mask:[dialog.locator('input')]});
        (result.confirmationCases??=[]).push({language,theme,width,overflow,shot});save();
        assert(overflow<=1,'Horizontal overflow in '+shot);
      }
    }finally{kit.fill(0);secret.fill(0);}
  }
  const status = await (await context.request.get('/api/e2ee/v1/status')).json();
  assert.equal(status.scopes.length, 0);
  await context.close();
}

try {
  for (const [language, labels] of Object.entries(copy)) {
    if (baseline && !['ru', 'en'].includes(language)) continue;
    if (priorCopy && !reviewedLocales.has(language)) continue;
    for (const theme of ['standart', 'standart-dark']) {
      await inspectScreen(language, labels, theme);
    }
  }
  result.status = 'PASS';
} finally {
  save();
  await browser.close();
}
