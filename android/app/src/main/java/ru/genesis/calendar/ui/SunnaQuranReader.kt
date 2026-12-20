package ru.genesis.calendar.ui

import android.content.Context
import android.content.SharedPreferences
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.unit.dp
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.withContext
import org.json.JSONArray
import org.json.JSONObject
import java.util.Locale

internal class SunnaReadingPreferences(private val preferences: SharedPreferences) {
    val bookmarks get() = preferences.getStringSet("bookmarks", emptySet()).orEmpty()
    val progress get() = preferences.getString("progress", null)
    val edition get() = preferences.getString("edition", null)

    fun toggle(reference: String) {
        val saved = bookmarks
        preferences.edit().putStringSet("bookmarks", if (reference in saved) saved - reference else saved + reference).apply()
    }

    fun saveProgress(reference: String) = preferences.edit().putString("progress", reference).apply()
    fun saveEdition(edition: String) = preferences.edit().putString("edition", edition).apply()

    fun register(listener: SharedPreferences.OnSharedPreferenceChangeListener) =
        preferences.registerOnSharedPreferenceChangeListener(listener)

    fun unregister(listener: SharedPreferences.OnSharedPreferenceChangeListener) =
        preferences.unregisterOnSharedPreferenceChangeListener(listener)
}

@Composable internal fun rememberSunnaReadingPreferences(): SunnaReadingPreferences {
    val context = LocalContext.current
    val owner = LocalGenesisUserId.current
    return remember(context, owner) {
        SunnaReadingPreferences(context.getSharedPreferences("genesis.sunna.reader.$owner", Context.MODE_PRIVATE))
    }
}

@Composable internal fun sunnaReaderCopy(): JSONObject {
    val context = LocalContext.current
    val language = LocalGenesisLanguage.current
    val catalog = remember(context) { sunnaAsset(context, "sunna-reader-copy.json") }
    return catalog.optJSONObject(language) ?: catalog.getJSONObject("en")
}

@Composable private fun observeSunnaBookmarks(preferences: SunnaReadingPreferences): Set<String> {
    var bookmarks by remember(preferences) { mutableStateOf(preferences.bookmarks) }
    DisposableEffect(preferences) {
        val listener = SharedPreferences.OnSharedPreferenceChangeListener { _, key ->
            if (key == "bookmarks") bookmarks = preferences.bookmarks
        }
        preferences.register(listener)
        onDispose { preferences.unregister(listener) }
    }
    return bookmarks
}

@Composable internal fun SunnaBookmarkButton(preferences: SunnaReadingPreferences, reference: String, label: String) {
    val marked = reference in observeSunnaBookmarks(preferences)
    IconToggleButton(marked, onCheckedChange = { preferences.toggle(reference) },
        modifier = Modifier.size(48.dp).testTag("sunna-bookmark-$reference").semantics { contentDescription = label }) {
        GenesisLucideIcon(if (marked) "check" else "bookmark", Modifier.size(22.dp))
    }
}

private data class SunnaChapter(val number: Int, val arabic: String, val english: String, val russian: String, val count: Int) {
    fun name(language: String) = when (language) { "ru" -> russian; "ar" -> arabic; else -> english }
}

private data class SunnaEdition(val language: String, val label: String, val file: String)
private data class SunnaAyah(val chapter: Int, val verse: Int) {
    override fun toString(): String = "$chapter:$verse"
}

private fun JSONArray.objects(): List<JSONObject> = List(length(), ::getJSONObject)

@OptIn(ExperimentalLayoutApi::class)
@Composable internal fun SunnaQuranReader(initialReference: String, onClose: () -> Unit) {
    val context = LocalContext.current
    val language = LocalGenesisLanguage.current
    val copy = sunnaReaderCopy()
    val ui = sunnaCopy()
    val prefs = rememberSunnaReadingPreferences()
    val bookmarks = observeSunnaBookmarks(prefs)
    val catalog = remember(context) { sunnaAsset(context, "sunna-quran-index.json") }
    val chapters = remember(catalog) {
        catalog.getJSONArray("chapters").objects().map {
            SunnaChapter(it.getInt("id"), it.getString("arabic"), it.getString("name"), it.getString("ru"), it.getInt("count"))
        }
    }
    val editions = remember(catalog) {
        val records = catalog.getJSONObject("editions")
        records.keys().asSequence().map { key ->
            val info = records.getJSONObject(key)
            SunnaEdition(key, info.getString("label"), info.getString("file"))
        }.toList()
    }
    fun parse(reference: String): SunnaAyah? {
        val pieces = reference.trim().split(':')
        if (pieces.size != 2) return null
        val chapter = chapters.getOrNull((pieces[0].toIntOrNull() ?: return null) - 1) ?: return null
        val verse = pieces[1].toIntOrNull()?.takeIf { it in 1..chapter.count } ?: return null
        return SunnaAyah(chapter.number, verse)
    }
    var reference by rememberSaveable(initialReference) { mutableStateOf(parse(initialReference)?.toString()) }
    var edition by rememberSaveable { mutableStateOf(prefs.edition ?: editions.firstOrNull { it.language == language && language != "ar" }?.language ?: if (language == "ar") "ar" else "en") }
    var editionMenu by remember { mutableStateOf(false) }
    var category by rememberSaveable { mutableStateOf("suras") }
    var query by rememberSaveable { mutableStateOf("") }
    var invalid by rememberSaveable { mutableStateOf(false) }
    val ayah = reference?.let(::parse)
    val chapter = ayah?.let { chapters[it.chapter - 1] }
    val translation = editions.firstOrNull { it.language == edition && edition != "ar" }
    val arabicEdition = editions.first { it.language == "ar" }
    data class EditionText(val arabic: JSONArray, val translated: JSONArray?, val notices: List<String>)
    val content by produceState<Result<EditionText>?>(null, chapter, translation) {
        value = null
        if (chapter != null) value = withContext(Dispatchers.IO) {
            runCatching {
                fun load(item: SunnaEdition) = sunnaAsset(context, "quran/v1/${item.file}")
                val original = load(arabicEdition)
                val translated = translation?.let(::load)
                EditionText(original.getJSONArray("chapters").getJSONArray(chapter.number - 1),
                    translated?.getJSONArray("chapters")?.getJSONArray(chapter.number - 1),
                    listOfNotNull(original.getString("notice"), translated?.getString("notice")))
            }
        }
    }
    Dialog(onDismissRequest = onClose, properties = DialogProperties(usePlatformDefaultWidth = false)) {
        Surface(Modifier.fillMaxSize().safeDrawingPadding().padding(10.dp).testTag("sunna-quran-reader"),
            shape = AffairsLayout.shape, color = MaterialTheme.colorScheme.surface) {
            Column(Modifier.fillMaxSize().padding(AffairsLayout.gutter), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    if (chapter != null) WorkspaceHeaderButton(copy.getString("library"), "sunna-reader-back", onClick = { reference = null }) {
                        GenesisLucideIcon("chevron-left", Modifier.size(24.dp))
                    }
                    UntranslatedText(chapter?.name(language) ?: copy.getString("library"), Modifier.weight(1f),
                        style = MaterialTheme.typography.titleLarge)
                    WorkspaceHeaderButton(genesisTranslate("Закрыть"), "sunna-reader-close", onClick = onClose) {
                        GenesisLucideIcon("x", Modifier.size(24.dp))
                    }
                }
                if (chapter == null) {
                    FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        listOf("suras" to copy.getString("suras"), "juzs" to copy.getString("juzs"),
                            "bookmarks" to ui.getString("bookmarks")).forEach { (id, label) ->
                            FilterChip(category == id, { category = id; invalid = false }, label = { UntranslatedText(label) })
                        }
                    }
                    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                        OutlinedTextField(query, { query = it; invalid = false }, Modifier.weight(1f)
                            .testTag("sunna-reader-query"), label = { UntranslatedText(copy.getString("search")) },
                            singleLine = true, isError = invalid)
                        OutlinedButton(onClick = {
                            val target = parse(query)
                            invalid = target == null
                            if (target != null) reference = target.toString()
                        }) { UntranslatedText(copy.getString("jump")) }
                    }
                    if (invalid) UntranslatedText(copy.getString("invalid"), color = MaterialTheme.colorScheme.error)
                    prefs.progress?.let(::parse)?.let { target ->
                        TextButton({ reference = target.toString() }) { UntranslatedText("${copy.getString("resume")} · $target") }
                    }
                    LazyColumn(Modifier.fillMaxSize(), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                        when (category) {
                            "juzs" -> items(catalog.getJSONArray("juzs").objects(), key = { it.getInt("id") }) { juz ->
                                val start = juz.getString("start")
                                SunnaLibraryRow("${copy.getString("juzs")} · ${juz.getInt("id")} · $start–${juz.getString("end")}") { reference = start }
                            }
                            "bookmarks" -> {
                                val selected = bookmarks.mapNotNull(::parse).sortedWith(compareBy(SunnaAyah::chapter, SunnaAyah::verse))
                                if (selected.isEmpty()) item { UntranslatedText(copy.getString("empty")) }
                                items(selected, key = { it.toString() }) { saved ->
                                    SunnaLibraryRow("$saved · ${chapters[saved.chapter - 1].name(language)}") { reference = saved.toString() }
                                }
                            }
                            else -> {
                                val matching = chapters.filter { entry -> query.isBlank() ||
                                    listOf(entry.english, entry.russian, entry.arabic, entry.number.toString()).any { it.contains(query.trim(), ignoreCase = true) } }
                                if (matching.isEmpty()) item { UntranslatedText(copy.getString("empty")) }
                                items(matching, key = { it.number }) { entry ->
                                    SunnaLibraryRow("${entry.number} · ${entry.name(language)} · ${entry.arabic}") { reference = "${entry.number}:1" }
                                }
                            }
                        }
                    }
                } else {
                    Box {
                        OutlinedButton({ editionMenu = true }) {
                            UntranslatedText(translation?.label ?: copy.getString("arabicOnly"))
                        }
                        DropdownMenu(editionMenu, { editionMenu = false }) {
                            editions.forEach { option ->
                                DropdownMenuItem(text = { UntranslatedText(if (option.language == "ar") copy.getString("arabicOnly") else option.label) },
                                    onClick = { edition = option.language; prefs.saveEdition(edition); editionMenu = false })
                            }
                        }
                    }
                    val loaded = content?.getOrNull()
                    if (loaded == null) {
                        if (content?.isFailure == true) UntranslatedText(copy.getString("unavailable"))
                        else CircularProgressIndicator()
                    } else key(chapter.number, ayah.verse, translation?.language) {
                        val scroll = rememberLazyListState((ayah.verse - 1).coerceIn(0, loaded.arabic.length() - 1))
                        LaunchedEffect(scroll, chapter.number) {
                            snapshotFlow { scroll.firstVisibleItemIndex.coerceAtMost(loaded.arabic.length() - 1) + 1 }
                                .distinctUntilChanged().collect { prefs.saveProgress("${chapter.number}:$it") }
                        }
                        LazyColumn(Modifier.fillMaxSize(), state = scroll, verticalArrangement = Arrangement.spacedBy(10.dp)) {
                            itemsIndexed(List(loaded.arabic.length()) { loaded.arabic.getJSONArray(it) }, key = { index, _ -> index }) { index, lines ->
                                val verse = "${chapter.number}:${index + 1}"
                                HorizontalDivider()
                                Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                                    UntranslatedText(verse, Modifier.weight(1f), color = MaterialTheme.colorScheme.onSurfaceVariant)
                                    SunnaBookmarkButton(prefs, verse, ui.getString("bookmarks"))
                                }
                                SunnaArabicText(lines.joinText())
                                loaded.translated?.optJSONArray(index)?.let { phrase -> UntranslatedText(phrase.joinText()) }
                            }
                            item(key = "sources") {
                                UntranslatedText(copy.getString("sources"), style = MaterialTheme.typography.titleSmall)
                                loaded.notices.forEach { notice -> UntranslatedText(notice, style = MaterialTheme.typography.bodySmall) }
                            }
                        }
                    }
                }
            }
        }
    }
}

private fun JSONArray.joinText(): String = List(length(), ::getString).joinToString("\n")

@Composable private fun SunnaLibraryRow(label: String, open: () -> Unit) {
    OutlinedButton(open, Modifier.fillMaxWidth().heightIn(min = 48.dp)) {
        UntranslatedText(label, Modifier.fillMaxWidth())
    }
}
