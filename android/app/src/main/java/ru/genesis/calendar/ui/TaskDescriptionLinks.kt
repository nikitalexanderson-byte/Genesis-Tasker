package ru.genesis.calendar.ui

import android.graphics.BitmapFactory
import android.util.Base64
import androidx.compose.foundation.Image
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.size
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedCard
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalUriHandler
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.LinkAnnotation
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.TextLinkStyles
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.style.TextDecoration
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.text.withLink
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.delay
import org.json.JSONObject
import ru.genesis.calendar.auth.AuthController
import java.net.IDN
import java.net.URI
import java.util.Locale

internal data class TaskDescriptionLink(val text: String, val href: String, val domain: String, val start: Int)

private val taskUrlPattern = Regex("""(?<![\p{L}\p{N}_/:=])https?://[^\s<>"`\p{Cc}\p{Cf}\p{Z}‘-‟«»]+""", RegexOption.IGNORE_CASE)
private val taskUrlBrackets = mapOf(')' to '(', ']' to '[', '}' to '{')

internal fun taskDescriptionLinks(description: String): List<TaskDescriptionLink> =
    taskUrlPattern.findAll(description).mapNotNull { match ->
        if (match.value.length > 2048) return@mapNotNull null
        var text = match.value.trimEnd('.', ',', '!', '?', ';', ':', '…', '\'', '。', '，', '！', '？')
        while (true) {
            val closing = text.lastOrNull() ?: break
            val opening = taskUrlBrackets[closing] ?: break
            if (text.count { it == opening } >= text.count { it == closing }) break
            text = text.dropLast(1)
        }
        if ('\\' in text) return@mapNotNull null
        runCatching {
            val url = URI(text)
            val authority = url.rawAuthority ?: return@mapNotNull null
            if ('@' in authority) return@mapNotNull null
            val scheme = url.scheme.lowercase(Locale.ROOT)
            val host = if (authority.startsWith("[")) url.host ?: return@mapNotNull null else
                IDN.toASCII(authority.substringBefore(':'), IDN.USE_STD3_ASCII_RULES)
            if (host.isEmpty()) return@mapNotNull null
            val portPart = authority.substring(if (authority.startsWith("[")) authority.indexOf(']') + 1 else authority.substringBefore(':').length)
            val port = if (portPart.isEmpty()) null else portPart.removePrefix(":").toIntOrNull()?.takeIf { it in 0..65535 }
                ?: return@mapNotNull null
            val domain = host.lowercase(Locale.ROOT) +
                if (port != null && !(scheme == "http" && port == 80) && !(scheme == "https" && port == 443)) ":$port" else ""
            val href = URI(buildString {
                append("$scheme://$domain")
                append(url.rawPath.takeUnless { it.isNullOrEmpty() } ?: "/")
                url.rawQuery?.let { append("?").append(it) }
                url.rawFragment?.let { append("#").append(it) }
            }).toASCIIString()
            TaskDescriptionLink(text, href, domain, match.range.first)
        }.getOrNull()
    }.toList()

@Composable
internal fun TaskDescriptionText(description: String) {
    val links = remember(description) { taskDescriptionLinks(description) }
    val messageLabel = genesisTranslate("К сообщению")
    val text = remember(description, links, messageLabel) {
        buildAnnotatedString {
            var offset = 0
            for (link in links) {
                append(description.substring(offset, link.start))
                withLink(LinkAnnotation.Url(link.href, TextLinkStyles(style = SpanStyle(textDecoration = TextDecoration.Underline)))) {
                    val url = android.net.Uri.parse(link.href)
                    val message = url.host?.trimEnd('.')?.matches(Regex("(^|.*\\.)genesiscalendar\\.(com|ru)")) == true &&
                        url.getQueryParameter("affairs") == "shared" && url.getQueryParameter("taskAction") == "comments" &&
                        listOf("space", "project", "task", "comment").all { url.getQueryParameter(it)?.matches(Regex("[A-Za-z0-9_-]{1,100}")) == true }
                    append(if (message) messageLabel else link.text)
                }
                offset = link.start + link.text.length
            }
            append(description.substring(offset))
        }
    }
    if (description.isNotBlank()) UntranslatedText(text)
}

@Composable
internal fun TaskLinkPreviews(description: String, taskId: String? = null) {
    val links = remember(description) { taskDescriptionLinks(description).distinctBy { it.href } }
    var hidden by remember(taskId) { mutableStateOf(emptySet<String>()) }
    val visible = links.asSequence().filterNot { it.href in hidden }.take(3).toList()
    if (visible.isEmpty()) return
    val context = LocalContext.current
    val auth = remember(context) { AuthController.get(context) }
    val snapshot by auth.state.collectAsStateWithLifecycle()
    val user = snapshot.user?.takeIf { snapshot.ready && !snapshot.requiresSignIn }
    Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
        for (link in visible) {
            key(taskId, user?.uid, user?.privateVault, link.href) {
                TaskLinkCard(auth, link, user?.uid, user?.privateVault == true) { hidden = hidden + link.href }
            }
        }
    }
}

@Composable
private fun TaskLinkCard(auth: AuthController, link: TaskDescriptionLink, owner: String?, protectedAccount: Boolean, onHide: () -> Unit) {
    val uriHandler = LocalUriHandler.current
    val hide = genesisTranslate("Скрыть")
    val genesisLink = URI(link.href).host?.trimEnd('.')?.matches(Regex("(^|.*\\.)genesiscalendar\\.(com|ru)")) == true
    val consentRequired = protectedAccount && !genesisLink
    var approved by remember { mutableStateOf(false) }
    var loaded by remember { mutableStateOf(false) }
    var preview by remember { mutableStateOf<JSONObject?>(null) }
    LaunchedEffect(link.href, owner, approved, consentRequired) {
        if (owner == null || consentRequired && !approved) return@LaunchedEffect
        if (!approved) delay(600)
        preview = try { auth.taskLinkPreview(owner, link.href, approved) }
        catch (cancelled: CancellationException) { throw cancelled }
        catch (_: Exception) { null }
        loaded = true
    }
    val imageUri = preview?.optString("image")?.takeIf { value ->
        value.length <= 263_000 && listOf("image/png", "image/jpeg", "image/webp", "image/gif").any { value.startsWith("data:$it;base64,") }
    }
    val image = remember(imageUri) {
        imageUri?.let { value ->
            runCatching {
                val bytes = Base64.decode(value.substringAfter(','), Base64.DEFAULT)
                BitmapFactory.decodeByteArray(bytes, 0, bytes.size)?.asImageBitmap()
            }.getOrNull()
        }
    }
    OutlinedCard(Modifier.fillMaxWidth()) {
        Row(verticalAlignment = Alignment.Top) {
            Column(Modifier.weight(1f)) {
                TextButton(onClick = { runCatching { uriHandler.openUri(link.href) } }, modifier = Modifier.fillMaxWidth()) {
                    Row(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.CenterVertically) {
                        if (image != null) Image(image, null, Modifier.size(56.dp), contentScale = ContentScale.Crop)
                        Column(Modifier.weight(1f)) {
                            preview?.optString("title")?.takeIf { it.isNotBlank() }?.let { title ->
                                UntranslatedText(title, style = MaterialTheme.typography.titleSmall)
                            }
                            preview?.optString("description")?.takeIf { it.isNotBlank() }?.let { description ->
                                UntranslatedText(description, style = MaterialTheme.typography.bodySmall)
                            }
                            UntranslatedText(link.domain, maxLines = 1, overflow = TextOverflow.Ellipsis)
                        }
                    }
                }
                if (owner != null && consentRequired && !approved) {
                    Text(genesisTranslate("GENESIS запросит страницу по ссылке, включая путь и параметры. Сайт, а также адресаты перенаправлений и запросов изображений увидят свои запросы. Фрагмент после # останется на устройстве."), style = MaterialTheme.typography.bodySmall)
                    TextButton(onClick = { approved = true }) { Text(genesisTranslate("Загрузить предпросмотр")) }
                }
                if (approved && loaded && preview == null) Text(genesisTranslate("Предпросмотр недоступен"))
            }
            IconButton(onClick = onHide, modifier = Modifier.size(48.dp).semantics { contentDescription = hide }) {
                GenesisLucideIcon("x")
            }
        }
    }
}
