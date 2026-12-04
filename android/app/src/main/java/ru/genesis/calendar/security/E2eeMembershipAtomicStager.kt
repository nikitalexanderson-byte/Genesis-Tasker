package ru.genesis.calendar.security

import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import org.json.JSONArray
import org.json.JSONObject

/** Account-scoped durable staging, matching MembershipAtomicStager. Every page
 * is persisted/read back before HTTP; retries retain their signed request.
 * No ACL/product application, rotation, key generation or receipt replay. */
internal class E2eeMembershipAtomicStager(private val device:UnlockedE2eeDevice,private val personal:E2eeScopeClient,
    private val transport:E2eeMembershipTransport,private val current:()->Unit){
    private val mutex=Mutex()
    private class Stored(val value:JSONObject,val serial:Long)
    private fun same(a:Any,b:Any)=E2eeProductJson.same(a,b)
    private fun read(id:String):Stored? {
        current();val row=device.vault.read("outbox",id);if(row==null){current();return null}
        return try{current();Stored(E2eeFileManifestJson.readPrivateDocument(row.bytes),row.serial)}finally{row.bytes.fill(0)}
    }
    private fun save(id:String,value:JSONObject,expected:Long?):Long {
        current();val bytes=value.toString().toByteArray(Charsets.UTF_8)
        try{check(bytes.size<=6*1024*1024){"E2EE_MEMBERSHIP_PAGE_TOO_LARGE"};device.vault.write(listOf(UnlockedE2eeVault.Write("outbox",id,bytes,expected)),current)}finally{bytes.fill(0)}
        current();val serial=(expected?:0)+1;val back=read(id);check(back!=null&&back.serial==serial&&same(back.value,value)){"E2EE_MEMBERSHIP_LOCAL_WRITE_FAILED"};return serial
    }
    private fun load(intent:String):Stored {
        val row=read(E2eeMembershipAtomicContract.localId(device.ownerId,intent))?:error("E2EE_MEMBERSHIP_PLAN_REQUIRED")
        val state=E2eeMembershipAtomicContract.localState(row.value,device.ownerId);check(state.getJSONObject("plan").get("intentId")==intent){"E2EE_CORRUPT_OUTBOX"};return Stored(state,row.serial)
    }
    private fun request(action:String,input:JSONObject):JSONObject {
        val payload=E2eeMembershipAtomicContract.stagingPayload(action,input);val id=E2eeMembershipAtomicContract.requestId(device.ownerId,action,payload)
        var prior=read(id)
        if(prior==null){
            current();personal.refresh();current();val packet=personal.authorizeMembershipAtomic(action,payload);current()
            val value=JSONObject().put("format","genesis-membership-stage-request-v2").put("ownerId",device.ownerId).put("action",action).put("payload",payload).put("packet",packet)
            E2eeMembershipAtomicContract.localRequest(value,device.ownerId);check(packet.getJSONObject("command").get("deviceId")==device.deviceId){"E2EE_CORRUPT_OUTBOX"}
            save(id,value,null);prior=read(id)
        }
        check(prior?.serial==1L){"E2EE_CORRUPT_OUTBOX"};val value=E2eeMembershipAtomicContract.localRequest(prior?.value?:error("E2EE_MEMBERSHIP_LOCAL_WRITE_FAILED"),device.ownerId)
        check(value.get("action")==action&&same(value.getJSONObject("payload"),payload)&&value.getJSONObject("packet").getJSONObject("command").get("deviceId")==device.deviceId){"E2EE_CORRUPT_OUTBOX"}
        return JSONObject(value.getJSONObject("packet").toString())
    }
    private fun page(state:JSONObject,index:Int):JSONObject {
        val id=E2eeMembershipAtomicContract.pageId(device.ownerId,state.getJSONObject("plan").getString("intentId"),index)
        val row=read(id)?:error("E2EE_MEMBERSHIP_LOCAL_PAGE_REQUIRED");check(row.serial==1L){"E2EE_CORRUPT_OUTBOX"}
        return E2eeMembershipAtomicContract.localPageMatches(state,row.value).getJSONObject("page")
    }
    private fun staging(intent:String,hash:String){val state=load(intent).value;check(state.get("planHash")==hash){"E2EE_IDEMPOTENCY_CONFLICT"};check(!state.getBoolean("cancelRequested")){"E2EE_MEMBERSHIP_CANCELLED"};check(state.getBoolean("ready")){"E2EE_MEMBERSHIP_LOCAL_PAGE_REQUIRED"}}
    suspend fun create(input:JSONObject,inputPages:JSONArray):String {
        current();val plan=E2eeMembershipAtomicContract.plan(input);val hash=E2eeMembershipAtomicContract.digest(plan);val intent=plan.getString("intentId");val refs=plan.getJSONArray("pages")
        check(plan.get("actorId")==device.ownerId&&inputPages.length()==refs.length()){"E2EE_MEMBERSHIP_ATOMIC_INVALID"}
        // Do not retain a caller-owned mutable JSON container across a suspend.
        val pages=JSONArray(inputPages.toString());for(at in 0 until pages.length())check(same(E2eeMembershipAtomicContract.pageRef(at,pages.getJSONObject(at)),refs.getJSONObject(at))){"E2EE_MEMBERSHIP_ATOMIC_INVALID"}
        return withContext(Dispatchers.IO){mutex.withLock{
        val id=E2eeMembershipAtomicContract.localId(device.ownerId,intent);val existing=read(id);var row:Stored
        if(existing!=null){row=load(intent);check(row.value.get("planHash")==hash){"E2EE_IDEMPOTENCY_CONFLICT"}}
        else{val state=JSONObject().put("format","genesis-membership-local-stage-v2").put("ownerId",device.ownerId).put("plan",plan).put("planHash",hash).put("ready",false).put("cancelRequested",false).put("cancelled",false);row=Stored(state,save(id,state,null))}
        check(!row.value.getBoolean("cancelRequested")){"E2EE_MEMBERSHIP_CANCELLED"}
        for(at in 0 until pages.length()){
            val key=E2eeMembershipAtomicContract.pageId(device.ownerId,intent,at);val value=JSONObject().put("format","genesis-membership-local-page-v2").put("ownerId",device.ownerId).put("intentId",intent).put("planHash",hash).put("index",at).put("page",pages.getJSONObject(at))
            val old=read(key);if(old!=null)check(old.serial==1L&&same(old.value,value)){"E2EE_IDEMPOTENCY_CONFLICT"}else save(key,value,null)
        }
        if(!row.value.getBoolean("ready"))save(id,JSONObject(row.value.toString()).put("ready",true),row.serial)
        intent
    }}}
    suspend fun stagePlan(intent:String):JSONObject=withContext(Dispatchers.IO){mutex.withLock{stagePlanLocked(intent)}}
    suspend fun reviewAuthorization(intent:String):JSONObject=withContext(Dispatchers.IO){mutex.withLock{
        val state=load(intent).value;val hash=state.getString("planHash");staging(intent,hash);request("membership-atomic-begin",JSONObject().put("intentId",intent).put("planHash",hash))
    }}
    private fun anchors(state:JSONObject,plan:JSONObject):Map<String,JSONObject> {
        val anchors=mutableMapOf<String,JSONObject>()
        for(index in 0 until plan.getJSONArray("pages").length()){
            val page=page(state,index);if(page.get("kind")=="anchors"){val rows=page.getJSONArray("items");for(at in 0 until rows.length()){val row=rows.getJSONObject(at);check(anchors.put(row.getString("scopeId"),row)==null){"E2EE_MEMBERSHIP_ATOMIC_INVALID"}}}
        }
        val scopes=plan.getJSONArray("scopeIds");check(anchors.size==scopes.length()&&(0 until scopes.length()).all{anchors.containsKey(scopes.getString(it))}){"E2EE_MEMBERSHIP_ATOMIC_INVALID"}
        return anchors
    }
    suspend fun previewPage(intent:String,after:Int=0,includeTemplateChanges:Boolean=false):JSONObject=
        preview(intent,after,if(includeTemplateChanges)"scope-plans" else null)
    suspend fun templatePreviewPage(intent:String,after:Int=0,rosterChangesHash:String?=null):JSONObject=
        preview(intent,after,true,rosterChangesHash)
    private suspend fun preview(intent:String,after:Int,mode:Any?,rosterChangesHash:String?=null):JSONObject=withContext(Dispatchers.IO){mutex.withLock{
        val templateReview=mode==true
        val limit=if(templateReview)10000 else 5001
        check(after in 0..limit){"E2EE_MEMBERSHIP_ATOMIC_INVALID"}
        val state=load(intent).value
        val hash=state.getString("planHash")
        val plan=state.getJSONObject("plan")
        check(templateReview||after<=plan.getJSONArray("scopeIds").length()){"E2EE_MEMBERSHIP_ATOMIC_INVALID"}
        staging(intent,hash)
        val anchors=anchors(state,plan)
        if(after==0)stagePlanLocked(intent)
        previewPageLocked(plan,hash,anchors,after,mode,rosterChangesHash)
    }}
    private fun previewPageLocked(plan:JSONObject,hash:String,anchors:Map<String,JSONObject>,
        after:Int,mode:Any?,rosterChangesHash:String?):JSONObject {
        val intent=plan.getString("intentId")
        staging(intent,hash)
        val payload=JSONObject().put("intentId",intent).put("planHash",hash).put("after",after)
        if(mode!=null)payload.put("templateReview",mode)
        if(rosterChangesHash!=null)payload.put("rosterChangesHash",rosterChangesHash)
        val authorization=request("membership-atomic-preview",payload)
        staging(intent,hash)
        val response=transport.membershipAtomicPreview(payload.put("authorization",authorization))
        current()
        return if(mode==true)E2eeMembershipAtomicPreview.templatePage(response,plan,hash,after,anchors,rosterChangesHash)
        else E2eeMembershipAtomicPreview.page(response,plan,hash,after,anchors)
    }
    suspend fun templatePreview(intent:String):JSONObject=withContext(Dispatchers.IO){mutex.withLock{
        val state=load(intent).value
        val hash=state.getString("planHash")
        val plan=state.getJSONObject("plan")
        staging(intent,hash)
        val anchors=anchors(state,plan)
        stagePlanLocked(intent)
        var page=previewPageLocked(plan,hash,anchors,0,true,null)
        val rosterChangesHash=page.getString("rosterChangesHash")
        val templates=JSONArray()
        while(true){
            val rows=page.getJSONArray("templatePlans")
            for(index in 0 until rows.length())templates.put(rows.getJSONObject(index))
            if(page.isNull("next"))break
            page=previewPageLocked(plan,hash,anchors,page.getInt("next"),true,rosterChangesHash)
        }
        E2eeMembershipAtomicPreview.requireCompleteTemplateRosterChanges(templates,rosterChangesHash)
        JSONObject().put("intentId",intent).put("planHash",hash).put("changeHash",page.getString("changeHash"))
            .put("rosterChangesHash",rosterChangesHash).put("templatePlans",templates)
    }}
    suspend fun templateLibraryPreview(intent:String,input:JSONObject,rosterChangesHash:String):JSONObject {
        val template=JSONObject(input.toString())
        return withContext(Dispatchers.IO){mutex.withLock{
            val state=load(intent).value
            val hash=state.getString("planHash")
            staging(intent,hash)
            val payload=JSONObject().put("intentId",intent).put("planHash",hash).put("after",0)
                .put("templateReview","library-scope").put("templateId",template.get("templateId")).put("rosterChangesHash",rosterChangesHash)
            val authorization=request("membership-atomic-preview",payload)
            staging(intent,hash)
            val response=transport.membershipAtomicPreview(payload.put("authorization",authorization))
            current()
            E2eeMembershipAtomicPreview.templateLibrary(response,state.getJSONObject("plan"),template,rosterChangesHash)
        }}
    }
    suspend fun exportTemplateLibraryRequest(intent:String,input:JSONObject,rosterChangesHash:String):JSONObject {
        val template=JSONObject(input.toString())
        val libraryScope=template.getString("libraryScopeId")
        val directories=template.getJSONArray("directories")
        val library=(0 until directories.length()).map{directories.getJSONObject(it)}.single{it.get("scopeId")==libraryScope}
        return withContext(Dispatchers.IO){mutex.withLock{
            val state=load(intent).value
            val hash=state.getString("planHash")
            check(library.get("ownerId")!=state.getJSONObject("plan").get("actorId")){"E2EE_MEMBERSHIP_REVIEW_MISMATCH"}
            staging(intent,hash)
            val payload=JSONObject().put("intentId",intent).put("planHash",hash).put("after",0)
                .put("templateReview","library-scope").put("templateId",template.get("templateId")).put("rosterChangesHash",rosterChangesHash)
                .put("libraryOwner",JSONObject().put("ownerId",library.get("ownerId")).put("scopeId",libraryScope))
                .put("templateHash",E2eeMembershipAtomicContract.digest(template))
            val authorization=request("membership-atomic-preview",payload)
            staging(intent,hash)
            payload.put("authorization",authorization)
        }}
    }
    suspend fun readTemplateLibraryRequest(input:JSONObject):JSONObject {
        val request=E2eeMembershipAtomicPreview.templateLibraryRequest(input,device.ownerId)
        return withContext(Dispatchers.IO){mutex.withLock{
            current()
            val response=transport.membershipAtomicPreview(request);current()
            E2eeMembershipAtomicPreview.templateLibraryHandoff(response,request).put("request",request)
        }}
    }
    private fun stagePlanLocked(intent:String):JSONObject {
        val state=load(intent).value;val hash=state.getString("planHash");staging(intent,hash);val plan=state.getJSONObject("plan");val refs=plan.getJSONArray("pages")
        for(at in 0 until refs.length())page(state,at)
        staging(intent,hash);val payload=JSONObject().put("intentId",intent).put("planHash",hash)
        val beginAuthorization=request("membership-atomic-begin",payload);staging(intent,hash)
        val begun=transport.membershipAtomicBegin(JSONObject().put("plan",plan).put("authorization",beginAuthorization));current()
        E2eeKeys.exact(begun,setOf("intentId","planHash","state"));check(begun.get("intentId")==intent&&begun.get("planHash")==hash){"E2EE_INVALID_RECEIPT"};check(begun.get("state")=="staged"){"E2EE_MEMBERSHIP_OUTCOME_REVIEW_REQUIRED"}
        for(at in 0 until refs.length()){
            staging(intent,hash);val ref=refs.getJSONObject(at);val body=JSONObject().put("intentId",intent).put("planHash",hash).put("phase","plan").put("index",at)
            val authorization=request("membership-atomic-page",JSONObject(body.toString()).put("pageHash",ref.get("pageHash")));staging(intent,hash)
            val result=transport.membershipAtomicPage(body.put("page",page(state,at)).put("authorization",authorization));current()
            E2eeKeys.exact(result,setOf("intentId","planHash","phase","page"));check(result.get("intentId")==intent&&result.get("planHash")==hash&&result.get("phase")=="plan"&&same(result.getJSONObject("page"),ref)){"E2EE_INVALID_RECEIPT"}
        }
        staging(intent,hash);return JSONObject().put("intentId",intent).put("planHash",hash).put("pages",refs.length())
    }
    private fun packetManifest(state:JSONObject):Stored {
        val row=read(E2eeMembershipAtomicContract.packetsId(device.ownerId,state.getJSONObject("plan").getString("intentId")))?:error("E2EE_MEMBERSHIP_LOCAL_PAGE_REQUIRED")
        return Stored(E2eeMembershipAtomicContract.localPackets(row.value,state),row.serial)
    }
    private fun packetPage(manifest:JSONObject,index:Int):JSONObject {
        val row=read(E2eeMembershipAtomicContract.packetPageId(device.ownerId,manifest.getString("intentId"),index))?:error("E2EE_MEMBERSHIP_LOCAL_PAGE_REQUIRED")
        check(row.serial==1L){"E2EE_CORRUPT_OUTBOX"};val value=E2eeMembershipAtomicContract.localPacketPageMatches(manifest,row.value);check(value.getInt("index")==index){"E2EE_CORRUPT_OUTBOX"};return value.getJSONObject("page")
    }
    private fun packetBindings(state:JSONObject,manifest:JSONObject,load:(Int)->JSONObject):E2eeMembershipAtomicContract.PacketContext {
        val plan=state.getJSONObject("plan");val binding=E2eeMembershipAtomicContract.PacketBindings(plan)
        for(index in 0 until plan.getJSONArray("pages").length())binding.planPage(page(state,index))
        for(index in 0 until manifest.getJSONArray("pages").length())binding.packetPage(load(index));return binding.complete()
    }
    suspend fun createPackets(intent:String,inputPages:JSONArray):JSONObject {
        current();E2eeKeys.technical(intent);val pages=JSONArray(inputPages.toString());val refs=JSONArray()
        for(index in 0 until pages.length())refs.put(E2eeMembershipAtomicContract.pageRef(index,pages.getJSONObject(index)))
        return withContext(Dispatchers.IO){mutex.withLock{
            val state=load(intent).value;val hash=state.getString("planHash");staging(intent,hash)
            val manifest=E2eeMembershipAtomicContract.localPackets(JSONObject().put("format","genesis-membership-local-packets-v2").put("ownerId",device.ownerId).put("intentId",intent)
                .put("planHash",hash).put("batchHash",E2eeMembershipAtomicContract.batchHash(state.getJSONObject("plan"),refs)).put("pages",refs).put("ready",false),state)
            packetBindings(state,manifest){pages.getJSONObject(it)};val id=E2eeMembershipAtomicContract.packetsId(device.ownerId,intent);val old=read(id);val stored:Stored
            if(old!=null){val checked=E2eeMembershipAtomicContract.localPackets(old.value,state);check(checked.get("batchHash")==manifest.get("batchHash")){"E2EE_IDEMPOTENCY_CONFLICT"};stored=Stored(checked,old.serial)}
            else stored=Stored(manifest,save(id,manifest,null))
            for(index in 0 until pages.length()){
                val key=E2eeMembershipAtomicContract.packetPageId(device.ownerId,intent,index);val value=JSONObject().put("format","genesis-membership-local-packet-page-v2").put("ownerId",device.ownerId).put("intentId",intent)
                    .put("planHash",hash).put("batchHash",manifest.get("batchHash")).put("index",index).put("page",pages.getJSONObject(index));val prior=read(key)
                if(prior!=null)check(prior.serial==1L&&same(prior.value,value)){"E2EE_IDEMPOTENCY_CONFLICT"}else save(key,value,null)
            }
            if(!stored.value.getBoolean("ready"))save(id,JSONObject(stored.value.toString()).put("ready",true),stored.serial)
            JSONObject().put("intentId",intent).put("planHash",hash).put("batchHash",manifest.get("batchHash"))
        }}
    }
    suspend fun stagePackets(intent:String):JSONObject=withContext(Dispatchers.IO){mutex.withLock{
        val state=load(intent).value;val hash=state.getString("planHash");staging(intent,hash);val manifest=packetManifest(state).value
        check(manifest.getBoolean("ready")){"E2EE_MEMBERSHIP_LOCAL_PAGE_REQUIRED"};packetBindings(state,manifest){packetPage(manifest,it)}
        stagePlanLocked(intent);val refs=manifest.getJSONArray("pages")
        for(index in 0 until refs.length()){
            staging(intent,hash);val ref=refs.getJSONObject(index);val body=JSONObject().put("intentId",intent).put("planHash",hash).put("phase","packets").put("index",index)
            val authorization=request("membership-atomic-page",JSONObject(body.toString()).put("pageHash",ref.get("pageHash")));staging(intent,hash)
            val response=transport.membershipAtomicPage(body.put("page",packetPage(manifest,index)).put("authorization",authorization));current()
            E2eeKeys.exact(response,setOf("intentId","planHash","phase","page"));check(response.get("intentId")==intent&&response.get("planHash")==hash&&response.get("phase")=="packets"&&same(response.getJSONObject("page"),ref)){"E2EE_INVALID_RECEIPT"}
        }
        val authorization=request("membership-atomic-seal",JSONObject().put("intentId",intent).put("planHash",hash).put("batchHash",manifest.get("batchHash")));staging(intent,hash)
        val response=transport.membershipAtomicSeal(JSONObject().put("intentId",intent).put("planHash",hash).put("packetPages",refs).put("authorization",authorization));current()
        E2eeKeys.exact(response,setOf("intentId","planHash","batchHash","state"));check(response.get("intentId")==intent&&response.get("planHash")==hash&&response.get("batchHash")==manifest.get("batchHash")&&response.get("state")=="sealed"){"E2EE_INVALID_RECEIPT"}
        JSONObject(response.toString())
    }}
    suspend fun cancel(intent:String):JSONObject=withContext(Dispatchers.IO){mutex.withLock{
        val loaded=load(intent);val state=loaded.value;val hash=state.getString("planHash");val payload=JSONObject().put("intentId",intent).put("planHash",hash)
        if(state.getBoolean("cancelled"))return@withLock payload.put("state","cancelled")
        if(!state.getBoolean("cancelRequested"))save(E2eeMembershipAtomicContract.localId(device.ownerId,intent),JSONObject(state.toString()).put("cancelRequested",true),loaded.serial)
        val result=transport.membershipAtomicCancel(JSONObject(payload.toString()).put("authorization",request("membership-atomic-cancel",payload)));current()
        check(result.get("intentId")==intent&&result.get("planHash")==hash){"E2EE_INVALID_RECEIPT"};check(result.get("state")=="cancelled"){"E2EE_MEMBERSHIP_OUTCOME_REVIEW_REQUIRED"};E2eeKeys.exact(result,setOf("intentId","planHash","state"))
        val fresh=load(intent);save(E2eeMembershipAtomicContract.localId(device.ownerId,intent),JSONObject(fresh.value.toString()).put("cancelRequested",true).put("cancelled",true),fresh.serial)
        JSONObject(result.toString())
    }}
    suspend fun inspect(intent:String):JSONObject=withContext(Dispatchers.IO){mutex.withLock{JSONObject(load(intent).value.toString())}}
    suspend fun readPlanPage(intent:String,index:Int):JSONObject=withContext(Dispatchers.IO){mutex.withLock{page(load(intent).value,index)}}
    suspend fun readPacketManifest(intent:String):JSONObject=withContext(Dispatchers.IO){mutex.withLock{JSONObject(packetManifest(load(intent).value).value.toString())}}
    suspend fun packetContext(intent:String):E2eeMembershipAtomicContract.PacketContext=withContext(Dispatchers.IO){mutex.withLock{
        val state=load(intent).value
        val manifest=packetManifest(state).value
        check(manifest.getBoolean("ready")){"E2EE_MEMBERSHIP_LOCAL_PAGE_REQUIRED"}
        packetBindings(state,manifest){packetPage(manifest,it)}
    }}
    suspend fun readPacketPage(intent:String,index:Int):JSONObject=withContext(Dispatchers.IO){mutex.withLock{packetPage(packetManifest(load(intent).value).value,index)}}
    override fun toString()="E2eeMembershipAtomicStager([redacted])"
}
