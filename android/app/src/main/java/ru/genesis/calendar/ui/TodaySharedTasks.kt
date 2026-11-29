package ru.genesis.calendar.ui

import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.TextButton
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.style.TextDecoration
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.launch
import org.json.JSONObject
import ru.genesis.calendar.auth.SharedWorkspaceGateway

/** A separate query for the actual Today date; calendar selection never changes this list. */
@Composable
internal fun TodaySharedTasks(reader: SharedTaskListReader, date: String,
    onOpen: (SharedCalendarEntry) -> Unit, gateway: SharedWorkspaceGateway? = null,
    onEdit: ((SharedCalendarEntry) -> Unit)? = null, modifier: Modifier = Modifier,
    dropHighlighted: Boolean = false) {
    val scope = rememberCoroutineScope()
    val page = reader.pageState.value
    val rows = page?.optJSONArray("tasks")
    var taskFeedback by remember(date) { mutableStateOf<Pair<String, Boolean>?>(null) }
    val en = LocalGenesisLanguage.current == "en"
    fun refresh(more: Boolean = false) { scope.launch {
        try { if (more) reader.more() else reader.refresh() }
        catch (cancelled: CancellationException) { throw cancelled }
    } }
    TodayTaskGroup("${genesisTranslate("Общие")} · ${page?.optInt("total") ?: 0}",
        modifier.testTag("today-shared-tasks"), dropHighlighted = dropHighlighted) {
            if (reader.busy && page == null) WorkspaceLoadingLine(Modifier.fillMaxWidth())
            else if (page != null && (page.optInt("total") == 0)) TodayTaskEmptyState("На сегодня задач нет")
            for (index in 0 until (rows?.length() ?: 0)) {
                val row = rows!!.getJSONObject(index)
                if (row.optString("dueDate") != date) continue
                val task = SharedCalendarEntry(row.getString("id"), row.getString("title"), date,
                    row.optString("projectTitle"), !row.isNull("completedAt"), row.getString("projectId"), row.getString("spaceId"))
                key(task.id) {
                    val actions: @Composable (() -> Unit)? = gateway?.let { service ->
                        { TodaySharedTaskMenu(task, row, service, { reader.refresh() }, onEdit) { taskFeedback = it } }
                    }
                    TodayTaskRow(task.completed, { onOpen(task) },
                        modifier = Modifier.testTag("today-shared-task-${task.id}"), actions = actions) {
                        UntranslatedText(task.title, style = MaterialTheme.typography.titleMedium,
                            textDecoration = if (task.completed) TextDecoration.LineThrough else null)
                        Text(date, style = MaterialTheme.typography.bodySmall,
                            color = MaterialTheme.colorScheme.onSurfaceVariant)
                        if (task.projectTitle.isNotBlank()) UntranslatedText(task.projectTitle,
                            style = MaterialTheme.typography.labelSmall,
                            color = if (task.completed) completedTaskInk else MaterialTheme.colorScheme.primary)
                    }
                }
            }
            if (page?.optBoolean("hasMore") == true) TextButton(onClick = { refresh(true) }, enabled = !reader.busy) {
                Text(if (en) "Show more" else "Показать ещё")
            }
    taskFeedback?.let { (message, isError) -> Text(message,
        color = if (isError) MaterialTheme.colorScheme.error else MaterialTheme.colorScheme.onSurfaceVariant) }
    if (reader.error.isNotBlank()) {
        Text("Не удалось загрузить данные",
            color = MaterialTheme.colorScheme.error)
        TextButton(onClick = { refresh() }, enabled = !reader.busy) { Text(if (en) "Retry" else "Повторить") }
    }
    }
}

@Composable
private fun TodaySharedTaskMenu(task: SharedCalendarEntry, row: JSONObject, gateway: SharedWorkspaceGateway,
    refresh: suspend () -> Unit, onEdit: ((SharedCalendarEntry) -> Unit)?,
    onFeedback: (Pair<String, Boolean>?) -> Unit) {
    var open by remember { mutableStateOf(false) }
    var snapshot by remember { mutableStateOf<JSONObject?>(null) }
    var moveOpen by remember { mutableStateOf(false) }
    var trash by remember { mutableStateOf<JSONObject?>(null) }
    var busy by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf("") }
    val scope = rememberCoroutineScope()
    val project = snapshot?.optJSONObject("project")
    val canEdit = sharedTaskCanEdit(project)
    val canOrganize = project?.optBoolean("canOrganizeTasks") == true
    val status = row.optString("statusId").takeUnless { it == "null" }.orEmpty()
    val boards = snapshot?.optJSONArray("statuses")?.let { statuses ->
        (0 until statuses.length()).mapNotNull(statuses::optJSONObject)
    }.orEmpty()

    fun run(action: suspend () -> Unit) {
        if (busy) return
        busy = true
        error = ""
        onFeedback(null)
        scope.launch {
            try { action() }
            catch (cancelled: CancellationException) { throw cancelled }
            catch (failure: Exception) {
                error = sharedTaskLifecycleError(failure.message)
                if (!open && !moveOpen) onFeedback(error to true)
            }
            finally { busy = false }
        }
    }
    Box {
        AffairsIconButton(genesisTranslate("Действия с задачей") + ": " + task.title, AffairsAction.TASK_MENU, {
            open = true
            snapshot = null
            run { snapshot = gateway.sharedProject(task.projectId) }
        }, Modifier.testTag("today-shared-actions-${task.id}"), enabled = !busy && !row.optBoolean("pending"),
            translate = false, menuOpen = open)
        DropdownMenu(open, { open = false }) {
            if (busy) WorkspaceLoadingLine(Modifier.width(180.dp).padding(12.dp))
            else if (error.isNotBlank()) Text(error, Modifier.widthIn(max = 240.dp).padding(12.dp))
            else if (!canEdit && !canOrganize) Text("Нет доступа", Modifier.padding(12.dp))
            if (canEdit && onEdit != null) DropdownMenuItem(
                text = { Text("Редактировать задачу") }, leadingIcon = { AffairsActionIcon(AffairsAction.EDIT) },
                modifier = Modifier.testTag("today-shared-edit-${task.id}"), onClick = { open = false; onEdit(task) })
            if (canOrganize) {
                DropdownMenuItem(text = { Text("Переместить задачу") }, leadingIcon = { AffairsActionIcon(AffairsAction.MOVE) },
                    modifier = Modifier.testTag("today-shared-move-${task.id}"),
                    onClick = { open = false; moveOpen = true })
                DropdownMenuItem(text = { Text("В корзину", color = MaterialTheme.colorScheme.error) },
                    leadingIcon = { AffairsActionIcon(AffairsAction.DELETE) },
                    modifier = Modifier.testTag("today-shared-trash-${task.id}"), onClick = {
                        open = false
                        run { trash = gateway.sharedTask(task.projectId, task.id).getJSONObject("task") }
                    })
            }
        }
    }
    if (moveOpen) {
        fun move(destination: String) = run {
            val current = gateway.sharedTask(task.projectId, task.id).getJSONObject("task")
            val siblings = snapshot?.optJSONArray("tasks")
            val position = (0 until (siblings?.length() ?: 0)).count {
                siblings?.optJSONObject(it)?.optString("statusId") == destination
            }
            val moved = gateway.moveSharedTask(task.projectId, task.id, JSONObject()
                .put("destinationProjectId", task.projectId).put("statusId", destination)
                .put("expectedRevision", current.getInt("revision")).put("position", position))
            moveOpen = false
            if (moved.getJSONObject("task").optBoolean("pending")) {
                onFeedback("Перенос сохранён на устройстве и синхронизируется после подключения." to false)
            } else refresh()
        }
        AlertDialog(onDismissRequest = { if (!busy) moveOpen = false },
            title = { Text("Куда перенести задачу?") },
            text = {
                Column(Modifier.heightIn(max = 320.dp)
                    .verticalScroll(rememberScrollState())) {
                    TextButton(onClick = { move("") }, enabled = !busy && status.isNotBlank()) { Text("Хаос-бокс проекта") }
                    boards.forEach { board ->
                        val boardId = board.getString("id")
                        TextButton(onClick = { move(boardId) }, enabled = !busy && boardId != status) {
                            UntranslatedText(board.getString("title"))
                        }
                    }
                    if (error.isNotBlank()) Text(error, color = MaterialTheme.colorScheme.error)
                }
            }, confirmButton = { TextButton(onClick = { moveOpen = false }, enabled = !busy) { Text("Отмена") } })
    }
    trash?.let { current ->
        SharedTaskLifecycleActionDialog(gateway, "trash", current, onClose = { trash = null }, onChanged = refresh)
    }
}
