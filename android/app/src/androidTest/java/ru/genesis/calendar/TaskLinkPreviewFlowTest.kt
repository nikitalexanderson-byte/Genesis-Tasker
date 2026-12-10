package ru.genesis.calendar

import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.test.platform.app.InstrumentationRegistry
import androidx.test.uiautomator.UiDevice
import java.io.File
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test

class TaskLinkPreviewFlowTest {
    @get:Rule val compose = createAndroidComposeRule<TestWorkspaceActivity>()

    @Test fun localTaskEditorKeepsItsLinkWhenPreviewIsHidden() {
        compose.onNodeWithTag("workspace-menu").performClick()
        compose.onNodeWithTag("drawer-Календарь-root").performScrollTo().performClick()
        compose.onNodeWithTag("calendar-create-task").performScrollTo().performClick()
        compose.onNodeWithTag("task-title").assertExists().performTextReplacement("Preview QA")
        val url = "https://example.com/old-task"
        val field = compose.onNode(hasSetTextAction() and (hasText("Описание") or hasText("Description")))
        val preview = compose.onNodeWithText("example.com", substring = false)
        val instrumentation = InstrumentationRegistry.getInstrumentation()
        val directory = instrumentation.targetContext.getExternalFilesDir(null)
        val device = UiDevice.getInstance(instrumentation)
        field.performScrollTo()
        assertTrue(device.takeScreenshot(File(directory, "genesis-342-android-link-before.png")))
        field.performScrollTo().performTextReplacement("Source $url")
        preview.performScrollTo().assertExists()
        assertTrue(device.takeScreenshot(File(directory, "genesis-342-android-link-preview.png")))
        compose.onNode(hasContentDescription("Скрыть") or hasContentDescription("Hide"))
            .performScrollTo().performClick()
        preview.assertDoesNotExist()
        field.assertTextContains("Source $url")
    }
}
