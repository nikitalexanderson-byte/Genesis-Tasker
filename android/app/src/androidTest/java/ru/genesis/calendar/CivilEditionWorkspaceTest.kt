package ru.genesis.calendar

import android.content.Context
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
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Assume.assumeTrue
import org.junit.Rule
import org.junit.Test
import ru.genesis.calendar.data.LocalPreferences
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
        EditionStoreCapture.save("calendar")
    }

    @Test fun sunnaCanSwitchFromHijriToGregorian() {
        assumeTrue(BuildConfig.GENESIS_APP_EDITION == "sunna")
        assertTrue(menuVisibilityDestinations().any { it.page == "Ибадат" })
        val app = InstrumentationRegistry.getInstrumentation().targetContext.applicationContext as GenesisApplication
        val preferences = app.getSharedPreferences("genesis.sunna.appearance.${app.workspaceScope}", Context.MODE_PRIVATE)
        val priorMode = if (preferences.contains("hijri")) preferences.getBoolean("hijri", true) else null
        preferences.edit().putBoolean("hijri", true).apply()
        try {
            openCalendar()
            assertTrue(device.wait(Until.hasObject(By.res("sunna-selected-hijri")), 10_000))
            EditionStoreCapture.save("hijri-calendar")
            requireNotNull(device.wait(Until.findObject(By.res("sunna-calendar-toggle")), 10_000)).click()
            assertTrue(device.wait(Until.gone(By.res("sunna-selected-hijri")), 10_000))
            EditionStoreCapture.save("gregorian-calendar")
        } finally {
            preferences.edit().apply {
                if (priorMode == null) remove("hijri") else putBoolean("hijri", priorMode)
            }.apply()
        }
    }

    @Test fun orthodoxIconostasisDisplaysPackagedArtworkInTheWorkspace() {
        assumeTrue(BuildConfig.ORTHODOX_EDITION)
        val language = "ru"
        val palette = InstrumentationRegistry.getArguments().getString("genesisPreviewTheme") ?: "standart"
        host.scenario.onActivity { activity ->
            val app = activity.application as GenesisApplication
            runBlocking {
                val prefs = LocalPreferences(app, app.workspaceScope)
                prefs.set("language", language)
                prefs.set("theme", palette)
            }
        }
        openWorkspace()
        requireNotNull(device.wait(Until.findObject(By.res("drawer-Церковь-root")), 10_000)).click()
        requireNotNull(device.wait(Until.findObject(By.text("Молитвослов")), 10_000))
        EditionStoreCapture.save("feasts")
        device.findObject(By.text("Молитвослов")).click()
        assertTrue(device.wait(Until.hasObject(By.text("Отче наш")), 10_000))
        EditionStoreCapture.save("prayers")
        device.findObject(By.text("Иконостас")).click()
        val artwork = requireNotNull(device.wait(Until.findObject(By.desc("Христос Пантократор")), 15_000)) {
            "The icon asset did not render visibly in the workspace"
        }
        assertTrue("The icon must have a visible image area", artwork.visibleBounds.height() > 96)
        EditionStoreCapture.save("icons")
    }

    @OptIn(ExperimentalComposeUiApi::class)
    private fun openWorkspace() {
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
        val menu = requireNotNull(device.wait(Until.findObject(By.res("workspace-menu")), 15_000))
        EditionStoreCapture.save("today")
        menu.click()
    }

    private fun openCalendar() {
        openWorkspace()
        requireNotNull(device.wait(Until.findObject(By.res("drawer-Календарь-root")), 10_000)).click()
        device.findObject(By.res("submenu-month"))?.click()
    }
}
