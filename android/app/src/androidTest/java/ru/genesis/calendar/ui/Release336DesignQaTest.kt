package ru.genesis.calendar.ui

import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.MaterialTheme
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.platform.LocalInputModeManager
import androidx.compose.ui.input.InputMode
import androidx.compose.ui.input.InputModeManager
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.graphics.toPixelMap
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.text.TextLayoutResult
import androidx.compose.ui.unit.Density
import androidx.compose.ui.unit.dp
import androidx.test.platform.app.InstrumentationRegistry
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Rule
import org.junit.Test
import ru.genesis.calendar.GenesisApplication
import ru.genesis.calendar.PagerTestActivity
import ru.genesis.calendar.captureNativeWindow
import ru.genesis.calendar.auth.SharedWorkspaceGateway
import ru.genesis.calendar.auth.AccountSettings
import ru.genesis.calendar.auth.SyncRouting
import ru.genesis.calendar.data.LocalHabitWorkspace
import ru.genesis.calendar.data.LocalTask
import ru.genesis.calendar.data.WorkspaceStructure
import ru.genesis.calendar.domain.CalendarMode
import java.io.File
import java.time.LocalDate

/** Focused native-window evidence of the shipped Today components; no account or production API. */
class Release336DesignQaTest {
    @get:Rule val compose = createAndroidComposeRule<PagerTestActivity>()
    private val context get() = InstrumentationRegistry.getInstrumentation().targetContext
    private val phase get() = InstrumentationRegistry.getArguments().getString("genesisDesignPhase", "after")
    private val widths get() = InstrumentationRegistry.getArguments().getString("genesisDesignWidths", "360,390,768,1440")!!
        .split(',').map(String::toInt)
    private val skipLanguages get() = InstrumentationRegistry.getArguments().getString("genesisDesignSkipLanguageMatrix") == "true"
    private val palettes = listOf("blue", "green", "burgundy", "violet")
    private val languages = listOf("ru", "en", "el", "de", "fr", "es", "it", "pt", "pl", "sr", "uk", "zh", "tr", "ja")
    private val emptyShared = object : SharedWorkspaceGateway {
        override suspend fun querySharedTasks(filter: JSONObject, cursor: String?) = JSONObject()
            .put("tasks", JSONArray()).put("total", 0).put("hasMore", false).put("queryVersion", "qa336")
    }

    @Test fun todayDragChoosesSpaceThenProjectAndWaitsForTheChaosBoxReceipt() {
        val date = LocalDate.now().toString()
        val task = LocalTask(id = "drag-task", title = "Задача для переноса", date = date,
            sourceFieldsJson = """{"calendarMode":"profane"}""")
        val account = AccountSettings(emptyList(), SyncRouting("fixed", emptyList(), emptyMap()),
            false, "", 0, "profane", "profane", "24", false, "ru")
        var selected by mutableStateOf<LocalTask?>(null)
        var moved by mutableStateOf(false)
        var correctReceipt = false
        val destinations = mutableListOf<String>()
        val requestedSpaces = mutableListOf<String>()
        val gateway = object : SharedWorkspaceGateway {
            override suspend fun querySharedTasks(filter: JSONObject, cursor: String?) = JSONObject()
                .put("tasks", JSONArray()).put("total", 0).put("hasMore", false).put("queryVersion", "qa339")
            override suspend fun sharedSpaces() = JSONObject().put("spaces", JSONArray()
                .put(JSONObject().put("id", "first-space").put("title", "Первое пространство"))
                .put(JSONObject().put("id", "second-space").put("title", "Второе пространство")))
            override suspend fun sharedProjects(spaceId: String): JSONObject {
                requestedSpaces += spaceId
                return JSONObject().put("projects", JSONArray()
                    .put(JSONObject().put("id", "project-$spaceId").put("title", "Общий проект").put("role", "member"))
                    .put(JSONObject().put("id", "inbox").put("role", "owner").put("isInbox", 1))
                    .put(JSONObject().put("id", "readonly").put("role", "viewer")))
            }
        }
        compose.setContent { Frame(360, "blue", true, "ru") {
            WorkspaceDragHost(Modifier.fillMaxSize().testTag("today-drag-host")) {
                TodayTasksPanel(if (moved) emptyList() else listOf(task), emptyList(), date, true,
                    WorkspaceStructure(), {}, {}, {}, {}, sharedController = gateway, onTransferToShared = { selected = it })
            }
            selected?.let { source ->
                PersonalTaskTransferDialog(source, gateway, { project, fields ->
                    destinations += project
                    assertEquals(task.id, fields.getString("sourceTaskId"))
                    assertEquals("", fields.getString("statusId"))
                    JSONObject().put("task", JSONObject(fields.toString()).put("id", "shared-receipt")
                        .put("projectId", project).put("statusId", if (correctReceipt) "chaos-open:$project" else "another-board"))
                }, account, "ru", moveAllowed = true, onDismiss = { selected = null },
                    beforeMove = {}, onMoved = { moved = true }, onPublished = {})
            }
        } }
        val host = compose.onNodeWithTag("today-drag-host")
        val root = host.fetchSemanticsNode().boundsInRoot.topLeft
        val from = compose.onNodeWithTag("task-title-${task.id}", useUnmergedTree = true)
            .fetchSemanticsNode().boundsInRoot.center - root
        val to = compose.onNodeWithTag("today-shared-tasks").fetchSemanticsNode().boundsInRoot.center - root
        host.performTouchInput { down(from); advanceEventTime(700); moveBy(Offset(1f, 0f)); moveTo(to, 300); cancel() }
        compose.onNodeWithTag("personal-task-transfer").assertDoesNotExist()
        host.performTouchInput { down(from); advanceEventTime(700); moveBy(Offset(1f, 0f)); moveTo(to, 300); up() }
        compose.onNodeWithTag("personal-task-transfer").assertIsDisplayed()
        compose.onNodeWithTag("transfer-project").assertDoesNotExist()
        compose.onNodeWithTag("confirm-transfer-task").assertIsNotEnabled()
        compose.onNodeWithTag("transfer-space").performClick()
        compose.onNodeWithTag("transfer-space-second-space").performClick()
        compose.onNodeWithTag("transfer-project").performClick()
        compose.onNodeWithTag("transfer-project-inbox").assertDoesNotExist()
        compose.onNodeWithTag("transfer-project-readonly").assertDoesNotExist()
        compose.onNodeWithTag("transfer-project-project-second-space").performClick()
        compose.onNodeWithTag("confirm-transfer-task").performClick()
        compose.onNodeWithText("Сервер не подтвердил создание общей задачи.").assertIsDisplayed()
        compose.runOnIdle {
            assertFalse(moved)
            assertEquals(listOf("second-space"), requestedSpaces)
            correctReceipt = true
        }
        compose.onNodeWithTag("confirm-transfer-task").performClick()
        compose.onNodeWithTag("personal-task-transfer").assertDoesNotExist()
        compose.onNodeWithTag("task-${task.id}").assertDoesNotExist()
        compose.runOnIdle { assertEquals(listOf("project-second-space", "project-second-space"), destinations) }
    }

    @Test fun calendarTaskAndHabitActionsShareTheSameTopEndInset() {
        val date = LocalDate.now().minusDays(1)
        val app = context.applicationContext as GenesisApplication
        var width by mutableIntStateOf(360)
        var dark by mutableStateOf(false)
        compose.setContent { Frame(width, "blue", dark, "ru") {
            Column(Modifier.verticalScroll(rememberScrollState())) {
                Box(Modifier.fillMaxWidth().testTag("tasks-card").padding(AffairsLayout.gutter)) {
                    CalendarInlineTasks(date, emptyList(), true, {}, {}, {}, {})
                }
                Box(Modifier.fillMaxWidth().testTag("habits-card")) {
                    TodayHabitTrackerBlock() {
                        TodayHabitsContent(app, date, LocalHabitWorkspace(), {}, showTopDivider = false)
                    }
                }
            }
        } }
        fun offsets(card: String, button: String): Pair<Float, Float> {
            val outer = compose.onNodeWithTag(card).fetchSemanticsNode().boundsInRoot
            val action = compose.onNodeWithTag(button).fetchSemanticsNode().boundsInRoot
            return (action.top - outer.top) to (outer.right - action.right)
        }
        for (size in listOf(360, 390)) for (night in listOf(false, true)) {
            compose.runOnIdle { width = size; dark = night }
            val taskInset = offsets("tasks-card", "calendar-create-task")
            val habitInset = offsets("habits-card", "today-habits-open")
            assertTrue(taskInset.first > 0f && taskInset.second > 0f)
            assertEquals(taskInset.first, habitInset.first, 1f)
            assertEquals(taskInset.second, habitInset.second, 1f)
            val taskIcon = compose.onNodeWithTag("calendar-tasks-section-icon").fetchSemanticsNode().boundsInRoot
            val habitIcon = compose.onNodeWithTag("today-habits-section-icon").fetchSemanticsNode().boundsInRoot
            assertEquals(taskIcon.left, habitIcon.left, 1f)
            val tasksTop = compose.onNodeWithTag("tasks-card").fetchSemanticsNode().boundsInRoot.top
            val habitsTop = compose.onNodeWithTag("habits-card").fetchSemanticsNode().boundsInRoot.top
            assertEquals(taskIcon.top - tasksTop, habitIcon.top - habitsTop, 1f)
            shot("calendar-actions-$size-$night")
        }
    }

    @Test fun todayTaskMenusRespectSharedPermissionsAndOpenExistingActions() {
        val date = LocalDate.now().toString()
        var organize = true
        var personalOpened = ""
        var personalDeleted = ""
        var sharedEdited = ""
        var movedStatus = ""
        val shared = JSONObject().put("id", "shared-one").put("projectId", "project-one").put("spaceId", "space-one")
            .put("title", "Общая проверка").put("dueDate", date).put("completedAt", JSONObject.NULL)
            .put("statusId", "todo").put("revision", 1)
        val gateway = object : SharedWorkspaceGateway {
            override suspend fun querySharedTasks(filter: JSONObject, cursor: String?) = JSONObject()
                .put("tasks", JSONArray().put(shared)).put("total", 1).put("hasMore", false).put("queryVersion", "qa338")
            override suspend fun sharedProject(projectId: String) = JSONObject()
                .put("project", JSONObject().put("canOrganizeTasks", organize)
                    .put("permissions", JSONObject().put("editTasks", organize)))
                .put("statuses", JSONArray().put(JSONObject().put("id", "next").put("title", "Другая доска")))
            override suspend fun sharedTask(projectId: String, taskId: String) = JSONObject().put("task", shared)
            override suspend fun moveSharedTask(projectId: String, taskId: String, changes: JSONObject): JSONObject {
                assertEquals("project-one", projectId)
                assertEquals("shared-one", taskId)
                assertEquals(1, changes.getInt("expectedRevision"))
                movedStatus = changes.getString("statusId")
                shared.put("statusId", movedStatus).put("revision", 2)
                return JSONObject().put("task", shared)
            }
        }
        val personal = LocalTask(id = "personal-one", title = "Личная проверка", date = date)
        compose.setContent { Frame(360, "blue", false, "ru") {
            Column(Modifier.verticalScroll(rememberScrollState())) {
                TodayTasksPanel(listOf(personal), emptyList(), date, true, WorkspaceStructure(),
                    {}, {}, {}, { personalOpened = it }, sharedController = gateway,
                    onEditShared = { sharedEdited = it.id }, onDelete = { personalDeleted = it.id },
                    onMoveTask = { _, _ -> })
            }
        } }
        val personalMenu = compose.onNodeWithTag("project-task-actions-personal-one", useUnmergedTree = true)
        personalMenu.assertIsNotSelected().performClick()
        personalMenu.assertIsSelected()
        compose.onNodeWithTag("project-edit-task-personal-one").performClick()
        assertEquals(personal.id, personalOpened)
        personalMenu.performClick()
        compose.onNodeWithTag("project-delete-task-personal-one").performClick()
        compose.onNodeWithTag("confirm-project-task-delete").performClick()
        assertEquals(personal.id, personalDeleted)
        personalMenu.assertIsNotSelected()
        val sharedMenu = compose.onNodeWithTag("today-shared-actions-shared-one", useUnmergedTree = true)
        compose.waitUntil(10_000) { compose.onAllNodesWithTag("today-shared-task-shared-one").fetchSemanticsNodes().isNotEmpty() }
        sharedMenu.performScrollTo().assertIsNotSelected().performClick()
        sharedMenu.assertIsSelected()
        shot("today-shared-menu")
        compose.onNodeWithTag("today-shared-edit-shared-one").performClick()
        assertEquals("shared-one", sharedEdited)
        sharedMenu.assertIsNotSelected().performClick()
        compose.onNodeWithTag("today-shared-move-shared-one").performClick()
        compose.onNodeWithText("Другая доска").assertIsDisplayed().performClick()
        compose.waitUntil(10_000) { movedStatus == "next" }
        sharedMenu.performClick()
        compose.onNodeWithTag("today-shared-trash-shared-one").performClick()
        compose.onNodeWithText("Переместить в корзину?").assertIsDisplayed()
        compose.onNodeWithText("Отмена").performClick()
        compose.runOnIdle { organize = false }
        sharedMenu.performClick()
        compose.onNodeWithText("Нет доступа").assertIsDisplayed()
        compose.onNodeWithTag("today-shared-edit-shared-one").assertDoesNotExist()
        compose.onNodeWithTag("today-shared-trash-shared-one").assertDoesNotExist()
        compose.onNodeWithTag("today-shared-move-shared-one").assertDoesNotExist()
    }

    private fun shot(name: String) {
        compose.waitForIdle()
        captureNativeWindow(File(context.getExternalFilesDir(null), "design336-$phase-$name.png"))
    }

    @Composable private fun Frame(width: Int, palette: String, dark: Boolean, language: String,
        content: @Composable () -> Unit) {
        CompositionLocalProvider(LocalGenesisLanguage provides language, LocalEveningTheme provides dark,
            LocalDarkPalette provides palette, LocalSacredFeaturesEnabled provides true,
            LocalDensity provides Density(context.resources.displayMetrics.widthPixels.toFloat() / width, 1.3f)) {
            MaterialTheme(colorScheme = if (dark) eveningPalette(palette) else daylightPalette(palette),
                typography = GenesisTypography, shapes = GenesisShapes) {
                Surface(Modifier.fillMaxSize()) { Box(Modifier.safeDrawingPadding()) { content() } }
            }
        }
    }

    @Test fun todayEmptyGroupsAndDecorativeHeadersInFourPalettesAndBothSchemes() {
        check(context.packageName == "ru.genesis.calendar.qa1103.debug")
        var width by mutableIntStateOf(390)
        var palette by mutableStateOf("blue")
        var dark by mutableStateOf(true)
        var language by mutableStateOf("ru")
        var epoch by mutableIntStateOf(0)
        val app = context.applicationContext as GenesisApplication
        compose.setContent { key(epoch) { Frame(width, palette, dark, language) {
            Column(Modifier.fillMaxSize()) {
                Row(Modifier.fillMaxWidth().heightIn(min = 72.dp).padding(horizontal = 8.dp),
                    verticalAlignment = Alignment.CenterVertically) {
                    Text("Сегодня", Modifier.weight(1f), style = MaterialTheme.typography.titleMedium)
                    WorkspaceHeaderButton("Порядок блоков", "today-order-toggle", onClick = {}) {
                        GenesisLucideIcon("arrow-up-down", Modifier.size(22.dp))
                    }
                }
                Column(Modifier.verticalScroll(rememberScrollState()).padding(8.dp),
                    verticalArrangement = Arrangement.spacedBy(12.dp)) {
                    TodayTasksPanel(emptyList(), emptyList(), LocalDate.now().toString(), true,
                        WorkspaceStructure(), {}, {}, {}, {}, sharedController = emptyShared)
                    TodayHabitTrackerBlock {
                        TodayHabitsContent(app, LocalDate.now(), LocalHabitWorkspace(), {}, showTopDivider = false)
                    }
                }
            }
        } } }
        fun inspectAndCapture(name: String) {
            compose.waitUntil(10_000) { compose.onAllNodesWithText(genesisTranslateForTest("Общие", language) + " · 0")
                .fetchSemanticsNodes().isNotEmpty() }
            compose.onNodeWithTag("today-order-toggle").assertWidthIsAtLeast(48.dp).assertHeightIsAtLeast(48.dp)
            compose.onNodeWithTag("today-personal-tasks").assertExists()
            compose.onNodeWithTag("today-shared-tasks").assertExists()
            shot(name)
            for (tag in listOf("today-personal-tasks", "today-shared-tasks")) {
                val nodes = compose.onAllNodes(hasAnyAncestor(hasTestTag(tag)) and hasText("", substring = true), useUnmergedTree = true)
                for (index in 0 until nodes.fetchSemanticsNodes().size) {
                    val results = mutableListOf<TextLayoutResult>()
                    nodes[index].performSemanticsAction(SemanticsActions.GetTextLayoutResult) { it(results) }
                    results.forEach { assertFalse("Task group text overflow: $name", it.hasVisualOverflow) }
                }
            }
        }
        for (w in widths) for (p in palettes) for (night in listOf(false, true)) {
            compose.runOnIdle { width = w; palette = p; dark = night; language = "ru"; epoch++ }
            inspectAndCapture("today-$w-$p-${if (night) "dark" else "light"}")
        }
        if (phase == "after" && !skipLanguages) for (lang in languages) for (night in listOf(false, true)) {
            compose.runOnIdle { width = 390; palette = "blue"; dark = night; language = lang; epoch++ }
            inspectAndCapture("today-390-blue-${if (night) "dark" else "light"}-$lang")
        }
    }

    @Test fun trackerDateUsesTheAvailableWidthAndCentersAllCalendarLabels() {
        var width by mutableIntStateOf(390)
        var palette by mutableStateOf("blue")
        var dark by mutableStateOf(false)
        var language by mutableStateOf("ru")
        var chosen by mutableStateOf("2026-11-18")
        var epoch by mutableIntStateOf(0)
        compose.setContent { key(epoch) { Frame(width, palette, dark, language) {
            Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(16.dp),
                verticalArrangement = Arrangement.spacedBy(18.dp)) {
                Text("Сон и настроение", style = MaterialTheme.typography.titleLarge)
                CalendarMode.entries.forEach { mode ->
                    Column(Modifier.fillMaxWidth().testTag("date-mode-${mode.name}")) {
                        Text(calendarModeLabel(mode), style = MaterialTheme.typography.titleMedium)
                        TrackerDateNavigation(chosen, mode) { chosen = it }
                    }
                }
                CalendarInlineTasks(LocalDate.parse(chosen), emptyList(), true, {}, {}, {}, {})
            }
        } } }
        fun inspect(name: String) {
            compose.waitForIdle()
            for (mode in CalendarMode.entries) {
                val dateButton = compose.onNode(hasTestTag("sleep-mood-date") and hasAnyAncestor(hasTestTag("date-mode-${mode.name}")))
                val todayButton = compose.onNode(hasTestTag("sleep-mood-today") and hasAnyAncestor(hasTestTag("date-mode-${mode.name}")))
                dateButton.assertHeightIsAtLeast(52.dp).assertWidthIsAtLeast(100.dp)
                todayButton.assertHeightIsAtLeast(48.dp)
                val texts = compose.onAllNodes(hasAnyAncestor(hasTestTag("sleep-mood-date")) and
                    hasAnyAncestor(hasTestTag("date-mode-${mode.name}")) and hasText("", substring = true), useUnmergedTree = true)
                for (index in 0 until texts.fetchSemanticsNodes().size) {
                    val layouts = mutableListOf<TextLayoutResult>()
                    texts[index].performSemanticsAction(SemanticsActions.GetTextLayoutResult) { it(layouts) }
                    for (layout in layouts) {
                        assertFalse("Date label overflow: $name/$mode", layout.hasVisualOverflow)
                        assertEquals("Centered date text: $name/$mode", androidx.compose.ui.text.style.TextAlign.Center, layout.layoutInput.style.textAlign)
                    }
                }
            }
            compose.onNodeWithTag("calendar-tasks-section-icon").assertHasNoClickAction()
            shot(name)
        }
        for (w in widths) for (p in palettes) for (night in listOf(false, true)) {
            compose.runOnIdle { width = w; palette = p; dark = night; language = "ru"; epoch++ }
            inspect("dates-$w-$p-${if (night) "dark" else "light"}")
        }
        if (!skipLanguages) for (lang in languages) for (night in listOf(false, true)) {
            compose.runOnIdle { width = 390; palette = "blue"; dark = night; language = lang; epoch++ }
            inspect("dates-390-blue-${if (night) "dark" else "light"}-$lang")
        }
        val modeParent = hasAnyAncestor(hasTestTag("date-mode-PROFANE"))
        compose.onNode(hasTestTag("sleep-mood-date") and modeParent).performClick()
        compose.onNodeWithTag("author-date-close").assertExists().performClick()
        compose.runOnIdle { chosen = "2026-11-01" }
        compose.onNode(hasTestTag("sleep-mood-today") and modeParent).performClick()
        compose.runOnIdle { assertEquals("Today still selects the actual civil date", LocalDate.now().toString(), chosen) }
    }

    @Test fun plainHeaderAndTonalToolbarsKeepPressReleaseCancelFocusAndDisabledStates() {
        var dark by mutableStateOf(false)
        var palette by mutableStateOf("blue")
        var epoch by mutableIntStateOf(0)
        var clicks = 0
        var selected by mutableStateOf(false)
        val focus = FocusRequester()
        lateinit var inputModes: InputModeManager
        compose.setContent { key(epoch) { Frame(390, palette, dark, "ru") {
            inputModes = LocalInputModeManager.current
            Column(Modifier.fillMaxSize().padding(16.dp), verticalArrangement = Arrangement.spacedBy(20.dp)) {
                Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                    Text("Сегодня", Modifier.weight(1f), style = MaterialTheme.typography.titleMedium)
                    WorkspaceHeaderButton("Порядок блоков", "qa336-header", onClick = { clicks++ }) {
                        GenesisLucideIcon("arrow-up-down", Modifier.size(22.dp))
                    }
                }
                GenesisIconButton({ clicks++ }, Modifier.testTag("qa336-focus").focusRequester(focus)
                    .semantics { contentDescription = "Фокус клавиатуры" }) { GenesisLucideIcon("settings") }
                CompositionLocalProvider(LocalGenesisIconButtonTonal provides true) {
                    Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        AffairsIconButton("Показать структуру", AffairsAction.SUBTASK, { selected = !selected },
                            Modifier.testTag("qa336-selected"), selected = selected)
                        AffairsIconButton("Отменить изменение", AffairsAction.UNDO, { clicks++ },
                            Modifier.testTag("qa336-disabled"), enabled = false)
                        AffairsIconButton("История", AffairsAction.HISTORY, {}, Modifier.testTag("qa336-history"))
                        SharedMindmapButton {}
                    }
                    Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        SharedWorkspaceViewChoice("list", {}, compact = true)
                        SharedWorkspaceCreateMenu(true, true, true, {}, {})
                    }
                }
            }
        } } }
        fun sample(tag: String): List<Float> {
            val pixels = compose.onNodeWithTag(tag).captureToImage().toPixelMap()
            return listOf(pixels[10, 10].red, pixels[10, 10].green, pixels[10, 10].blue)
        }
        fun difference(a: List<Float>, b: List<Float>) = a.zip(b).sumOf { (x, y) -> kotlin.math.abs(x - y).toDouble() }
        for (p in palettes) for (night in listOf(false, true)) {
            compose.runOnIdle { palette = p; dark = night; selected = false; epoch++ }
            compose.onNodeWithTag("qa336-header").assertContentDescriptionEquals("Порядок блоков")
                .assertWidthIsAtLeast(48.dp).assertHeightIsAtLeast(48.dp)
            compose.onNodeWithTag("qa336-disabled").assertIsNotEnabled().assertHeightIsAtLeast(48.dp)
            val idle = sample("qa336-header")
            val initialClicks = clicks
            shot("actions-$p-$night-idle")
            compose.onNodeWithTag("qa336-header").performTouchInput { down(center) }
            val pressed = sample("qa336-header")
            assertTrue("Press keeps the header transparent: $p/$night", difference(idle, pressed) < .02)
            shot("actions-$p-$night-pressed")
            compose.onNodeWithTag("qa336-header").performTouchInput { up() }
            compose.mainClock.advanceTimeBy(700)
            compose.waitForIdle()
            val released = sample("qa336-header")
            assertTrue("Release restores transparency: $p/$night", difference(idle, released) < .02)
            assertEquals(initialClicks + 1, clicks)
            shot("actions-$p-$night-released")
            compose.onNodeWithTag("qa336-header").performTouchInput { down(center); advanceEventTime(80); cancel() }
            compose.mainClock.advanceTimeBy(700)
            compose.waitForIdle()
            assertEquals("A cancelled press must not activate", initialClicks + 1, clicks)
            assertTrue("Cancel restores transparency", difference(idle, sample("qa336-header")) < .02)
            compose.onNodeWithTag("qa336-selected").performClick().assertIsSelected()
            shot("actions-$p-$night-selected")
            compose.onNodeWithTag("shared-view-selector").performClick().assertIsSelected()
            shot("actions-$p-$night-menu-open")
            compose.onNodeWithTag("shared-view-list").performClick()
            compose.onNodeWithTag("shared-view-selector").assertIsNotSelected()
            compose.runOnIdle {
                assertTrue("Keyboard mode is available", inputModes.requestInputMode(InputMode.Keyboard))
                focus.requestFocus()
            }
            compose.onNodeWithTag("qa336-focus").assertIsFocused()
            shot("actions-$p-$night-focused")
        }
    }

    private fun genesisTranslateForTest(text: String, language: String): String =
        translateGenesisText(context, text, language)
}
