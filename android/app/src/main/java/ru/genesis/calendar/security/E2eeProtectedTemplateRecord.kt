package ru.genesis.calendar.security

import org.json.JSONObject
import java.nio.ByteBuffer
import java.nio.charset.CodingErrorAction
import java.security.MessageDigest

internal object E2eeProtectedTemplateRecord {
    private const val FORMAT = "genesis-protected-shared-template-v1"
    private const val REFERENCE = "genesis-protected-shared-template-ref-v1"

    fun objectId(reference: JSONObject): String {
        E2eeKeys.exact(reference, setOf("format", "objectId", "size", "sha256"))
        val id = E2eeKeys.technical(reference.get("objectId") as? String ?: error("E2EE_PROTECTED_TEMPLATE_INVALID"))
        check(reference.get("format") == REFERENCE && id.startsWith("protected-template:") &&
            E2eeCommands.integer(reference.get("size"), 1) <= E2eeFiles.MAX_FILE_BYTES &&
            reference.get("sha256") is String) { "E2EE_PROTECTED_TEMPLATE_INVALID" }
        E2eeEnvelope.decode(reference.getString("sha256"), 32)
        return id
    }

    fun decode(reference: JSONObject, file: E2eeScopeClient.Opened): JSONObject {
        objectId(reference)
        val hash = MessageDigest.getInstance("SHA-256").digest(file.bytes)
        check(file.revision == 1L && file.filename.isEmpty() && file.mediaType == "application/json" &&
            file.bytes.size.toLong() == E2eeCommands.integer(reference.get("size"), 1) &&
            E2eeEnvelope.encode(hash) == reference.getString("sha256")) { "E2EE_PROTECTED_TEMPLATE_INVALID" }
        return JSONObject(utf8(file.bytes))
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
    ): JSONObject {
        requireCurrent()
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
        var recipientCapsule: JSONObject? = null
        var previous = ""
        for (index in 0 until capsules.length()) {
            val row = capsules.getJSONObject(index)
            E2eeKeys.exact(row, setOf("deviceId", "capsule"))
            val id = E2eeKeys.technical(row.get("deviceId") as? String ?: error("E2EE_PROTECTED_TEMPLATE_INVALID"))
            check(previous < id) { "E2EE_PROTECTED_TEMPLATE_INVALID" }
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
            if (eventId != null) return content
            E2eeKeys.exact(content, setOf("title", "manifest", "notices"))
            val title = content.get("title") as? String ?: error("E2EE_PROTECTED_TEMPLATE_INVALID")
            check(title.isNotBlank() && title.length <= 2000 &&
                content.get("manifest") is JSONObject && content.get("notices") is org.json.JSONArray) {
                "E2EE_PROTECTED_TEMPLATE_INVALID"
            }
            return content
        } finally {
            opened.bytes.fill(0)
        }
    }
}
