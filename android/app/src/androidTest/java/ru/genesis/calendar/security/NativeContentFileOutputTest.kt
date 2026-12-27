package ru.genesis.calendar.security

import android.content.Context
import android.net.Uri
import androidx.core.content.FileProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import java.io.File
import java.util.UUID
import org.junit.Assert.*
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
        val unrelated = "Existing provider file".encodeToByteArray()
        val expected = ByteArray(20_000) { (it % 256).toByte() }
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
}
