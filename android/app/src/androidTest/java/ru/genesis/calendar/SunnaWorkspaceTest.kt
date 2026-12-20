package ru.genesis.calendar

import android.content.Context
import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.test.platform.app.InstrumentationRegistry
import java.time.LocalDate
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Assume.assumeTrue
import org.junit.Rule
import org.junit.Test
import ru.genesis.calendar.data.LocalTask
import ru.genesis.calendar.ui.GenesisApp

class SunnaWorkspaceTest {
    @get:Rule val compose = createAndroidComposeRule<StoicheionGestureActivity>()

    @Test fun changingCalendarAndSelectedDayKeepsOneCompletedTaskOnToday() {
        assumeTrue(BuildConfig.SUNNA_EDITION)
        val app = InstrumentationRegistry.getInstrumentation().targetContext.applicationContext as GenesisApplication
        check(BuildConfig.DEBUG && app.packageName.startsWith("ru.genesis.sunna.") && app.packageName.endsWith(".debug"))
        compose.runOnUiThread { app.activateAccount(null) }
        val preferences = app.getSharedPreferences("genesis.sunna.appearance.${app.workspaceScope}", Context.MODE_PRIVATE)
        val originalHijri = preferences.getBoolean("hijri", true)
        preferences.edit().putBoolean("hijri", true).commit()
        val date = LocalDate.now()
        val otherDay = if (date.dayOfMonth < date.lengthOfMonth()) date.plusDays(1) else date.minusDays(1)
        val task = LocalTask(title = "Согласовать смету", date = date.toString())
        val otherTask = LocalTask(title = "Купить финики", date = otherDay.toString())
        val repository = app.repository
        runBlocking {
            repository.save(task)
            repository.save(otherTask)
        }
        try {
            compose.setContent { GenesisApp(app, null, testWorkspace = true) }
            val row = hasTestTag("task-${task.id}")
            val checkbox = isToggleable() and hasAnyAncestor(row)
            compose.scrollToTodayNode(row)
            compose.onNode(checkbox, useUnmergedTree = true).assertIsOff().performClick()
            compose.onNode(checkbox, useUnmergedTree = true).assertIsOn()
            compose.openWorkspacePage("Календарь", "month")
            compose.onNodeWithTag("sunna-selected-hijri").assertExists()
            compose.onNodeWithTag("sunna-calendar-toggle").performClick()
            compose.onNodeWithTag("sunna-selected-hijri").assertDoesNotExist()
            compose.onNodeWithTag("calendar-day-$otherDay").performScrollTo().performClick().assertIsSelected()
            compose.onNodeWithTag("calendar-task-count-$otherDay").performScrollTo().performClick()
            compose.onNodeWithText(otherTask.title).assertIsDisplayed()
            compose.onNodeWithText(task.title).assertDoesNotExist()
            compose.activityRule.scenario.onActivity { it.onBackPressedDispatcher.onBackPressed() }
            compose.openWorkspacePage("Сегодня")
            compose.scrollToTodayNode(row)
            compose.onAllNodes(row).assertCountEquals(1)
            compose.onNode(checkbox, useUnmergedTree = true).assertIsOn()
            val stored = runBlocking { repository.tasks.first().single { it.title == task.title } }
            assertEquals(task.id, stored.id)
            assertEquals(date.toString(), stored.date)
            assertTrue(stored.done)
        } finally {
            runBlocking {
                repository.delete(task.id)
                repository.delete(otherTask.id)
            }
            preferences.edit().putBoolean("hijri", originalHijri).commit()
        }
    }
}
