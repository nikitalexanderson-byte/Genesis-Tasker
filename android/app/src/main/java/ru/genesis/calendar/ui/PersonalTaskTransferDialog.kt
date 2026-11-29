package ru.genesis.calendar.ui

import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.launch
import org.json.JSONArray
import org.json.JSONObject
import ru.genesis.calendar.auth.AccountSettings
import ru.genesis.calendar.auth.SharedWorkspaceGateway
import ru.genesis.calendar.data.LocalTask

private fun JSONArray.projectRows(): List<JSONObject> = (0 until length()).map(::getJSONObject)

internal fun privateMoveRestriction(task: LocalTask, account: AccountSettings?, allowCategory: Boolean = false, allowTags: Boolean = false): Boolean {
    val source = runCatching { JSONObject(task.sourceFieldsJson) }.getOrDefault(JSONObject())
    fun hasText(key: String) = !source.isNull(key) && source.optString(key).let { it.isNotBlank() && it != "null" }
    fun hasItems(key: String) = (source.optJSONArray(key)?.length() ?: 0) > 0
    if (task.title != task.title.trim().replace(Regex("\\s+"), " ") || task.description != task.description.trim()) return true
    if (account?.calendarConnected != false || task.done || task.time.isNotBlank() || task.priority != 5 ||
        (!allowCategory && task.categoryId != null) || task.recurrence.enabled || task.reminderAt != null || task.reminders.orEmpty().isNotEmpty()) return true
    if (source.optString("calendarMode") != "profane" || hasText("calendarNote") ||
        source.optString("endDate").let { it.isNotBlank() && it != "null" && it != task.date }) return true
    if (hasText("googleEventId") || hasText("googleTaskId") || hasText("googleTaskListId") ||
        hasText("googleAccountId") || (source.optJSONObject("googleLinks")?.length() ?: 0) > 0 ||
        hasItems("syncAccountIds") || (!allowTags && hasItems("tags")) || hasItems("dependsOnIds") ||
        hasItems("yandexAttendees") || hasItems("yandexOptionalAttendees") || hasItems("yandexReminders") ||
        hasText("yandexLocation") || hasText("yandexTelemostUrl") ||
        source.optString("yandexEntryType") == "meeting" ||
        source.optString("createdIn", "genesis") != "genesis") return true
    return false
}

@Composable
internal fun PersonalTaskTransferDialog(task: LocalTask, gateway: SharedWorkspaceGateway,
    publishTask: suspend (String, JSONObject) -> JSONObject,
    account: AccountSettings?, language: String, moveAllowed: Boolean, onDismiss: () -> Unit,
    beforeMove: suspend (LocalTask) -> Unit, onMoved: suspend (LocalTask) -> Unit,
    onPublished: () -> Unit) {
    val en = language == "en"
    val scope = rememberCoroutineScope()
    var spaces by remember(task.id) { mutableStateOf<List<JSONObject>>(emptyList()) }
    var spaceId by remember(task.id) { mutableStateOf("") }
    var projects by remember(task.id) { mutableStateOf<List<JSONObject>>(emptyList()) }
    var projectId by remember(task.id) { mutableStateOf("") }
    var spaceMenuOpen by remember { mutableStateOf(false) }
    var projectMenuOpen by remember { mutableStateOf(false) }
    var loading by remember { mutableStateOf(true) }
    var includeDescription by remember { mutableStateOf(true) }
    var includeDate by remember { mutableStateOf(true) }
    var busy by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf("") }
    val canMove = moveAllowed && !privateMoveRestriction(task, account) && includeDescription && includeDate
    val publishedTitle = task.title.trim().replace(Regex("\\s+"), " ")
    val publishedDescription = if (includeDescription) task.description.trim() else ""

    LaunchedEffect(task.id) {
        try {
            spaces = gateway.sharedSpaces().getJSONArray("spaces").projectRows()
        } catch (cause: CancellationException) { throw cause }
        catch (cause: Exception) { error = cause.message ?: "Не удалось загрузить данные" }
        finally { loading = false }
    }
    LaunchedEffect(spaceId) {
        if (spaceId.isBlank()) return@LaunchedEffect
        loading = true
        try {
            projects = gateway.sharedProjects(spaceId).getJSONArray("projects").projectRows().filter {
                it.optInt("isInbox") == 0 && it.optString("kind", "project") == "project" &&
                    it.optString("role") in setOf("owner", "manager", "member")
            }
        }
        catch (cause: CancellationException) { throw cause }
        catch (cause: Exception) { error = cause.message ?: "Не удалось загрузить данные" }
        finally { loading = false }
    }

    fun publish(move: Boolean) {
        val destination = projectId
        if (busy || destination.isBlank() || (move && !canMove)) return
        busy = true; error = ""
        scope.launch {
            try {
                if (move) beforeMove(task)
                val description = publishedDescription
                val dueDate = if (includeDate) task.date else null
                // The shared create route resolves an empty status to this project's open Chaos box.
                val fields = JSONObject().put("title", publishedTitle).put("description", description)
                    .put("dueDate", dueDate ?: JSONObject.NULL).put("statusId", "")
                if (move) fields.put("sourceTaskId", task.id)
                val published = publishTask(destination, fields).optJSONObject("task")
                if (published == null || published.optString("id").isBlank() ||
                    published.optBoolean("pending") || published.optString("projectId") != destination ||
                    published.optString("title") != publishedTitle || published.optString("description") != description ||
                    published.optString("statusId") != "chaos-open:$destination" ||
                    (published.optString("dueDate").takeUnless { published.isNull("dueDate") } != dueDate)) {
                    error = if (en) "The server did not confirm the shared task." else "Сервер не подтвердил создание общей задачи."
                    return@launch
                }
                if (move) onMoved(task)
                onPublished()
                onDismiss()
            } catch (cause: CancellationException) { throw cause }
            catch (cause: Exception) { error = cause.message ?: if (en) "Could not publish the task." else "Не удалось опубликовать задачу." }
            finally { busy = false }
        }
    }

    AlertDialog(onDismissRequest = { if (!busy) onDismiss() },
        modifier = Modifier.testTag("personal-task-transfer"),
        title = { Text(if (en) "Move to shared projects" else "Переместить в общие") },
        text = { Column(Modifier.fillMaxWidth().verticalScroll(rememberScrollState()),
            verticalArrangement = Arrangement.spacedBy(10.dp)) {
            Text(if (en) "Review what project members will see. Shared data is processed by the GENESIS server."
                else "Проверьте, что увидят участники. Общие данные обрабатываются сервером GENESIS.")
            Box {
                TextButton(onClick = { spaceMenuOpen = true }, enabled = !busy && spaces.isNotEmpty(),
                    modifier = Modifier.heightIn(min = 48.dp).menuAnchorBackground(spaceMenuOpen)
                        .testTag("transfer-space")) {
                    Text(spaces.firstOrNull { it.optString("id") == spaceId }?.optString("title")
                        ?: genesisTranslate("Пространство"), translate = false)
                }
                DropdownMenu(expanded = spaceMenuOpen, onDismissRequest = { spaceMenuOpen = false }) {
                    spaces.forEach { space ->
                        val id = space.getString("id")
                        DropdownMenuItem(text = { UntranslatedText(space.optString("title")) },
                            modifier = Modifier.testTag("transfer-space-$id"), onClick = {
                                spaceMenuOpen = false
                                if (spaceId != id) {
                                    projectId = ""; projects = emptyList(); error = ""; loading = true
                                    spaceId = id
                                }
                            })
                    }
                }
            }
            if (spaceId.isNotBlank()) Box {
                TextButton(onClick = { projectMenuOpen = true }, enabled = !busy && projects.isNotEmpty(),
                    modifier = Modifier.heightIn(min = 48.dp).menuAnchorBackground(projectMenuOpen)
                        .testTag("transfer-project")) {
                    Text(projects.firstOrNull { it.optString("id") == projectId }?.optString("title")
                        ?: genesisTranslate("Проект"), translate = false)
                }
                DropdownMenu(expanded = projectMenuOpen, onDismissRequest = { projectMenuOpen = false }) {
                    projects.forEach { project ->
                        val id = project.getString("id")
                        DropdownMenuItem(text = { UntranslatedText(project.optString("title")) },
                            modifier = Modifier.testTag("transfer-project-$id"), onClick = {
                                projectId = id; projectMenuOpen = false; error = ""
                            })
                    }
                }
            }
            if (loading) WorkspaceLoadingLine(Modifier.fillMaxWidth())
            else if (error.isBlank() && (spaces.isEmpty() || (spaceId.isNotBlank() && projects.isEmpty()))) {
                Text(if (spaces.isEmpty()) "Нет доступного общего пространства." else "Сначала создайте общий проект")
            }
            if (projectId.isNotBlank()) Text("Хаос-бокс проекта", style = MaterialTheme.typography.labelLarge)
            Text(if (en) "Members will see" else "Участники увидят", style = MaterialTheme.typography.titleSmall)
            Text(publishedTitle, style = MaterialTheme.typography.bodyLarge)
            if (task.description.isNotBlank()) Row {
                Checkbox(checked = includeDescription, onCheckedChange = { includeDescription = it })
                Text("${if (en) "Description" else "Описание"}: ${task.description.trim()}")
            }
            Row {
                Checkbox(checked = includeDate, onCheckedChange = { includeDate = it })
                Text("${if (en) "Due date" else "Срок"}: ${task.date}")
            }
            Text(if (en) "The shared copy starts open. Completion history, time, reminders, repetition, tags, priority, calendar settings and Google links are not transferred."
                else "Общая копия создаётся открытой. История завершения, время, напоминания, повторения, теги, приоритет, параметры календаря и связи Google не передаются.",
                style = MaterialTheme.typography.bodySmall)
            if (!canMove) Text(if (en) "This task can be copied; the personal original stays in place."
                else "Эту задачу можно скопировать; личный оригинал останется на месте.", style = MaterialTheme.typography.bodySmall)
            if (error.isNotBlank()) Text(error, color = MaterialTheme.colorScheme.error)
        } },
        confirmButton = { DialogActionRow(
            DialogIconAction("Отмена", AffairsAction.BACK, onDismiss, enabled = !busy),
            DialogIconAction("Копировать", AffairsAction.COPY, { publish(false) },
                enabled = !busy && projectId.isNotBlank()),
            DialogIconAction("Переместить", AffairsAction.MOVE, { publish(true) },
                enabled = !busy && projectId.isNotBlank() && canMove, modifier = Modifier.testTag("confirm-transfer-task"))
        ) })
}
