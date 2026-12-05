import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';

const copy=name=>JSON.parse(readFileSync(new URL(`../../contracts/e2ee/${name}.json`,import.meta.url),'utf8')).ru;
const migration=copy('migration-copy-v1'),shared=copy('shared-security-copy-v1'),device=copy('device-access-copy-v1');
const readTimeout=1200000;
const button=(root,name)=>root.getByRole('button',{name,exact:true});
const box=(root,name)=>root.getByRole('textbox',{name,exact:true});
const account=async page=>{
 await button(page,'Открыть личный кабинет и настройки').click();
 await page.locator('[data-settings-tab=account]').click();
};
async function downloaded(page,control){
 const pending=page.waitForEvent('download');void pending.catch(()=>{});
 await control.click();
 const stream=await (await pending).createReadStream();assert(stream);
 const parts=[];for await(const chunk of stream)parts.push(chunk);
 return Buffer.concat(parts);
}

async function openIndependentVault(page){
 await page.goto('/?lang=ru#today');
 await page.evaluate(async()=>{await navigator.serviceWorker.register('/sw.js',{scope:'/'});await navigator.serviceWorker.ready;});
 await page.reload();await page.waitForFunction(()=>Boolean(navigator.serviceWorker.controller));
 await account(page);
 await button(page,migration.title).click();
 const dialog=page.locator('.private-migration-dialog');
 await button(dialog,migration.generate).click();
 const kit=await downloaded(page,button(dialog,migration.saveFile));
 const secret=await downloaded(page,button(dialog,migration.saveSecret));
 const recoveryCode=secret.toString().trim();
 try{
  assert(/^[A-Za-z0-9_-]{43}$/.test(recoveryCode),'Invalid synthetic recovery code format');
  await button(dialog,migration.saved).click();
  await dialog.locator('input[type=file]').setInputFiles({name:'synthetic-peer-recovery.json',mimeType:'application/json',buffer:kit});
  await dialog.locator('input[type=password]').fill(recoveryCode);
  await button(dialog,migration.begin).click();
  const alert=dialog.getByRole('alert');
  await Promise.race([
   dialog.waitFor({state:'hidden',timeout:1200000}),
   alert.waitFor({timeout:1200000}).then(async()=>{throw new Error('Second account vault refused: '+await alert.innerText());}),
  ]);
 }catch(error){
  const message=String(error.message);
  throw new Error(recoveryCode?message.replaceAll(recoveryCode,'[redacted synthetic recovery code]'):message);
 }
 finally{kit.fill(0);secret.fill(0);}
}

async function selectedFingerprint(page,scopeId){
 const panel=page.locator('.private-shared-security');
 await button(panel,shared.load).first().click();
 await panel.getByRole('combobox',{name:shared.select,exact:true}).selectOption(scopeId,{timeout:readTimeout});
 const fingerprint=panel.locator(':scope > code.private-shared-fingerprint');
 await fingerprint.waitFor({timeout:readTimeout});
 return {panel,fingerprint:(await fingerprint.innerText()).trim()};
}

// Separate authenticated browser and vault. Only sign-in delivery is synthetic.
export async function enrollProtectedTemplatePeer({ownerPage,peerPage,projectIds,peerId,progress}){
 await openIndependentVault(peerPage);
 const peerStatus=await (await peerPage.request.get('/api/e2ee/v1/status')).json();
 assert(peerStatus.scopes.some(row=>row.kind==='personal'&&row.state==='active'));
 progress('personal-vault-active');

 let deviceId;
 for(const projectId of projectIds){
  const enrolled=await enrollProjectDevice({ownerPage,peerPage,projectId,peerId,progress});
  if(deviceId===undefined)deviceId=enrolled;
  else assert.equal(enrolled,deviceId,'Both template scopes must trust the same recipient device');
 }
 assert(deviceId,'At least one project must approve the synthetic participant');
 return deviceId;
}

async function enrollProjectDevice({ownerPage,peerPage,projectId,peerId,progress}){
 const scopeId='project:'+projectId;
 await ownerPage.bringToFront();
 if(!await ownerPage.locator('.private-shared-security').isVisible())await account(ownerPage);
 const owner=await selectedFingerprint(ownerPage,scopeId);
 progress('owner-fingerprint-read:'+scopeId);
 await peerPage.bringToFront();
 if(!await peerPage.locator('.private-shared-security').isVisible())await account(peerPage);
 const peer=await selectedFingerprint(peerPage,scopeId);
 assert.match(owner.fingerprint,/^[A-Za-z0-9_-]{43}$/);
 assert.equal(peer.fingerprint,owner.fingerprint);
 await box(peer.panel,shared.compare).fill(owner.fingerprint);
 await button(peer.panel,shared.accept).click();
 await peer.panel.getByRole('status').filter({hasText:shared.saved}).waitFor({timeout:readTimeout});
 progress('peer-fingerprint-pinned:'+scopeId);

 const peerAccess=peer.panel.getByRole('heading',{name:device.title,exact:true}).locator('xpath=..');
 await button(peerAccess,shared.load).first().click();
 await peerAccess.getByRole('combobox',{name:device.scope,exact:true}).selectOption(scopeId,{timeout:readTimeout});
 await button(peerAccess,device.create).click();
 const request=await box(peerAccess,device.request).inputValue({timeout:60000});
 assert.equal(JSON.parse(request).challenge.userId,peerId);
 const requestFingerprint=(await peerAccess.locator('code').last().innerText()).trim();

 await ownerPage.bringToFront();
 const ownerAccess=owner.panel.getByRole('heading',{name:device.title,exact:true}).locator('xpath=..');
 await box(ownerAccess,device.incoming).fill(request);
 await button(ownerAccess,shared.load).last().click();
 const compared=box(ownerAccess,device.compare);
 await compared.waitFor({timeout:60000});
 assert.equal((await ownerAccess.locator('code').last().innerText()).trim(),requestFingerprint);
 await compared.fill(requestFingerprint);
 await button(ownerAccess,device.approve).click();
 const approval=await box(ownerAccess,device.approval).inputValue({timeout:60000});
 const guestDeviceId=JSON.parse(request).challenge.deviceId;
 assert.equal(JSON.parse(approval).command.payload.challenge.deviceId,guestDeviceId);

 await peerPage.bringToFront();
 await box(peerAccess,device.approval).fill(approval);
 await button(peerAccess,device.submit).click();
 await peerAccess.getByRole('status').filter({hasText:device.saved}).waitFor({timeout:60000});
 progress('peer-device-approved:'+scopeId);
 await ownerPage.bringToFront();
 return guestDeviceId;
}
