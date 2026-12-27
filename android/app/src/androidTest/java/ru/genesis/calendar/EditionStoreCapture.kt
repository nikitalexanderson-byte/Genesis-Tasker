package ru.genesis.calendar

import androidx.test.platform.app.InstrumentationRegistry
import androidx.test.uiautomator.UiDevice
import java.io.File

internal object EditionStoreCapture {
    fun save(screen: String) {
        if (InstrumentationRegistry.getArguments().getString("genesisStorePreviews") != "true") return
        val instrumentation = InstrumentationRegistry.getInstrumentation()
        val target = instrumentation.targetContext
        check(BuildConfig.DEBUG && BuildConfig.GENESIS_APP_EDITION in setOf("tasker", "sunna", "orthodox"))
        check(target.packageName.endsWith(".editions350.debug"))
        require(screen.matches(Regex("[a-z-]+")))
        val output = File(target.filesDir, "play-previews").apply { mkdirs() }
        val device = UiDevice.getInstance(instrumentation)
        device.waitForIdle(1_500)
        check(device.takeScreenshot(File(output, "$screen.png")))
    }
}
