package ru.genesis.calendar.ui

import androidx.compose.material3.MaterialTheme
import androidx.compose.runtime.mutableStateOf
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.lifecycle.Lifecycle
import kotlinx.coroutines.CompletableDeferred
import org.junit.Assert.assertEquals
import org.junit.Rule
import org.junit.Test
import ru.genesis.calendar.BuildConfig
import ru.genesis.calendar.PagerTestActivity
import ru.genesis.calendar.security.E2eeDirectory
import ru.genesis.calendar.security.E2eeScopeClient
import java.util.concurrent.atomic.AtomicInteger

class PersonalTrustedDevicesPanelTest {
    @get:Rule val compose = createAndroidComposeRule<PagerTestActivity>()

    @Test fun cancelAndBackgroundDoNotResubmitOrClaimSuccess() {
        check(BuildConfig.DEBUG && compose.activity.packageName.endsWith(".debug"))
        val requests = AtomicInteger()
        val reply = CompletableDeferred<Unit>()
        val visible = mutableStateOf(true)
        val review = E2eeScopeClient.PersonalDeviceReview(
            "personal:synthetic", E2eeDirectory.Checkpoint(3, "synthetic"), "current", listOf("current", "target")
        )
        val copy = personalDeviceCopy(compose.activity, "en")
        compose.setContent {
            MaterialTheme {
                if (visible.value) {
                    PersonalTrustedDevicesPanel("en", true, load = { guard -> guard(); review },
                        revoke = { _, _, guard ->
                            guard()
                            requests.incrementAndGet()
                            reply.await()
                            error("E2EE_REVOCATION_PENDING")
                        })
                }
            }
        }

        fun chooseTarget() {
            compose.onNodeWithTag("personal-devices-load").performClick()
            compose.onNodeWithTag("personal-device-revoke-target").performClick()
        }

        chooseTarget()
        compose.onNodeWithText(copy.getString("cancel")).performClick()
        compose.onNodeWithTag("personal-device-confirm-revoke").assertDoesNotExist()
        assertEquals(0, requests.get())

        compose.onNodeWithTag("personal-device-revoke-target").performClick()
        compose.onNodeWithTag("personal-device-confirm-revoke").performClick()
        compose.waitUntil(5_000) { requests.get() == 1 }
        compose.activityRule.scenario.moveToState(Lifecycle.State.STARTED)
        reply.complete(Unit)
        compose.activityRule.scenario.moveToState(Lifecycle.State.RESUMED)
        compose.waitForIdle()
        compose.onNodeWithTag("personal-device-confirm-revoke").assertDoesNotExist()
        compose.onNodeWithText(copy.getString("done")).assertDoesNotExist()
        compose.runOnIdle { visible.value = false }
        compose.waitForIdle()
        compose.runOnIdle { visible.value = true }
        compose.onNodeWithTag("personal-devices-load").assertIsDisplayed()
        assertEquals(1, requests.get())
    }
}
