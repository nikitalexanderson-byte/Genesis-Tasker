import assert from 'node:assert/strict';
import {readFileSync, writeFileSync} from 'node:fs';
import path from 'node:path';
import {chromium} from 'playwright';
import {filesBelow, hash} from './full-lib.mjs';

function entryScript(directory) {
  const html=readFileSync(path.join(directory,'_public-locales/ru/index.html'),'utf8');
  return html.match(/<script[^>]+type="module"[^>]+src="([^"]+)"/)?.[1];
}

export async function runWebUpgrade({origin,output,candidate,prior,priorReport,replace}) {
  assert.match(origin,/^http:\/\/127\.0\.0\.1:\d+$/);
  const old=path.resolve(prior), proof=JSON.parse(readFileSync(priorReport,'utf8'));
  const contents=filesBelow(old).sort().map(file=>({
    path:path.relative(old,file).replaceAll('\\','/'),sha256:hash(readFileSync(file))
  }));
  const oldHash=hash(JSON.stringify(contents));
  assert.equal(proof.build.sha256,oldHash);
  assert.equal(proof.buildAfterSha256,oldHash);
  const oldEntry=entryScript(old),newEntry=entryScript(candidate);
  assert(oldEntry && newEntry && oldEntry!==newEntry);
  const result={status:'RUNNING',previousBundleSha256:oldHash,oldEntry,newEntry,checks:[]};
  const save=()=>writeFileSync(path.join(output,'upgrade.json'),JSON.stringify(result,null,2)+'\n');
  const passed=name=>{result.checks.push(name);save();};
  const browser=await chromium.launch();
  try {
    await replace(old);
    const context=await browser.newContext({baseURL:origin,locale:'ru-RU',timezoneId:'Europe/Moscow'});
    await context.route(/^https?:/,route=>new URL(route.request().url()).origin===origin?route.continue():route.abort());
    await context.addInitScript(()=>localStorage.setItem('genesis-language-v1','ru'));
    assert.equal((await (await context.request.get('/api/qa/login?tier=business')).json()).synthetic,true);
    const account=async()=>(await (await context.request.get('/api/session')).json()).user.uid;
    const owner=await account();
    assert(owner.startsWith('qa-'));
    const scopes=async()=>(await (await context.request.get('/api/e2ee/v1/status')).json()).scopes;
    const title='QA update '+crypto.randomUUID();
    let page=await context.newPage();
    await page.goto('/?lang=ru#today');
    await page.evaluate(async()=>{await navigator.serviceWorker.register('/sw.js',{scope:'/',updateViaCache:'none'});await navigator.serviceWorker.ready;});
    await page.reload();
    await page.waitForFunction(()=>!!navigator.serviceWorker.controller);
    assert.equal(await page.locator('script[type=module][src]').first().getAttribute('src'),oldEntry);
    await page.getByRole('button',{name:'Создать задачу',exact:true}).first().click();
    const modal=page.getByRole('dialog',{name:'Создать · Личное дело',exact:true});
    await modal.getByRole('textbox',{name:'Новая задача',exact:true}).fill(title);
    await modal.getByRole('button',{name:'Добавить задачу',exact:true}).click();
    await modal.waitFor({state:'hidden'});
    await page.reload();
    await page.getByRole('button',{name:'Завершить задачу «'+title+'»',exact:true}).waitFor();
    assert.deepEqual(await scopes(),[]);
    passed('Old entry and service worker control a profile containing the synthetic task');
    await replace(candidate);
    await page.evaluate(async()=>{const r=await navigator.serviceWorker.ready;await r.update();});
    await page.waitForFunction(async()=>!!(await navigator.serviceWorker.getRegistration())?.waiting,null,{timeout:150000});
    await page.close();
    page=await context.newPage();
    await page.goto('/?lang=ru#today');
    await page.waitForFunction(()=>!!navigator.serviceWorker.controller);
    assert.equal(await page.locator('script[type=module][src]').first().getAttribute('src'),newEntry);
    assert.equal(await account(),owner);
    await page.getByRole('button',{name:'Завершить задачу «'+title+'»',exact:true}).click();
    await page.reload();
    await page.getByRole('button',{name:'Вернуть задачу «'+title+'»',exact:true}).waitFor();
    assert.deepEqual(await scopes(),[]);
    passed('Updated entry retains login and the task, persists the new edit on reload, and creates zero E2EE scopes');
    result.status='PASS';
    return 0;
  } catch(error) {
    result.status='FAIL';
    throw error;
  } finally {save();await browser.close();}
}
