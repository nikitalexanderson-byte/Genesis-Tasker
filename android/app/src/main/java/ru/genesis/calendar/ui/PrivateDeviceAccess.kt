package ru.genesis.calendar.ui

import androidx.compose.foundation.layout.*
import androidx.compose.foundation.selection.toggleable
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.unit.dp
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import androidx.lifecycle.compose.LocalLifecycleOwner
import kotlinx.coroutines.*
import org.json.JSONObject
import ru.genesis.calendar.GenesisApplication
import ru.genesis.calendar.auth.AuthController
import ru.genesis.calendar.security.*
import java.text.NumberFormat
import java.util.Locale
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicLong

@Composable internal fun PrivateDeviceAccessEntry(){
    val context=LocalContext.current;val app=context.applicationContext as GenesisApplication;val storageScope=app.workspaceScope
    if(!NativePrivateProducts.isProtected(storageScope))return
    val account=remember(storageScope){NativePrivateProducts.currentAccount(storageScope)};val auth=remember(context){AuthController.get(context)}
    val language=LocalGenesisLanguage.current;val lifecycle=LocalLifecycleOwner.current.lifecycle;val coroutine=rememberCoroutineScope()
    fun copy(name:String)=context.assets.open(name).use{val all=JSONObject(it.readBytes().toString(Charsets.UTF_8));all.optJSONObject(language)?:all.getJSONObject("en")}
    val personalCopy=remember(language){copy("personal-device-entry-copy-v1.json")};var exportedTarget by remember{mutableStateOf<JSONObject?>(null)}
    val text=remember(language){copy("device-access-copy-v1.json")};val common=remember(language){copy("shared-security-copy-v1.json")}
    var scopes by remember{mutableStateOf<List<JSONObject>>(emptyList())};var selected by remember{mutableStateOf("")};var pending by remember{mutableStateOf<List<JSONObject>>(emptyList())}
    var view by remember{mutableStateOf<JSONObject?>(null)};var incoming by remember{mutableStateOf("")};var approval by remember{mutableStateOf("")}
    var preview by remember{mutableStateOf<E2eeDeviceAccess.Review?>(null)};var compared by remember{mutableStateOf("")};var historyConfirmed by remember{mutableStateOf(false)}
    var busy by remember{mutableStateOf(false)};var message by remember{mutableStateOf("")}
    val alive=remember{AtomicBoolean(true)};val epoch=remember{AtomicLong()};val foreground=remember{AtomicBoolean(lifecycle.currentState.isAtLeast(Lifecycle.State.RESUMED))}
    DisposableEffect(lifecycle,storageScope){val observer=LifecycleEventObserver{_,event->
        if(event==Lifecycle.Event.ON_RESUME)foreground.set(true)
        if(event==Lifecycle.Event.ON_PAUSE)foreground.set(false)
        if(event==Lifecycle.Event.ON_STOP){epoch.incrementAndGet();exportedTarget=null;view=null;incoming="";approval="";preview=null;compared="";historyConfirmed=false;busy=false;message=""}
    };lifecycle.addObserver(observer);onDispose{alive.set(false);epoch.incrementAndGet();lifecycle.removeObserver(observer)}}
    fun run(work:suspend(()->Unit)->Unit){if(busy)return;val token=epoch.incrementAndGet();busy=true;message=""
        fun current(){account.requireOpen();check(alive.get()&&foreground.get()&&epoch.get()==token&&app.workspaceScope==storageScope&&NativePrivateProducts.currentAccount(storageScope)===account){"E2EE_ACCOUNT_CHANGED"}}
        coroutine.launch{try{current();work(::current);current()}catch(cancel:CancellationException){throw cancel}catch(reason:Exception){if(alive.get()&&epoch.get()==token){
            message=when(reason.message){
                "E2EE_CHALLENGE_EXPIRED"->text.getString("expired")
                "E2EE_DEVICE_ACCESS_PLAN_CHANGED","E2EE_DIRECTORY_CONFLICT","E2EE_AUTHORITY_CHANGED"->{preview=null;compared="";historyConfirmed=false;text.getString("planChanged")}
                else->common.getString("error")
            }
        }}
            finally{if(alive.get()&&epoch.get()==token)busy=false}}
    }
    Column(Modifier.fillMaxWidth(),verticalArrangement=Arrangement.spacedBy(12.dp)){
        Text(text.getString("title"),style=MaterialTheme.typography.titleMedium);Text(text.getString("notice"))
        OutlinedButton(onClick={run{current->val value=auth.personalDeviceTarget();current();exportedTarget=value}},enabled=!busy,modifier=Modifier.fillMaxWidth().heightIn(min=48.dp)){UntranslatedText(personalCopy.getString("targetExport"))}
        exportedTarget?.let{value->OutlinedTextField(value.getJSONObject("target").toString(),{},readOnly=true,minLines=3,maxLines=6,label={UntranslatedText(personalCopy.getString("target"))},modifier=Modifier.fillMaxWidth());UntranslatedText(value.getString("fingerprint"))}
        OutlinedButton(onClick={run{current->val rows=withContext(Dispatchers.IO){current();account.scopeSummaries().also{current()}};val saved=auth.pendingPrivateDeviceAccess();current()
            scopes=(0 until rows.length()).map{rows.getJSONObject(it)}.filter{it.get("state")=="active"};pending=saved
        }},enabled=!busy,modifier=Modifier.fillMaxWidth().heightIn(min=48.dp)){Text(common.getString("load"))}
        if(scopes.isNotEmpty()){
            Text(text.getString("scope"));Column(Modifier.heightIn(max=200.dp).verticalScroll(rememberScrollState()),verticalArrangement=Arrangement.spacedBy(8.dp)){
                scopes.forEach{row->OutlinedButton(onClick={selected=row.getString("scopeId")},enabled=!busy,modifier=Modifier.fillMaxWidth().heightIn(min=48.dp)){UntranslatedText((if(selected==row.getString("scopeId"))"✓ "else "")+row.getString("resourceId"))}}
            }
            Button(onClick={run{current->val result=auth.createPrivateDeviceAccess(selected);current();view=result;approval="";val saved=auth.pendingPrivateDeviceAccess();current();pending=saved}},enabled=!busy&&selected.isNotEmpty(),modifier=Modifier.fillMaxWidth().heightIn(min=48.dp)){Text(text.getString("create"))}
        }
        if(pending.isNotEmpty())Column(Modifier.heightIn(max=200.dp).verticalScroll(rememberScrollState()),verticalArrangement=Arrangement.spacedBy(8.dp)){
            pending.forEach{row->OutlinedButton(onClick={run{current->val result=auth.loadPrivateDeviceAccess(row.getString("id"));current();view=result;approval=""}},enabled=!busy,modifier=Modifier.fillMaxWidth().heightIn(min=48.dp)){UntranslatedText(text.getString(if(row.get("mode")=="grant")"approval"else "request")+": "+row.getString("scopeId"))}}
        }
        view?.getJSONObject("state")?.let{state->if(!state.isNull("request")){
            OutlinedTextField(state.getJSONObject("request").toString(),{},readOnly=true,minLines=3,maxLines=6,label={Text(text.getString("request"))},modifier=Modifier.fillMaxWidth())
            UntranslatedText(view?.optString("fingerprint").orEmpty())
            if(!state.isNull("approval"))OutlinedTextField(state.getJSONObject("approval").toString(),{},readOnly=true,minLines=3,maxLines=6,label={Text(text.getString("approval"))},modifier=Modifier.fillMaxWidth())
            if(state.get("mode")=="request"&&!state.getBoolean("complete")){
                OutlinedTextField(approval,{if(it.length<=128*1024)approval=it else message=common.getString("error")},enabled=!busy&&state.isNull("approval"),minLines=3,maxLines=6,label={Text(text.getString("approval"))},modifier=Modifier.fillMaxWidth())
                Button(onClick={run{current->val result=auth.submitPrivateDeviceAccess(state.getString("id"),approval);current();view=result;approval="";message=text.getString("saved");val saved=auth.pendingPrivateDeviceAccess();current();pending=saved}},enabled=!busy&&(!state.isNull("approval")||approval.isNotBlank()),modifier=Modifier.fillMaxWidth().heightIn(min=48.dp)){Text(text.getString("submit"))}
            }
        }}
        OutlinedTextField(incoming,{if(it.length<=128*1024){incoming=it;preview=null;compared="";historyConfirmed=false}else message=common.getString("error")},enabled=!busy,minLines=3,maxLines=6,label={Text(text.getString("incoming"))},modifier=Modifier.fillMaxWidth())
        OutlinedButton(onClick={run{current->preview=null;compared="";historyConfirmed=false;val result=auth.reviewPrivateDeviceAccess(incoming,current);current();preview=result}},enabled=!busy&&incoming.isNotBlank(),modifier=Modifier.fillMaxWidth().heightIn(min=48.dp)){Text(common.getString("load"))}
        preview?.let{value->val request=value.request;val challenge=request.getJSONObject("challenge")
            UntranslatedText(listOf(request.getJSONObject("target").getString("scopeId"),challenge.getString("userId"),challenge.getString("deviceId"),text.getJSONObject("roles").getString(challenge.getString("role"))).joinToString("\n"))
            value.protectedPeriods?.let{periods->
                Text(text.getString("protectedPeriods").replace("{count}",NumberFormat.getIntegerInstance(Locale.forLanguageTag(language)).format(periods)))
            }
            UntranslatedText(value.fingerprint);OutlinedTextField(compared,{if(it.length<=64)compared=it.trim()},enabled=!busy,singleLine=true,label={Text(text.getString("compare"))},modifier=Modifier.fillMaxWidth())
            if(value.checkpoint!=null){
                Row(Modifier.fillMaxWidth().heightIn(min=48.dp).toggleable(historyConfirmed,enabled=!busy,role=Role.Checkbox,onValueChange={historyConfirmed=it}),verticalAlignment=Alignment.CenterVertically){
                    Checkbox(historyConfirmed,onCheckedChange=null,enabled=!busy,modifier=Modifier.padding(end=8.dp))
                    Text(text.getString("confirmSharedHistory"))
                }
            }
            Button(onClick={run{current->val result=auth.approvePrivateDeviceAccess(request.toString(),compared,value.checkpoint,current);current();view=result;compared="";historyConfirmed=false;val saved=auth.pendingPrivateDeviceAccess();current();pending=saved}},enabled=!busy&&compared==value.fingerprint&&(value.checkpoint==null||historyConfirmed),modifier=Modifier.fillMaxWidth().heightIn(min=48.dp)){Text(text.getString("approve"))}
        }
        if(message.isNotEmpty())Text(message,style=MaterialTheme.typography.bodyMedium)
    }
}
