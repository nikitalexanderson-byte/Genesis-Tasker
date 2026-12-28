package ru.genesis.calendar.security

import org.json.JSONArray
import org.json.JSONObject
import java.security.MessageDigest

/** Local encrypted pages keep each SQLite row within the native cursor budget. */
internal object E2eeDirectoryStorage {
    private const val BLOCK_BYTES = 512 * 1024
    data class Index(val ownerId: String, val scopeId: String, val pin: JSONObject,
        val checkpoint: E2eeDirectory.Checkpoint, val eventBytes: Int, val events: JSONArray?)

    fun id(scopeId: String): String = "directory-" + E2eeEnvelope.encode(
        MessageDigest.getInstance("SHA-256").digest(E2eeKeys.technical(scopeId).toByteArray(Charsets.UTF_8)))

    fun index(value: JSONObject): Index {
        val large = value.has("format")
        val base = setOf("ownerId", "pin", "checkpoint")
        E2eeKeys.exact(value, base + if (large) setOf("format", "scopeId", "eventBytes") else setOf("events"))
        val checkpoint = value.getJSONObject("checkpoint")
        val events = if (large) null else value.getJSONArray("events")
        val scope = if (large) value.getString("scopeId") else requireNotNull(events).getJSONObject(0).getJSONObject("command").getString("scopeId")
        val size = if (large) E2eeCommands.integer(value.get("eventBytes"), 1) else 0L
        check(!large || value.get("format") == 2 && size <= E2eeDirectory.MAX_DIRECTORY_BYTES) { "E2EE_CORRUPT_CHECKPOINT" }
        return Index(E2eeKeys.technical(value.getString("ownerId")), E2eeKeys.technical(scope), value.getJSONObject("pin"),
            E2eeDirectory.Checkpoint(checkpoint.getLong("revision"), checkpoint.getString("hash")), size.toInt(), events)
    }

    private fun partId(id: String, index: Int) = "directorydata:${id.removePrefix("directory-")}:$index"
    private fun blocks(size: Int) = (size + BLOCK_BYTES - 1) / BLOCK_BYTES

    fun events(vault: E2eeDeviceReadVault, id: String, index: Index): JSONArray {
        index.events?.let { return it }
        val bytes = ByteArray(index.eventBytes)
        try {
            for (offset in bytes.indices step BLOCK_BYTES) {
                val part = vault.read("key-check", partId(id, offset / BLOCK_BYTES)) ?: error("E2EE_CORRUPT_CHECKPOINT")
                try {
                    check(part.bytes.size == minOf(BLOCK_BYTES, bytes.size - offset)) { "E2EE_CORRUPT_CHECKPOINT" }
                    part.bytes.copyInto(bytes, offset)
                } finally { part.bytes.fill(0) }
            }
            return JSONArray(bytes.toString(Charsets.UTF_8))
        } finally { bytes.fill(0) }
    }

    fun persist(vault: UnlockedE2eeVault, id: String, pin: JSONObject, directory: E2eeDirectory.Verified,
        events: JSONArray, previous: UnlockedE2eeVault.Opened?, old: Index?) {
        val encoded = events.toString().toByteArray(Charsets.UTF_8)
        val changes = mutableListOf<UnlockedE2eeVault.Write>()
        try {
            check(encoded.size <= E2eeDirectory.MAX_DIRECTORY_BYTES) { "E2EE_DIRECTORY_CAPACITY" }
            val paged = encoded.size >= BLOCK_BYTES
            val header = JSONObject().put("ownerId", directory.ownerId).put("pin", pin)
            if (paged) header.put("format", 2).put("scopeId", directory.scopeId).put("eventBytes", encoded.size)
            else header.put("events", events)
            header.put("checkpoint", JSONObject().put("revision", directory.checkpoint.revision).put("hash", directory.checkpoint.hash))
            val headerBytes = header.toString().toByteArray(Charsets.UTF_8)
            try {
                if (previous != null && previous.bytes.contentEquals(headerBytes)) {
                    val actual = vault.read("key-check", id)
                    try {
                        check(actual != null && actual.serial == previous.serial && actual.bytes.contentEquals(previous.bytes)) { "E2EE_LOCAL_CONFLICT" }
                    } finally { actual?.bytes?.fill(0) }
                    return
                }
                val nextCount = if (paged) blocks(encoded.size) else 0
                val previousCount = blocks(old?.eventBytes ?: 0)
                check(nextCount >= previousCount) { "E2EE_CORRUPT_CHECKPOINT" }
                for (index in 0 until nextCount) {
                    val key = partId(id, index)
                    val prior = vault.read("key-check", key)
                    val value = encoded.copyOfRange(index * BLOCK_BYTES, minOf((index + 1) * BLOCK_BYTES, encoded.size))
                    try {
                        check((prior != null) == (index < previousCount)) { "E2EE_LOCAL_CONFLICT" }
                        if (prior == null || !value.contentEquals(prior.bytes)) {
                            changes += UnlockedE2eeVault.Write("key-check", key, value, prior?.serial)
                        } else value.fill(0)
                    } catch (error: Throwable) {
                        value.fill(0)
                        throw error
                    } finally { prior?.bytes?.fill(0) }
                }
                changes += UnlockedE2eeVault.Write("key-check", id, headerBytes, previous?.serial)
                vault.write(changes)
            } finally { headerBytes.fill(0) }
        } finally {
            encoded.fill(0)
            for (change in changes) change.bytes.fill(0)
        }
    }
}
