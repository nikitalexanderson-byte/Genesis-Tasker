package ru.genesis.calendar.ui

import androidx.compose.material3.MaterialTheme
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.test.junit4.v2.createAndroidComposeRule
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import java.time.LocalDate
import org.junit.Assume.assumeTrue
import org.junit.Rule
import org.junit.Test
import ru.genesis.calendar.BuildConfig
import ru.genesis.calendar.EditionStoreCapture
import ru.genesis.calendar.PagerTestActivity

class OrthodoxWorshipTest {
    @get:Rule val compose = createAndroidComposeRule<PagerTestActivity>()

    @Test fun churchShowsPaschaPrayersAndIconsFromPackagedAssets() {
        assumeTrue(BuildConfig.ORTHODOX_EDITION && BuildConfig.DEBUG)
        compose.setContent {
            MaterialTheme {
                CompositionLocalProvider(LocalGenesisLanguage provides "ru") {
                    OrthodoxWorship(LocalDate.of(2026, 4, 12), full = true, onOpen = {})
                }
            }
        }
        compose.onNodeWithText("Пасха Христова").assertExists()
        compose.waitForIdle()
        EditionStoreCapture.save("pascha")
        compose.onNodeWithText("Молитвослов").performClick()
        compose.onNodeWithText("Пасхальный тропарь").assertExists()
        compose.waitForIdle()
        EditionStoreCapture.save("prayers")
        compose.onNodeWithText("Иконостас").performClick()
        compose.onNodeWithText("Христос Пантократор").assertExists()
        compose.waitForIdle()
        EditionStoreCapture.save("icons")
    }
}
