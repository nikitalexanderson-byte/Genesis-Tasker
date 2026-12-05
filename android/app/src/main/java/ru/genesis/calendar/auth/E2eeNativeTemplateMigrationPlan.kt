package ru.genesis.calendar.auth

import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import org.json.JSONArray
import org.json.JSONObject
import ru.genesis.calendar.security.E2eeCommands
import ru.genesis.calendar.security.E2eeDirectory
import ru.genesis.calendar.security.E2eeEnvelope
import ru.genesis.calendar.security.E2eeKeys
import ru.genesis.calendar.security.E2eeMigrationContent
import ru.genesis.calendar.security.E2eeMigrationSourceContext
import ru.genesis.calendar.security.E2eeMigrationSources
import ru.genesis.calendar.security.E2eeProtectedTemplateRecord
import ru.genesis.calendar.security.E2eeScopeDevice
import ru.genesis.calendar.security.E2eeTemplateMigrationReview
import java.util.UUID

internal typealias E2eeNativeTemplatePlanProvider = suspend (E2eeMigrationSourceContext) -> E2eeNativeTemplateMigrationPlan?

internal fun nativeTemplateMigrationPlanProvider(
    library: E2eeDirectory.Verified,
    device: E2eeScopeDevice,
    requireCurrent: () -> Unit,
    readReview: suspend () -> E2eeTemplateMigrationReview,
    openSource: suspend (String) -> E2eeDirectory.Verified,
): E2eeNativeTemplatePlanProvider {
    val mutex = Mutex()
    var reviewedHash: String? = null
    var reviewed: E2eeNativeTemplateMigrationPlan? = null
    return { context ->
        mutex.withLock {
            requireCurrent()
            check(library.resourceId.isNotEmpty() && library.scopeId == context.scopeId &&
                library.ownerId == context.ownerId) { "E2EE_SCOPE_BINDING_MISMATCH" }
            val saved = reviewedHash
            if (saved != null) {
                check(saved == context.sourceHash) { "E2EE_SOURCE_CHANGED" }
                return@withLock reviewed
            }
            E2eeEnvelope.decode(context.sourceHash, 32).fill(0)
            val own = library.devices[device.deviceId]
            check(library.kind == "project" && own != null && !own.revoked &&
                own.userId == library.ownerId && own.role == "owner") { "E2EE_OWNER_REQUIRED" }
            val (lineages, checkpoints, reviewedSourceHash) = readReview()
            requireCurrent()
            check(lineages.isEmpty() || reviewedSourceHash == context.sourceHash) { "E2EE_SOURCE_CHANGED" }
            val sources = linkedMapOf<String, E2eeDirectory.Verified>()
            val externalIds = lineages.values.flatMap(E2eeProtectedTemplateRecord::sourceIds).toSet() - library.resourceId
            check(checkpoints.keys == externalIds) { "E2EE_TEMPLATE_SOURCE_CONTEXT_MISMATCH" }
            for (id in externalIds) {
                val anchor = checkpoints.getValue(id)
                val directory = openSource(id)
                requireCurrent()
                check(directory.scopeId == anchor.scopeId && directory.checkpoint == anchor.checkpoint) {
                    "E2EE_DIRECTORY_CONFLICT"
                }
                val peer = directory.devices[device.deviceId]
                check(directory.kind == "project" && directory.resourceId == id && directory.state == "active" &&
                    peer != null && !peer.revoked && peer.userId == own.userId &&
                    peer.signingKey == own.signingKey && peer.receivingKey == own.receivingKey) {
                    "E2EE_TEMPLATE_KEY_UNAVAILABLE"
                }
                sources[id] = directory
            }
            reviewed = if (lineages.isEmpty()) null else E2eeNativeTemplateMigrationPlan(context.sourceHash,
                library, device, lineages, sources, requireCurrent)
            reviewedHash = context.sourceHash
            reviewed
        }
    }
}

/** Project the content covered by an approved source plan while signing keys stay in native code. */
internal class E2eeNativeTemplateMigrationPlan(
    private val sourceHash: String,
    private val library: E2eeDirectory.Verified,
    private val device: E2eeScopeDevice,
    lineages: Map<String, JSONObject>,
    private val sources: Map<String, E2eeDirectory.Verified>,
    private val requireCurrent: () -> Unit,
) {
    private val lineages = lineages.mapValues { (_, lineage) -> JSONObject(lineage.toString()) }

    fun project(remote: JSONObject, migration: E2eeMigrationSourceContext, path: String): List<E2eeMigrationContent> {
        requireCurrent()
        check(migration.sourceHash == sourceHash) { "E2EE_SOURCE_CHANGED" }
        check(library.kind == "project" && library.scopeId == migration.scopeId &&
            library.ownerId == migration.ownerId && remote.get("resourceId") == library.resourceId &&
            remote.get("pathId") == path) { "E2EE_SCOPE_BINDING_MISMATCH" }
        val own = library.devices[device.deviceId]
        check(own != null && !own.revoked && own.role == "owner" && own.userId == library.ownerId) { "E2EE_OWNER_REQUIRED" }
        val table = when (path) {
            "project.content" -> "shared_templates"
            "project.history" -> "shared_audit_events"
            else -> error("E2EE_SCOPE_BINDING_MISMATCH")
        }
        val isTemplate = table == "shared_templates"
        val tables = remote.getJSONObject("tables")
        val rows = tables.getJSONArray(table)
        val projected = JSONArray()
        val files = mutableListOf<E2eeMigrationContent>()
        val remaining = lineages.keys.toMutableSet()
        var totalBytes = 0L
        try {
            for (index in 0 until rows.length()) {
                requireCurrent()
                val original = rows.getString(index)
                val entry = JSONObject(original)
                E2eeKeys.exact(entry, setOf("original", "content", "execution"))
                check(entry.get("execution") == "history-only") { "E2EE_RELATIONAL_SOURCE_INVALID" }
                val row = entry.getJSONObject("content")
                val lineage = when {
                    isTemplate -> lineages[row.getString("id")]
                    row.getString("action").startsWith("template.") -> lineages[row.getString("object_id")]
                    else -> null
                }
                if (lineage == null) {
                    projected.put(original)
                    continue
                }
                val templateId = E2eeKeys.technical(lineage.getString("templateId"))
                check(row.get("project_id") == library.resourceId && lineage.get("projectId") == library.resourceId) {
                    "E2EE_TEMPLATE_SOURCE_CONTEXT_MISMATCH"
                }
                val eventId = if (isTemplate) null else E2eeKeys.technical(row.getString("id"))
                val content = if (isTemplate) {
                    check(remaining.remove(templateId) && row.get("id") == templateId &&
                        row.get("space_id") == lineage.get("spaceId")) { "E2EE_TEMPLATE_SOURCE_CONTEXT_MISMATCH" }
                    val manifest = JSONObject(row.getString("manifest_json"))
                    check(manifest.get("kind") == row.get("kind") &&
                        manifest.getJSONArray("projects").length().toLong() == E2eeCommands.integer(row.get("project_count")) &&
                        manifest.getJSONArray("tasks").length().toLong() == E2eeCommands.integer(row.get("task_count"))) {
                        "E2EE_PROTECTED_TEMPLATE_INVALID"
                    }
                    JSONObject().put("title", row.get("title")).put("manifest", manifest)
                        .put("notices", JSONArray(row.getString("source_notices_json")))
                } else {
                    check(row.get("object_id") == templateId) { "E2EE_TEMPLATE_SOURCE_CONTEXT_MISMATCH" }
                    JSONObject(row.getString("details_json"))
                }
                val sourceIds = lineage.getJSONArray("sourceProjectIds")
                val directories = (0 until sourceIds.length()).map { sourceIds.getString(it) }
                    .filter { it != library.resourceId }.map { id ->
                        sources[id] ?: error("E2EE_TEMPLATE_SOURCE_CONTEXT_MISMATCH")
                    }
                val scope = "template:$templateId"
                val context = E2eeEnvelope.Context.fromJson(JSONObject().put("cryptoProtocol", 1).put("suite", E2eeEnvelope.SUITE)
                    .put("ownerId", library.ownerId).put("scopeId", scope).put("domain", "shared-project")
                    .put("objectId", eventId?.let { "template-audit:$it" } ?: scope).put("schemaVersion", 1)
                    .put("dataGeneration", migration.generation).put("writerProtocol", 9).put("cryptoEpoch", 1)
                    .put("securityEpoch", library.securityEpoch).put("revision", 1)
                    .put("keyId", UUID.randomUUID().toString()).put("deviceId", device.deviceId)
                    .put("operationId", UUID.randomUUID().toString()))
                val sealed = E2eeProtectedTemplateRecord.seal(content, lineage, context, library, directories,
                    device, eventId, requireCurrent, migration)
                files.add(E2eeMigrationContent("shared-project", sealed.reference.getString("objectId"), sealed.bytes))
                totalBytes += sealed.bytes.size
                check(files.size <= 10000 && totalBytes <= E2eeMigrationSources.BYTE_BUDGET) { "E2EE_SOURCE_TOO_LARGE" }
                val reference = sealed.reference.toString()
                if (isTemplate) row.put("title", "").put("manifest_json", reference).put("source_notices_json", "[]")
                else row.put("details_json", reference)
                projected.put(entry.toString())
            }
            if (isTemplate) check(remaining.isEmpty()) { "E2EE_TEMPLATE_SOURCE_CONTEXT_MISMATCH" }
            requireCurrent()
            tables.put(table, projected)
            return files
        } catch (error: Throwable) {
            files.forEach { it.bytes.fill(0) }
            throw error
        }
    }
}
