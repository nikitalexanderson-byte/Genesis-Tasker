package ru.genesis.calendar.security

import android.content.Context
import android.net.Uri
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import org.json.JSONArray
import org.json.JSONObject
import java.security.MessageDigest
import java.util.concurrent.atomic.AtomicReference
import ru.genesis.calendar.ui.NativeAdviceProductRuntime

/** Same bundled content model as web, backed only by native authenticated
 * ciphertext repositories. The isolated renderer never receives vault keys,
 * credentials, arbitrary endpoints, or a generic native storage capability. */
internal class E2eeNativeSharedLive(private val context:Context,private val account:E2eeProductAccount){
    private val mutex=Mutex();private val trust=E2eeSharedTrust(account);private val opened=mutableMapOf<String,Live>()
    private var aggregateSeed:JSONObject?=null
    private fun validatePersonal(value:JSONObject):JSONObject{
        E2eeKeys.exact(value,setOf("protocol","ownerId","views","requests","readFlags","watching")+(if(value.has("layouts"))setOf("layouts")else emptySet()));check(value.getInt("protocol")==1&&value.getString("ownerId")==account.ownerId&&value.getJSONArray("views").length()<=10000&&value.getJSONArray("requests").length()<=10000&&value.getJSONObject("readFlags").length()<=100000&&value.getJSONObject("watching").length()<=100000){"E2EE_SHARED_VIEW_INVALID"}
        if(value.has("layouts")){val layouts=value.getJSONObject("layouts");check(layouts.length()<=4096){"E2EE_SHARED_QUERY_TOO_LARGE"};for(space in layouts.keys()){E2eeKeys.technical(space);val ids=layouts.getJSONArray(space);check(ids.length()<=100){"INVALID_SHARED_UI_STATE"};val seen=mutableSetOf<String>();for(index in 0 until ids.length())check(seen.add(E2eeKeys.technical(ids.getString(index)))){"INVALID_SHARED_UI_STATE"}}}
        return JSONObject(value.toString())
    }
    private val aggregatePersonal by lazy{E2eeFeatureDocument(account,"workspace","personal-shared-views-live-v1",::validatePersonal,{aggregateSeed?.let{JSONObject(it.toString())}?:error("E2EE_PRIVATE_SEED_REQUIRED")},::current)}
    private val aggregateRuntime=NativeAdviceProductRuntime(context,"shared-aggregate")
    @Volatile var cachedPendingCount=0;private set
    private fun current(){account.requireOpen()}
    private inner class Live(val records:E2eeSharedRecords){
        val binding=records.domain
        val prefix="shared-request:"+E2eeEnvelope.encode(MessageDigest.getInstance("SHA-256").digest(binding.scopeId.toByteArray(Charsets.UTF_8)))+":"
        val runtime=NativeAdviceProductRuntime(context,"shared-product")
        private fun validateRequest(value:JSONObject):JSONObject{
            E2eeKeys.exact(value,setOf("protocol","scopeId","id","method","path","body","createdAt","edits","result","complete"));check(value.getInt("protocol")==1&&value.getString("scopeId")==binding.scopeId&&value.getString("method") in setOf("POST","PATCH","PUT","DELETE")&&value.getString("path").length<=2048&&value.get("complete") is Boolean){"E2EE_SHARED_REQUEST_INVALID"}
            E2eeKeys.technical(value.getString("id"));value.getJSONObject("body");java.time.Instant.parse(value.getString("createdAt"));if(!value.isNull("edits"))check(value.getJSONArray("edits").length() in 0..100){"E2EE_SHARED_REQUEST_INVALID"};if(!value.isNull("result"))value.getJSONObject("result");return JSONObject(value.toString())
        }
        fun request(id:String):E2eeDeviceDocument{E2eeKeys.technical(id);return E2eeDeviceDocument(account.device,prefix+id,::validateRequest,::current)}
        private val metadata=E2eeDeviceDocument(account.device,"shared-context:${binding.scopeId}",{value->E2eeKeys.exact(value,setOf("scopeId","context"));check(value.getString("scopeId")==binding.scopeId){"E2EE_SCOPE_BINDING_MISMATCH"};value.getJSONObject("context");value},::current)
        private val eventStore=E2eeDeviceDocument(account.device,"shared-events:${binding.scopeId}",{value->E2eeKeys.exact(value,setOf("scopeId","events"));check(value.getString("scopeId")==binding.scopeId&&value.getJSONArray("events").length()<=10000){"E2EE_SHARED_DOMAIN_INVALID"};value},::current)
        private fun readContext():JSONObject{
            val saved=metadata.load()
            if(account.offline)return saved?.value?.getJSONObject("context")?:error("E2EE_OFFLINE_CONTENT_UNAVAILABLE")
            val result=account.sharedScope(binding.scopeId,binding.scopeKind,binding.resourceId).client.readProductContext()
            current()
            E2eeKeys.exact(result,setOf("context","checkpointHash","directoryRevision"))
            val observed=result.getJSONObject("context")
            metadata.save(JSONObject().put("scopeId",binding.scopeId).put("context",observed),saved?.serial)
            return observed
        }
        private fun workspaceFields(payload:JSONObject,verifiedSpaceId:String?):Any{
            E2eeKeys.exact(payload,setOf("spaceId"))
            val spaceId=E2eeKeys.technical(payload.getString("spaceId"))
            check(binding.scopeKind=="project"&&spaceId==verifiedSpaceId){"E2EE_SCOPE_BINDING_MISMATCH"}
            val candidate=trustedResource("space",spaceId)?:return JSONObject.NULL
            val scopeId=candidate.getString("scopeId")
            try {
                account.openSharedScope(scopeId,"space",spaceId,candidate.getString("ownerId"),candidate.getJSONObject("authority"))
            } catch(error:IllegalStateException) {
                current()
                // The optional space fields require their own device grant.
                if(error.message!="E2EE_REVOKED_DEVICE")throw error
                return JSONObject.NULL
            }
            current()
            val workspace=opened.getOrPut(scopeId){Live(E2eeSharedRecords(context,account,scopeId,"space",spaceId))}.records
            val versions=workspace.product.versionsOfKind("custom-field",account.offline)
            current()
            return JSONObject().put("binding",JSONObject().put("scopeId",workspace.domain.scopeId)
                .put("kind","space").put("resourceId",spaceId)).put("versions",versions)
        }
        suspend fun execute(method:String,path:String,body:JSONObject,resumeId:String?=null):JSONObject{
            val heads=linkedMapOf<String,JSONObject>()
            val templateAudits=mutableMapOf<String,JSONObject>()
            val verifiedSpaceId=AtomicReference<String>()
            val templateRead=AtomicReference<E2eeScopeClient.TemplateReadBatch>()
            suspend fun call(name:String,payload:JSONObject):Any{current();return when(name){
                "context"->{
                    E2eeKeys.exact(payload,emptySet())
                    readContext().also{verifiedSpaceId.set(E2eeKeys.technical(it.getString("spaceId")))}
                }
                "workspaceFields"->workspaceFields(payload,verifiedSpaceId.get())
                "templateAccess"->{
                    E2eeKeys.exact(payload,emptySet())
                    check(!account.offline&&binding.scopeKind=="project"){"E2EE_ONLINE_REQUIRED"}
                    val response=account.sharedScope(binding.scopeId,binding.scopeKind,binding.resourceId).client.readProductTemplateAccess()
                    current();E2eeKeys.exact(response,setOf("templateAccess","checkpointHash","directoryRevision"))
                    response.getJSONObject("templateAccess")
                }
                "authorizeProtectedTemplateBatch"->{
                    E2eeKeys.exact(payload,setOf("templateIds","spaceId"))
                    check(!account.offline&&binding.scopeKind=="project"){"E2EE_ONLINE_REQUIRED"}
                    val spaceId=E2eeKeys.technical(payload.getString("spaceId"))
                    check(spaceId==verifiedSpaceId.get()){"E2EE_SCOPE_BINDING_MISMATCH"}
                    val ids=payload.getJSONArray("templateIds")
                    check(ids.length() in 1..10000){"E2EE_SHARED_DOMAIN_INVALID"}
                    val templateIds=(0 until ids.length()).map{at->ids.get(at) as? String?:error("E2EE_SHARED_DOMAIN_INVALID")}
                    val client=account.sharedScope(binding.scopeId,binding.scopeKind,binding.resourceId).client
                    templateRead.set(client.productTemplateReadBatch(binding.resourceId,spaceId,templateIds))
                    current();JSONObject().put("authorized",true)
                }
                "openProtectedTemplate"->{
                    val fields=setOf("templateId","spaceId","revision","record")
                    E2eeKeys.exact(payload,if(payload.has("eventId"))fields+"eventId" else fields)
                    check(!account.offline&&binding.scopeKind=="project"){"E2EE_ONLINE_REQUIRED"}
                    val spaceId=E2eeKeys.technical(payload.getString("spaceId"))
                    val batch=templateRead.get()?:error("E2EE_TEMPLATE_SOURCE_CONTEXT_MISMATCH")
                    check(spaceId==verifiedSpaceId.get()&&spaceId==batch.spaceId){"E2EE_SCOPE_BINDING_MISMATCH"}
                    val templateId=E2eeKeys.technical(payload.getString("templateId"))
                    val revision=E2eeCommands.integer(payload.get("revision"),1)
                    val eventId=if(payload.has("eventId"))E2eeKeys.technical(payload.getString("eventId"))else null
                    val reference=if(eventId==null){
                        val head=heads["template:$templateId"]?:error("E2EE_PRODUCT_ENTITY_MISSING")
                        check(head.get("kind")=="template"&&!head.getBoolean("deleted")&&head.getLong("revision")==revision){
                            "E2EE_TEMPLATE_SOURCE_CONTEXT_MISMATCH"
                        }
                        val stored=head.getJSONObject("body").getJSONObject("record")
                        check(stored.get("space_id")==spaceId&&stored.get("project_id")==binding.resourceId){"E2EE_SCOPE_BINDING_MISMATCH"}
                        JSONObject(stored.getString("manifest_json"))
                    }else{
                        val stored=templateAudits[eventId]?:error("E2EE_PRODUCT_ENTITY_MISSING")
                        check(stored.get("object_id")==templateId&&stored.get("project_id")==binding.resourceId){
                            "E2EE_TEMPLATE_SOURCE_CONTEXT_MISMATCH"
                        }
                        JSONObject(stored.getString("details_json"))
                    }
                    check(E2eeProductJson.same(reference,payload.getJSONObject("record"))){"E2EE_TEMPLATE_SOURCE_CONTEXT_MISMATCH"}
                    val client=account.sharedScope(binding.scopeId,binding.scopeKind,binding.resourceId).client
                    val opened=client.openProductProtectedTemplate(batch,templateId,revision,reference,eventId)
                    current();opened?:JSONObject.NULL
                }
                "heads"->{E2eeKeys.exact(payload,emptySet());check(heads.isEmpty()){"E2EE_PRODUCT_INDEX_INVALID"};val (rows,bootstrapTaskIds)=records.product.versionSnapshot(account.offline);val ids=JSONArray();for(at in 0 until rows.length()){val row=rows.getJSONObject(at);val id=row.getString("entityId");check(heads.put(id,row)==null){"E2EE_PRODUCT_INDEX_INVALID"};ids.put(JSONObject().put("entityId",id).put("bootstrapTask",id in bootstrapTaskIds))};ids}
                "version"->{E2eeKeys.exact(payload,setOf("entityId"));JSONObject((heads[payload.getString("entityId")]?:error("E2EE_PRODUCT_ENTITY_MISSING")).toString())}
                "localVersions"->{E2eeKeys.exact(payload,emptySet());records.product.localVersions()}
                "history"->{E2eeKeys.exact(payload,setOf("entityId","before"));check(!account.offline){"E2EE_ONLINE_REQUIRED"};records.product.history(payload.getString("entityId"),E2eeCommands.integer(payload.get("before"),1))}
                "sourceTable"->{
                    E2eeKeys.exact(payload,setOf("table"))
                    val table=payload.getString("table")
                    check(table in setOf("shared_audit_events","shared_mindmap_versions","shared_project_workflow_versions","shared_data_import_records","shared_automation_runs")){"E2EE_SOURCE_PATH_FORBIDDEN"}
                    val rows=records.sourceTable(table)
                    if(table=="shared_audit_events"){
                        check(rows.length()<=10000){"E2EE_SHARED_QUERY_TOO_LARGE"}
                        templateAudits.clear()
                        for(at in 0 until rows.length()){
                            val row=rows.getJSONObject(at)
                            if(row.getString("action").startsWith("template."))
                                check(templateAudits.put(row.getString("id"),row)==null){"E2EE_SHARED_DOMAIN_INVALID"}
                        }
                    }
                    rows
                }
                "eventLoad"->{E2eeKeys.exact(payload,emptySet());eventStore.load()?.value?.getJSONArray("events")?:JSONObject.NULL}
                "eventSave"->{E2eeKeys.exact(payload,setOf("events"));val old=eventStore.load();eventStore.save(JSONObject().put("scopeId",binding.scopeId).put("events",payload.getJSONArray("events")),old?.serial);JSONObject().put("saved",true)}
                "completionProposals"->{E2eeKeys.exact(payload,emptySet());records.product.completionProposals()}
                "approvalPreview"->{E2eeKeys.exact(payload,setOf("entityId"));check(!account.offline){"E2EE_ONLINE_REQUIRED"};records.product.approvalPreview(payload.getString("entityId"))}
                "approve"->{E2eeKeys.exact(payload,setOf("review","intentId"));check(!account.offline){"E2EE_ONLINE_REQUIRED"};records.product.approve(payload.getJSONObject("review"),payload.getString("intentId"))}
                "stageFile"->{
                    E2eeKeys.exact(payload,setOf("reference","data"));val reference=payload.getJSONObject("reference");E2eeKeys.exact(reference,setOf("objectId","size","filename","mediaType"));val size=E2eeCommands.integer(reference.get("size"),1);check(size<=10*1024*1024){"TASK_FILES_TOO_LARGE"}
                    val bytes=E2eeEnvelope.decode(payload.getString("data"),size.toInt());val client=account.sharedScope(binding.scopeId,binding.scopeKind,binding.resourceId).client;val queue=E2eeEditorQueue(account.device,client,binding.scopeId,"attachment",reference.getString("objectId"));val saved=queue.load()
                    try{if(saved!=null)check(saved.remoteRevision<=1&&saved.bytes.contentEquals(bytes)&&saved.filename==reference.getString("filename")&&saved.mediaType==reference.getString("mediaType")){"E2EE_IDEMPOTENCY_CONFLICT"}
                        else queue.stage(bytes,null,0,reference.getString("filename"),reference.getString("mediaType"));current()
                        if(!account.offline){queue.flush();current();check(client.objectReference("attachment",reference.getString("objectId")).getLong("revision")==1L){"E2EE_PRIVATE_FILE_IMMUTABLE"}}
                    }finally{bytes.fill(0);saved?.bytes?.fill(0)};JSONObject().put("staged",true)
                }
                "readFile"->{
                    E2eeKeys.exact(payload,setOf("reference"));val reference=payload.getJSONObject("reference");E2eeKeys.exact(reference,setOf("objectId","size","filename","mediaType"));val client=account.sharedScope(binding.scopeId,binding.scopeKind,binding.resourceId).client
                    if(account.offline){val saved=E2eeEditorQueue(account.device,client,binding.scopeId,"attachment",reference.getString("objectId")).load()?:error("E2EE_OFFLINE_CONTENT_UNAVAILABLE")
                        try{JSONObject().put("data",E2eeEnvelope.encode(saved.bytes)).put("size",saved.bytes.size).put("filename",saved.filename).put("mediaType",saved.mediaType)}finally{saved.bytes.fill(0)}}
                    else{val file=client.read("attachment",reference.getString("objectId"))?:error("E2EE_PRIVATE_FILE_UNAVAILABLE");try{current();JSONObject().put("data",E2eeEnvelope.encode(file.bytes)).put("size",file.bytes.size).put("filename",file.filename).put("mediaType",file.mediaType)}finally{file.bytes.fill(0)}}
                }
                "stage"->{E2eeKeys.exact(payload,setOf("edits","intentId"));records.product.stage(payload.getJSONArray("edits"),payload.getString("intentId"))}
                "flush"->{E2eeKeys.exact(payload,setOf("intentId"));records.flush(payload.getString("intentId"))}
                "invitationService"->{E2eeKeys.exact(payload,setOf("plan"));val plan=payload.getJSONObject("plan");E2eeKeys.exact(plan,setOf("action","payload","intentId","ids"));val action=plan.getString("action");check(!account.offline&&action in setOf("shared-invitations-issue","shared-invitation-revoke")){"E2EE_ONLINE_REQUIRED"};val ids=plan.getJSONArray("ids");check(ids.length() in 1..20){"E2EE_INVALID_LIMIT"};val client=account.sharedScope(binding.scopeId,binding.scopeKind,binding.resourceId).client
                    val result=client.executeService(action,plan.getJSONObject("payload"),plan.getString("intentId"));current();val state=client.readInvitationState((0 until ids.length()).map{E2eeKeys.technical(ids.getString(it))});current();JSONObject().put("result",result).put("state",state)}
                "membershipView"->{E2eeKeys.exact(payload,setOf("userId","desired"));check(binding.scopeKind=="space"&&!account.offline){"E2EE_ONLINE_REQUIRED"};E2eeNativeMembershipOperations(context,account,::current).execute("access",JSONObject().put("spaceId",binding.resourceId).put("userId",payload.get("userId")).put("desired",payload.get("desired")))}
                "membership"->{E2eeKeys.exact(payload,setOf("operation","intentId","expectedFingerprint"));check(!account.offline){"E2EE_ONLINE_REQUIRED"};val id=E2eeKeys.technical(payload.getString("intentId"));val operations=E2eeNativeMembershipOperations(context,account,::current)
                    val saved=try{operations.execute("inspect",JSONObject().put("id",id)).getJSONObject("state")}catch(error:Exception){if(error.message!="E2EE_MEMBERSHIP_OPERATION_REQUIRED")throw error;null}
                    if(saved!=null){check(E2eeProductJson.same(saved.get("operation"),payload.get("operation"))){"E2EE_IDEMPOTENCY_CONFLICT"}}
                    else operations.execute("create",JSONObject().put("id",id).put("operation",payload.get("operation")));current()
                    if(payload.getJSONObject("operation").get("kind")=="project-grants"){operations.execute("checkAccess",JSONObject().put("id",id).put("fingerprint",payload.get("expectedFingerprint")));current()}else check(payload.isNull("expectedFingerprint")){"E2EE_MEMBERSHIP_OPERATION_INVALID"}
                    val auth=ru.genesis.calendar.auth.AuthController.get(context);val result=auth.completedPrivateMembershipOperation(id);current()
                    result?:JSONObject().put("membershipReviewRequired",true).put("intentId",operations.execute("follow",JSONObject().put("id",id)).getJSONObject("state").getString("intentId"))
                }
                "requestLoad"->{E2eeKeys.exact(payload,setOf("id"));request(payload.getString("id")).load()?.let{JSONObject().put("value",it.value).put("serial",it.serial)}?:JSONObject.NULL}
                "requestSave"->{E2eeKeys.exact(payload,setOf("document","expected"));val document=validateRequest(payload.getJSONObject("document"));val expected=if(payload.isNull("expected"))null else E2eeCommands.integer(payload.get("expected"),1);request(document.getString("id")).save(document,expected).serial}
                else->error("E2EE_SHARED_REQUEST_INVALID")
            }.also{current()}}
            return runtime.execute(JSONObject().put("protocol",1).put("mode","shared-product-v1").put("binding",JSONObject().put("scopeId",binding.scopeId).put("kind",binding.scopeKind).put("resourceId",binding.resourceId))
                .put("actorId",account.ownerId).put("online",!account.offline).put("method",method).put("path",path).put("body",body).put("resumeId",resumeId?:JSONObject.NULL),::current,::call,
                waitForSignedReads = !account.offline && method == "GET" && resumeId == null).also{current()}
        }
    }
    private fun bindings(navigation:Boolean=false):List<JSONObject>{val rows=trust.list();current();val scopes=(0 until rows.length()).map{rows.getJSONObject(it)}
        if(!account.offline){val current=account.scopeSummaries();val known=(0 until current.length()).map{current.getJSONObject(it)}.filter{it.getString("kind")!="personal"}
            if(navigation)return scopes.filter{pin->known.any{row->row.getString("state")=="active" && row.get("scopeId")==pin.get("scopeId") && row.get("kind")==pin.get("kind") && row.get("resourceId")==pin.get("resourceId")}}
            check(known.all{scope->scope.getString("state")=="active"&&scopes.any{it.get("scopeId")==scope.get("scopeId")&&it.get("kind")==scope.get("kind")&&it.get("resourceId")==scope.get("resourceId")}}){"E2EE_SHARED_FINGERPRINT_REQUIRED"}
            check(scopes.all{scope->known.any{it.get("scopeId")==scope.get("scopeId")}}){"E2EE_SHARED_SCOPE_REVALIDATION_REQUIRED"}}
        return scopes
    }
    private fun trustedResource(kind:String,resourceId:String):JSONObject?{
        val rows=trust.list();current()
        val candidates=(0 until rows.length()).map{rows.getJSONObject(it)}.filter{it.getString("kind")==kind&&it.getString("resourceId")==resourceId}
        check(candidates.size<=1){"E2EE_SHARED_FINGERPRINT_REQUIRED"}
        return candidates.singleOrNull()
    }
    private fun openTrusted(candidate:JSONObject):Live{
        val id=candidate.getString("scopeId");val kind=candidate.getString("kind");val resourceId=candidate.getString("resourceId")
        trust.open(id);current();return opened.getOrPut(id){Live(E2eeSharedRecords(context,account,id,kind,resourceId))}
    }
    private fun open(kind:String,resourceId:String):Live=
        openTrusted(trustedResource(kind,resourceId)?:error("E2EE_SHARED_FINGERPRINT_REQUIRED"))
    private suspend fun navigationSnapshot(binding: JSONObject): JSONObject? {
        return try {
            open(binding.getString("kind"), binding.getString("resourceId")).execute("GET", "", JSONObject())
        } catch (error: IllegalStateException) {
            current()
            if (error.message != "E2EE_REVOKED_DEVICE") throw error
            null
        }
    }
    private val bulkRuntime=NativeAdviceProductRuntime(context,"shared-bulk")
    private fun bulkDocument(id:String):E2eeDeviceDocument{E2eeKeys.technical(id);return E2eeDeviceDocument(account.device,"shared-bulk-private:$id",{value->E2eeKeys.exact(value,setOf("format","ownerId","id","input","createdAt","expiresAt","planned","state","items","errorCode"));check(value.get("format")=="genesis-private-bulk-v1"&&value.get("ownerId")==account.ownerId&&value.get("id")==id&&value.get("planned") is Boolean&&value.getJSONArray("items").length()<=100000){"E2EE_PRIVATE_BULK_INVALID"};JSONObject(value.toString())},::current)}
    private fun transferDocument(id:String):E2eeDeviceDocument{E2eeKeys.technical(id);return E2eeDeviceDocument(account.device,"shared-transfer-private:$id",{value->E2eePrivateTransferValues.validate(context,value,account.ownerId,id)},::current)}
    private suspend fun bulk(method:String,path:String,input:JSONObject):JSONObject{
        suspend fun call(name:String,payload:JSONObject):Any{current();return when(name){
            "transferLoad"->{E2eeKeys.exact(payload,setOf("id"));transferDocument(payload.getString("id")).load()?.let{JSONObject().put("value",it.value).put("serial",it.serial)}?:JSONObject.NULL}
            "transferSave"->{E2eeKeys.exact(payload,setOf("document","expected"));val value=payload.getJSONObject("document");transferDocument(value.getJSONObject("input").getString("requestId")).save(value,if(payload.isNull("expected"))null else payload.getLong("expected")).serial}
            "copyTransferFile"->{E2eeKeys.exact(payload,setOf("sourceProjectId","destinationProjectId","source","destination"));check(!account.offline){"E2EE_ONLINE_REQUIRED"};val source=payload.getJSONObject("source");val target=payload.getJSONObject("destination");for(ref in listOf(source,target))E2eeKeys.exact(ref,setOf("objectId","size","filename","mediaType"));val fromLive=open("project",payload.getString("sourceProjectId"));val toLive=open("project",payload.getString("destinationProjectId"));current();val from=account.sharedScope(fromLive.binding.scopeId,"project",fromLive.binding.resourceId).client;val to=account.sharedScope(toLive.binding.scopeId,"project",toLive.binding.resourceId).client
                check(from.objectReference("attachment",source.getString("objectId")).getLong("revision")==1L){"E2EE_PRIVATE_FILE_IMMUTABLE"};val file=from.read("attachment",source.getString("objectId"))?:error("E2EE_PRIVATE_FILE_UNAVAILABLE");val queue=E2eeEditorQueue(account.device,to,toLive.binding.scopeId,"attachment",target.getString("objectId"));val saved=queue.load()
                try{current();check(file.bytes.size.toLong()==source.getLong("size")&&file.filename==source.getString("filename")&&file.mediaType==source.getString("mediaType")&&listOf("size","filename","mediaType").all{source.get(it)==target.get(it)}){"E2EE_PRIVATE_FILE_CORRUPT"};if(saved!=null)check(saved.remoteRevision<=1&&saved.bytes.contentEquals(file.bytes)&&saved.filename==file.filename&&saved.mediaType==file.mediaType){"E2EE_IDEMPOTENCY_CONFLICT"}else queue.stage(file.bytes,null,0,file.filename,file.mediaType);current();queue.flush();current();val readback=to.read("attachment",target.getString("objectId"))?:error("E2EE_TRANSFER_READBACK_CHANGED");try{current();check(to.objectReference("attachment",target.getString("objectId")).getLong("revision")==1L&&readback.bytes.contentEquals(file.bytes)&&readback.filename==file.filename&&readback.mediaType==file.mediaType){"E2EE_TRANSFER_READBACK_CHANGED"}}finally{readback.bytes.fill(0)}}finally{file.bytes.fill(0);saved?.bytes?.fill(0)};JSONObject().put("verified",true)}
            "load"->{E2eeKeys.exact(payload,setOf("id"));bulkDocument(payload.getString("id")).load()?.let{JSONObject().put("value",it.value).put("serial",it.serial)}?:JSONObject.NULL}
            "save"->{E2eeKeys.exact(payload,setOf("document","expected"));val value=payload.getJSONObject("document");bulkDocument(value.getString("id")).save(value,if(payload.isNull("expected"))null else payload.getLong("expected")).serial}
            "list"->{E2eeKeys.exact(payload,emptySet());JSONArray(account.device.vault.listLocal("draft","shared-bulk-private:").map{it.removePrefix("shared-bulk-private:")})}
            "projects"->{E2eeKeys.exact(payload,emptySet());val all=JSONArray();for(scope in bindings())if(scope.getString("kind")=="project"){val value=open("project",scope.getString("resourceId")).execute("GET","",JSONObject());current();all.put(JSONObject().put("project",value.get("project")).put("tasks",value.get("tasks")).put("statuses",value.get("statuses")))};all}
            "query"->{E2eeKeys.exact(payload,setOf("filter","sort","cursor"));aggregate("GET","/shared/tasks?filter="+Uri.encode(payload.getJSONObject("filter").toString())+"&sort="+Uri.encode(payload.getString("sort"))+(if(payload.isNull("cursor"))""else"&cursor="+Uri.encode(payload.getString("cursor"))),JSONObject())}
            "request"->{E2eeKeys.exact(payload,setOf("projectId","method","path","body"));open("project",payload.getString("projectId")).execute(payload.getString("method"),payload.getString("path"),payload.getJSONObject("body"))}
            else->error("E2EE_PRIVATE_BULK_INVALID")}}
        return bulkRuntime.execute(JSONObject().put("protocol",1).put("mode","shared-bulk-v1").put("ownerId",account.ownerId).put("method",method).put("path",path).put("body",input),::current,::call)
    }
    private suspend fun aggregate(method:String,path:String,body:JSONObject,ordinaryPage:((String,String,Int)->JSONObject?)?=null):JSONObject{
        suspend fun call(name:String,payload:JSONObject):Any{current();return when(name){
            "bindings"->{E2eeKeys.exact(payload,emptySet());val result=JSONArray();for(row in bindings())result.put(JSONObject().put("scopeId",row.get("scopeId")).put("kind",row.get("kind")).put("resourceId",row.get("resourceId")));result}
            "scopedRequest"->{E2eeKeys.exact(payload,setOf("binding","method","path","body"));val binding=payload.getJSONObject("binding");E2eeKeys.exact(binding,setOf("scopeId","kind","resourceId"));val live=open(binding.getString("kind"),binding.getString("resourceId"));check(live.binding.scopeId==binding.getString("scopeId")){"E2EE_SCOPE_BINDING_MISMATCH"};live.execute(payload.getString("method"),payload.getString("path"),payload.getJSONObject("body"))}
            "visibleBindings"->{
                E2eeKeys.exact(payload,emptySet());val pins=trust.list();val verified=if(account.offline)emptyList()else bindings(true)
                val available=JSONArray();val pinned=JSONArray()
                for(i in 0 until pins.length()){
                    val pin=pins.getJSONObject(i)
                    val row=JSONObject().put("scopeId",pin.get("scopeId")).put("kind",pin.get("kind")).put("resourceId",pin.get("resourceId"))
                    pinned.put(row)
                    if(!account.offline&&verified.none{it.get("scopeId")==pin.get("scopeId")})continue
                    try{if(!account.offline)trust.open(pin.getString("scopeId"));current();available.put(row)}
                    catch(error:Exception){current();if(error.message!="E2EE_REVOKED_DEVICE")throw error}
                }
                JSONObject().put("available",available).put("pinned",pinned)
            }
            "ordinaryPage"->{E2eeKeys.exact(payload,setOf("collection","resource","page"))
                ordinaryPage?.invoke(payload.getString("collection"),payload.getString("resource"),payload.getInt("page"))?:JSONObject.NULL}
            "personalRead"->{E2eeKeys.exact(payload,if(payload.has("seed"))setOf("seed")else emptySet());if(payload.has("seed"))aggregateSeed=validatePersonal(payload.getJSONObject("seed"));try{aggregatePersonal.read()}finally{aggregateSeed=null}}
            "readHistorySeed"->{E2eeKeys.exact(payload,emptySet());check(!account.offline){"E2EE_ONLINE_REQUIRED"};account.client.sharedReadHistory()}
            "personalSeed"->{E2eeKeys.exact(payload,emptySet());check(!account.offline){"E2EE_ONLINE_REQUIRED"};val rows=E2eePrivateTableReader.read({id->val original=account.client.readMigrationOriginal("local-snapshot",id);current();E2eePrivateTableReader.Opened(original.bytes,original.revision)},"private-table:personal.local-work:shared_saved_views","personal.local-work","shared_saved_views",::current)
                JSONObject().put("format","genesis-private-table-v1").put("pathId","personal.local-work").put("table","shared_saved_views").put("rows",rows).put("execution","content-only")}
            "personalWrite"->{E2eeKeys.exact(payload,setOf("document"));aggregatePersonal.write(validatePersonal(payload.getJSONObject("document")))}
            "personalFlush"->{E2eeKeys.exact(payload,emptySet());aggregatePersonal.flush()}
            "layoutSeed"->{E2eeKeys.exact(payload,emptySet());check(!account.offline){"E2EE_OFFLINE_CONTENT_UNAVAILABLE"};E2eePrivateTableReader.read({id->val original=account.client.readMigrationOriginal("local-snapshot",id);current();E2eePrivateTableReader.Opened(original.bytes,original.revision)},"private-table:personal.local-work:shared_space_ui","personal.local-work","shared_space_ui",::current)}
            else->error("E2EE_SHARED_REQUEST_INVALID")
        }.also{current()}}
        return aggregateRuntime.execute(JSONObject().put("protocol",1).put("mode","shared-aggregate-v1").put("actorId",account.ownerId).put("method",method).put("path",path).put("body",body),::current,::call,
            waitForSignedReads = !account.offline && method == "GET")
    }
    private fun pendingLocked(projectId:String?=null):List<JSONObject>{
        val result=mutableListOf<JSONObject>()
        for(binding in bindings())if(projectId==null||binding.getString("kind")=="project"&&binding.getString("resourceId")==projectId){val live=open(binding.getString("kind"),binding.getString("resourceId"))
            for(key in account.device.vault.listLocal("draft",live.prefix)){val request=live.request(key.removePrefix(live.prefix)).load()?.value?:error("E2EE_SHARED_REQUEST_MISSING")
                if(!request.getBoolean("complete"))result+=JSONObject().put("scopeId",binding.get("scopeId")).put("scopeKind",binding.get("kind")).put("resourceId",binding.get("resourceId")).put("request",request)}}
        val known=bindings();for(key in account.device.vault.listLocal("draft","shared-transfer-private:")){
            val id=key.removePrefix("shared-transfer-private:");val transfer=transferDocument(id).load()?.value?:continue;val input=transfer.getJSONObject("input");if(transfer.getBoolean("complete")||projectId!=null&&input.getString("sourceProjectId")!=projectId)continue
            val binding=known.singleOrNull{it.get("kind")=="project"&&it.get("resourceId")==input.get("sourceProjectId")}?:error("E2EE_SHARED_SCOPE_REVALIDATION_REQUIRED")
            val request=JSONObject().put("protocol",1).put("scopeId",binding.get("scopeId")).put("id","transfer:$id").put("method","POST").put("path","tasks/${input.getString("rootTaskId")}/move")
                .put("body",JSONObject(input.toString())).put("createdAt",transfer.get("createdAt")).put("edits",JSONObject.NULL).put("result",JSONObject.NULL).put("complete",false)
            result+=JSONObject().put("scopeId",binding.get("scopeId")).put("scopeKind","project").put("resourceId",binding.get("resourceId")).put("request",request)
        };if(projectId==null)cachedPendingCount=result.size;return result
    }
    suspend fun pending(projectId:String?=null):List<JSONObject> = withContext(Dispatchers.IO){mutex.withLock{current();pendingLocked(projectId)}}
    suspend fun resume(id:String):JSONObject=withContext(Dispatchers.IO){mutex.withLock{current();val item=pendingLocked().singleOrNull{it.getJSONObject("request").getString("id")==id}?:error("E2EE_SHARED_REQUEST_MISSING")
        if(id.startsWith("transfer:"))bulk("POST","/shared/bulk/resume-transfer",JSONObject().put("id",id.removePrefix("transfer:"))).also{cachedPendingCount=(cachedPendingCount-1).coerceAtLeast(0)}
        else open(item.getString("scopeKind"),item.getString("resourceId")).execute("POST","",JSONObject(),id).also{if(!account.offline&&!it.optBoolean("membershipReviewRequired",false))cachedPendingCount=(cachedPendingCount-1).coerceAtLeast(0)}}}
    private var advancedAt=0L
    private suspend fun advanceLocked():Int{current();if(account.offline||android.os.SystemClock.elapsedRealtime()-advancedAt<30_000)return 0;advancedAt=android.os.SystemClock.elapsedRealtime();var changed=0
        for(binding in bindings()){current();if(binding.getString("kind")!="project")continue;val live=open("project",binding.getString("resourceId"))
            for(index in 0 until 5){val now=java.time.Instant.now().toString();val ready=live.execute("GET","execution/ready?now="+Uri.encode(now),JSONObject());current();val operation=if(ready.getBoolean("automation"))"automations/advance"else if(ready.getBoolean("series"))"series/advance"else break
                val result=live.execute("POST",operation,JSONObject().put("now",now));current();if(!result.getBoolean("advanced"))break;changed++}};return changed}
    suspend fun flush():Int=withContext(Dispatchers.IO){mutex.withLock{current();if(account.offline)return@withLock 0;var count=0
        for(item in pendingLocked()){val request=item.getJSONObject("request");val result=open(item.getString("scopeKind"),item.getString("resourceId")).execute("POST","",JSONObject(),request.getString("id"));current();if(!result.optBoolean("membershipReviewRequired",false)){count++;cachedPendingCount=(cachedPendingCount-1).coerceAtLeast(0)}};count+advanceLocked()}}
    suspend fun request(method:String,path:String,body:JSONObject?,ordinaryPage:((String,String,Int)->JSONObject?)?=null):JSONObject=withContext(Dispatchers.IO){mutex.withLock{
        current();val uri=Uri.parse(path);val parts=uri.pathSegments;check(parts.firstOrNull()=="shared"){"E2EE_SHARED_REQUEST_INVALID"};val query=uri.encodedQuery?.let{"?$it"}?:"";val input=body?.let{JSONObject(it.toString())}?:JSONObject()
        if(parts.getOrNull(1)=="bulk")return@withLock bulk(method,path,input)
        if(parts.getOrNull(1)=="invitations"){val recipient=E2eeInvitationRecipient(account,::current);if(method=="GET"&&parts.size==2)return@withLock JSONObject().put("invitations",recipient.list());if(method=="POST"&&parts.size==3){if(parts[2]=="accept"){E2eeKeys.exact(input,setOf("id"));return@withLock recipient.respond(E2eeKeys.technical(input.getString("id")),true)};E2eeKeys.exact(input,emptySet());return@withLock recipient.respond(E2eeKeys.technical(parts[2]),false)};error("E2EE_SHARED_OPERATION_REVIEW_REQUIRED")}
        if(method=="GET"&&(parts.size==4&&parts[1]=="spaces"&&parts[3]=="templates"||parts.size==3&&parts[1]=="templates"))
            return@withLock aggregate(method,path,input)
        if(parts.getOrNull(1) in setOf("views","overview","inbox","notifications")||parts.getOrNull(1)=="spaces"&&(parts.getOrNull(3)=="mindmaps"||parts.getOrNull(3)=="ui"&&parts.size==4)||parts.size==6&&parts[1]=="projects"&&parts[3]=="tasks"&&parts[5] in setOf("read","watch")||method=="GET"&&(parts.size==2&&parts[1]=="tasks"||parts.size==4&&parts[1]=="spaces"&&parts[3] in setOf("search","labels","project-categories")))return@withLock aggregate(method,path,input,ordinaryPage)
        if(method=="GET"&&parts.getOrNull(1)=="tasks"&&(parts.size==4&&parts[3]=="image"||parts.size==5&&parts[3]=="attachments")){
            for(binding in bindings())if(binding.getString("kind")=="project"){val live=open("project",binding.getString("resourceId"));val entities=live.records.index()
                if((0 until entities.length()).any{entities.getJSONObject(it).let{row->row.getString("entityId")=="task:${parts[2]}"&&row.getString("kind")=="task"&&!row.getBoolean("deleted")}})
                    return@withLock live.execute("GET","tasks/"+parts.drop(2).joinToString("/"),JSONObject())}
            error("E2EE_PRODUCT_ENTITY_MISSING")
        }
        if(parts.size>=3&&parts[1] in setOf("projects","spaces")){
            val kind=if(parts[1]=="projects")"project"else"space";val id=E2eeKeys.technical(parts[2])
            if(method=="GET"&&kind=="space"&&parts.size==4&&parts[3]=="custom-fields"){
                val projectId=uri.getQueryParameter("projectId")
                if(projectId!=null)return@withLock open("project",E2eeKeys.technical(projectId)).execute("GET",
                    "custom-fields?spaceId="+Uri.encode(id)+"&archived="+(uri.getQueryParameter("archived")=="true"),input)
            }
            if(method=="POST"&&kind=="project"&&parts.size==6&&parts[3]=="tasks"&&parts[5]=="move"&&input.optString("destinationProjectId")!=id)
                return@withLock bulk("POST","/shared/bulk/transfer-task",JSONObject().put("projectId",id).put("taskId",parts[4]).put("input",JSONObject(input.toString())))
            if(method=="GET"&&kind=="space"&&parts.size==4&&parts[3] in setOf("projects","archived-projects")){
                val projects=JSONArray();for(scope in bindings(true))if(scope.getString("kind")=="project"){val result=navigationSnapshot(scope)?.getJSONObject("project")?:continue
                    if(result.getString("spaceId")==id&&(!result.isNull("archivedAt"))==(parts[3]=="archived-projects"))projects.put(result)}
                return@withLock JSONObject().put("projects",projects)
            }
            return@withLock open(kind,id).execute(method,parts.drop(3).joinToString("/")+query,input)
        }
        if(method=="GET"&&parts.size==2&&parts[1]=="spaces"){val result=JSONArray();for(scope in bindings(true))if(scope.getString("kind")=="space"){
            val snapshot=navigationSnapshot(scope)?:continue
            result.put(snapshot.getJSONObject("space"))
        };return@withLock JSONObject().put("spaces",result)}
        if(method=="GET"&&parts.size==2&&parts[1]=="task-lists"){val result=JSONArray();for(scope in bindings(true))if(scope.getString("kind")=="project"){
            val snapshot=navigationSnapshot(scope)?:continue
            val project=snapshot.getJSONObject("project");val statuses=snapshot.getJSONArray("statuses");val tasks=snapshot.getJSONArray("tasks")
            for(at in 0 until statuses.length()){val row=JSONObject(statuses.getJSONObject(at).toString());val selected=(0 until tasks.length()).map{tasks.getJSONObject(it)}.filter{it.get("statusId")==row.get("id")}
                result.put(row.put("projectId",scope.get("resourceId")).put("projectTitle",project.get("title")).put("spaceId",project.get("spaceId")).put("role",project.get("role")).put("taskCount",selected.size).put("openCount",selected.count{it.isNull("completedAt")}))}}
            return@withLock JSONObject().put("lists",result)}
        error("E2EE_SHARED_OPERATION_REVIEW_REQUIRED")
    }}
    override fun toString()="E2eeNativeSharedLive([redacted])"
}
