'use client';
import {useCallback,useEffect,useRef,useState,useSyncExternalStore} from 'react';
import {createPortal} from 'react-dom';
import {confirmPrivateEnrollment,currentWebRecoveryReplacement,GenesisApiError,signInWithGoogle} from './cloud-sync';
import {decodeE2eeBytes,encodeE2eeBytes} from './e2ee/envelope';
import {createRecoveryKit,type RecoveryKit} from './e2ee/keys';
import {parseLegacyMigrationJson} from './e2ee/legacy-json';
import {privateAccountView,subscribePrivateAccount} from './e2ee/product-session';
import type {WebRecoveryReplacement} from './e2ee/web-recovery-replacement';
import {isLanguage,type Language} from './i18n';
import copy from '../contracts/e2ee/recovery-replacement-copy-v2.json';
import migration from '../contracts/e2ee/migration-copy-v1.json';
import {PRIVATE_VAULT_COPY} from './private-vault-copy';
import {holdPrivateEditorFence} from './private-ui-fence';
import {holdPrivateSharedSecurityPanel} from './private-membership-ui';
import {PrivateReviewModal} from './PrivateReviewModal';

type Credential={file:File|null;secret:string};
const empty:Credential={file:null,secret:''};
const statusInitial=()=>null;
type Client=Awaited<ReturnType<typeof currentWebRecoveryReplacement>>;
type Status=Awaited<ReturnType<Client['operation']['status']>>;
type Review=Awaited<ReturnType<WebRecoveryReplacement['review']>>;
type History=Awaited<ReturnType<Client['history']>>;

function save(name:string,text:string,type:string){
 const url=URL.createObjectURL(new Blob([text],{type})),link=document.createElement('a');
 link.href=url;link.download=name;link.click();window.setTimeout(()=>URL.revokeObjectURL(url),1000);
}
async function readKit(file:File|null,ownerId:string){
 if(!file||file.size<1||file.size>65536)throw new Error('E2EE_INVALID_RECOVERY_KIT');
 const kit=parseLegacyMigrationJson(await file.text(),'E2EE_INVALID_RECOVERY_KIT',65536) as RecoveryKit;
 if(kit?.protocol!==1||kit.ownerId!==ownerId)throw new Error('E2EE_INVALID_RECOVERY_KIT');
 return kit;
}
async function withSecret<T>(secret:string,work:(bytes:Uint8Array)=>Promise<T>){
 const bytes=decodeE2eeBytes(secret.trim(),32);
 try{return await work(bytes);}finally{bytes.fill(0);}
}
export function PrivateRecoveryReplacementEntry({ownerId,language}:{ownerId:string;language:string}){
 const active=useSyncExternalStore(subscribePrivateAccount,privateAccountView,statusInitial);
 const [open,setOpen]=useState(false),close=useCallback(()=>setOpen(false),[setOpen]);
 const lang=isLanguage(language)?language:'en',text=copy[lang as keyof typeof copy]??copy.en;
 useEffect(()=>{if(active?.ownerId!==ownerId||active.phase!=='ready')setOpen(false);},[active,ownerId]);
 if(active?.ownerId!==ownerId||active.phase!=='ready')return null;
 return <section className="account-preferences" data-no-translate>
  <h3>{text.title}</h3>
  <button type="button" onClick={()=>setOpen(true)}>{text.open}</button>
  {open?createPortal(<ReplacementDialog ownerId={ownerId} language={lang} onClose={close}/>,document.body):null}
 </section>;
}

function ReplacementDialog({ownerId,language,onClose}:{ownerId:string;language:Language;onClose:()=>void}){
 const text=copy[language as keyof typeof copy]??copy.en,common=migration[language],vault=PRIVATE_VAULT_COPY[language];
 const live=useRef(false),running=useRef(false);
 const [busy,setBusy]=useState(false),[loaded,setLoaded]=useState(false),[status,setStatus]=useState<Status>(null);
 const [previous,setPrevious]=useState<Credential>(empty),[replacement,setReplacement]=useState<Credential>(empty);
 const [generated,setGenerated]=useState<{kit:RecoveryKit;secret:string}|null>(null),[savedFile,setSavedFile]=useState(false),[savedSecret,setSavedSecret]=useState(false);
 const [issued,setIssued]=useState<RecoveryKit['authority']|null>(null),[review,setReview]=useState<Review|null>(null);
 const [restoringAreas,setRestoringAreas]=useState(false),[restoreKit,setRestoreKit]=useState<Credential>(empty);
 const [history,setHistory]=useState<History|null>(null),[historyId,setHistoryId]=useState(''),[historySecret,setHistorySecret]=useState('');
 const [message,setMessage]=useState(''),[error,setError]=useState('');
 const [reauth,setReauth]=useState<string|null>(null);
 const clearCredentials=()=>{setPrevious(empty);setReplacement(empty);setGenerated(null);setIssued(null);setReview(null);};
 const current=()=>{if(!live.current||document.visibilityState!=='visible')throw new Error('E2EE_ACCOUNT_CHANGED');};
 const run=async(work:(product:Client)=>Promise<void>)=>{
  if(running.current)return;running.current=true;setBusy(true);setError('');setMessage('');setReauth(null);
  let product:Client|undefined;
  try{
   product=await currentWebRecoveryReplacement(ownerId,current);current();
   await work(product);current();
  }catch(reason){
   if(!live.current)return;
   if(reason instanceof GenesisApiError&&reason.payload?.error==='E2EE_REAUTH_REQUIRED'){
    const intent=reason.payload.intent;
    setReauth(typeof intent==='string'&&/^[a-f0-9]{48}$/.test(intent)?intent:'');
    setError(text.reauthRequired);
   }else setError(reason instanceof Error&&reason.message==='E2EE_RECOVERY_REPLACEMENT_REFUSED'?text.refused:text.error);
   if(product){
    try{const state=await product.operation.status();current();setStatus(state);}
    catch{/* A retired account cannot reopen its protected state here. */}
   }
  }finally{running.current=false;if(live.current)setBusy(false);}
 };
 const load=(product:Client)=>product.operation.status().then(value=>{current();setStatus(value);setLoaded(true);});
 useEffect(()=>{
  live.current=true;
  const release=holdPrivateEditorFence(),resume=holdPrivateSharedSecurityPanel(),hide=()=>{if(document.visibilityState!=='visible'){live.current=false;onClose();}};
  document.addEventListener('visibilitychange',hide);
  return()=>{live.current=false;resume();release();document.removeEventListener('visibilitychange',hide);};
 },[onClose]);
 const readCredentials=async(product:Client,confirm:boolean)=>{
  if(!issued)return;
  const old=await readKit(previous.file,ownerId),next=await readKit(replacement.file,ownerId);current();
  if(next.authority?.signingKey!==issued.signingKey||next.authority?.receivingKey!==issued.receivingKey)throw new Error('E2EE_INVALID_RECOVERY_KIT');
  await withSecret(previous.secret,oldSecret=>withSecret(replacement.secret,nextSecret=>confirm&&review?
   product.prepareConfirmed(review,old,oldSecret,next,nextSecret).then(()=>{current();clearCredentials();return load(product);}):
   product.review(old,oldSecret,next,nextSecret).then(value=>{current();setReview(value);})));
 };
 const pending=status?.phase==='prepared'||status?.phase==='submitted';
 const credentialsReady=Boolean(previous.file&&previous.secret.trim()&&replacement.file&&replacement.secret.trim());
 const field=(id:string,label:string,credential:Credential,update:(value:Credential)=>void)=><fieldset disabled={busy||Boolean(review)}>
  <legend>{label}</legend>
  <label className="workspace-recovery-field"><span>{vault.kit}</span><input type="file" accept=".json,application/json" onChange={event=>update({...credential,file:event.target.files?.[0]??null})}/></label>
  <label className="workspace-recovery-field"><span>{vault.secret}</span><input id={id} type="password" autoComplete="off" autoCapitalize="none" spellCheck={false} maxLength={64} value={credential.secret} onChange={event=>update({...credential,secret:event.target.value})}/></label>
 </fieldset>;
 return <PrivateReviewModal titleId="recovery-replacement-title" descriptionId="recovery-replacement-description recovery-replacement-compatibility" language={language} onRequestClose={()=>{if(!busy)onClose();}}>
  <div className="workspace-recovery-dialog private-vault-dialog private-migration-dialog">
   <div className="workspace-recovery-heading"><h2 id="recovery-replacement-title">{text.title}</h2><p id="recovery-replacement-description">{text.notice}</p><p id="recovery-replacement-compatibility">{text.compatibility}</p></div>
   {!loaded?<button type="button" disabled={busy} onClick={()=>void run(load)}>{text.load}</button>:null}
   {loaded&&pending&&status?<>
    <p role="status">{status.phase==='submitted'?text.pending:text.prepared}</p>
    <button type="button" className="primary-button" disabled={busy} onClick={()=>void run(async product=>{
     await product.operation.submit(status.operationId);current();await load(product);setMessage(text.complete);
    })}>{status.phase==='submitted'?text.reconcile:text.apply}</button>
    {status.phase==='prepared'?<button type="button" disabled={busy} onClick={()=>void run(async product=>{
     await product.operation.cancel(status.operationId);current();await load(product);setMessage(text.cancelled);
    })}>{text.cancel}</button>:null}
   </>:null}
   {loaded&&!pending?<>
    {status?.phase==='confirmed'&&!message?<p role="status">{text.complete}</p>:null}
    {status?.phase==='refused'&&!error?<p role="status">{text.refused}</p>:null}
    {!issued&&!history&&!restoringAreas?<button type="button" disabled={busy} onClick={()=>void run(async()=>{
     const value=await createRecoveryKit(ownerId);
     try{current();setSavedFile(false);setSavedSecret(false);setGenerated({kit:value.kit,secret:encodeE2eeBytes(value.secret)});setIssued(value.kit.authority);}
     finally{value.secret.fill(0);}
    })}>{common.generate}</button>:null}
    {generated?<>
     <p>{common.secretNote}</p>
     <div className="workspace-recovery-actions">
      <button type="button" disabled={busy} onClick={()=>{save('genesis-recovery-replacement.json',JSON.stringify(generated.kit),'application/json');setSavedFile(true);}}>{common.saveFile}</button>
      <button type="button" disabled={busy} onClick={()=>{save('genesis-recovery-replacement-secret.txt',generated.secret+'\n','text/plain');setSavedSecret(true);}}>{common.saveSecret}</button>
     </div>
     <button type="button" disabled={busy||!savedFile||!savedSecret} onClick={()=>setGenerated(null)}>{common.saved}</button>
    </>:null}
    {issued&&!generated?<>
     <p>{text.verifyNotice}</p>
     {field('previous-recovery-secret',text.previous,previous,setPrevious)}
     {field('new-recovery-secret',text.replacement,replacement,setReplacement)}
     {!review?<button type="button" disabled={busy||!credentialsReady} onClick={()=>void run(product=>readCredentials(product,false))}>{text.review}</button>:<>
      <h3>{text.coverage}</h3>
      <ul>{review.scopes.map(scope=><li key={scope.scopeId}>{scope.kind==='personal'?text.personal:scope.resourceId}</li>)}</ul>
      <p>{text.archives.replace('{count}',String(review.archives.length))}</p>
      <button type="button" className="primary-button" disabled={busy} onClick={()=>void run(product=>readCredentials(product,true))}>{text.confirm}</button>
     </>}
    </>:null}
    {issued?<button type="button" disabled={busy} onClick={clearCredentials}>{text.cancel}</button>:null}
    {!issued&&!history&&!restoringAreas?<button type="button" disabled={busy} onClick={()=>void run(async product=>{
     const entries=await product.history();current();setHistory(entries);setHistoryId(entries[0]?.replacementId??'');
    })}>{text.history}</button>:null}
    {!issued&&!history&&!restoringAreas?<button type="button" disabled={busy} onClick={()=>setRestoringAreas(true)}>{text.restoreAreas}</button>:null}
    {restoringAreas?<>
     <p>{text.restoreAreasNotice}</p>
     {field('restore-owned-secret',text.previous,restoreKit,setRestoreKit)}
     <button type="button" disabled={busy||!restoreKit.file||!restoreKit.secret.trim()} onClick={()=>void run(async product=>{
      try{
       const kit=await readKit(restoreKit.file,ownerId);current();
       const count=await withSecret(restoreKit.secret,key=>product.restoreOwnedAreas(kit,key));current();
       setMessage(text.areasReady.replace('{count}',String(count)));
      }finally{if(live.current)setRestoreKit(empty);}
     })}>{text.restoreAreas}</button>
     <button type="button" disabled={busy} onClick={()=>{setRestoringAreas(false);setRestoreKit(empty);}}>{common.close}</button>
    </>:null}
    {history&&!issued?<>
     {history.length?<><label className="workspace-recovery-field"><span>{text.history}</span><select disabled={busy} value={historyId} onChange={event=>setHistoryId(event.target.value)}>
      {history.map((archive,index)=><option value={archive.replacementId} key={archive.replacementId}>{text.archiveItem.replace('{count}',String(index+1))}</option>)}
     </select></label>
     <label className="workspace-recovery-field"><span>{vault.secret}</span><input type="password" autoComplete="off" spellCheck={false} maxLength={64} value={historySecret} disabled={busy} onChange={event=>setHistorySecret(event.target.value)}/></label>
     <button type="button" disabled={busy||!historySecret.trim()} onClick={()=>void run(async product=>{
      try{await withSecret(historySecret,key=>product.openHistory(historyId,key));current();setMessage(text.historyReady);}
      finally{if(live.current)setHistorySecret('');}
     })}>{text.restoreHistory}</button></>:<p>{text.noHistory}</p>}
     <button type="button" disabled={busy} onClick={()=>{setHistory(null);setHistorySecret('');}}>{common.close}</button>
    </>:null}
   </>:null}
   {busy?<p role="status">{vault.busy}</p>:null}
   {message?<p role="status">{message}</p>:null}
   {error?<p role="alert">{error}</p>:null}
   {reauth!==null?<button type="button" className="primary-button" disabled={busy} onClick={()=>{
    clearCredentials();setHistorySecret('');
    if(reauth)confirmPrivateEnrollment(reauth);
    else void signInWithGoogle().catch(()=>{if(live.current)setError(text.error);});
   }}>{common.reauth}</button>:null}
   <div className="workspace-recovery-actions"><button type="button" disabled={busy} onClick={onClose}>{common.close}</button></div>
  </div>
 </PrivateReviewModal>;
}
