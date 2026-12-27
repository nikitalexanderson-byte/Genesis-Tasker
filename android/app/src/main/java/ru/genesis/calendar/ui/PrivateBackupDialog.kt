package ru.genesis.calendar.ui

import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import androidx.compose.ui.window.DialogProperties
import androidx.compose.ui.window.SecureFlagPolicy
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import org.json.JSONObject
import ru.genesis.calendar.GenesisApplication
import ru.genesis.calendar.data.GenesisBackupContainer
import ru.genesis.calendar.data.PublicPage
import ru.genesis.calendar.data.publicDocumentUrl
import ru.genesis.calendar.security.*

/** Mounted above the vault gate: opening SAF is allowed to lock the vault.
 * Only ciphertext delivery and opaque URI selection survive that transition. */
@Composable internal fun PrivateBackupHandoffHost(owner:String?){
    PrivateBackupFileActivity(owner)
    PrivateDriveConnectionActivity(owner)
    MessageKeyFileActivity(owner)
    ContentFileDestinationActivity(owner)
}

@Composable internal fun PrivateBackupDialog(owner:String,title:String,onClose:()->Unit){
    val context=LocalContext.current;val app=context.applicationContext as GenesisApplication
    val lifecycle=LocalLifecycleOwner.current.lifecycle
    val storageScope=app.workspaceScope;val account=remember(owner,storageScope){NativePrivateProducts.account(storageScope,owner)}
    val archive=remember(account){E2eeContentArchive(account)};val language=LocalGenesisLanguage.current
    val text=remember(language){context.assets.open("content-archive-copy-v1.json").use{val all=JSONObject(it.readBytes().toString(Charsets.UTF_8));all.optJSONObject(language)?:all.getJSONObject("en")}}
    val backup=remember(language){if(language=="ru")null else context.assets.open("originals/i18n/backup-locales/$language.json").bufferedReader().use{JSONObject(it.readText())}}
    fun c(ru:String)=backup?.getString(ru)?:ru
    val coroutine=rememberCoroutineScope();var recovery by remember{mutableStateOf("")};var importKey by remember{mutableStateOf("")}
    var keySaved by remember{mutableStateOf(false)};var consent by remember{mutableStateOf(false)};var remote by remember{mutableStateOf(false)};var busy by remember{mutableStateOf(false)}
    var error by remember{mutableStateOf(false)};var content by remember{mutableStateOf<JSONObject?>(null)};var archives by remember{mutableStateOf<List<String>>(emptyList())}
    val job by PrivateBackupHandoff.state.collectAsStateWithLifecycle();val currentJob=job?.takeIf{it.ownerId==owner}
    val active=remember(account,lifecycle){java.util.concurrent.atomic.AtomicBoolean(true)}
    val foreground=remember(account,lifecycle){java.util.concurrent.atomic.AtomicBoolean(lifecycle.currentState.isAtLeast(Lifecycle.State.RESUMED))}
    val fileAccess=remember(account){java.util.concurrent.atomic.AtomicReference<NativeBackupFileAccess?>(null)}
    val userFileOutput=remember(account){java.util.concurrent.atomic.AtomicReference<NativeUserFileOutput?>(null)}
    val driveCall=remember(account){java.util.concurrent.atomic.AtomicReference<ru.genesis.calendar.auth.ForegroundAccountCall?>(null)}
    val operationJob=remember(account){java.util.concurrent.atomic.AtomicReference<Job?>(null)}
    DisposableEffect(account,lifecycle){
        val observer=LifecycleEventObserver{_,event->
            if(event==Lifecycle.Event.ON_RESUME)foreground.set(true)
            if(event==Lifecycle.Event.ON_PAUSE){foreground.set(false);fileAccess.getAndSet(null)?.close();userFileOutput.getAndSet(null)?.close();driveCall.getAndSet(null)?.cancel();operationJob.get()?.cancel();recovery="";importKey="";content=null}
        };lifecycle.addObserver(observer)
        onDispose{active.set(false);lifecycle.removeObserver(observer);fileAccess.getAndSet(null)?.close();userFileOutput.getAndSet(null)?.close();driveCall.getAndSet(null)?.cancel();operationJob.get()?.cancel();recovery="";importKey="";content=null}
    }
    fun current(){account.requireOpen();check(active.get()&&foreground.get()&&app.workspaceScope==storageScope&&NativePrivateProducts.account(storageScope,owner)===account){"E2EE_ACCOUNT_CHANGED"}}
    val contentFileOutput=remember(account){E2eeArchiveFileOutput(account,::current)}
    val contentFileText=remember(language){context.assets.open("content-file-copy-v1.json").use{val all=JSONObject(it.readBytes().toString(Charsets.UTF_8));all.optJSONObject(language)?:all.getJSONObject("en")}}
    val sectionNames=remember(context){context.assets.open("backup-section-names-v1.json").use{JSONObject(it.readBytes().toString(Charsets.UTF_8))}}
    val selectedDestination by NativeContentFileDestination.state.collectAsStateWithLifecycle()
    val ownDestination=selectedDestination?.takeIf{it.request.owner==owner&&it.request.purpose=="archive"}
    fun <T> run(operation:()->T,complete:(T)->Unit={}){
        if(busy||operationJob.get()!=null)return;busy=true;error=false;coroutine.launch{
            val job=currentCoroutineContext()[Job]
            try{check(job!=null&&operationJob.compareAndSet(null,job)){"BACKUP_HANDOFF_BUSY"};val result=withContext(Dispatchers.IO){current();operation().also{current()}};current();complete(result)}
            catch(cancel:CancellationException){throw cancel}catch(_:Exception){if(active.get())error=true}
            finally{operationJob.compareAndSet(job,null);if(active.get())busy=false}
        }
    }
    val auth=remember(context){ru.genesis.calendar.auth.AuthController.get(context)}
    val driveText=remember(language){context.assets.open("drive-backup-copy-v1.json").use{val all=JSONObject(it.readBytes().toString(Charsets.UTF_8));all.optJSONObject(language)?:all.getJSONObject("en")}}
    var driveStatus by remember(account){mutableStateOf<E2eeDriveBackup.Status?>(null)};var driveConsent by remember(account){mutableStateOf(false)}
    var driveFiles by remember(account){mutableStateOf<List<E2eeDriveBackup.File>>(emptyList())};var driveNext by remember(account){mutableStateOf<String?>(null)}
    var drivePending by remember(account){mutableStateOf<List<String>>(emptyList())};var driveSaved by remember(account){mutableStateOf(false)}
    val drivePages=remember(account){mutableSetOf<String>()};val driveConnection by ru.genesis.calendar.auth.PrivateDriveConnection.state.collectAsStateWithLifecycle()
    val driveConnecting=driveConnection?.let{it.owner==owner&&it.phase !in setOf("complete","failed")}==true
    fun <T> runDrive(operation:(E2eeDriveBackup)->T,complete:(T)->Unit={}){
        driveSaved=false
        run({current();val call=ru.genesis.calendar.auth.ForegroundAccountCall(requireNotNull(ru.genesis.calendar.auth.NativeActivityVisit.foregroundVisitId()){"E2EE_FOREGROUND_REQUIRED"})
            check(driveCall.compareAndSet(null,call)){call.cancel();"DRIVE_BUSY"}
            try{operation(E2eeDriveBackup(account,auth.privateDriveGateway(owner),call,::current)).also{current()}}finally{driveCall.compareAndSet(call,null);call.cancel()}
        },complete)
    }
    val unfinished=currentJob?.phase?.let{it !in setOf("complete","cancelled")}==true
    Dialog(onDismissRequest={if(!busy)onClose()},properties=DialogProperties(usePlatformDefaultWidth=false,dismissOnClickOutside=false,securePolicy=SecureFlagPolicy.SecureOn)){
        Surface(Modifier.fillMaxWidth().fillMaxHeight(.94f).safeDrawingPadding().imePadding()){
            Column(Modifier.padding(16.dp).verticalScroll(rememberScrollState()),verticalArrangement=Arrangement.spacedBy(12.dp)){
                EditorDialogHeader(title,"private-backup-close"){if(!busy)onClose()}
                Text(text.getString("title"),style=MaterialTheme.typography.titleMedium)
                Text(text.getString("notice"))
                Row{Checkbox(checked=remote,onCheckedChange={remote=it},enabled=!busy&&!unfinished&&!account.offline);Text(text.getString("serverSnapshot"))}
                if(remote)Text(text.getString("remoteNotice"))
                OutlinedTextField(value=recovery,onValueChange={recovery=it.take(64);keySaved=false},enabled=!busy&&!unfinished,label={Text(c("Ключ копии"))},modifier=Modifier.fillMaxWidth())
                OutlinedButton(onClick={recovery=GenesisBackupContainer.newRecoveryKey();keySaved=false},enabled=!busy&&!unfinished,modifier=Modifier.fillMaxWidth().heightIn(min=48.dp)){Text(c("Создать ключ"))}
                Text(c("Храните ключ отдельно от файла и Google"))
                Row{Checkbox(checked=keySaved,onCheckedChange={keySaved=it},enabled=!busy&&!unfinished);Text(c("Я сохранил ключ отдельно. Он расшифровывает данные и не восстанавливает вход."))}
                Row{Checkbox(checked=consent,onCheckedChange={consent=it},enabled=!busy&&!unfinished);Text(c("Я ознакомился с составом копии, шифрованием и условиями восстановления в")+" "+c("политике")+" "+c("и")+" "+c("соглашении"))}
                val uriHandler=androidx.compose.ui.platform.LocalUriHandler.current
                Row(horizontalArrangement=Arrangement.spacedBy(8.dp)){
                    TextButton(onClick={uriHandler.openUri(publicDocumentUrl(language, PublicPage.PRIVACY))},modifier=Modifier.heightIn(min=48.dp)){Text(c("политике"))}
                    TextButton(onClick={uriHandler.openUri(publicDocumentUrl(language, PublicPage.TERMS))},modifier=Modifier.heightIn(min=48.dp)){Text(c("соглашении"))}
                }
                Button(onClick={val supplied=recovery;val fromServer=remote;recovery="";keySaved=false;run({val payload=if(fromServer)archive.captureRemote()else archive.capture();current();PrivateBackupHandoff.prepareExport(context,account,payload,supplied,::current)})},enabled=!busy&&!unfinished&&keySaved&&consent&&recovery.isNotBlank(),modifier=Modifier.fillMaxWidth().heightIn(min=48.dp)){Text(text.getString(if(remote)"serverSnapshot"else"deviceSnapshot"))}
                HorizontalDivider()
                Text(driveText.getString("title"),style=MaterialTheme.typography.titleMedium);Text(driveText.getString("notice"))
                OutlinedButton(onClick={runDrive({drive->drive.status() to drive.pending()},{(status,pending)->driveStatus=status;drivePending=pending;driveFiles=emptyList();driveNext=null;drivePages.clear()})},enabled=!busy&&!driveConnecting&&!account.offline,modifier=Modifier.fillMaxWidth().heightIn(min=48.dp)){Text(driveText.getString("check"))}
                if(driveStatus?.enabled==false)Text(driveText.getString("disabled"))
                if(driveStatus?.enabled==true&&driveStatus?.connectionId==null){
                    Row{Checkbox(checked=driveConsent,onCheckedChange={driveConsent=it},enabled=!busy&&!driveConnecting);Text(driveText.getString("consent"))}
                    Button(onClick={current();ru.genesis.calendar.auth.PrivateDriveConnection.request(owner);driveConsent=false;driveStatus=null},enabled=!busy&&!driveConnecting&&driveConsent,modifier=Modifier.fillMaxWidth().heightIn(min=48.dp)){Text(driveText.getString("connect"))}
                }
                if(driveStatus?.connectionId!=null){
                    OutlinedButton(onClick={runDrive({drive->drive.disconnect();drive.status()},{driveStatus=it;driveFiles=emptyList();driveNext=null;})},enabled=!busy&&!driveConnecting,modifier=Modifier.fillMaxWidth().heightIn(min=48.dp)){Text(driveText.getString("disconnect"))}
                    if(driveStatus?.enabled==true){
                        Button(onClick={val supplied=recovery;val fromServer=remote;recovery="";keySaved=false;runDrive({drive->
                            val payload=if(fromServer)archive.captureRemote()else archive.capture();current();val sealed=GenesisBackupContainer.seal(payload,supplied);current();val id=drive.stage(sealed);drive.retry(id);drive.pending()
                        },{drivePending=it;driveSaved=true})},enabled=!busy&&!driveConnecting&&!unfinished&&keySaved&&consent&&recovery.isNotBlank(),modifier=Modifier.fillMaxWidth().heightIn(min=48.dp)){Text(driveText.getString(if(remote)"saveServer"else"saveDevice"))}
                        OutlinedButton(onClick={runDrive({it.list()},{driveFiles=it.files;driveNext=it.next;drivePages.clear()})},enabled=!busy&&!driveConnecting,modifier=Modifier.fillMaxWidth().heightIn(min=48.dp)){Text(driveText.getString("files"))}
                        driveFiles.forEach{file->UntranslatedText("${file.createdAt} · ${file.bytes} B")
                            OutlinedButton(onClick={runDrive({drive->val sealed=drive.download(file);current();PrivateBackupHandoff.prepareEncryptedExport(context,account,sealed,::current)})},enabled=!busy&&!driveConnecting&&!unfinished,modifier=Modifier.fillMaxWidth().heightIn(min=48.dp)){Text(driveText.getString("download"))}}
                        driveNext?.let{token->OutlinedButton(onClick={runDrive({drive->check(token !in drivePages){"DRIVE_INVALID_RESPONSE"};drive.list(token)},{page->
                            val combined=driveFiles+page.files;check(combined.map{it.fileId}.distinct().size==combined.size&&page.next !in drivePages&&page.next!=token){"DRIVE_INVALID_RESPONSE"};drivePages.add(token);driveFiles=combined;driveNext=page.next
                        })},enabled=!busy&&!driveConnecting,modifier=Modifier.fillMaxWidth().heightIn(min=48.dp)){Text(driveText.getString("more"))}}
                    }
                }
                drivePending.forEach{id->
                    OutlinedButton(onClick={runDrive({drive->drive.retry(id);drive.pending()},{drivePending=it;driveSaved=true})},enabled=!busy&&!driveConnecting&&driveStatus?.enabled==true&&driveStatus?.connectionId!=null,modifier=Modifier.fillMaxWidth().heightIn(min=48.dp)){Text(driveText.getString("retry"));UntranslatedText(" · $id")}
                    OutlinedButton(onClick={runDrive({drive->val sealed=drive.stagedFile(id);PrivateBackupHandoff.prepareEncryptedExport(context,account,sealed,::current)})},enabled=!busy&&!driveConnecting&&!unfinished,modifier=Modifier.fillMaxWidth().heightIn(min=48.dp)){Text(driveText.getString("download"))}
                }
                if(driveSaved)Text(driveText.getString("saved"))
                if(driveConnection?.owner==owner&&driveConnection?.phase=="failed")Text(driveText.getString("error"),color=MaterialTheme.colorScheme.error)
                HorizontalDivider()
                Button(onClick={run({PrivateBackupHandoff.prepareImport(context,account)},{importKey="";content=null})},enabled=!busy&&!unfinished,modifier=Modifier.fillMaxWidth().heightIn(min=48.dp)){Text(text.getString("import"))}
                currentJob?.let{pending->
                    if(pending.kind=="import"&&pending.phase=="ready"){
                        OutlinedTextField(value=importKey,onValueChange={importKey=it.take(64)},label={Text(c("Ключ копии"))},visualTransformation=PasswordVisualTransformation(),singleLine=true,enabled=!busy,modifier=Modifier.fillMaxWidth())
                        Button(onClick={val supplied=importKey;importKey="";run({
                            current();PrivateBackupHandoff.requireImport(pending,account)
                            val access=NativeBackupFileAccess(pending){current();PrivateBackupHandoff.requireImport(pending,account)}
                            check(fileAccess.compareAndSet(null,access)){access.close();"BACKUP_HANDOFF_BUSY"}
                            try{
                                val retained=access.read(context,GenesisBackupContainer.MAX_FILE){bytes,size->
                                    current();val decoded=GenesisBackupContainer.open(String(bytes,0,size,Charsets.UTF_8),supplied);access.current()
                                    archive.retain(E2eeContentArchive.contentOnlyInput(decoded)).also{access.current()}
                                };access.current();PrivateBackupHandoff.imported(context,pending,account);retained
                            }finally{fileAccess.compareAndSet(access,null);access.close()}
                        },{content=it;importKey=""})},enabled=!busy&&importKey.isNotBlank(),modifier=Modifier.fillMaxWidth().heightIn(min=48.dp)){Text(text.getString("import"))}
                    }
                    if(pending.phase in setOf("failed","picking","ready")&&pending.scopeId==account.directory.scopeId&&pending.generation==account.directory.generation&&(pending.kind!="export"||pending.sha256!=null))OutlinedButton(onClick={run({PrivateBackupHandoff.retry(context,pending,account)})},enabled=!busy,modifier=Modifier.fillMaxWidth().heightIn(min=48.dp)){Text(text.getString("retry"))}
                    if(pending.phase !in setOf("complete","cancelled","sealing","writing"))TextButton(onClick={run({PrivateBackupHandoff.cancel(context,pending,account)},{importKey=""})},enabled=!busy,modifier=Modifier.fillMaxWidth().heightIn(min=48.dp)){Text(text.getString("cancel"))}
                    if(pending.phase=="complete")Text(text.getString("saved"))
                    if(pending.phase=="failed")Text(text.getString("error"),color=MaterialTheme.colorScheme.error)
                }
                OutlinedButton(onClick={run({archive.retained()},{archives=it})},enabled=!busy,modifier=Modifier.fillMaxWidth().heightIn(min=48.dp)){Text(text.getString("history"))}
                archives.forEach{id->OutlinedButton(onClick={run({archive.openRetained(id)},{content=it})},enabled=!busy,modifier=Modifier.fillMaxWidth().heightIn(min=48.dp)){UntranslatedText(id)}}
                content?.let{retained->Text(text.getString("history"));val sections=retained.getJSONArray("sections")
                    repeat(sections.length()){index->val section=sections.getJSONObject(index);Text("${c(sectionNames.getJSONArray(section.getString("id")).getString(0))}: ${section.getJSONObject("data").getJSONArray("entries").length()}")}
                    Text(contentFileText.getString("notice"))
                    val versions=remember(retained){buildList{
                        repeat(sections.length()){sectionIndex->val section=sections.getJSONObject(sectionIndex);val entries=section.getJSONObject("data").getJSONArray("entries")
                            repeat(entries.length()){entryIndex->val entry=entries.getJSONObject(entryIndex);val head=entry.getJSONObject("current");add(Triple(section.getString("id"),entryIndex,0 to head))
                                val history=entry.getJSONArray("history");repeat(history.length()){at->add(Triple(section.getString("id"),entryIndex,(at+1) to history.getJSONObject(at)))}}
                        }
                    }}
                    androidx.compose.foundation.lazy.LazyColumn(Modifier.fillMaxWidth().height(260.dp)){
                        items(versions.size){at->val (sectionId,entryIndex,selectedVersion)=versions[at];val (versionIndex,version)=selectedVersion
                            Column(Modifier.fillMaxWidth().padding(vertical=6.dp)){
                                Text(c(sectionNames.getJSONArray(sectionId).getString(0)),style=MaterialTheme.typography.labelMedium)
                                Text(version.getString("filename").ifBlank{"${contentFileText.getString("file")} ${entryIndex+1}"})
                                Text(if(versionIndex==0)contentFileText.getString("current")else "${contentFileText.getString("version")} $versionIndex")
                                UntranslatedText("${version.getLong("size")} B")
                                OutlinedButton(onClick={run({contentFileOutput.prepare(retained.getString("backupId"),sectionId,entryIndex,version.getString("id"))},{id->
                                    current();NativeContentFileDestination.prepare(owner,id,auth.privateDataExchangeOwnerGuard(owner))
                                })},enabled=!busy&&!unfinished&&ownDestination?.phase !in setOf("requested","picking"),modifier=Modifier.fillMaxWidth().heightIn(min=48.dp)){Text(contentFileText.getString("download"))}
                            }
                        }
                    }
                }
                ownDestination?.takeIf{it.phase=="ready"}?.let{destination->
                    Text(contentFileText.getString("notice"))
                    Button(onClick={run({
                        current();val request=destination.request;request.current();val guard=auth.privateDataExchangeOwnerGuard(owner);val bytes=contentFileOutput.open(request.intentId)
                        var access:NativeUserFileOutput?=null
                        try{
                            val output=NativeUserFileOutput(bytes){current();guard();request.current()};access=output
                            check(userFileOutput.compareAndSet(null,output)){"E2EE_FILE_DESTINATION_BUSY"};request.attach(output)
                            output.write(context,request.uri());current();guard();request.current();NativeContentFileDestination.complete(request)
                        }catch(reason:Throwable){NativeContentFileDestination.failed(request);throw reason}
                        finally{access?.let{userFileOutput.compareAndSet(it,null);destination.request.detach(it);it.close()};bytes.fill(0)}
                    })},enabled=!busy&&!unfinished,modifier=Modifier.fillMaxWidth().heightIn(min=48.dp)){Text(contentFileText.getString("download"))}
                }
                if(ownDestination?.mayContainPartialOutput==true){
                    Text(contentFileText.getString("incomplete"),color=MaterialTheme.colorScheme.error)
                }
                PrivatePersonalContentRestorePanel(account,content,language,::current)
                if(busy)LinearProgressIndicator(Modifier.fillMaxWidth())
                if(error)Text(text.getString("error"),color=MaterialTheme.colorScheme.error)
            }
        }
    }
}
