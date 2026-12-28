package ru.genesis.calendar.ui

import android.content.Context
import android.widget.Toast
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.launch
import org.json.JSONObject
import ru.genesis.calendar.GenesisApplication
import ru.genesis.calendar.auth.AuthApiError
import ru.genesis.calendar.auth.AuthController
import ru.genesis.calendar.security.E2eeScopeClient
import ru.genesis.calendar.security.NativePrivateProducts
import java.util.concurrent.atomic.AtomicBoolean

internal fun personalDeviceCopy(context: Context, language: String): JSONObject =
    context.assets.open("personal-device-revocation-copy-v1.json").bufferedReader().use {
        val copy = JSONObject(it.readText())
        copy.optJSONObject(language) ?: copy.getJSONObject("en")
    }

@Composable
internal fun PersonalTrustedDevicesSettings(language: String) {
    val context = LocalContext.current
    val app = context.applicationContext as GenesisApplication
    val auth = remember(app) { AuthController.get(app) }
    val state by auth.state.collectAsStateWithLifecycle()
    val revision by NativePrivateProducts.custodyRevision.collectAsStateWithLifecycle()
    val scope = app.workspaceScope
    val owner = state.user?.takeIf { it.privateVault }?.uid ?: return
    val account = remember(scope, owner, revision) {
        runCatching { NativePrivateProducts.account(scope, owner) }.getOrNull()
    } ?: return
    val done = remember(context, language) { personalDeviceCopy(context, language).getString("done") }
    key(account) {
        PersonalTrustedDevicesPanel(
            language = language,
            online = !account.offline && !state.requiresSignIn,
            load = { guard -> auth.reviewPersonalDevices(account, guard) },
            revoke = { review, target, guard ->
                auth.revokePersonalDevice(account, review, target, onCommitted = {
                    Toast.makeText(app, done, Toast.LENGTH_LONG).show()
                }, guard = guard)
            },
        )
    }
}

@Composable
internal fun PersonalTrustedDevicesPanel(
    language: String,
    online: Boolean,
    load: suspend (() -> Unit) -> E2eeScopeClient.PersonalDeviceReview,
    revoke: suspend (E2eeScopeClient.PersonalDeviceReview, String, () -> Unit) -> Unit,
) {
    val context = LocalContext.current
    val copy = remember(context, language) { personalDeviceCopy(context, language) }
    val lifecycle = LocalLifecycleOwner.current.lifecycle
    val coroutine = rememberCoroutineScope()
    var review by remember { mutableStateOf<E2eeScopeClient.PersonalDeviceReview?>(null) }
    var selected by remember { mutableStateOf<String?>(null) }
    var notice by remember { mutableStateOf<String?>(null) }
    var busy by remember { mutableStateOf(false) }
    val alive = remember(lifecycle) { AtomicBoolean(true) }
    val foreground = remember(lifecycle) { AtomicBoolean(lifecycle.currentState.isAtLeast(Lifecycle.State.RESUMED)) }
    DisposableEffect(lifecycle) {
        val observer = LifecycleEventObserver { _, event ->
            when (event) {
                Lifecycle.Event.ON_RESUME -> foreground.set(true)
                Lifecycle.Event.ON_PAUSE -> {
                    foreground.set(false)
                    selected = null
                    review = null
                }
                else -> Unit
            }
        }
        lifecycle.addObserver(observer)
        onDispose { alive.set(false); lifecycle.removeObserver(observer) }
    }
    fun requireForeground() {
        check(alive.get() && foreground.get()) { "E2EE_FOREGROUND_REQUIRED" }
    }
    fun run(failure: String, work: suspend () -> Unit) {
        if (busy || !online) return
        busy = true
        notice = null
        coroutine.launch {
            try {
                requireForeground()
                work()
            } catch (cancel: CancellationException) {
                throw cancel
            } catch (error: Exception) {
                if (alive.get() && foreground.get()) {
                    val code = (error as? AuthApiError)?.code ?: error.message
                    val key = when (code) {
                        "E2EE_DEVICE_REVIEW_STALE", "E2EE_DIRECTORY_CONFLICT", "E2EE_MANIFEST_MISMATCH" -> "changed"
                        "E2EE_PENDING_SAVE_REQUIRED" -> "pending"
                        "E2EE_REVOCATION_PENDING" -> "revocationUnconfirmed"
                        "E2EE_REVOCATION_SIGN_IN_REQUIRED" -> "done"
                        else -> failure
                    }
                    notice = copy.getString(key)
                }
            } finally {
                if (alive.get()) busy = false
            }
        }
    }
    Column(Modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(12.dp)) {
        Text(copy.getString("title"), style = MaterialTheme.typography.titleLarge)
        if (!online) {
            Text(copy.getString("online"))
            return@Column
        }
        OutlinedButton({
            review = null
            run("loadError") {
                val latest = load(::requireForeground)
                requireForeground()
                review = latest
            }
        }, enabled = !busy, modifier = Modifier.heightIn(min = 48.dp).testTag("personal-devices-load")) {
            Text(copy.getString("load"))
        }
        review?.let { roster ->
            for (id in roster.devices) {
                Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
                    UntranslatedText(id, style = MaterialTheme.typography.bodyMedium)
                    if (id == roster.currentDevice) {
                        Text(copy.getString("current"), style = MaterialTheme.typography.bodySmall)
                    } else {
                        TextButton({ selected = id }, enabled = !busy, modifier = Modifier.heightIn(min = 48.dp)
                            .testTag("personal-device-revoke-$id")) { Text(copy.getString("revoke")) }
                    }
                }
            }
            selected?.let { target ->
                AlertDialog(
                    onDismissRequest = { selected = null },
                    title = { Text(copy.getString("revoke")) },
                    text = {
                        Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                            UntranslatedText(target, style = MaterialTheme.typography.bodyMedium)
                            Text(copy.getString("confirm"))
                        }
                    },
                    dismissButton = {
                        TextButton({ selected = null }, modifier = Modifier.heightIn(min = 48.dp)) {
                            Text(copy.getString("cancel"))
                        }
                    },
                    confirmButton = {
                        Button({
                            selected = null
                            review = null
                            run("submitError") {
                                revoke(roster, target, ::requireForeground)
                                if (alive.get() && foreground.get()) notice = copy.getString("done")
                            }
                        }, enabled = !busy, modifier = Modifier.heightIn(min = 48.dp)
                            .testTag("personal-device-confirm-revoke")) { Text(copy.getString("revoke")) }
                    },
                )
            }
        }
        val message = if (busy) copy.getString("working") else notice
        message?.let { Text(it, Modifier.semantics { liveRegion = LiveRegionMode.Polite }) }
    }
}
