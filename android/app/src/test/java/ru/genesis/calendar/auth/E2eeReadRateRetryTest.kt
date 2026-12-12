package ru.genesis.calendar.auth

import kotlinx.coroutines.runBlocking
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test

class E2eeReadRateRetryTest {
    @Test fun waitsForTheActualBoundaryWithoutPollingTheServer()=runBlocking {
        var calls=0;var waited=0L
        val value=e2eeReadWithRateRetry(current={},wait={waited+=it}) {
            calls++;if(calls==1)throw AuthFailure(AuthFailure.Kind.RATE_LIMIT,429,173)
            "verified"
        }
        assertEquals("verified",value);assertEquals(2,calls);assertEquals(173000L,waited)
    }
    @Test fun lockDuringBackoffPreventsAnotherRequest()=runBlocking {
        var open=true;var calls=0;var waited=0L
        val failure=runCatching {e2eeReadWithRateRetry(current={check(open){"locked"}},wait={waited+=it;open=false}) {
            calls++;throw AuthFailure(AuthFailure.Kind.RATE_LIMIT,429,600)
        }}.exceptionOrNull()
        assertTrue(failure is IllegalStateException);assertEquals(1,calls);assertEquals(1000L,waited)
    }
    @Test fun missingInvalidOrUnrelatedResponseNeverRetriesAndRetriesAreBounded()=runBlocking {
        for(failure in listOf(AuthFailure(AuthFailure.Kind.RATE_LIMIT,429),AuthFailure(AuthFailure.Kind.RATE_LIMIT,429,601),
            AuthFailure(AuthFailure.Kind.SERVER,503,2),AuthFailure(AuthFailure.Kind.UNAUTHORIZED,403,2))) {
            var calls=0
            assertSame(failure,runCatching {e2eeReadWithRateRetry(current={},wait={fail("Unexpected wait")}){calls++;throw failure}}.exceptionOrNull())
            assertEquals(1,calls)
        }
        var calls=0;var waited=0L;val repeated=AuthFailure(AuthFailure.Kind.RATE_LIMIT,429,2)
        assertSame(repeated,runCatching {e2eeReadWithRateRetry(current={},wait={waited+=it}){calls++;throw repeated}}.exceptionOrNull())
        assertEquals(3,calls);assertEquals(4000L,waited)
    }
    @Test fun migrationRetryUsesOriginalPacketAndActiveWritesStayExplicit()=runBlocking {
        fun put(payload: JSONObject) = JSONObject().put("command",
            JSONObject().put("action", "put").put("operationId", "original").put("payload", payload))
        var waited = 0L
        val packets = mutableListOf<String>()
        val migrating = put(JSONObject().put("migrationId", "migration"))
        val receipt = e2eeMigrationWithRateRetry(migrating, {}, { waited += it }) { sent ->
            packets.add(sent.toString())
            sent.remove("command")
            if (packets.size == 1) throw AuthFailure(AuthFailure.Kind.RATE_LIMIT, 429, 2)
            JSONObject().put("revision", 1)
        }
        assertEquals(listOf(migrating.toString(), migrating.toString()), packets)
        assertEquals(2000L, waited)
        assertEquals(1, receipt.getInt("revision"))
        val limited = AuthFailure(AuthFailure.Kind.RATE_LIMIT, 429, 2)
        assertSame(limited, runCatching {
            e2eeMigrationWithRateRetry(put(JSONObject()), {}, { fail("Unexpected wait") }) { throw limited }
        }.exceptionOrNull())
    }
}
