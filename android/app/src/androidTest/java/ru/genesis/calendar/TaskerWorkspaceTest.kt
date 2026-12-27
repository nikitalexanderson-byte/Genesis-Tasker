package ru.genesis.calendar

import androidx.compose.ui.test.junit4.v2.createAndroidComposeRule
import androidx.compose.ui.test.onAllNodesWithTag
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.performClick
import java.time.LocalDate
import org.junit.Assume.assumeTrue
import org.junit.Rule
import org.junit.Test

class TaskerWorkspaceTest {
    @get:Rule val compose = createAndroidComposeRule<TestWorkspaceActivity>()

    @Test fun taskerOpensGregorianCalendarWithoutSacredControls() {
        assumeTrue(BuildConfig.GENESIS_APP_EDITION == "tasker")
        check(BuildConfig.DEBUG && compose.activity.packageName.startsWith("ru.genesis.tasker.") &&
            compose.activity.packageName.endsWith(".debug"))

        compose.waitUntil(10_000) {
            compose.onAllNodesWithTag("workspace-menu").fetchSemanticsNodes().isNotEmpty()
        }
        compose.onNodeWithTag("workspace-menu").performClick()
        compose.onNodeWithTag("drawer-Календарь-root").assertExists()
        compose.onNodeWithTag("drawer-Сакральное-root").assertDoesNotExist()
        compose.onNodeWithTag("drawer-Ибадат-root").assertDoesNotExist()
        compose.onNodeWithTag("drawer-Церковь-root").assertDoesNotExist()

        compose.openWorkspacePage("Календарь", "month")
        compose.onNodeWithTag("calendar-day-${LocalDate.now()}").assertExists()
        compose.onNodeWithTag("calendar-selected-fact-blocks").assertDoesNotExist()
        compose.onNodeWithTag("calendar-mode-icon-profane", useUnmergedTree = true).assertDoesNotExist()
    }
}
