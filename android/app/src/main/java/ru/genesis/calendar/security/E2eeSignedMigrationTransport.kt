package ru.genesis.calendar.security

import org.json.JSONObject
import ru.genesis.calendar.auth.E2eeHttpObservation
import java.nio.ByteBuffer
import java.security.MessageDigest
import java.util.UUID

internal data class E2eeTemplateSourceCheckpoint(val scopeId: String, val checkpoint: E2eeDirectory.Checkpoint)
internal data class E2eeTemplateMigrationReview(
    val lineages: Map<String, JSONObject>,
    val sourceCheckpoints: Map<String, E2eeTemplateSourceCheckpoint>,
    val reviewedSourceHash: String?,
    val reviewHash: String?,
)

/** Authenticated requests are supplied by AuthController, not a second HTTP/session stack. */
class E2eeSignedMigrationTransport private constructor(private val device: E2eeScopeDevice, directory: E2eeDirectory.Verified, domains: Set<String>,
    private val request: suspend (String, JSONObject,E2eeHttpObservation?) -> JSONObject,private val planning:E2eeMigrationPlanningPort?) : E2eeMigrationTransport, E2eeBoundedMigrationReadback, E2eeLegacyReadTransport {
    constructor(device:E2eeScopeDevice,directory:E2eeDirectory.Verified,domains:Set<String>,request:suspend(String,JSONObject)->JSONObject):
        this(device,directory,domains,{path,body,_->request(path,body)},null)
    internal constructor(device:E2eeScopeDevice,directory:E2eeDirectory.Verified,domains:Set<String>,planning:E2eeMigrationPlanningPort,
        request:suspend(String,JSONObject,E2eeHttpObservation?)->JSONObject):this(device,directory,domains,request,planning)
    private val ownerId = directory.ownerId
    private val kind = directory.kind
    private val resourceId = directory.resourceId
    private val scopeId = directory.scopeId
    private val securityEpoch = directory.securityEpoch
    private val revision = directory.checkpoint.revision
    private val checkpoint = directory.checkpoint.hash
    private val domains = (domains + "attachment").toList()
    init { E2eeKeys.technical(ownerId); E2eeKeys.technical(scopeId); check(domains.isNotEmpty() && domains.all(E2eeEnvelope::supportsDomain)) { "E2EE_COVERAGE_REQUIRED" }
        planning?.assertBinding(E2eeMigrationPlanningBinding(ownerId,scopeId,device.deviceId,checkpoint,revision,securityEpoch)) }
    private suspend fun call(path: String, body: JSONObject,observation:E2eeHttpObservation?=null): JSONObject {
        device.requireOpen(); val response = request(path,body,observation); device.requireOpen(); return response
    }
    override suspend fun sourceHash(): String = call("/source",JSONObject().put("scopeId",scopeId)).getString("sourceHash").also { E2eeEnvelope.decode(it,32) }
    override suspend fun startSource():E2eeMigrationStartSource {
        return try{
            E2eeMigrationStartSource(sourceHash())
        }catch(error:Exception){
            if(kind!="project"||error.message!="E2EE_TEMPLATE_SOURCE_REVIEW_REQUIRED")throw error
            val review=templateMigrationReview()
            E2eeMigrationStartSource(review.reviewedSourceHash?:throw error,review.reviewHash?:throw error)
        }
    }
    internal suspend fun templateMigrationReview():E2eeTemplateMigrationReview{
        check(kind=="project"){"E2EE_SCOPE_BINDING_MISMATCH"}
        var after="";var spaceId:String?=null
        val observed=linkedMapOf<String,JSONObject>()
        val sourceCheckpoints=linkedMapOf<String,E2eeTemplateSourceCheckpoint>()
        val digest=MessageDigest.getInstance("SHA-256")
        val length=ByteBuffer.allocate(4)
        fun append(value:JSONObject){
            val bytes=E2eeCommands.canonical(value)
            length.putInt(0,bytes.size)
            digest.update(length.array())
            digest.update(bytes)
        }
        append(JSONObject().put("format","genesis-template-migration-review-v1")
            .put("scopeId",scopeId).put("checkpointHash",checkpoint)
            .put("directoryRevision",revision).put("deviceId",device.deviceId))
        do{
            val response=read("product-context",JSONObject().put("protocol",6).put("after",after))
            E2eeKeys.exact(response,setOf("templateMigrationPreview","checkpointHash","directoryRevision"))
            val page=response.getJSONObject("templateMigrationPreview")
            E2eeKeys.exact(page,setOf("projectId","spaceId","templates","nextAfter","sourceCheckpoints"))
            val space=E2eeKeys.technical(page.get("spaceId") as? String?:error("E2EE_SCOPE_BINDING_MISMATCH"))
            check(page.get("projectId")==resourceId&&(spaceId==null||spaceId==space)){"E2EE_SCOPE_BINDING_MISMATCH"}
            spaceId=space
            val rows=page.getJSONArray("templates")
            check(rows.length()<=50&&observed.size+rows.length()<=10000){"E2EE_PROTECTED_TEMPLATE_INVALID"}
            var previous=after
            val pageSources=mutableSetOf<String>()
            for(index in 0 until rows.length()){
                val lineage=rows.getJSONObject(index)
                pageSources+=E2eeProtectedTemplateRecord.sourceIds(lineage).filter{it!=resourceId}
                val id=E2eeKeys.technical(lineage.getString("templateId"))
                check(lineage.get("projectId")==resourceId&&lineage.get("spaceId")==space&&id>previous){
                    "E2EE_TEMPLATE_SOURCE_CONTEXT_MISMATCH"
                }
                observed[id]=JSONObject(lineage.toString())
                previous=id
            }
            val checkpoints=page.getJSONArray("sourceCheckpoints")
            check(checkpoints.length()==pageSources.size){"E2EE_TEMPLATE_SOURCE_CONTEXT_MISMATCH"}
            for(index in 0 until checkpoints.length()){
                val anchor=checkpoints.getJSONObject(index)
                E2eeKeys.exact(anchor,setOf("projectId","scopeId","checkpointHash","directoryRevision"))
                val id=E2eeKeys.technical(anchor.getString("projectId"))
                val scope=E2eeKeys.technical(anchor.getString("scopeId"))
                val hash=anchor.getString("checkpointHash")
                E2eeEnvelope.decode(hash,32).fill(0)
                check(pageSources.remove(id)){"E2EE_TEMPLATE_SOURCE_CONTEXT_MISMATCH"}
                val source=E2eeTemplateSourceCheckpoint(scope,
                    E2eeDirectory.Checkpoint(E2eeCommands.integer(anchor.get("directoryRevision"),1),hash))
                val prior=sourceCheckpoints.putIfAbsent(id,source)
                check(prior==null||prior==source){"E2EE_DIRECTORY_CONFLICT"}
            }
            if(page.isNull("nextAfter"))after=""
            else{
                check(rows.length()==50&&page.get("nextAfter")==previous&&previous>after){"E2EE_PROTECTED_TEMPLATE_INVALID"}
                after=previous
            }
            append(page)
        }while(after.isNotEmpty())
        val reviewHash=if(observed.isNotEmpty())E2eeEnvelope.encode(digest.digest()) else null
        val sourceHash=if(reviewHash!=null){
            val confirmed=read("product-context",JSONObject().put("protocol",8).put("reviewHash",reviewHash))
            E2eeKeys.exact(confirmed,setOf("templateMigrationReviewHash","reviewedSourceHash","checkpointHash","directoryRevision"))
            check(confirmed.get("templateMigrationReviewHash")==reviewHash){"E2EE_SOURCE_CHANGED"}
            confirmed.getString("reviewedSourceHash").also{E2eeEnvelope.decode(it,32).fill(0)}
        }else null
        device.requireOpen()
        return E2eeTemplateMigrationReview(observed,sourceCheckpoints,sourceHash,reviewHash)
    }
    override suspend fun command(packet: JSONObject): JSONObject {
        val command = packet.getJSONObject("command")
        check(command.get("ownerId") == ownerId && command.get("scopeId") == scopeId && command.get("deviceId") == device.deviceId) { "E2EE_SCOPE_BINDING_MISMATCH" }
        return call("/command",packet)
    }
    override suspend fun legacyWorkspace(context: E2eeMigrationSourceContext): JSONObject = legacyPersonal("legacy-workspace",context)
    override suspend fun legacyAurora(context: E2eeMigrationSourceContext): JSONObject = legacyPersonal("legacy-aurora",context)
    override suspend fun legacyStoicheion(context: E2eeMigrationSourceContext): JSONObject = legacyPersonal("legacy-stoicheion",context)
    override suspend fun legacyAdvice(context: E2eeMigrationSourceContext): JSONObject = legacyPersonal("legacy-advice",context)
    override suspend fun legacyTasks(context: E2eeMigrationSourceContext): JSONObject = legacyPersonal("legacy-tasks",context)
    override suspend fun legacyDiary(context: E2eeMigrationSourceContext): JSONObject = legacyPersonal("legacy-diary",context)
    override suspend fun legacyMindmaps(context: E2eeMigrationSourceContext): JSONObject = legacyPersonal("legacy-mindmaps",context)
    override suspend fun legacyMindmapsPage(context:E2eeMigrationSourceContext,table:String,offset:Long):JSONObject {
        return legacyPersonal("legacy-mindmaps",context,JSONObject().put("table",table).put("offset",offset)){check(table in setOf("maps","versions","receipts","deletions")&&offset in 0..9007199254740990L){"E2EE_LEGACY_PAGE_INVALID"}}
    }
    override suspend fun legacyPhysisPage(context:E2eeMigrationSourceContext,table:String,offset:Long):JSONObject {
        return legacyPersonal("legacy-physis",context,JSONObject().put("table",table).put("offset",offset)){check(table in setOf("owners","records","usedIds","receipts")&&offset in 0..9007199254740990L){"E2EE_LEGACY_PAGE_INVALID"}}
    }
    override suspend fun legacyRemindersPage(context:E2eeMigrationSourceContext,table:String,offset:Long):JSONObject {
        return legacyPersonal("legacy-reminders",context,JSONObject().put("table",table).put("offset",offset)){check(table in setOf("habitProfiles","habitDevices","habitDeliveries","adviceDays","adviceDeliveries","sharedPreferences")&&offset in 0..9007199254740990L){"E2EE_LEGACY_PAGE_INVALID"}}
    }
    override suspend fun legacyArchiveFragment(context:E2eeMigrationSourceContext,table:String,offset:Long,byteOffset:Long):JSONObject {
        return legacyPersonal("legacy-archives",context,JSONObject().put("table",table).put("offset",offset).put("byteOffset",byteOffset)){check(table in setOf("stages","safety","receipts")&&offset in 0..9007199254740990L&&byteOffset in 0..64L*1024*1024){"E2EE_ARCHIVE_TRANSPORT_INVALID"}}
    }
    override suspend fun legacySharedMindmapsPage(context:E2eeMigrationSourceContext,table:String,offset:Long):JSONObject {
        return legacyPersonal("legacy-shared-mindmaps",context,JSONObject().put("table",table).put("offset",offset)){
            check(kind in setOf("project","space")){"E2EE_SCOPE_BINDING_MISMATCH"}
            check(table in setOf("maps","versions","receipts","deletions","deletionScopes","conversions")&&offset in 0..9007199254740990L){"E2EE_LEGACY_PAGE_INVALID"}
        }
    }
    override suspend fun legacyPrivatePathFragment(context:E2eeMigrationSourceContext,pathId:String,table:String,offset:Long,byteOffset:Long):JSONObject =
        legacyPersonal("legacy-private-path",context,JSONObject().put("pathId",pathId).put("table",table).put("offset",offset).put("byteOffset",byteOffset)){
            check(pathId.startsWith("$kind.")&&pathId.matches(Regex("(?:personal|project|space)\\.[a-z-]+"))&&table.matches(Regex("[a-z][a-z_]{0,99}"))
                &&offset in 0..9007199254740990L&&byteOffset in 0..64L*1024*1024){"E2EE_SOURCE_PATH_FORBIDDEN"}
        }
    override suspend fun legacyPrivatePathBatch(context:E2eeMigrationSourceContext,pathId:String,table:String,offset:Long,byteOffset:Long):JSONObject =
        legacyPersonal("legacy-private-path",context,JSONObject().put("pathId",pathId).put("table",table).put("offset",offset).put("byteOffset",byteOffset).put("maxFragments",50)){
            check(pathId.startsWith("$kind.")&&pathId.matches(Regex("(?:personal|project|space)\\.[a-z-]+"))&&table.matches(Regex("[a-z][a-z_]{0,99}"))
                &&offset in 0..9007199254740990L&&byteOffset in 0..64L*1024*1024){"E2EE_SOURCE_PATH_FORBIDDEN"}
        }
    private suspend fun legacyPersonal(action: String, context: E2eeMigrationSourceContext,page:JSONObject?=null,validate:()->Unit={}): JSONObject {
        val preflight:()->Unit={check(context.ownerId==ownerId&&context.scopeId==scopeId){"E2EE_SCOPE_BINDING_MISMATCH"};validate()}
        val session=planning?:run{preflight();error("E2EE_STREAMED_CAPTURE_REQUIRED")}
        return session.requestLegacyChecked(context,action,page,preflight){packet,observation->
            val result=call("/read",packet,observation)
            check(result.get("checkpointHash")==checkpoint&&E2eeCommands.integer(result.get("directoryRevision"),1)==revision){"E2EE_DIRECTORY_CONFLICT"}
            projectLegacyCaptureResponse(result,packet,context)
        }
    }
    private suspend fun read(action:String,payload:JSONObject):JSONObject {
        device.requireOpen()
        val packet=E2eeCommands.sign(JSONObject().put("protocol",1).put("ownerId",ownerId).put("scopeId",scopeId).put("deviceId",device.deviceId)
            .put("action",action).put("expectedRevision",revision).put("checkpointHash",checkpoint).put("securityEpoch",securityEpoch)
            .put("operationId",UUID.randomUUID().toString()).put("payload",payload),device.keys().signing.private)
        val page=call("/read",packet)
        check(E2eeCommands.integer(page.get("directoryRevision"),1)==revision&&page.get("checkpointHash")==checkpoint){"E2EE_DIRECTORY_CONFLICT"};return page
    }
    /** One bounded response, awaited sink, then the next request. The caller
     * still verifies exact expected hashes/context/signatures and plaintext. */
    override suspend fun forEachEnvelope(consume:suspend(E2eeEnvelope.Envelope)->Unit):Int=walk(1,8000,consume)
    override suspend fun forEachPlannedEnvelope(maximum:Int,consume:suspend(E2eeEnvelope.Envelope)->Unit):Int=
        walk(if(maximum>8000)50 else 1,maximum,consume)
    override suspend fun getEnvelope(domain:String,objectId:String):E2eeEnvelope.Envelope? {
        device.requireOpen();E2eeKeys.technical(objectId);check(domain in domains){"E2EE_SCOPE_BINDING_MISMATCH"}
        val page=read("get",JSONObject().put("domain",domain).put("objectId",objectId));val values=page.getJSONArray("envelopes");check(values.length()<=1){"E2EE_INVALID_RESPONSE"}
        if(values.length()==0)return null;val envelope=E2eeEnvelope.Envelope.fromJson(values.getJSONObject(0));val context=envelope.context.toJson()
        check(context.get("ownerId")==ownerId&&context.get("scopeId")==scopeId&&context.get("domain")==domain&&context.get("objectId")==objectId){"E2EE_INVALID_RESPONSE"};device.requireOpen();return envelope
    }
    private suspend fun walk(limit:Int,maximum:Int,consume:suspend(E2eeEnvelope.Envelope)->Unit):Int {
        check(maximum in 0..E2eeContentPlan.pagedRows){"E2EE_CONTENT_PLAN_CAPACITY"}
        var count=0
        for (domain in domains) {
            var after = ""
            while (true) {
                device.requireOpen()
                val page=read("read",JSONObject().put("domain",domain).put("after",after).put("limit",limit))
                val envelopes = page.getJSONArray("envelopes"); check(envelopes.length() <= limit) { "E2EE_INVALID_RESPONSE" }
                if (envelopes.length() == 0) break
                check(count+envelopes.length()<=maximum){"E2EE_MIGRATION_TOO_LARGE"}
                val bounded=(0 until envelopes.length()).map{E2eeEnvelope.Envelope.fromJson(envelopes.getJSONObject(it))};var cursor=after
                for(envelope in bounded){val context=envelope.context.toJson()
                    check(context.get("ownerId")==ownerId&&context.get("scopeId")==scopeId&&context.get("domain")==domain&&context.getString("objectId")>cursor){"E2EE_INVALID_RESPONSE"};cursor=context.getString("objectId")}
                for(envelope in bounded){
                    after=envelope.context.toJson().getString("objectId");device.requireOpen();consume(envelope);device.requireOpen();count++
                }
                // A short page may be due to the server byte cap. Continue until empty.
            }
        }
        device.requireOpen();return count
    }
    override suspend fun readAll(): List<E2eeEnvelope.Envelope> {
        val result=mutableListOf<E2eeEnvelope.Envelope>();var bytes=0L
        walk(50,8000){envelope->bytes+=envelope.toJson().toString().length;check(bytes<=256L*1024*1024){"E2EE_MIGRATION_TOO_LARGE"};result+=envelope};return result
    }
    override fun toString() = "E2eeSignedMigrationTransport([redacted])"
}

/** Project only a response authenticated against the actual signed renewed
 * lease. The observer keeps original bytes/fences for custody and replay. */
internal fun projectLegacyCaptureResponse(response:JSONObject,packet:JSONObject,context:E2eeMigrationSourceContext):JSONObject{
    val payload=packet.getJSONObject("command").getJSONObject("payload")
    val fence=E2eeCommands.integer(payload.get("fence"),1)
    check(fence>=context.fence&&payload.get("migrationId")==context.migrationId&&payload.get("sourceHash")==context.sourceHash){"E2EE_SCOPE_BINDING_MISMATCH"}
    check(E2eeCommands.integer(response.get("protocol"),1)==1L&&response.get("ownerId")==context.ownerId&&response.get("scopeId")==context.scopeId
        &&response.get("migrationId")==context.migrationId&&response.get("sourceHash")==context.sourceHash&&E2eeCommands.integer(response.get("fence"),1)==fence){"E2EE_SCOPE_BINDING_MISMATCH"}
    val value=JSONObject(response.toString())
    if(value.has("fragments")){
        val maximum=E2eeCommands.integer(payload.get("maxFragments"),1)
        val fragments=value.getJSONArray("fragments")
        check(maximum<=50&&fragments.length().toLong() in 1..maximum){"E2EE_SCOPE_BINDING_MISMATCH"}
        for(at in 0 until fragments.length()){
            val fragment=fragments.getJSONObject(at)
            for(key in listOf("protocol","ownerId","scopeId","migrationId","sourceHash","fence","kind","resourceId","checkpointHash","directoryRevision"))
                check(fragment.opt(key)==response.opt(key)){"E2EE_SCOPE_BINDING_MISMATCH"}
            fragment.put("fence",context.fence)
        }
    }
    return value.put("fence",context.fence)
}
