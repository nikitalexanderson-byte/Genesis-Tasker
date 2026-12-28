package ru.genesis.calendar.auth

import org.json.JSONObject
import org.json.JSONArray
import org.junit.Assert.*
import org.junit.Test

class E2eeTransportProtocolTest {
    @Test fun directoryPagesStayOnOneCheckpointAndPreserveEventOrder() {
        val scope = "personal:fixture"
        val revision = 2049
        val hash = "A".repeat(43)
        fun page(offset: Int, checkpoint: String = hash): JSONObject {
            val end = minOf(offset + 64, revision)
            return JSONObject().put("scopeId", scope).put("directoryRevision", revision).put("checkpointHash", checkpoint)
                .put("events", JSONArray((offset until end).toList()))
                .put("directoryPage", JSONObject().put("offset", offset).put("nextOffset", if (end == revision) JSONObject.NULL else end))
        }
        val first = page(0)
        val collected = E2eeTransportProtocol.collectDirectory(first, scope) { input ->
            assertEquals(scope, input.getString("scopeId"))
            assertEquals(revision, input.getInt("directoryRevision"))
            assertEquals(hash, input.getString("checkpointHash"))
            page(input.getInt("offset"))
        }
        assertTrue(first.has("directoryPage"))
        assertFalse(collected.has("directoryPage"))
        val events = collected.getJSONArray("events")
        assertEquals(revision, events.length())
        for (index in 0 until revision) assertEquals(index, events.getInt(index))
        val conflict = assertThrows(IllegalStateException::class.java) {
            E2eeTransportProtocol.collectDirectory(first, scope) { page(it.getInt("offset"), "B".repeat(43)) }
        }
        assertEquals("E2EE_DIRECTORY_CONFLICT", conflict.message)
    }
    @Test fun membershipGraphAndAtomicCallsUseOnlyExplicitAuthenticatedPostRoutes() {
        val routes=listOf("membership-graph","membership-atomic-begin","membership-atomic-page","membership-atomic-status","membership-atomic-cancel","membership-atomic-seal","membership-atomic-commit","membership-atomic-receipt","membership-atomic-receipt-page","membership-atomic-preview")
        for(route in routes){
            val path="/e2ee/v1/$route"
            assertTrue(allowedAuthSessionRoute("POST",path));assertFalse(allowedAuthSessionRoute("GET",path))
            for(suffix in listOf("/","?extra=1","-unknown"))assertFalse(allowedAuthSessionRoute("POST",path+suffix))
        }
        for(route in listOf("membership-graph","membership-atomic-preview","membership-atomic-receipt-page"))assertEquals(4*1024*1024,E2eeTransportProtocol.responseLimit("/e2ee/v1/$route"))
    }
    @Test fun onlyExplicitSessionBoundProtocolRoutesAreAllowed() {
        assertTrue(allowedAuthSessionRoute("GET", "/e2ee/v1/status"))
        for (path in listOf("bootstrap", "command", "read", "directory", "challenge", "source")) {
            assertTrue(allowedAuthSessionRoute("POST", "/e2ee/v1/$path"))
            assertFalse(allowedAuthSessionRoute("GET", "/e2ee/v1/$path"))
        }
        for (path in listOf("/e2ee/v1/raw-key", "/e2ee/v1/command?rawKey=bad", "/e2ee/v1/../workspace/key", "https://example.invalid/e2ee/v1/command"))
            assertFalse(allowedAuthSessionRoute("POST", path))
        assertFalse(allowedAuthSessionRoute("POST", "/e2ee/v1/status"))
    }
    @Test fun migrationAndCorruptionCodesSurviveTransportWithoutExposingServerDetails() {
        for (status in listOf(400, 401, 403, 404, 409, 422, 503))
            assertEquals("E2EE_MIGRATION_FENCED", E2eeTransportProtocol.errorCode(status, JSONObject().put("error", "E2EE_MIGRATION_FENCED")))
        for (code in listOf("SQL error with private details", "E2EE_BAD\nSECRET", "e2ee_invalid"))
            assertNull(E2eeTransportProtocol.errorCode(409, JSONObject().put("error", code)))
        assertNull(E2eeTransportProtocol.errorCode(200, JSONObject().put("error", "E2EE_BAD")))
    }
}
