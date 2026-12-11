import fs from 'node:fs';
import path from 'node:path';
import https from 'node:https';
import http from 'node:http';

if (process.env.GENESIS_FULL_QA !== 'isolated') throw new Error('Explicit isolation required');
const directory = path.resolve(process.env.GENESIS_FULL_QA_DIR || '');
const owner = JSON.parse(fs.readFileSync(path.join(directory, 'owner.json'), 'utf8'));
if (!owner.synthetic || owner.directory !== directory.replaceAll('\\', '/') || owner.origin !== 'https://localhost:4443') {
  throw new Error('Unexpected fixture owner or origin');
}
const deliveryMode=process.env.GENESIS_QA_MIGRATION_DELIVERY;
const interruptCommit=['cancel-before','cancel-after'].includes(deliveryMode);
if(interruptCommit && !/^release338-recovery-343-realme-cancel-r\d+$/.test(owner.runId))throw new Error('Dedicated cancellation fixture required');
const delivery={commitAttempts:0,cancelRequests:0};
const server = https.createServer({ key: fs.readFileSync(path.join(directory, 'localhost.key')),
  cert: fs.readFileSync(path.join(directory, 'localhost.crt')) }, async (request, response) => {
  const url = new URL(request.url, owner.origin);
  if (!url.pathname.startsWith('/api/')) { response.writeHead(404); response.end(); return; }
  if(interruptCommit && url.pathname==='/api/qa/migration-delivery' && request.method==='GET'){
    response.writeHead(200,{'content-type':'application/json','cache-control':'no-store'});
    response.end(JSON.stringify({synthetic:true,runId:owner.runId,...delivery}));return;
  }
  let commandBody,interruptResponse=false;
  if(interruptCommit && request.method==='POST' && url.pathname==='/api/e2ee/v1/command'){
    // Record delivery counters and the accepted checkpoint in this disposable fixture.
    const chunks=[];let size=0;
    try{
      for await(const part of request){size+=part.length;if(size>8*1024*1024){response.writeHead(413);response.end();return;}chunks.push(part);}
      commandBody=Buffer.concat(chunks);
      const action=JSON.parse(commandBody.toString('utf8')).command.action;
      if(action==='migration-commit'){
        delivery.commitAttempts++;
        if(deliveryMode==='cancel-before'){request.socket.destroy();return;}
        interruptResponse=true;
      }
      if(action==='migration-cancel')delivery.cancelRequests++;
    }catch{if(!response.destroyed){response.writeHead(400);response.end();}return;}
  }
  const upstream = http.request({ hostname: '127.0.0.1', port: 4382, path: url.pathname + url.search,
    method: request.method, headers: { ...request.headers, host: 'localhost:4443', 'x-forwarded-proto': 'https' } }, result => {
    if(interruptResponse){
      const chunks=[];let size=0;
      result.on('data',part=>{size+=part.length;if(size<=4096)chunks.push(part);});
      result.on('end',()=>{
        if(result.statusCode===200 && size<=4096)try{
          const receipt=JSON.parse(Buffer.concat(chunks).toString('utf8'));
          if(receipt.state==='active' && Number.isSafeInteger(receipt.directoryRevision) && typeof receipt.checkpointHash==='string' && /^[A-Za-z0-9_-]{43}$/.test(receipt.checkpointHash))
            delivery.acceptedReceipt={state:receipt.state,directoryRevision:receipt.directoryRevision,checkpointHash:receipt.checkpointHash};
        }catch{/* An invalid response supplies no evidence of an accepted commit. */}
        response.destroy();
      });
      return;
    }
    response.writeHead(result.statusCode, result.headers); result.pipe(response);
    result.on('end', () => fs.appendFileSync(path.join(directory, 'requests.jsonl'), JSON.stringify({
      method: request.method, path: url.pathname, status: result.statusCode }) + '\n'));
  });
  upstream.on('error', () => { if (!response.headersSent) response.writeHead(502); response.end(); });
  if(commandBody)upstream.end(commandBody);else request.pipe(upstream);
});
server.listen(4443, '127.0.0.1', () => console.log('Owned native QA TLS fixture ready'));
