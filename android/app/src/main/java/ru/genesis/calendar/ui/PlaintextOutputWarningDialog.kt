package ru.genesis.calendar.ui

import androidx.compose.foundation.layout.heightIn
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import org.json.JSONObject
import ru.genesis.calendar.security.NativePlaintextOutputWarning

@Composable
internal fun PlaintextOutputWarningDialog(language: String) {
    val context = LocalContext.current.applicationContext
    val warning = remember(context) { NativePlaintextOutputWarning.get(context) }
    val visible by warning.visible.collectAsStateWithLifecycle()
    val scope = rememberCoroutineScope()
    LaunchedEffect(warning) {
        withContext(Dispatchers.IO) { warning.refresh() }
    }
    if (!visible) return
    val message = remember(context, language) {
        val catalog = context.assets.open("content-file-copy-v1.json").bufferedReader().use {
            JSONObject(it.readText())
        }
        (catalog.optJSONObject(language) ?: catalog.getJSONObject("en")).getString("incomplete")
    }
    AlertDialog(
        onDismissRequest = {},
        text = { UntranslatedText(message) },
        confirmButton = {
            TextButton(
                onClick = {
                    scope.launch(Dispatchers.IO) {
                        runCatching { warning.acknowledge() }
                    }
                },
                modifier = Modifier.heightIn(min = 48.dp).testTag("plaintext-output-warning-close")
            ) { Text("Закрыть") }
        }
    )
}
