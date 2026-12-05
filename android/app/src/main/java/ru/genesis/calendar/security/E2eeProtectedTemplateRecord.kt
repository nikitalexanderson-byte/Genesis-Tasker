package ru.genesis.calendar.security

import org.json.JSONArray
import org.json.JSONObject
import java.nio.ByteBuffer
import java.nio.charset.CodingErrorAction
import java.security.GeneralSecurityException
import java.security.MessageDigest
import java.security.PublicKey
import java.util.UUID
import javax.crypto.SecretKey

internal object E2eeProtectedTemplateRecord {
    private const val FORMAT = "genesis-protected-shared-template-v1"
    private const val REFERENCE = "genesis-protected-shared-template-ref-v1"
    private const val REKEYED_REFERENCE = "genesis-protected-shared-template-ref-v2"
    const val MIGRATION_PUBLICATION_PREFIX = "protected-template:migration:"

    fun isReference(value:Any?):Boolean =
        value is JSONObject && value.opt("format") in setOf(REFERENCE, REKEYED_REFERENCE)

    class Sealed(val reference: JSONObject, val bytes: ByteArray) {
        override fun toString() = "E2eeProtectedTemplateRecord.Sealed([redacted])"
    }
    class ReviewFile(val reference:JSONObject,val file:E2eeScopeClient.Opened) {
        override fun toString() = "E2eeProtectedTemplateRecord.ReviewFile([redacted])"
    }

    private class Opened(
        val content: JSONObject,
        val manifest: E2eeEnvelope.Envelope,
        val root: SecretKey,
        val signer: PublicKey,
        val recipients: List<String>,
    )

    fun sourceIds(lineage: JSONObject): List<String> {
        E2eeKeys.exact(lineage, setOf("templateId", "projectId", "spaceId", "sourceProjectIds"))
        E2eeKeys.technical(lineage.getString("templateId"))
        val projectId = E2eeKeys.technical(lineage.getString("projectId"))
        E2eeKeys.technical(lineage.getString("spaceId"))
        val rows = lineage.getJSONArray("sourceProjectIds")
        check(rows.length() in 1..50) { "E2EE_PROTECTED_TEMPLATE_INVALID" }
        val ids = (0 until rows.length()).map {
            E2eeKeys.technical(rows.get(it) as? String ?: error("E2EE_PROTECTED_TEMPLATE_INVALID"))
        }
        check(ids.zipWithNext().all { (left, right) -> left < right } && ids.any { it != projectId }) {
            "E2EE_TEMPLATE_SOURCE_CONTEXT_MISMATCH"
        }
        return ids
    }

    fun seal(
        content: JSONObject,
        lineage: JSONObject,
        envelopeContext: E2eeEnvelope.Context,
        library: E2eeDirectory.Verified,
        sources: List<E2eeDirectory.Verified>,
        device: E2eeScopeDevice,
        eventId: String? = null,
        requireCurrent: () -> Unit,
        migration: E2eeMigrationSourceContext? = null,
    ): Sealed {
        requireCurrent()
        val recipients = recipients(lineage, library, sources)
        val templateId = E2eeKeys.technical(lineage.getString("templateId"))
        val scope = "template:$templateId"
        val objectId = eventId?.let { "template-audit:" + E2eeKeys.technical(it) } ?: scope
        val context = envelopeContext.toJson()
        val epoch = E2eeCommands.integer(context.get("cryptoEpoch"), 1)
        check(context.get("scopeId") == scope && context.get("objectId") == objectId &&
            context.get("domain") == "shared-project" && context.get("ownerId") == library.ownerId &&
            E2eeCommands.integer(context.get("dataGeneration"), 1) >= library.generation &&
            E2eeCommands.integer(context.get("securityEpoch"), 1) == library.securityEpoch &&
            E2eeCommands.integer(context.get("revision"), 1) == epoch && context.get("deviceId") == device.deviceId) {
            "E2EE_TEMPLATE_SOURCE_CONTEXT_MISMATCH"
        }
        check(recipients.containsKey(device.deviceId) && recipients.size <= 2048) { "E2EE_TEMPLATE_KEY_UNAVAILABLE" }
        if (eventId == null) validateTemplateContent(content)
        val plaintext = JSONObject().put("lineage", lineage).put("content", content).toString().toByteArray(Charsets.UTF_8)
        val secret = E2eeKeys.freshSecret()
        try {
            val sealed = E2eeFiles.seal(E2eeEnvelope.importRoot(secret), device.keys().signing.private,
                envelopeContext, plaintext, "", "application/json")
            val capsules = JSONArray()
            for ((id, peer) in recipients) {
                requireCurrent()
                val target = E2eeKeys.RootRecipient(library.ownerId, scope, epoch, context.getString("keyId"), id)
                capsules.put(JSONObject().put("deviceId", id).put("capsule", E2eeKeys.sealRoot(secret, peer.receivingKey, target)))
            }
            val bytes = JSONObject().put("format", FORMAT).put("lineage", lineage).put("capsules", capsules)
                .put("manifest", sealed.manifest.toJson()).put("chunks", JSONArray(sealed.chunks.map { it.toJson() }))
                .toString().toByteArray(Charsets.UTF_8)
            try {
                requireCurrent()
                val publicationId=if(migration==null) "protected-template:" + UUID.randomUUID() else {
                    check(migration.scopeId==library.scopeId&&migration.ownerId==library.ownerId&&
                        migration.generation==context.getLong("dataGeneration")&&epoch==1L){"E2EE_TEMPLATE_SOURCE_CONTEXT_MISMATCH"}
                    val slot=JSONObject().put("format","genesis-template-migration-publication-v1")
                        .put("scopeId",migration.scopeId).put("migrationId",migration.migrationId)
                        .put("generation",migration.generation).put("sourceHash",migration.sourceHash)
                        .put("templateId",templateId).put("eventId",eventId?:JSONObject.NULL)
                        .put("rosterHash",rosterFingerprint(templateId,library.scopeId,rosterDevices(recipients)))
                    MIGRATION_PUBLICATION_PREFIX+E2eeEnvelope.encode(MessageDigest.getInstance("SHA-256").digest(E2eeCommands.canonical(slot)))
                }
                return Sealed(fileReference(publicationId,epoch,bytes), bytes)
            } catch (error: Throwable) {
                bytes.fill(0)
                throw error
            }
        } finally {
            secret.fill(0)
            plaintext.fill(0)
        }
    }

    private fun recipients(
        lineage: JSONObject,
        library: E2eeDirectory.Verified,
        sources: List<E2eeDirectory.Verified>,
    ): Map<String, E2eeDirectory.Device> {
        val projectId=lineage.getString("projectId")
        return recipientDevices(projectId,sourceIds(lineage).filter{it!=projectId}.toSet(),library,sources,emptyMap())
    }

    private fun recipientDevices(projectId:String,sourceIds:Set<String>,library:E2eeDirectory.Verified,
        sources:List<E2eeDirectory.Verified>,excluded:Map<String,Set<String>>):Map<String,E2eeDirectory.Device> {
        val indexed = sources.associateBy { it.resourceId }
        check(library.kind == "project" && library.resourceId == projectId && indexed.size == sources.size &&
            indexed.keys == sourceIds && sources.all { it.kind == "project" }) {
            "E2EE_TEMPLATE_SOURCE_CONTEXT_MISMATCH"
        }
        return library.devices.toSortedMap().filter { (id, member) ->
            !member.revoked && member.deviceId == id && id !in excluded[library.scopeId].orEmpty() && sources.all { source ->
                val peer = source.devices[id]
                peer != null && !peer.revoked && peer.deviceId == id && id !in excluded[source.scopeId].orEmpty() && peer.userId == member.userId &&
                    peer.signingKey == member.signingKey && peer.receivingKey == member.receivingKey
            }
        }
    }

    private fun validateTemplateContent(content: JSONObject) {
        E2eeKeys.exact(content, setOf("title", "manifest", "notices"))
        val title = content.get("title") as? String ?: error("E2EE_PROTECTED_TEMPLATE_INVALID")
        check(title.isNotBlank() && title.length <= 2000 &&
            content.get("manifest") is JSONObject && content.get("notices") is JSONArray) {
            "E2EE_PROTECTED_TEMPLATE_INVALID"
        }
    }

    fun fileReference(objectId:String,revision:Long,bytes:ByteArray):JSONObject {
        val reference=JSONObject().put("format",if(revision==1L)REFERENCE else REKEYED_REFERENCE)
            .put("objectId",objectId).put("size",bytes.size)
            .put("sha256",E2eeEnvelope.encode(MessageDigest.getInstance("SHA-256").digest(bytes)))
        if(revision>1L)reference.put("revision",revision)
        referenceRevision(reference)
        return reference
    }

    fun referenceRevision(reference: JSONObject): Long {
        val format = reference.get("format")
        val fields = setOf("format", "objectId", "size", "sha256")
        val revision = when (format) {
            REFERENCE -> {
                E2eeKeys.exact(reference, fields)
                1L
            }
            REKEYED_REFERENCE -> {
                E2eeKeys.exact(reference, fields + "revision")
                E2eeCommands.integer(reference.get("revision"), 2)
            }
            else -> error("E2EE_PROTECTED_TEMPLATE_INVALID")
        }
        val id = E2eeKeys.technical(reference.get("objectId") as? String ?: error("E2EE_PROTECTED_TEMPLATE_INVALID"))
        check(id.startsWith("protected-template:") &&
            E2eeCommands.integer(reference.get("size"), 1) <= E2eeFiles.MAX_FILE_BYTES &&
            reference.get("sha256") is String) { "E2EE_PROTECTED_TEMPLATE_INVALID" }
        E2eeEnvelope.decode(reference.getString("sha256"), 32)
        return revision
    }

    fun decode(reference: JSONObject, file: E2eeScopeClient.Opened): JSONObject {
        val revision = referenceRevision(reference)
        val expectedHash = reference.getString("sha256")
        check(file.revision == 1L && file.filename.isEmpty() && file.mediaType == "application/json" &&
            file.bytes.size.toLong() == E2eeCommands.integer(reference.get("size"), 1)) { "E2EE_PROTECTED_TEMPLATE_INVALID" }
        val bytes = file.bytes.copyOf()
        try {
            val hash = MessageDigest.getInstance("SHA-256").digest(bytes)
            check(E2eeEnvelope.encode(hash) == expectedHash) { "E2EE_PROTECTED_TEMPLATE_INVALID" }
            val record = JSONObject(utf8(bytes))
            E2eeKeys.exact(record, setOf("format", "lineage", "capsules", "manifest", "chunks"))
            val context = E2eeEnvelope.Envelope.fromJson(record.getJSONObject("manifest")).context.toJson()
            check(context.getLong("revision") == revision && context.getLong("cryptoEpoch") == revision) {
                "E2EE_PROTECTED_TEMPLATE_INVALID"
            }
            return record
        } finally {
            bytes.fill(0)
        }
    }

    private fun utf8(bytes: ByteArray): String = Charsets.UTF_8.newDecoder()
        .onMalformedInput(CodingErrorAction.REPORT).decode(ByteBuffer.wrap(bytes)).toString()

    fun open(
        record: JSONObject,
        lineage: JSONObject,
        revision: Long,
        directory: E2eeDirectory.Verified,
        device: E2eeScopeDevice,
        eventId: String? = null,
        requireCurrent: () -> Unit,
    ): JSONObject = openRecord(record, lineage, revision, directory, device, eventId, requireCurrent).content

    fun rekey(
        previous: JSONObject,
        lineage: JSONObject,
        revision: Long,
        previousDirectory: E2eeDirectory.Verified,
        successorContext: E2eeEnvelope.Context,
        library: E2eeDirectory.Verified,
        sources: List<E2eeDirectory.Verified>,
        device: E2eeScopeDevice,
        eventId: String? = null,
        requireCurrent: () -> Unit,
    ): Sealed {
        val before = openRecord(previous, lineage, revision, previousDirectory, device, eventId, requireCurrent)
        checkSuccessor(before.manifest.context, successorContext)
        return seal(before.content, lineage, successorContext, library, sources, device, eventId, requireCurrent)
    }

    fun verifyRekey(
        previous: JSONObject,
        successor: JSONObject,
        lineage: JSONObject,
        revision: Long,
        previousDirectory: E2eeDirectory.Verified,
        library: E2eeDirectory.Verified,
        sources: List<E2eeDirectory.Verified>,
        device: E2eeScopeDevice,
        eventId: String? = null,
        requireCurrent: () -> Unit,
    ): String {
        val before = openRecord(previous, lineage, revision, previousDirectory, device, eventId, requireCurrent)
        val after = openRecord(successor, lineage, revision + 1, library, device, eventId, requireCurrent)
        checkSuccessor(before.manifest.context, after.manifest.context)
        check(E2eeProductJson.same(before.content, after.content)) { "E2EE_TEMPLATE_REKEY_CONTENT_CHANGED" }
        val expected = recipients(lineage, library, sources)
        check(after.recipients == expected.keys.toList()) {
            "E2EE_TEMPLATE_REKEY_RECIPIENTS_CHANGED"
        }
        val devices = rosterDevices(expected)
        try {
            E2eeEnvelope.open(before.root, after.signer, after.manifest.context, after.manifest).fill(0)
        } catch (error: GeneralSecurityException) {
            if (error.message != "E2EE_CORRUPT_ENVELOPE") throw error
            requireCurrent()
            check(E2eeProductJson.same(devices, rosterDevices(recipients(lineage, library, sources)))) {
                "E2EE_TEMPLATE_REKEY_RECIPIENTS_CHANGED"
            }
            return rosterFingerprint(lineage.getString("templateId"),library.scopeId,devices)
        }
        error("E2EE_TEMPLATE_REKEY_KEY_REUSED")
    }

    /** Prepare encrypted replacement bytes without activating the record. */
    fun prepareRekeyFile(previous:ReviewFile,lineage:JSONObject,previousDirectory:E2eeDirectory.Verified,
        successorContext:E2eeEnvelope.Context,library:E2eeDirectory.Verified,sources:List<E2eeDirectory.Verified>,
        device:E2eeScopeDevice,expectedRosterHash:String,eventId:String?=null,requireCurrent:()->Unit):Sealed {
        E2eeEnvelope.decode(expectedRosterHash,32)
        val bound=JSONObject(lineage.toString())
        val before=JSONObject(previous.reference.toString())
        val templateId=bound.getString("templateId")
        requireCurrent()
        check(rosterFingerprint(templateId,library,sources)==expectedRosterHash){"E2EE_TEMPLATE_REKEY_RECIPIENTS_CHANGED"}
        val original=decode(before,previous.file);requireCurrent()
        val prepared=rekey(original,bound,referenceRevision(before),previousDirectory,successorContext,library,sources,device,eventId,requireCurrent)
        try {
            requireCurrent()
            check(rosterFingerprint(templateId,library,sources)==expectedRosterHash){"E2EE_TEMPLATE_REKEY_RECIPIENTS_CHANGED"}
            return prepared
        } catch(error:Throwable) {
            prepared.bytes.fill(0)
            throw error
        }
    }

    /** Digest of a verified pair of encrypted originals, suitable for an owner approval. */
    fun verifyRekeyFiles(previous:ReviewFile,successor:ReviewFile,lineage:JSONObject,previousDirectory:E2eeDirectory.Verified,
        library:E2eeDirectory.Verified,sources:List<E2eeDirectory.Verified>,device:E2eeScopeDevice,expectedRosterHash:String,
        eventId:String?=null,requireCurrent:()->Unit):JSONObject {
        E2eeEnvelope.decode(expectedRosterHash,32)
        val bound=JSONObject(lineage.toString())
        val before=JSONObject(previous.reference.toString())
        val after=JSONObject(successor.reference.toString())
        val revision=referenceRevision(before)
        val next=referenceRevision(after)
        check(before.get("objectId")!=after.get("objectId")&&revision+1==next){"E2EE_TEMPLATE_SOURCE_CONTEXT_MISMATCH"}
        requireCurrent()
        val previousRecord=decode(before,previous.file);requireCurrent()
        val successorRecord=decode(after,successor.file);requireCurrent()
        val roster=verifyRekey(previousRecord,successorRecord,bound,revision,previousDirectory,library,sources,device,eventId,requireCurrent)
        check(roster==expectedRosterHash){"E2EE_TEMPLATE_REKEY_RECIPIENTS_CHANGED"}
        fun original(reference:JSONObject,version:Long)=JSONObject().put("objectId",reference.getString("objectId"))
            .put("revision",version).put("size",reference.get("size")).put("sha256",reference.getString("sha256"))
        val binding=JSONObject().put("format","genesis-protected-template-rekey-proof-v1")
            .put("templateId",bound.getString("templateId")).put("eventId",eventId?:JSONObject.NULL)
            .put("previous",original(before,revision)).put("successor",original(after,next)).put("rosterHash",roster)
        val fingerprint=E2eeMembershipAtomicContract.digest(binding);requireCurrent()
        return binding.put("fingerprint",fingerprint)
    }

    private fun rosterDevices(recipients: Map<String, E2eeDirectory.Device>) = JSONArray(recipients.values.map { device ->
        JSONObject().put("deviceId", device.deviceId).put("userId", device.userId)
            .put("signingKey", device.signingKey).put("receivingKey", device.receivingKey)
    })

    private fun rosterFingerprint(templateId:String,scopeId:String,devices:JSONArray)=E2eeMembershipAtomicContract.digest(
        JSONObject().put("format","genesis-protected-template-roster-v1").put("templateId",templateId)
            .put("scopeId",scopeId).put("devices",devices))

    fun rosterFingerprint(templateId:String,library:E2eeDirectory.Verified,sources:List<E2eeDirectory.Verified>,
        excluded:Map<String,Set<String>> = emptyMap()):String {
        E2eeKeys.technical(templateId)
        check(sources.size in 1..50&&sources.none{it.resourceId==library.resourceId}){"E2EE_PROTECTED_TEMPLATE_INVALID"}
        val devices=recipientDevices(library.resourceId,sources.map{it.resourceId}.toSet(),library,sources,excluded)
        return rosterFingerprint(templateId,library.scopeId,rosterDevices(devices))
    }

    fun verifyProjectedRecipients(templateId:String,library:E2eeDirectory.Verified,sources:List<E2eeDirectory.Verified>,
        priorRosterHash:String,nextRosterHash:String,recipientDeviceIds:List<String>){
        val candidates=recipientDevices(library.resourceId,sources.map{it.resourceId}.toSet(),library,sources,emptyMap())
        check(rosterFingerprint(templateId,library.scopeId,rosterDevices(candidates))==priorRosterHash){"E2EE_MEMBERSHIP_STALE"}
        val selected=recipientDeviceIds.toSet()
        val projected=candidates.filterKeys{it in selected}
        check(projected.keys.toList()==recipientDeviceIds&&rosterFingerprint(templateId,library.scopeId,rosterDevices(projected))==nextRosterHash){
            "E2EE_MEMBERSHIP_REVIEW_MISMATCH"
        }
    }

    private fun checkSuccessor(previous: E2eeEnvelope.Context, successor: E2eeEnvelope.Context) {
        val before = previous.toJson()
        val after = successor.toJson()
        check(after.get("scopeId") == before.get("scopeId") && after.get("objectId") == before.get("objectId") &&
            after.get("ownerId") == before.get("ownerId") && after.get("dataGeneration") == before.get("dataGeneration") &&
            after.get("schemaVersion") == before.get("schemaVersion") && after.getLong("revision") == before.getLong("revision") + 1 &&
            after.getLong("securityEpoch") >= before.getLong("securityEpoch") && after.get("keyId") != before.get("keyId")) {
            "E2EE_TEMPLATE_SOURCE_CONTEXT_MISMATCH"
        }
    }

    private fun openRecord(
        record: JSONObject,
        lineage: JSONObject,
        revision: Long,
        directory: E2eeDirectory.Verified,
        device: E2eeScopeDevice,
        eventId: String?,
        requireCurrent: () -> Unit,
    ): Opened {
        requireCurrent()
        sourceIds(lineage)
        check(directory.kind == "project" && directory.resourceId == lineage.get("projectId")) {
            "E2EE_TEMPLATE_SOURCE_CONTEXT_MISMATCH"
        }
        E2eeKeys.exact(record, setOf("format", "lineage", "capsules", "manifest", "chunks"))
        check(record.get("format") == FORMAT) { "E2EE_PROTECTED_TEMPLATE_INVALID" }
        check(E2eeProductJson.same(record.getJSONObject("lineage"), lineage)) {
            "E2EE_TEMPLATE_SOURCE_CONTEXT_MISMATCH"
        }
        val manifest = E2eeEnvelope.Envelope.fromJson(record.getJSONObject("manifest"))
        val context = manifest.context.toJson()
        val templateScope = "template:" + lineage.getString("templateId")
        val objectId = eventId?.let { "template-audit:" + E2eeKeys.technical(it) } ?: templateScope
        val epoch = E2eeCommands.integer(context.get("cryptoEpoch"), 1)
        check(context.get("scopeId") == templateScope && context.get("objectId") == objectId &&
            context.get("domain") == "shared-project" && context.get("ownerId") == directory.ownerId &&
            E2eeCommands.integer(context.get("dataGeneration"), 1) == directory.generation &&
            E2eeCommands.integer(context.get("securityEpoch"), 1) <= directory.securityEpoch &&
            E2eeCommands.integer(context.get("revision"), 1) == revision && epoch == revision) {
            "E2EE_TEMPLATE_SOURCE_CONTEXT_MISMATCH"
        }
        val writer = directory.devices[context.getString("deviceId")] ?: error("E2EE_UNTRUSTED_DEVICE")
        val signer = E2eeDirectory.signingKey(writer.signingKey)
        val capsules = record.getJSONArray("capsules")
        check(capsules.length() in 1..2048) { "E2EE_PROTECTED_TEMPLATE_INVALID" }
        val recipients = ArrayList<String>(capsules.length())
        var recipientCapsule: JSONObject? = null
        var previous = ""
        for (index in 0 until capsules.length()) {
            val row = capsules.getJSONObject(index)
            E2eeKeys.exact(row, setOf("deviceId", "capsule"))
            val id = E2eeKeys.technical(row.get("deviceId") as? String ?: error("E2EE_PROTECTED_TEMPLATE_INVALID"))
            check(previous < id) { "E2EE_PROTECTED_TEMPLATE_INVALID" }
            recipients.add(id)
            if (id == device.deviceId) recipientCapsule = row.getJSONObject("capsule")
            previous = id
        }
        val capsule = recipientCapsule ?: error("E2EE_TEMPLATE_KEY_UNAVAILABLE")
        val requested = E2eeKeys.RootRecipient(directory.ownerId, templateScope, epoch, context.getString("keyId"), device.deviceId)
        val root = E2eeKeys.openRoot(capsule, device.keys().receiving, requested)
        requireCurrent()

        val chunks = record.getJSONArray("chunks")
        check(chunks.length() <= E2eeFiles.MAX_FILE_BYTES / E2eeFiles.CHUNK_BYTES) { "E2EE_PROTECTED_TEMPLATE_INVALID" }
        val byId = mutableMapOf<String, E2eeEnvelope.Envelope>()
        for (index in 0 until chunks.length()) {
            val chunk = E2eeEnvelope.Envelope.fromJson(chunks.getJSONObject(index))
            check(byId.put(chunk.context.toJson().getString("objectId"), chunk) == null) {
                "E2EE_PROTECTED_TEMPLATE_INVALID"
            }
        }
        val opened = E2eeFiles.open(root, signer, manifest.context, manifest) { id ->
            requireCurrent()
            byId.remove(id) ?: error("E2EE_PROTECTED_TEMPLATE_INVALID")
        }
        try {
            requireCurrent()
            check(opened.filename.isEmpty() && opened.mediaType == "application/json" && byId.isEmpty()) {
                "E2EE_PROTECTED_TEMPLATE_INVALID"
            }
            val value = JSONObject(utf8(opened.bytes))
            E2eeKeys.exact(value, setOf("lineage", "content"))
            check(E2eeProductJson.same(value.getJSONObject("lineage"), lineage)) {
                "E2EE_TEMPLATE_SOURCE_CONTEXT_MISMATCH"
            }
            val content = value.getJSONObject("content")
            if (eventId == null) validateTemplateContent(content)
            return Opened(content, manifest, root, signer, recipients)
        } finally {
            opened.bytes.fill(0)
        }
    }
}
