package ru.genesis.calendar.ui

import android.content.Context
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.material3.Card
import androidx.compose.material3.FilterChip
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.Modifier
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalUriHandler
import androidx.compose.ui.unit.dp
import org.json.JSONArray
import org.json.JSONObject
import ru.genesis.calendar.domain.OrthodoxCalendar
import java.time.LocalDate
import java.time.format.DateTimeFormatter
import java.time.temporal.ChronoUnit
import java.util.Locale

internal val LocalOrthodoxJulianDisplay = staticCompositionLocalOf { false }

private fun orthodoxAsset(context: Context, name: String): String =
    context.assets.open("originals/orthodox/$name").bufferedReader().use { it.readText() }

internal fun orthodoxNavigationCopy(context: Context, language: String): JSONArray {
    val copy = JSONObject(orthodoxAsset(context, "orthodox-ui-copy.json"))
    return copy.optJSONArray(language) ?: copy.getJSONArray("en")
}

@Composable internal fun orthodoxNavigationCopy(): JSONArray {
    val context = LocalContext.current
    val language = LocalGenesisLanguage.current
    return remember(context, language) { orthodoxNavigationCopy(context, language) }
}

private fun JSONArray.objects(): List<JSONObject> = List(length(), ::getJSONObject)

private data class ChurchDay(val date: LocalDate, val events: List<String>, val fast: String?)

private fun churchDay(date: LocalDate, content: JSONObject, language: String): ChurchDay {
    val julian = OrthodoxCalendar.julian(date)
    val pascha = OrthodoxCalendar.pascha(date.year)
    val offset = ChronoUnit.DAYS.between(pascha, date).toInt()
    fun fixed(month: Int, day: Int) = OrthodoxCalendar.civil(julian.year, month, day)
    val events = content.getJSONArray("fixed").objects().filter {
        it.getInt("month") == julian.month && it.getInt("day") == julian.day
    } + content.getJSONArray("movable").objects().filter { it.getInt("offset") == offset }
    val fastFree = julian.month == 12 && julian.day >= 25 || julian.month == 1 && julian.day <= 4 ||
        offset in -69..-63 || offset in 0..6 || offset in 49..55
    val fasting = when {
        offset in -48..-1 -> "lent"
        offset >= 57 && date <= fixed(6, 28) -> "apostles"
        date >= fixed(8, 1) && date <= fixed(8, 14) -> "dormition"
        date >= fixed(11, 15) && date <= fixed(12, 24) -> "nativity"
        offset in -55..-49 -> "cheesefare"
        date == fixed(1, 5) || date == fixed(8, 29) || date == fixed(9, 14) -> "oneDay"
        !fastFree && date.dayOfWeek.value in setOf(3, 5) -> "weekly"
        else -> null
    }
    return ChurchDay(date, events.map { it.getString(language) },
        fasting?.let { content.getJSONObject("fasts").getJSONObject(it).getString(language) })
}

@Composable internal fun OrthodoxWorship(date: LocalDate, full: Boolean, onOpen: () -> Unit) {
    val context = LocalContext.current
    val language = LocalGenesisLanguage.current
    val copy = orthodoxNavigationCopy()
    val contentLanguage = if (language == "ru") "ru" else "en"
    val content = remember(context) { JSONObject(orthodoxAsset(context, "orthodox-calendar-data.json")) }
    val today = remember(date, content, contentLanguage) { churchDay(date, content, contentLanguage) }
    val uri = LocalUriHandler.current
    val calendarSource = content.getString("calendarSource")
    val church = copy.getString(0)
    var section by rememberSaveable { mutableIntStateOf(0) }
    Column(Modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(12.dp)) {
        if (!full) {
            Card(Modifier.fillMaxWidth()) {
                Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                    UntranslatedText(church, style = MaterialTheme.typography.titleMedium)
                    today.events.forEach { UntranslatedText(it) }
                    today.fast?.let { UntranslatedText(it) }
                    TextButton(onClick = onOpen) { UntranslatedText(church) }
                }
            }
        } else {
            UntranslatedText(church, style = MaterialTheme.typography.headlineSmall)
            UntranslatedText(content.getJSONObject("tradition").getString(contentLanguage))
            Row(Modifier.horizontalScroll(rememberScrollState()), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                repeat(3) { index ->
                    FilterChip(section == index, onClick = { section = index }, label = { UntranslatedText(copy.getString(index + 3)) })
                }
            }
            when (section) {
                0 -> {
                    val format = DateTimeFormatter.ofPattern("d MMMM", Locale.forLanguageTag(language))
                    val days = remember(date, contentLanguage) {
                        List(31) { churchDay(date.plusDays(it.toLong()), content, contentLanguage) }
                            .filter { it.events.isNotEmpty() || it.fast != null }
                    }
                    days.forEach { day ->
                        Card(Modifier.fillMaxWidth()) {
                            Column(Modifier.padding(12.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                                UntranslatedText(day.date.format(format), style = MaterialTheme.typography.titleSmall)
                                day.events.forEach { UntranslatedText(it) }
                                day.fast?.let { UntranslatedText(it) }
                            }
                        }
                    }
                    TextButton(onClick = { uri.openUri("$calendarSource/$date") }) {
                        UntranslatedText(calendarSource.substringAfter("https://"))
                    }
                }
                1 -> {
                    val prayers = remember(context) { JSONArray(orthodoxAsset(context, "orthodox-prayers.json")).objects() }
                    val selected = rememberSaveable { mutableStateOf("lords-prayer") }
                    prayers.forEach { prayer ->
                        val text = prayer.getJSONObject(contentLanguage)
                        TextButton(onClick = { selected.value = prayer.getString("id") }) { UntranslatedText(text.getString("title")) }
                        if (selected.value == prayer.getString("id")) UntranslatedText(text.getString("text"))
                    }
                }
                else -> {
                    val icons = remember(context) { JSONArray(orthodoxAsset(context, "orthodox-icons.json")).objects() }
                    val sources = remember(context) {
                        JSONArray(orthodoxAsset(context, "media/sources.json")).objects().associateBy { it.getString("file") }
                    }
                    icons.forEach { image ->
                        val file = image.getString("file")
                        val label = image.getString(contentLanguage)
                        Card(Modifier.fillMaxWidth()) {
                            Column(Modifier.padding(12.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                                OriginalImage("orthodox/media/$file", label,
                                    Modifier.fillMaxWidth().height(288.dp).padding(8.dp),
                                    contentScale = ContentScale.Fit)
                                UntranslatedText(label, style = MaterialTheme.typography.titleSmall)
                                sources[file]?.let { source ->
                                    TextButton(onClick = { uri.openUri(source.getString("url")) }) { UntranslatedText("Wikimedia Commons") }
                                }
                            }
                        }
                    }
                    TextButton(onClick = { uri.openUri(content.getString("saintsSource")) }) { UntranslatedText("OCA") }
                }
            }
        }
    }
}
