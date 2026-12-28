package ru.genesis.calendar.security

import android.content.Context
import org.json.JSONArray
import org.json.JSONObject
import java.util.UUID

/** Foreground owner workflow. Review holds encrypted archive material only. */
internal class E2eeNativeRecoveryReplacement(
    private val context:Context,
    private val account:E2eeProductAccount,
    private val directory:(String)->JSONObject,
    send:(JSONObject)->JSONObject,
    private val guard:()->Unit,
) {
    internal data class Area(val id:String,val resourceId:String,val kind:String,val checkpoint:E2eeDirectory.Checkpoint)
    internal class Review(
        val owner:String,
        val operationId:String,
        val previousAuthority:JSONObject,
        val replacementAuthority:JSONObject,
        val areas:List<Area>,
        val archives:List<E2eeRecoveryReplacementArchive.Sealed>,
    ) {
        override fun toString()="E2eeNativeRecoveryReplacement.Review([redacted])"
    }
    private class Owned(val value:E2eeDirectory.Verified,val events:JSONArray,val client:E2eeScopeClient,val origin:JSONObject) {
        fun area()=Area(value.scopeId,value.resourceId,value.kind,value.checkpoint)
    }
    val operation=E2eeRecoveryReplacementOperation(account.device,send,directory,::current)

    private fun current(){
        guard()
        account.requireOpen()
        check(!account.offline){"E2EE_ONLINE_REQUIRED"}
    }
    private fun rows(array:JSONArray)=(0 until array.length()).map(array::getJSONObject)

    private fun owned(kit:JSONObject):List<Owned>{
        current()
        val result=mutableListOf<Owned>()
        for(scope in rows(account.scopeSummaries())){
            val id=scope.getString("scopeId")
            val events=directory(id).getJSONArray("events")
            current()
            if(events.optJSONObject(0)?.getJSONObject("command")?.get("ownerId")!=account.ownerId)continue
            val verified=E2eeDirectory.verifyRecovery(account.ownerId,id,kit.getJSONObject("authority"),events)
            current()
            check(verified.kind==scope.getString("kind")&&verified.resourceId==scope.getString("resourceId")&&verified.state=="active"){
                "E2EE_SCOPE_BINDING_MISMATCH"
            }
            val origin=verified.recoveryOrigin?:kit.getJSONObject("authority")
            val client=if(verified.kind=="personal")account.client
                else account.openSharedScope(id,verified.kind,verified.resourceId,account.ownerId,origin).client
            current()
            result.add(Owned(verified,events,client,origin))
        }
        check(result.any{it.value.kind=="personal"}){"E2EE_PERSONAL_SCOPE_REQUIRED"}
        return result.sortedBy{it.value.scopeId}
    }

    fun review(oldKit:JSONObject,old:ByteArray,newKit:JSONObject,next:ByteArray):Review{
        current()
        E2eeKeys.recoverAuthority(account.ownerId,old,oldKit)
        current()
        E2eeKeys.recoverAuthority(account.ownerId,next,newKit)
        current()
        val previous=oldKit.getJSONObject("authority")
        val replacement=newKit.getJSONObject("authority")
        check(previous.get("signingKey")!=replacement.get("signingKey")&&previous.get("receivingKey")!=replacement.get("receivingKey")){
            "E2EE_RECOVERY_REPLACEMENT_INVALID"
        }
        val scopes=owned(oldKit)
        val personal=scopes.single{it.value.kind=="personal"}
        val archives=linkedMapOf<String,E2eeRecoveryReplacementArchive.Sealed>()
        fun add(payload:JSONObject){
            current()
            if(payload.getJSONArray("sections").length()==0)return
            val sealed=E2eeRecoveryReplacementArchive.seal(payload,next,::current)
            val existing=archives.putIfAbsent(sealed.sourceId,sealed)
            check(existing==null||existing.sourceHash==sealed.sourceHash){"E2EE_ORIGINAL_CUSTODY_UNAVAILABLE"}
        }
        for(reference in rows(personal.value.recoveryArchives)){
            add(E2eeRecoveryReplacementArchive.open(personal.client,reference,old,::current))
        }
        val local=E2eeContentArchive(account)
        add(local.collectLocal())
        for(id in local.retained()){
            val archive=local.openRetained(id)
            if(archive.opt("ownerId")==account.ownerId)add(archive)
        }
        for((slot,_) in E2eeRetiredDeviceContent.list(context,account.ownerId)){
            E2eeRetiredDeviceContent.open(context,account.ownerId,slot,::current).use{reader->add(reader.capture(account.inventory))}
        }
        current()
        return Review(account.ownerId,UUID.randomUUID().toString(),JSONObject(previous.toString()),
            JSONObject(replacement.toString()),scopes.map(Owned::area),archives.values.toList())
    }

    fun prepareConfirmed(review:Review,oldKit:JSONObject,old:ByteArray,newKit:JSONObject,next:ByteArray){
        current()
        check(review.owner==account.ownerId&&E2eeProductJson.same(review.previousAuthority,oldKit.getJSONObject("authority"))&&
            E2eeProductJson.same(review.replacementAuthority,newKit.getJSONObject("authority"))){"E2EE_RECOVERY_REPLACEMENT_INVALID"}
        check(operation.status()?.phase !in setOf("prepared","submitted")){"E2EE_RECOVERY_REPLACEMENT_PENDING"}
        E2eeKeys.recoverAuthority(account.ownerId,old,oldKit)
        current()
        E2eeKeys.recoverAuthority(account.ownerId,next,newKit)
        current()
        val scopes=owned(oldKit)
        check(scopes.map(Owned::area)==review.areas){"E2EE_DIRECTORY_CONFLICT"}
        val references=review.archives.sortedBy{it.sourceId}.map{
            E2eeRecoveryReplacementArchive.store(account.client,it,::current)
        }
        val prepared=scopes.map{scope->
            val (checkpoint,manifest)=scope.client.reviewRecoveryManifest(::current)
            check(checkpoint==scope.value.checkpoint){"E2EE_DIRECTORY_CONFLICT"}
            E2eeRecoveryReplacementScope.prepare(
                E2eeRecoveryReplacementScope.Source(account.ownerId,scope.value.scopeId,scope.origin,checkpoint,scope.events,manifest),
                oldKit,old,newKit,next,::current
            )
        }
        val plan=JSONObject().put("protocol",2).put("ownerId",account.ownerId).put("operationId",review.operationId)
            .put("personalScopeId",account.directory.scopeId).put("previousAuthority",review.previousAuthority).put("replacementKit",newKit)
            .put("scopes",JSONArray(prepared.map{it.anchor})).put("originalArchives",JSONArray(references))
        val submission=E2eeRecoveryReplacementPlan.submission(plan,prepared,oldKit,old,next,account.device.deviceId,
            account.device.keys().signing.private,::current)
        operation.prepare(submission)
        current()
    }

    fun restoreOwnedAreas(kit:JSONObject,secret:ByteArray):Int{
        current()
        E2eeKeys.recoverAuthority(account.ownerId,secret,kit)
        current()
        val personal=account.client.refresh()
        check(E2eeProductJson.same(personal.recoveryKit.getJSONObject("authority"),kit.getJSONObject("authority"))){"E2EE_AUTHORITY_CHANGED"}
        val trust=E2eeSharedTrust(account)
        var count=0
        for(scope in rows(account.scopeSummaries())){
            current()
            if(scope.get("kind")=="personal"||scope.get("state")!="active")continue
            val events=directory(scope.getString("scopeId")).getJSONArray("events")
            current()
            if(events.optJSONObject(0)?.getJSONObject("command")?.get("ownerId")!=account.ownerId)continue
            val accepted=account.recoverOwnedSharedScope(scope,secret,kit).directory
            current()
            val proposal=JSONObject().put("scopeId",accepted.scopeId).put("ownerId",account.ownerId)
                .put("kind",accepted.kind).put("resourceId",accepted.resourceId)
                .put("authority",accepted.recoveryOrigin?:accepted.recoveryKit.getJSONObject("authority"))
            val fingerprint=E2eeSharedTrust.fingerprint(proposal)
            val known=rows(trust.list()).singleOrNull{it.get("scopeId")==accepted.scopeId}
            if(known?.get("fingerprint")!=fingerprint)trust.accept(proposal,fingerprint)
            current()
            count++
        }
        return count
    }

    fun history():List<String>{
        current()
        val verified=account.client.refresh()
        current()
        return rows(verified.recoveryArchives).map{it.getString("replacementId")}
    }

    fun restoreHistory(id:String,secret:ByteArray){
        current()
        val verified=account.client.refresh()
        val reference=rows(verified.recoveryArchives).singleOrNull{it.getString("replacementId")==id}
            ?:error("E2EE_ORIGINAL_CUSTODY_UNAVAILABLE")
        val payload=E2eeRecoveryReplacementArchive.open(account.client,reference,secret,::current)
        E2eeContentArchive(account).retain(payload)
        current()
    }
}
