package ru.genesis.calendar

import androidx.compose.ui.test.junit4.v2.createAndroidComposeRule
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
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

        // The real Today screen keeps its clock and weather animations running.
        // Advance only the frames needed for the drawer and calendar transitions.
        compose.mainClock.autoAdvance = false
        compose.mainClock.advanceTimeBy(500)
        compose.onNodeWithTag("workspace-menu").performClick()
        compose.mainClock.advanceTimeBy(700)
        compose.onNodeWithTag("drawer-Календарь-root").assertExists()
        compose.onNodeWithTag("drawer-Сакральное-root").assertDoesNotExist()
        compose.onNodeWithTag("drawer-Ибадат-root").assertDoesNotExist()
        compose.onNodeWithTag("drawer-Церковь-root").assertDoesNotExist()

        compose.onNodeWithTag("drawer-Календарь-root").performScrollTo().performClick()
        compose.mainClock.advanceTimeBy(700)
        compose.onNodeWithTag("submenu-month").performClick()
        compose.mainClock.advanceTimeBy(700)
        compose.onNodeWithTag("calendar-day-${LocalDate.now()}").assertExists()
        compose.onNodeWithTag("calendar-selected-fact-blocks").assertDoesNotExist()
        compose.onNodeWithTag("calendar-mode-icon-profane", useUnmergedTree = true).assertDoesNotExist()
    }
}
