package ru.genesis.calendar.security

import android.content.Context
import android.util.AtomicFile
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.asStateFlow
import java.io.File
import java.io.FileNotFoundException
import java.io.IOException

/** The device keeps only a generic warning. Account, destination, credentials,
 * record identifiers and plaintext never enter this journal. */
internal class NativePlaintextOutputWarning(private val journal: AtomicFile) {
    private enum class State(val writing: Boolean, val review: Boolean) {
        CLEAR(false, false), WRITING(true, false), REVIEW(false, true), WRITING_AND_REVIEW(true, true);

        companion object {
            fun of(writing: Boolean, review: Boolean): State = entries.single {
                it.writing == writing && it.review == review
            }
        }
    }

    private var active = false
    private val pending = MutableStateFlow(false)
    val visible = pending.asStateFlow()

    private fun read(): State = try {
        State.valueOf(journal.readFully().decodeToString())
    } catch (missing: FileNotFoundException) {
        if (journal.baseFile.exists()) State.REVIEW else State.CLEAR
    } catch (_: IOException) {
        State.REVIEW
    } catch (_: IllegalArgumentException) {
        State.REVIEW
    }

    private fun save(state: State) {
        val stream = journal.startWrite()
        try {
            stream.write(state.name.encodeToByteArray())
            stream.fd.sync()
        } catch (failure: IOException) {
            journal.failWrite(stream)
            throw failure
        }
        journal.finishWrite(stream)
        check(read() == state) { "FILE_WARNING_STORAGE_FAILED" }
    }

    @Synchronized fun refresh() {
        val stored = read()
        pending.value = stored.review || (stored.writing && !active)
    }

    @Synchronized fun begin() {
        check(!active) { "E2EE_FILE_DESTINATION_BUSY" }
        val stored = read()
        val review = stored.review || stored.writing
        save(State.of(writing = true, review = review))
        active = true
        pending.value = review
    }

    @Synchronized fun finish(verified: Boolean) {
        check(active) { "E2EE_FILE_DESTINATION_CHANGED" }
        val review = read().review || !verified
        try {
            save(State.of(writing = false, review = review))
        } finally {
            active = false
            refresh()
        }
    }

    @Synchronized fun acknowledge() {
        save(State.of(writing = active, review = false))
        pending.value = false
    }

    companion object {
        @Volatile private var instance: NativePlaintextOutputWarning? = null

        fun get(context: Context): NativePlaintextOutputWarning = instance ?: synchronized(this) {
            instance ?: NativePlaintextOutputWarning(
                AtomicFile(File(context.applicationContext.noBackupFilesDir, "plaintext-output-warning-v1"))
            ).also { instance = it }
        }
    }
}
