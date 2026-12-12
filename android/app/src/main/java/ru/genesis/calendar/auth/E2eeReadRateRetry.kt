package ru.genesis.calendar.auth

import kotlinx.coroutines.delay
import org.json.JSONObject

private const val MAX_READ_RATE_RETRIES = 2
private const val MAX_RETRY_AFTER_SECONDS = 600
internal const val E2EE_SIGNED_READ_RATE_WAIT_MILLIS = MAX_READ_RATE_RETRIES * MAX_RETRY_AFTER_SECONDS * 1000L

internal fun e2eeReadRetrySeconds(failure: AuthFailure, retries: Int): Int? =
    failure.retryAfterSeconds?.takeIf {
        failure.kind == AuthFailure.Kind.RATE_LIMIT && failure.httpStatus == 429 && it in 1..MAX_RETRY_AFTER_SECONDS && retries < MAX_READ_RATE_RETRIES
    }

/** Only an unobserved, signed read may wait and retry here. Legacy source
 * observation and mutation custody keep their own immutable request journals. */
internal suspend fun <T> e2eeReadWithRateRetry(
    current: () -> Unit,
    wait: suspend (Long) -> Unit = { delay(it) },
    request: suspend () -> T
): T = e2eeWithBoundedRateRetry(current, wait, request)

/** The coordinator has durably saved this exact signed command. Only the
 * migration upload and finalization protocol can replay it after rate limiting. */
internal suspend fun e2eeMigrationWithRateRetry(
    signed: JSONObject,
    current: () -> Unit,
    wait: suspend (Long) -> Unit = { delay(it) },
    send: suspend (JSONObject) -> JSONObject
): JSONObject {
    val wire = signed.toString()
    val command = signed.getJSONObject("command")
    val retryable = command.getString("action") in setOf("put", "migration-resume", "migration-verify", "migration-commit") &&
        command.getJSONObject("payload").opt("migrationId") is String
    if (!retryable) return send(JSONObject(wire))
    return e2eeWithBoundedRateRetry(current, wait) { send(JSONObject(wire)) }
}

private suspend fun <T> e2eeWithBoundedRateRetry(
    current: () -> Unit,
    wait: suspend (Long) -> Unit,
    request: suspend () -> T
): T {
    var retries=0
    while(true) {
        current()
        try {return request().also{current()}}
        catch(failure:AuthFailure) {
            val seconds=e2eeReadRetrySeconds(failure,retries)?:throw failure
            retries++
            // Check lock/owner/generation throughout a potentially long server
            // backoff, without occupying an IO thread or sending more requests.
            repeat(seconds) {current();wait(1000);current()}
        }
    }
}
