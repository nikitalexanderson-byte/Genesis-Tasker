package ru.genesis.calendar

import androidx.activity.compose.setContent
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.ui.ExperimentalComposeUiApi
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.testTagsAsResourceId
import androidx.test.ext.junit.rules.ActivityScenarioRule
import androidx.test.platform.app.InstrumentationRegistry
import androidx.test.uiautomator.By
import androidx.test.uiautomator.UiDevice
import androidx.test.uiautomator.Until
import java.time.LocalDate
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Assume.assumeTrue
import org.junit.Rule
import org.junit.Test
import ru.genesis.calendar.ui.GenesisApp
import ru.genesis.calendar.ui.menuVisibilityDestinations

class CivilEditionWorkspaceTest {
    @get:Rule val host = ActivityScenarioRule(PagerTestActivity::class.java)
    private val device get() = UiDevice.getInstance(InstrumentationRegistry.getInstrumentation())

    @Test fun taskerOpensGregorianCalendarWithoutSacredControls() {
        assumeTrue(BuildConfig.GENESIS_APP_EDITION == "tasker")
        val religiousPages = setOf("Сакральное", "Ибадат", "Церковь")
        assertTrue(menuVisibilityDestinations().none { it.page in religiousPages })
        openCalendar()
        assertTrue(device.wait(Until.hasObject(By.res("calendar-day-${LocalDate.now()}")), 10_000))
        assertFalse(device.hasObject(By.res("calendar-selected-fact-blocks")))
        assertFalse(device.hasObject(By.res("calendar-mode-icon-profane")))
    }

    @Test fun sunnaCanSwitchFromHijriToGregorian() {
        assumeTrue(BuildConfig.GENESIS_APP_EDITION == "sunna")
        assertTrue(menuVisibilityDestinations().any { it.page == "Ибадат" })
        openCalendar()
        assertTrue(device.wait(Until.hasObject(By.res("sunna-selected-hijri")), 10_000))
        requireNotNull(device.wait(Until.findObject(By.res("sunna-calendar-toggle")), 10_000)).click()
        assertTrue(device.wait(Until.gone(By.res("sunna-selected-hijri")), 10_000))
    }

    @OptIn(ExperimentalComposeUiApi::class)
    private fun openCalendar() {
        host.scenario.onActivity { activity ->
            check(BuildConfig.DEBUG && activity.packageName.startsWith("ru.genesis.${BuildConfig.GENESIS_APP_EDITION}.") &&
                activity.packageName.endsWith(".debug"))
            val app = activity.application as GenesisApplication
            activity.setContent {
                Box(Modifier.fillMaxSize().semantics { testTagsAsResourceId = true }) {
                    GenesisApp(app, null, testWorkspace = true)
                }
            }
        }
        // Discover the real screen through accessibility while the live
        // calendar clock and animations continue running.
        requireNotNull(device.wait(Until.findObject(By.res("workspace-menu")), 15_000)).click()
        requireNotNull(device.wait(Until.findObject(By.res("drawer-Календарь-root")), 10_000)).click()
        requireNotNull(device.wait(Until.findObject(By.res("submenu-month")), 10_000)).click()
    }
}
