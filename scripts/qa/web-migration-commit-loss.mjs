import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';

export async function interruptMigrationCommit({page,context,baseURL,when,start,dialog,reload=true}) {
  const endpoint=baseURL+'/api/e2ee/v1/command';
  const commit=request=>request.url()===endpoint && request.method()==='POST' &&
    request.postDataJSON()?.command?.action==='migration-commit';
  let packet,receipt,serverFailure;
  const interrupt=async route=>{
    if(!commit(route.request()))return route.continue();
    if(!packet){
      packet=route.request().postDataBuffer();
      if(when==='after'){
        try {
          const response=await route.fetch({maxRetries:0});
          assert.equal(response.status(),200);
          receipt=await response.json();
        } catch(error){serverFailure=error;}
      }
    }
    await route.abort('internetdisconnected');
  };
  await page.route(endpoint,interrupt);
  try{
    const failed=page.waitForEvent('requestfailed',{predicate:commit,timeout:300000});
    await Promise.all([failed,start()]);
    await dialog.getByRole('alert').waitFor({timeout:60000});
    if(serverFailure)throw serverFailure;
  }finally{await page.unroute(endpoint,interrupt);}
  assert(packet);
  const status=async()=>await (await context.request.get('/api/e2ee/v1/status')).json();
  const personal=(await status()).scopes.filter(scope=>scope.kind==='personal');
  assert.equal(personal.length,1);assert.equal(personal[0].state,when==='after'?'active':'verified');
  const packetHash=createHash('sha256').update(packet).digest('hex');
  const replay=async route=>{
    if(!commit(route.request()))return route.continue();
    const response=await route.fetch({maxRetries:0});
    if(response.ok()){
      assert.equal(createHash('sha256').update(route.request().postDataBuffer()).digest('hex'),packetHash);
      receipt=await response.json();
    }
    await route.fulfill({response});
  };
  if(when==='before')await page.route(endpoint,replay);
  if(reload)await page.reload();
  const acknowledge=async({repeatCommand=true}={})=>{
    if(when==='before')await page.unroute(endpoint,replay);
    assert(receipt);
    let replayedHttpStatus;
    if(repeatCommand){
      const session=await(await context.request.get('/api/session')).json();
      const repeat=await context.request.post(endpoint,{data:packet,headers:{'Content-Type':'application/json',Origin:baseURL,'X-CSRF-Token':session.csrf}});
      assert.equal(repeat.status(),200);
      assert.deepEqual(await repeat.json(),receipt);
      replayedHttpStatus=repeat.status();
    }
    const active=(await status()).scopes.filter(scope=>scope.kind==='personal');
    assert.equal(active.length,1);assert.equal(active[0].state,'active');assert.equal(active[0].scopeId,personal[0].scopeId);
    const command=JSON.parse(packet).command;
    return {when,packetSha256:packetHash,scopeId:command.scopeId,operationId:command.operationId,
      generation:command.payload.generation,objectCount:command.payload.objectCount,
      ...(repeatCommand?{receivedIdenticalReceipt:true,replayedHttpStatus}:{}),scopeCount:active.length};
  };
  return {acknowledge,observedReceipt:receipt};
}
