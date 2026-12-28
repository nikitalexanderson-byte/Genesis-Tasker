package ru.genesis.calendar.security

import android.content.Context
import android.net.Uri
import android.os.Process
import android.os.SystemClock
import android.util.AtomicFile
import androidx.core.content.FileProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import androidx.test.uiautomator.By
import androidx.test.uiautomator.UiDevice
import androidx.test.uiautomator.Until
import java.io.File
import java.util.UUID
import java.util.regex.Pattern
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Assume.assumeTrue
import org.junit.Test
import org.junit.runner.RunWith

@RunWith(AndroidJUnit4::class)
class NativeContentFileOutputTest {
    private val context: Context = InstrumentationRegistry.getInstrumentation().targetContext
    private val destinations = NativeContentFileDestination

    private fun withDestination(test: (File, Uri) -> Unit) {
        check(context.packageName.endsWith(".debug"))
        val directory = File(context.cacheDir, "advice-shares").apply { mkdirs() }
        val file = File.createTempFile("output-qa-", ".bin", directory)
        try {
            test(file, FileProvider.getUriForFile(context, "${context.packageName}.updates", file))
        } finally {
            file.delete()
        }
    }

    @Test fun interruptedWriteKeepsTheWarningAndNeverDeletesTheDestination() = withDestination { file, uri ->
        val expected = ByteArray(20_000) { 0x41 }
        val source = expected.copyOf()
        val request = destinations.prepare("synthetic-owner", UUID.randomUUID().toString(), {})
        request.picking()
        request.returned(uri)
        NativeUserFileOutput(source) {
            request.current()
            check(file.length() == 0L) { "SYNTHETIC_INTERRUPTION" }
        }.use { output ->
            request.attach(output)
            val failure = runCatching { output.write(context, request.uri()) }.exceptionOrNull()
            assertEquals("SYNTHETIC_INTERRUPTION", failure?.message)
            destinations.failed(request)
            destinations.failed(request)
            val state = requireNotNull(destinations.state.value)
            assertEquals("failed", state.phase)
            assertTrue(state.mayContainPartialOutput)
            val saved = file.readBytes()
            assertTrue(saved.size in 1 until expected.size)
            assertArrayEquals(expected.copyOf(saved.size), saved)
        }
        assertTrue(source.all { it == 0.toByte() })
    }

    @Test fun completeWriteVerifiesBytesAndUnrelatedFileIsPreserved() = withDestination { file, uri ->
        val expected = ByteArray(20_000) { (it % 256).toByte() }
        val unrelated = expected.copyOf(87)
        file.writeBytes(unrelated)
        NativeUserFileOutput(expected.copyOf()) {}.use { output ->
            assertEquals("FILE_WRITE_FAILED", runCatching { output.write(context, uri) }.exceptionOrNull()?.message)
        }
        assertArrayEquals(unrelated, file.readBytes())
        file.writeBytes(byteArrayOf())
        val request = destinations.prepare("synthetic-owner", UUID.randomUUID().toString(), {})
        request.picking()
        request.returned(uri)
        NativeUserFileOutput(expected.copyOf(), request::current).use { output ->
            request.attach(output)
            output.write(context, request.uri())
            destinations.complete(request)
        }
        assertEquals("complete", destinations.state.value?.phase)
        assertFalse(requireNotNull(destinations.state.value).mayContainPartialOutput)
        assertArrayEquals(expected, file.readBytes())
    }

    @Test fun cancelledPickerDoesNotReportPartialOutput() {
        val request = destinations.prepare("synthetic-owner", UUID.randomUUID().toString(), {})
        request.picking()
        request.returned(null)
        assertEquals("failed", destinations.state.value?.phase)
        assertFalse(requireNotNull(destinations.state.value).mayContainPartialOutput)
    }

    @Test fun coldStartRecoversTheUnconfirmedWarningAndSuccessfulRetryPreservesIt() {
        val marker = File(context.noBackupFilesDir, "output-warning-qa-${UUID.randomUUID()}")
        val running = NativePlaintextOutputWarning(AtomicFile(marker))
        try {
            running.begin()
            assertFalse(running.visible.value)
            val restarted = NativePlaintextOutputWarning(AtomicFile(marker))
            restarted.refresh()
            assertTrue(restarted.visible.value)

            restarted.begin()
            restarted.finish(verified = true)
            assertTrue(restarted.visible.value)
            restarted.acknowledge()
            val afterAcknowledgment = NativePlaintextOutputWarning(AtomicFile(marker))
            afterAcknowledgment.refresh()
            assertFalse(afterAcknowledgment.visible.value)
        } finally {
            AtomicFile(marker).delete()
        }
    }

    @Test fun forceStoppedProviderWriteSurfacesWarningOnNormalLaunch() {
        val stage = InstrumentationRegistry.getArguments().getString("genesisPlaintextProcessDeath")
        assumeTrue(stage == "write" || stage == "verify")
        check(context.packageName == "ru.genesis.calendar.qa338recovery.debug")
        val outputFile = File(context.cacheDir, "advice-shares/process-death-qa.bin")
        val started = File(context.cacheDir, "plaintext-output-qa-started")
        if (stage == "write") {
            check(!outputFile.exists() && !started.exists())
            outputFile.parentFile!!.mkdirs()
            check(outputFile.createNewFile())
            val own = FileProvider.getUriForFile(context, "${context.packageName}.updates", outputFile)
            NativeUserFileOutput(ByteArray(20_000) { 0x41 }) {
                if (outputFile.length() != 0L) {
                    started.writeText(Process.myPid().toString())
                    SystemClock.sleep(30_000)
                    fail("The runner must stop the process while provider IO is active")
                }
            }.use { it.write(context, own) }
            fail("Expected the runner to stop the write")
        } else {
            assertNotEquals(started.readText().toInt(), Process.myPid())
            assertTrue(outputFile.length() in 1L until 20_000L)
            assertTrue(outputFile.readBytes().all { it == 0x41.toByte() })

            val warningCopy = context.assets.open("content-file-copy-v1.json").bufferedReader().use {
                JSONObject(it.readText())
            }
            val messages = warningCopy.keys().asSequence().map {
                Pattern.quote(warningCopy.getJSONObject(it).getString("incomplete"))
            }.joinToString("|")
            context.startActivity(requireNotNull(context.packageManager.getLaunchIntentForPackage(context.packageName)))
            val device = UiDevice.getInstance(InstrumentationRegistry.getInstrumentation())
            val warning = device.wait(Until.findObject(By.text(Pattern.compile(messages))), 20_000)
            assertNotNull("The normal entry point must show the localized warning after process death", warning)
        }
    }
}
