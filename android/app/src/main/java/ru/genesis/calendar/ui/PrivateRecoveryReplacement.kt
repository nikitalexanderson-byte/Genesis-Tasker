package ru.genesis.calendar.ui

import android.os.SystemClock
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.unit.dp
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import androidx.compose.ui.window.SecureFlagPolicy
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import org.json.JSONObject
import ru.genesis.calendar.auth.AuthApiError
import ru.genesis.calendar.auth.AuthController
import ru.genesis.calendar.auth.AuthPanelState
import ru.genesis.calendar.auth.CloudAccountSnapshot
import ru.genesis.calendar.security.*
import java.util.UUID
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicReference

private data class ReplacementView(val id:String,val owner:String,val language:String)
private val replacementView=MutableStateFlow<ReplacementView?>(null)
private enum class KitSlot { CURRENT, NEW, RESTORE }
private typealias ForegroundWork = suspend (()->Unit)->Unit

@Composable internal fun PrivateRecoveryReplacementEntry(){
    val context=LocalContext.current
    val controller=remember(context){AuthController.get(context)}
    val auth by controller.state.collectAsStateWithLifecycle()
    val user=auth.user?:return
    if(!user.privateVault||auth.requiresSignIn)return
    val language=LocalGenesisLanguage.current
    val text=remember(language){migrationText(context,language,"recovery-replacement-copy-v2.json")}
    OutlinedButton({replacementView.value=ReplacementView(UUID.randomUUID().toString(),user.uid,language)},
        modifier=Modifier.fillMaxWidth().heightIn(min=48.dp)){UntranslatedText(text.getString("open"))}
}

@Composable internal fun PrivateRecoveryReplacementHost(controller:AuthController,auth:AuthPanelState){
    val view by replacementView.collectAsStateWithLifecycle()
    val active=view?:return
    if(active.owner!=auth.user?.uid||auth.requiresSignIn){
        LaunchedEffect(active.id){replacementView.compareAndSet(active,null)}
        return
    }
    key(active.id){
        val night=rememberEveningTheme(AppearanceSettings.read("{}",auth.accountSettings?.theme?:"auto"))
        val palette=auth.accountSettings?.darkPalette?:"green"
        MaterialTheme(colorScheme=if(night)eveningPalette(palette)else daylightPalette(palette),
            typography=GenesisTypography,shapes=GenesisShapes){ReplacementDialog(controller,active)}
    }
}

@Composable private fun ReplacementDialog(controller:AuthController,view:ReplacementView){
    val context=LocalContext.current
    val lifecycle=LocalLifecycleOwner.current.lifecycle
    val coroutine=rememberCoroutineScope()
    val text=remember(view){migrationText(context,view.language,"recovery-replacement-copy-v2.json")}
    val common=remember(view){migrationText(context,view.language,"migration-copy-v1.json")}
    val vault=remember(view){migrationText(context,view.language,"vault-copy-v1.json")}
    val ownerGuard=remember(view){controller.privateUiOwnerGuard(view.owner)}
    val alive=remember{AtomicBoolean(true)}
    val foreground=remember{AtomicBoolean(lifecycle.currentState.isAtLeast(Lifecycle.State.RESUMED))}
    val generated=remember{AtomicReference<NativeRecoveryMaterial?>(null)}
    val file=remember{AtomicReference<NativeRecoveryFileRequest?>(null)}
    var fileActivity by remember{mutableStateOf<NativeRecoveryFileRequest?>(null)}
    var choice by remember{mutableStateOf(KitSlot.CURRENT)}
    var savedFile by remember{mutableStateOf(false)}
    var savedSecret by remember{mutableStateOf(false)}
    var issued by remember{mutableStateOf<JSONObject?>(null)}
    var materialId by remember{mutableStateOf<String?>(null)}
    var oldKit by remember{mutableStateOf<JSONObject?>(null)}
    var newKit by remember{mutableStateOf<JSONObject?>(null)}
    var previousSecret by remember{mutableStateOf("")}
    var replacementSecret by remember{mutableStateOf("")}
    var review by remember{mutableStateOf<E2eeNativeRecoveryReplacement.Review?>(null)}
    var status by remember{mutableStateOf<E2eeRecoveryReplacementOperation.Status?>(null)}
    var loaded by remember{mutableStateOf(false)}
    var busy by remember{mutableStateOf(false)}
    var message by remember{mutableStateOf("")}
    var error by remember{mutableStateOf("")}
    var intent by remember{mutableStateOf<String?>(null)}
    var history by remember{mutableStateOf<List<String>?>(null)}
    var historyId by remember{mutableStateOf<String?>(null)}
    var historySecret by remember{mutableStateOf("")}
    var restoreAreas by remember{mutableStateOf(false)}
    var restoreKit by remember{mutableStateOf<JSONObject?>(null)}
    var restoreSecret by remember{mutableStateOf("")}
    val credential=remember{AtomicReference<NativeMigrationCredential?>(null)}
    var credentialActivity by remember{mutableStateOf<NativeMigrationCredential?>(null)}
    var work by remember{mutableStateOf<ForegroundWork?>(null)}

    fun owner(){ownerGuard();check(alive.get()&&replacementView.value==view){"E2EE_ACCOUNT_CHANGED"}}
    fun current(){owner();check(foreground.get()){"E2EE_FOREGROUND_REQUIRED"}}
    fun clearSecrets(){previousSecret="";replacementSecret="";historySecret="";restoreSecret=""}
    fun clearGenerated(){generated.getAndSet(null)?.close();materialId=null;savedFile=false;savedSecret=false}
    fun reset(){clearSecrets();clearGenerated();issued=null;oldKit=null;newKit=null;review=null}
    fun close(){replacementView.compareAndSet(view,null)}
    fun report(reason:Exception){
        intent=(reason as? AuthApiError)?.enrollmentIntent
        error=when(reason.message){
            "E2EE_REAUTH_REQUIRED"->text.getString("reauthRequired")
            "E2EE_RECOVERY_REPLACEMENT_REFUSED"->text.getString("refused")
            else->text.getString("error")
        }
    }

    DisposableEffect(lifecycle,view){
        val observer=LifecycleEventObserver{_,event->
            if(event==Lifecycle.Event.ON_RESUME)foreground.set(true)
            if(event==Lifecycle.Event.ON_PAUSE)foreground.set(false)
            if(event==Lifecycle.Event.ON_STOP){
                clearSecrets()
                if(file.get()?.waitingForPicker!=true&&credential.get()?.waitingForCredential!=true)reset()
            }
        }
        lifecycle.addObserver(observer)
        onDispose{
            alive.set(false)
            file.getAndSet(null)?.close()
            credential.getAndSet(null)?.close()
            generated.getAndSet(null)?.close()
            lifecycle.removeObserver(observer)
        }
    }
    LaunchedEffect(materialId){
        if(materialId!=null){
            delay(NativeRecoveryMaterial.LIFETIME_MILLIS)
            reset()
        }
    }

    fun run(action:ForegroundWork){
        if(busy)return
        busy=true;message="";error="";intent=null
        try{
            current()
            if(!NativePrivateProducts.isOpen(CloudAccountSnapshot.scopeFor(view.owner))){
                val time=SystemClock.elapsedRealtime()
                val request=NativeMigrationCredential.captureVault(view.owner,view.id,time,"",null,false,false,time,::owner)
                credential.set(request);work=action;credentialActivity=request
                return
            }
            coroutine.launch{
                try{action(::current);current()}
                catch(cancel:CancellationException){throw cancel}
                catch(reason:Exception){if(alive.get())report(reason)}
                finally{if(alive.get())busy=false}
            }
        }catch(reason:Exception){report(reason);busy=false}
    }

    RecoveryCredentialActivity(credentialActivity,text.getString("title"),text.getString("notice"),
        operation={request,_,admit->
            fun admitted(){current();admit();check(credential.get()===request){"E2EE_CREDENTIAL_REVOKED"}}
            controller.unlockPrivateVaultMaterial(null,null,false,false,::admitted)
            requireNotNull(work)(::admitted)
        },finished={request,reason->
            if(credential.compareAndSet(request,null)&&alive.get()){
                credentialActivity=null;work=null;busy=false
                if(reason!=null)report(reason)
            }
        })

    fun pick(slot:KitSlot){
        try{
            current()
            val request=NativeRecoveryFileRequest.read(view.owner,view.id,::owner)
            choice=slot;error="";file.set(request);fileActivity=request;busy=true
        }catch(reason:Exception){report(reason)}
    }
    fun save(kind:String){
        try{
            current()
            val material=requireNotNull(generated.get())
            val request=NativeRecoveryFileRequest.write(material,kind){owner();check(generated.get()===material)}
            file.set(request);fileActivity=request;busy=true
        }catch(reason:Exception){report(reason)}
    }
    RecoveryFileActivity(fileActivity){request,result->
        if(file.compareAndSet(request,null)&&alive.get()){
            fileActivity=null;busy=false
            try{
                current()
                when(result){
                    is RecoveryFileResult.Loaded->when(choice){
                        KitSlot.CURRENT->oldKit=result.kit
                        KitSlot.NEW->newKit=result.kit
                        KitSlot.RESTORE->restoreKit=result.kit
                    }
                    is RecoveryFileResult.Saved->{
                        val material=requireNotNull(generated.get())
                        check(material.id==request.materialId)
                        material.saved(request.kind,result.uri)
                        if(request.kind=="kit")savedFile=true else savedSecret=true
                    }
                    RecoveryFileResult.Cancelled->Unit
                    RecoveryFileResult.Failed->error=text.getString("error")
                }
            }catch(reason:Exception){report(reason)}
        }
    }

    fun load(){run{guard->status=controller.privateRecoveryReplacement(view.owner,guard){it.operation.status()};loaded=true}}
    fun useKits(confirm:Boolean){
        val prior=requireNotNull(oldKit);val fresh=requireNotNull(newKit)
        val oldCode=previousSecret;val newCode=replacementSecret;val accepted=review
        run{guard->
            check(E2eeProductJson.same(fresh.optJSONObject("authority"),issued)){"E2EE_INVALID_RECOVERY_KIT"}
            val first=E2eeEnvelope.decode(oldCode.trim(),32)
            try{
                val second=E2eeEnvelope.decode(newCode.trim(),32)
                try{
                    if(confirm){
                        status=controller.privateRecoveryReplacement(view.owner,guard){
                            it.prepareConfirmed(requireNotNull(accepted),prior,first,fresh,second);it.operation.status()
                        }
                        reset()
                    }else review=controller.privateRecoveryReplacement(view.owner,guard){it.review(prior,first,fresh,second)}
                }finally{second.fill(0)}
            }finally{first.fill(0)}
        }
    }

    val pending=status?.phase in setOf("prepared","submitted")
    val button=Modifier.fillMaxWidth().heightIn(min=48.dp)
    Dialog(onDismissRequest={if(!busy)close()},properties=DialogProperties(usePlatformDefaultWidth=false,securePolicy=SecureFlagPolicy.SecureOn)){
        Surface(Modifier.fillMaxSize(),color=MaterialTheme.colorScheme.background){
            Column(Modifier.fillMaxSize().safeDrawingPadding().imePadding().verticalScroll(rememberScrollState()).padding(24.dp),
                verticalArrangement=Arrangement.spacedBy(14.dp)){
                UntranslatedText(text.getString("title"),style=MaterialTheme.typography.headlineMedium,modifier=Modifier.semantics{heading()})
                UntranslatedText(text.getString("notice"))
                UntranslatedText(text.getString("compatibility"))
                if(!loaded)OutlinedButton(::load,button,enabled=!busy){UntranslatedText(text.getString("load"))}
                if(loaded&&pending){
                    val operation=requireNotNull(status)
                    val prepared=operation.phase=="prepared"
                    UntranslatedText(text.getString(if(prepared)"prepared" else "pending"))
                    Button({run{guard->
                        try{
                            status=controller.privateRecoveryReplacement(view.owner,guard){
                                it.operation.submit(operation.operationId);it.operation.status()
                            }
                            message=text.getString("complete")
                        }catch(reason:Exception){
                            status=controller.privateRecoveryReplacement(view.owner,guard){it.operation.status()}
                            throw reason
                        }
                    }},button,enabled=!busy){UntranslatedText(text.getString(if(prepared)"apply" else "reconcile"))}
                    if(prepared)OutlinedButton({run{guard->
                        status=controller.privateRecoveryReplacement(view.owner,guard){
                            it.operation.cancel(operation.operationId);it.operation.status()
                        }
                        message=text.getString("cancelled")
                    }},button,enabled=!busy){UntranslatedText(text.getString("cancel"))}
                }else if(loaded){
                    if(status?.phase=="confirmed"&&message.isBlank())UntranslatedText(text.getString("complete"))
                    if(status?.phase=="refused"&&error.isBlank())UntranslatedText(text.getString("refused"))
                    if(issued==null&&history==null&&!restoreAreas){
                        OutlinedButton({run{guard->
                            val material=withContext(Dispatchers.IO){
                                guard()
                                val state=E2eeKeys.createRecoveryKit(view.owner)
                                try{guard();NativeRecoveryMaterial.capture(view.owner,view.id,state.kit,state.secret,::owner) to state.kit.getJSONObject("authority")}
                                finally{state.secret.fill(0)}
                            }
                            clearGenerated();generated.set(material.first);materialId=material.first.id;issued=material.second
                        }},button,enabled=!busy){UntranslatedText(common.getString("generate"))}
                        OutlinedButton({run{guard->history=controller.privateRecoveryReplacement(view.owner,guard){it.history()};historyId=history?.firstOrNull()}},
                            button,enabled=!busy){UntranslatedText(text.getString("history"))}
                        OutlinedButton({restoreAreas=true},button,enabled=!busy){UntranslatedText(text.getString("restoreAreas"))}
                    }
                    if(restoreAreas){
                        UntranslatedText(text.getString("restoreAreasNotice"))
                        OutlinedButton({pick(KitSlot.RESTORE)},button,enabled=!busy){
                            UntranslatedText(vault.getString("kit")+(if(restoreKit!=null)" ✓" else ""))
                        }
                        ReplacementSecret(restoreSecret,{restoreSecret=it},vault.getString("secret"),!busy)
                        Button({
                            val kit=requireNotNull(restoreKit);val code=restoreSecret
                            restoreSecret=""
                            run{guard->
                                val secret=E2eeEnvelope.decode(code.trim(),32)
                                val count=try{controller.privateRecoveryReplacement(view.owner,guard){it.restoreOwnedAreas(kit,secret)}}
                                    finally{secret.fill(0)}
                                message=text.getString("areasReady").replace("{count}",count.toString())
                            }
                        },button,enabled=!busy&&restoreKit!=null&&restoreSecret.isNotBlank()){UntranslatedText(text.getString("restoreAreas"))}
                        TextButton({restoreAreas=false;restoreKit=null;restoreSecret=""},button,enabled=!busy){UntranslatedText(common.getString("close"))}
                    }
                    if(materialId!=null){
                        UntranslatedText(common.getString("secretNote"))
                        OutlinedButton({save("kit")},button,enabled=!busy){UntranslatedText(common.getString("saveFile"))}
                        OutlinedButton({save("secret")},button,enabled=!busy){UntranslatedText(common.getString("saveSecret"))}
                        Button({if(generated.get()?.complete()==true)clearGenerated()},button,enabled=!busy&&savedFile&&savedSecret){
                            UntranslatedText(common.getString("saved"))
                        }
                    }else if(issued!=null){
                        UntranslatedText(text.getString("verifyNotice"))
                        UntranslatedText(text.getString("previous"))
                        OutlinedButton({pick(KitSlot.CURRENT)},button,enabled=!busy&&review==null){UntranslatedText(vault.getString("kit")+(if(oldKit!=null)" ✓" else ""))}
                        ReplacementSecret(previousSecret,{previousSecret=it},vault.getString("secret"),!busy&&review==null)
                        UntranslatedText(text.getString("replacement"))
                        OutlinedButton({pick(KitSlot.NEW)},button,enabled=!busy&&review==null){UntranslatedText(vault.getString("kit")+(if(newKit!=null)" ✓" else ""))}
                        ReplacementSecret(replacementSecret,{replacementSecret=it},vault.getString("secret"),!busy&&review==null)
                        val ready=!busy&&oldKit!=null&&newKit!=null&&previousSecret.isNotBlank()&&replacementSecret.isNotBlank()
                        val checked=review
                        if(checked==null)Button({useKits(false)},button,enabled=ready){UntranslatedText(text.getString("review"))}
                        else{
                            UntranslatedText(text.getString("coverage"),style=MaterialTheme.typography.titleMedium)
                            checked.areas.forEach{area->UntranslatedText(if(area.kind=="personal")text.getString("personal")else area.resourceId)}
                            UntranslatedText(text.getString("archives").replace("{count}",checked.archives.size.toString()))
                            Button({useKits(true)},button,enabled=ready){UntranslatedText(text.getString("confirm"))}
                        }
                    }
                    if(issued!=null)TextButton(::reset,button,enabled=!busy){UntranslatedText(text.getString("cancel"))}
                    history?.let{ids->
                        if(ids.isEmpty())UntranslatedText(text.getString("noHistory"))
                        else{
                            ids.forEachIndexed{index,id->Row{
                                RadioButton(historyId==id,{historyId=id},enabled=!busy)
                                UntranslatedText(text.getString("archiveItem").replace("{count}",(index+1).toString()))
                            }}
                            ReplacementSecret(historySecret,{historySecret=it},vault.getString("secret"),!busy)
                            Button({
                                val id=requireNotNull(historyId);val code=historySecret
                                historySecret=""
                                run{guard->
                                    val secret=E2eeEnvelope.decode(code.trim(),32)
                                    try{controller.privateRecoveryReplacement(view.owner,guard){it.restoreHistory(id,secret)}}
                                    finally{secret.fill(0)}
                                    message=text.getString("historyReady")
                                }
                            },button,enabled=!busy&&historyId!=null&&historySecret.isNotBlank()){
                                UntranslatedText(text.getString("restoreHistory"))
                            }
                        }
                    }
                }
                if(busy)UntranslatedText(vault.getString("busy"))
                if(message.isNotEmpty())UntranslatedText(message)
                if(error.isNotEmpty())UntranslatedText(error,color=MaterialTheme.colorScheme.error)
                val confirmation=intent
                val activity=migrationSignInActivity(context)
                if(confirmation!=null&&activity!=null)Button({
                    busy=true
                    coroutine.launch{
                        try{owner();controller.confirmPrivateEnrollment(activity,view.owner,confirmation);owner();intent=null;error=""}
                        catch(cancel:CancellationException){throw cancel}
                        catch(reason:Exception){if(alive.get())error=text.getString("reauthRequired")}
                        finally{if(alive.get())busy=false}
                    }
                },button,enabled=!busy){UntranslatedText(common.getString("reauth"))}
                TextButton(::close,button,enabled=!busy){UntranslatedText(common.getString("close"))}
            }
        }
    }
}

@Composable private fun ReplacementSecret(value:String,change:(String)->Unit,label:String,enabled:Boolean){
    OutlinedTextField(value,{change(it.take(64))},label={UntranslatedText(label)},singleLine=true,enabled=enabled,
        visualTransformation=PasswordVisualTransformation(),keyboardOptions=KeyboardOptions(keyboardType=KeyboardType.Password),
        modifier=Modifier.fillMaxWidth())
}
