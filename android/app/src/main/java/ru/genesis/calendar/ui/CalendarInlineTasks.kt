package ru.genesis.calendar.ui

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.layout.*
import androidx.compose.material3.*
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.unit.dp
import java.time.LocalDate
import java.time.format.DateTimeFormatter
import java.util.Locale
import ru.genesis.calendar.data.LocalTask
import ru.genesis.calendar.domain.CalendarMode

internal fun calendarModeLabel(mode: CalendarMode): String = when(mode) {
    CalendarMode.PROFANE -> "Григорианский"
    CalendarMode.SACRED -> "Сакральный"
    CalendarMode.LUNAR -> "Лунный"
}

@Composable internal fun CalendarInlineTasks(date: LocalDate, tasks: List<LocalTask>, use24: Boolean,
    onComplete: (LocalTask) -> Unit, onCreate: () -> Unit,
    onEdit: (LocalTask) -> Unit, onDelete: (LocalTask) -> Unit) {
    val locale = Locale.forLanguageTag(LocalGenesisLanguage.current)
    Column(Modifier.fillMaxWidth().testTag("calendar-inline-tasks"), verticalArrangement=Arrangement.spacedBy(10.dp)) {
        Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.Top,
            horizontalArrangement = Arrangement.spacedBy(12.dp)) {
            TodaySectionIcon(GenesisPageIcon.TASKS, "calendar-tasks-section-icon")
            Column(Modifier.weight(1f)) {
                Text("Задачи дня", style = MaterialTheme.typography.titleLarge)
                Text("${tasks.size} · ${date.format(DateTimeFormatter.ofPattern("d MMMM yyyy", locale))}",
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant)
            }
            DaySectionAction("Создать", "calendar-create-task", onCreate)
        }
        if(tasks.isEmpty()) Text("На этот день задач нет.",style=MaterialTheme.typography.bodySmall)
        tasks.forEach { task ->
            Surface(Modifier.fillMaxWidth(),shape=AffairsLayout.shape,
                color=if(task.done) completedTaskSurface else MaterialTheme.colorScheme.surfaceContainerLowest,
                border=BorderStroke(1.dp,MaterialTheme.colorScheme.outlineVariant)) {
                Row(Modifier.fillMaxWidth().padding(8.dp), verticalAlignment = Alignment.CenterVertically) {
                    Checkbox(task.done, { onComplete(task) },
                        modifier = Modifier.testTag("calendar-inline-complete-${task.id}"))
                    Column(Modifier.weight(1f)) {
                        TaskTitle(task, style = MaterialTheme.typography.titleSmall, occurrenceDate = date)
                        if (task.time.isNotEmpty()) Text(timeLabel(task.time, use24), style = MaterialTheme.typography.bodySmall)
                    }
                    CalendarTaskActions(task, "calendar-inline", { onEdit(task) }, { onDelete(task) })
                }
            }
        }
    }
}

@Composable
internal fun DaySectionAction(label: String, tag: String, onClick: () -> Unit) {
    Button(onClick = onClick, modifier = Modifier.width(104.dp).heightIn(min = 48.dp).testTag(tag),
        contentPadding = PaddingValues(horizontal = 12.dp, vertical = 8.dp)) {
        Text(label, maxLines = 1, softWrap = false)
    }
}

@Composable
internal fun CalendarTaskActions(task: LocalTask, tagPrefix: String, onEdit: () -> Unit, onDelete: () -> Unit) {
    var menuOpen by remember(task.id) { mutableStateOf(false) }
    Box {
        AffairsIconButton(genesisTranslate("Действия с задачей") + ": " + task.title,
            AffairsAction.TASK_MENU, { menuOpen = true }, Modifier.testTag("$tagPrefix-actions-${task.id}"),
            translate = false, menuOpen = menuOpen)
        DropdownMenu(menuOpen, { menuOpen = false }) {
            DropdownMenuItem(
                text = { Text("Редактировать") },
                leadingIcon = { AffairsActionIcon(AffairsAction.EDIT) },
                modifier = Modifier.testTag("$tagPrefix-edit-${task.id}"),
                onClick = {
                    menuOpen = false
                    onEdit()
                })
            DropdownMenuItem(
                text = { Text("Удалить", color = MaterialTheme.colorScheme.error) },
                leadingIcon = { AffairsActionIcon(AffairsAction.DELETE) },
                modifier = Modifier.testTag("$tagPrefix-delete-${task.id}"),
                onClick = {
                    menuOpen = false
                    onDelete()
                })
        }
    }
}
