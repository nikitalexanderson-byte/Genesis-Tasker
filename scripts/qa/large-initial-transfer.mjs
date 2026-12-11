// One local run for the initial checkpoint, atomic plan journal and manifest.
import {spawn} from 'node:child_process';
import {createHash} from 'node:crypto';
import {createWriteStream,existsSync,mkdirSync,readFileSync,writeFileSync} from 'node:fs';
import {resolve,join} from 'node:path';
import {createInterface} from 'node:readline';
import {once} from 'node:events';
import {execFileSync} from 'node:child_process';
import {chromium} from 'playwright';

const root=resolve(import.meta.dirname,'../..');
const options=Object.fromEntries(process.argv.slice(2).map(item=>{const at=item.indexOf('=');if(!item.startsWith('--')||at<3)throw new Error('Expected --name=value');return[item.slice(2,at),item.slice(at+1)];}));
if(!options.php||!options.output)throw new Error('Usage: node scripts/qa/large-initial-transfer.mjs --php=PHP --output=FRESH_DIRECTORY [--kotlin-classes=COMPILED_DEBUG_CLASSES] [--python=PYTHON] [--full-guard=true]');
const output=resolve(options.output);
if(existsSync(output))throw new Error('A fresh evidence directory is required');
mkdirSync(output,{recursive:true});
const git=(...args)=>execFileSync('git',args,{cwd:root,encoding:'utf8'}).trim();
const status=git('status','--porcelain','--untracked-files=normal');
const report={gitCommit:git('rev-parse','HEAD'),cleanInputs:status==='',platform:process.platform,node:process.version,
  coverage:{php:'Synthetic SQLite shadow catalogue with 10,001 heads and real signature/receipt transactions',
    web:'Application JavaScript, synthetic transport in Node, real Chromium IndexedDB across page close/reopen',
    android:options['kotlin-classes']?'Focused source compilation/JUnit with JCA, supplied neighboring debug classes, memory storage/transport':'Project Gradle JVM unit tests with JCA and memory storage/transport',
    wholeAccountMigratedThroughProductUI:false,defaultUploadGuardBeforeActivation:10000,defaultMaximumPlannedRemoteEnvelopes:8000,
    scopedCapacity:'Exact opted-in scope only. The client charges a 16 MiB metadata budget and physical provider admission. The server requires its normal storage quota and a current migration lease.'},
  results:{}};
const save=()=>writeFileSync(join(output,'results.json'),JSON.stringify(report,null,2)+'\n');
const digest=path=>createHash('sha256').update(readFileSync(path)).digest('hex');
async function run(id,command,args,env=process.env){
  const filename=id+'.log',log=createWriteStream(join(output,filename));
  const child=spawn(command,args,{cwd:root,env,stdio:['ignore','pipe','pipe'],windowsHide:true});
  child.stdout.pipe(log,{end:false});child.stderr.pipe(log,{end:false});
  let code;
  try{[code]=await once(child,'close');}finally{const closed=once(log,'close');log.end();await closed;}
  report.results[id]={exitCode:code,log:filename,sha256:digest(join(output,filename))};save();
  if(code!==0)throw new Error(id+' failed');
}
async function browserScenario(){
  const child=spawn(process.execPath,['scripts/qa/content-plan-browser-server.mjs','--paged-initial'],{cwd:root,stdio:['ignore','pipe','pipe'],windowsHide:true});
  const stopped=once(child,'close');let browser;
  const lines=createInterface({input:child.stdout});
  try{
    let url;
    for await(const line of lines){if(line.startsWith('{"url"')){url=JSON.parse(line).url;break;}}
    if(!url||new URL(url).hostname!=='127.0.0.1')throw new Error('Owned loopback fixture unavailable');
    browser=await chromium.launch();
    const context=await browser.newContext(),phases=[];
    for(const phase of ['write','read']){
      const page=await context.newPage();
      const initializationError=page.waitForEvent('pageerror',{timeout:150000}).then(error=>{throw new Error('Chromium application '+error.name);});
      await Promise.race([initializationError,(async()=>{
        await page.goto(url+'?phase='+phase);
        await page.waitForFunction(()=>/^(PASS|FAIL) GENESIS paged plan$/.test(document.title),undefined,{timeout:150000});
      })()]);
      const result=JSON.parse(await page.locator('#result').innerText());
      phases.push(result);await page.close();
      if(result.status!=='PASS')throw new Error('Chromium '+phase+' failed');
    }
    const filename='chromium.json';
    writeFileSync(join(output,filename),JSON.stringify({browser:browser.version(),phases},null,2)+'\n');
    report.results.chromium={sha256:digest(join(output,filename)),log:filename};save();
  }finally{if(browser)await browser.close();lines.close();child.kill();await stopped;}
}
try{
  if(!report.cleanInputs)throw new Error('Commit or isolate changed inputs before collecting release evidence');
  await run('php',process.execPath,['scripts/qa/backend-run.mjs','--only=e2ee-initial-catalogue,e2ee-reviewed-template-lease,e2ee-store',
    '--run-id=initial-catalogue-'+report.gitCommit.slice(0,12),'--output='+join(output,'php-results'),'--php='+options.php]);
  await run('web',process.execPath,['--experimental-transform-types','--import','./tests/helpers/resolve-app-modules.mjs','--test','--test-reporter=tap',
    'tests/e2ee-content-plan.test.mjs','tests/e2ee-content-plan-readback.test.mjs','tests/e2ee-scope-client.test.mjs','tests/e2ee-directory.test.mjs','tests/e2ee-storage-files.test.mjs','tests/e2ee-migration.test.mjs','tests/e2ee-streamed-planning.test.mjs']);
  await browserScenario();
  if(options['kotlin-classes']){
    await run('kotlin',options.python??'python',['scripts/qa/large-initial-kotlin.py',options['kotlin-classes'],join(output,'jvm')]);
  }else{
    const args=['-p','android','--offline','--console=plain','--max-workers=1',':app:testDebugUnitTest',
      '--tests','*E2eeScopeClientTest.signedInitialCatalogueReopensTheOriginalThroughFortyPages',
      '--tests','*E2eeContentPlanTest.compareEveryUnicodeFileNameAcrossALargeLocalManifest',
      '--tests','*E2eeScopeClientTest.pagedCatalogueRestoresHistoricalAttachmentAndLatestEditAfterColdReopen',
      '--tests','*E2eeContentPlanTest.pagedLocalManifestRecoversTheReferenceAfterALostResponseAndRequiresEveryPage',
      '--tests','*E2eeContentPlanTest.capacityFailureDuringPagedPublicationPreservesOriginalAndWritingJournal',
      '--tests','*E2eeContentPlanTest.journalPageAndOutboxShareTheirTransactionAcrossDeliveryLoss',
      '--tests','*E2eeMigrationTest.cancellationResolvesBothPendingCommitOutcomesWithoutResendingIt',
      '--tests','*E2eeContentPlanTest.exactReservedInspectionAccountsMissingWritingAndCompleteAttemptsWithoutWrites'];
    if(process.platform==='win32')await run('kotlin',process.env.ComSpec??'cmd.exe',['/d','/c','android\\gradlew.bat',...args]);
    else await run('kotlin',join(root,'android','gradlew'),args);
  }
  if(options['full-guard']==='true'){
    await run('full-guard',process.execPath,['--experimental-transform-types','--import','./tests/helpers/resolve-app-modules.mjs','--test','--test-reporter=tap',
      '--test-name-pattern=full initial envelope budget','tests/e2ee-content-plan.test.mjs'],{...process.env,GENESIS_QA_LARGE_INITIAL_GUARD:'1'});
  }
  report.status='PASS';save();console.log(JSON.stringify({output,commit:report.gitCommit,status:report.status,checks:Object.keys(report.results)}));
} catch(error){report.status='FAIL';report.error=String(error.message).slice(0,180);save();throw error;}
