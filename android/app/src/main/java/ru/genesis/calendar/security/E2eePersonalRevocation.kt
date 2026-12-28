package ru.genesis.calendar.security

import org.json.JSONObject
import java.security.MessageDigest

/** Durable, device-local fence for one personal scope. The encrypted journal
 * keeps the signed request so only the already approved operation can be sent again. */
internal class E2eePersonalRevocation(private val device: E2eeScopeDevice, private val scopeId: String) {
    class Pending(val checkpoint: E2eeDirectory.Checkpoint, val targetId: String, val serial: Long,
                  val operationId: String, val packet: JSONObject?) {
        fun verify(frame: E2eeDirectory.Verified) {
            if (frame.checkpoint.revision == checkpoint.revision) {
                check(frame.checkpoint == checkpoint && frame.devices[targetId]?.revoked == true) {
                    "E2EE_REVOCATION_PENDING"
                }
            }
        }
    }

    private val id = "personal-revoke:" + E2eeEnvelope.encode(
        MessageDigest.getInstance("SHA-256").digest(scopeId.toByteArray(Charsets.UTF_8))
    )

    fun pending(): Pending? = load { value, serial ->
        if (value.getBoolean("pending")) {
            val operationId = E2eeKeys.technical(value.getString("operationId"))
            val hash = value.getString("hash")
            E2eeEnvelope.decode(hash, 32)
            Pending(E2eeDirectory.Checkpoint(E2eeCommands.integer(value.get("revision"), 2), hash),
                E2eeKeys.technical(value.getString("targetId")), requireNotNull(serial),
                operationId, value.optJSONObject("packet"))
        } else null
    }

    fun requireSettled() {
        check(pending() == null) { "E2EE_REVOCATION_PENDING" }
    }

    fun begin(packet: JSONObject, targetId: String, checkpoint: E2eeDirectory.Checkpoint, guard: () -> Unit): Pending =
        load { value, serial ->
            check(!value.getBoolean("pending")) { "E2EE_REVOCATION_PENDING" }
            device.ensureDurableKeys()
            guard()
            val operationId = E2eeKeys.technical(packet.getJSONObject("command").getString("operationId"))
            write(binding(true).put("operationId", operationId).put("targetId", targetId)
                .put("revision", checkpoint.revision).put("hash", checkpoint.hash).put("packet", packet), serial)
            Pending(checkpoint, targetId, (serial ?: 0) + 1, operationId, packet)
        }

    fun settle(pending: Pending) {
        write(binding(false), pending.serial)
    }

    private fun binding(pending: Boolean) = JSONObject().put("ownerId", device.ownerId)
        .put("deviceId", device.deviceId).put("scopeId", scopeId).put("pending", pending)

    private fun <T> load(read: (JSONObject, Long?) -> T): T {
        val row = device.vault.read("key-check", id) ?: return read(binding(false), null)
        try {
            val value = E2eeFileManifestJson.readPrivateDocument(row.bytes)
            check(value.get("ownerId") == device.ownerId && value.get("deviceId") == device.deviceId &&
                value.get("scopeId") == scopeId) { "E2EE_SCOPE_BINDING_MISMATCH" }
            return read(value, row.serial)
        } finally {
            row.bytes.fill(0)
        }
    }

    private fun write(value: JSONObject, serial: Long?) {
        val bytes = value.toString().toByteArray(Charsets.UTF_8)
        try {
            device.vault.write(listOf(UnlockedE2eeVault.Write("key-check", id, bytes, serial)), device::requireOpen)
        } finally {
            bytes.fill(0)
        }
    }
}

internal class E2eePersonalRevocationSignInRequired : IllegalStateException("E2EE_REVOCATION_SIGN_IN_REQUIRED")
