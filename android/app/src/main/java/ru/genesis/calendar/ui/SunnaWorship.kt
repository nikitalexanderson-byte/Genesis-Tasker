package ru.genesis.calendar.ui

import android.content.Context
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.rotate
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextDirection
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import org.json.JSONObject
import ru.genesis.calendar.domain.SunnaPrayerTime
import ru.genesis.calendar.domain.SunnaSchool
import ru.genesis.calendar.domain.sunnaPrayerTimes
import ru.genesis.calendar.domain.sunnaQiblaBearing
import java.time.Duration
import java.time.Instant
import java.time.ZoneId
import java.time.ZoneOffset
import java.time.format.DateTimeFormatter
import java.util.Locale

internal val LocalSunnaHijriDisplay = staticCompositionLocalOf { false }

internal fun sunnaAsset(context: Context, name: String): JSONObject =
    context.assets.open("originals/sunna/$name").bufferedReader(Charsets.UTF_8).use { JSONObject(it.readText()) }

@Composable internal fun sunnaCopy(): JSONObject {
    val context = LocalContext.current
    val language = LocalGenesisLanguage.current
    val catalog = remember(context) { sunnaAsset(context, "sunna-copy.json") }
    return catalog.optJSONObject(language) ?: catalog.getJSONObject("en")
}

@Composable private fun sunnaSchoolNames(): JSONObject {
    val context = LocalContext.current
    val language = LocalGenesisLanguage.current
    val names = remember(context) { sunnaAsset(context, "sunna-terms.json").getJSONObject("schoolNames") }
    return names.optJSONObject(language) ?: names.getJSONObject("en")
}

@Composable internal fun SunnaSchoolSettings(school: SunnaSchool, onChange: (SunnaSchool) -> Unit) {
    val copy = sunnaCopy()
    val names = sunnaSchoolNames()
    var expanded by remember { mutableStateOf(false) }
    Box(Modifier.fillMaxWidth()) {
        OutlinedButton(onClick = { expanded = true }, modifier = Modifier.fillMaxWidth().heightIn(min = 48.dp)
            .testTag("sunna-school-picker")) {
            UntranslatedText("${copy.getString("school")} · ${names.getString(school.name.lowercase())}")
        }
        DropdownMenu(expanded, onDismissRequest = { expanded = false }) {
            SunnaSchool.entries.forEach { option ->
                DropdownMenuItem(text = { UntranslatedText(names.getString(option.name.lowercase())) },
                    onClick = { onChange(option); expanded = false })
            }
        }
    }
}

private fun countdown(duration: Duration): String {
    val seconds = duration.seconds.coerceAtLeast(0)
    return String.format(Locale.ROOT, "%02d:%02d:%02d", seconds / 3600, seconds / 60 % 60, seconds % 60)
}

private fun sunnaCalendarFile(schedule: List<SunnaPrayerTime>, names: JSONObject): String {
    val format = DateTimeFormatter.ofPattern("yyyyMMdd'T'HHmmss'Z'", Locale.ROOT).withZone(ZoneOffset.UTC)
    val stamp = format.format(Instant.now())
    return buildString {
        append("BEGIN:VCALENDAR\r\nVERSION:2.0\r\nPRODID:-//GENESIS//Sunna//EN\r\n")
        for (prayer in schedule) {
            val date = format.format(prayer.at)
            append("BEGIN:VEVENT\r\nUID:${prayer.name}-$date@genesiscalendar.com\r\n")
            append("DTSTAMP:$stamp\r\nDTSTART:$date\r\nSUMMARY:${names.getString(prayer.name)}\r\n")
            append("BEGIN:VALARM\r\nACTION:DISPLAY\r\nTRIGGER:PT0M\r\n")
            append("DESCRIPTION:${names.getString(prayer.name)}\r\nEND:VALARM\r\nEND:VEVENT\r\n")
        }
        append("END:VCALENDAR\r\n")
    }
}

@Composable internal fun SunnaWorship(
    school: SunnaSchool, use24: Boolean, full: Boolean, onChooseCity: () -> Unit,
    openLibrary: () -> Unit, openReader: (String) -> Unit,
) {
    val context = LocalContext.current
    val language = LocalGenesisLanguage.current
    val copy = sunnaCopy()
    val schoolNames = sunnaSchoolNames()
    val terms = remember(context) { sunnaAsset(context, "sunna-terms.json").getJSONObject("prayerNames") }
    val names = terms.optJSONObject(language) ?: terms.getJSONObject("en")
    val locale = Locale.forLanguageTag(language)
    val deviceZone = ZoneId.systemDefault()
    val place by rememberAutomaticSolarLocation(deviceZone)
    val zone = remember(place.timeZoneId, deviceZone) { runCatching { place.timeZoneId?.let(ZoneId::of) }.getOrNull() ?: deviceZone }
    val now by produceState(Instant.now()) { while (true) { delay(1000); value = Instant.now() } }
    val date = now.atZone(zone).toLocalDate()
    val knownPlace = !place.approximate || !place.placeName.isNullOrBlank()
    val today = remember(date, place, school, knownPlace) {
        if (knownPlace) sunnaPrayerTimes(date, place, school) else emptyList()
    }
    val tomorrow = remember(date, place, school, knownPlace) {
        if (knownPlace) sunnaPrayerTimes(date.plusDays(1), place, school) else emptyList()
    }
    val upcoming = (today + tomorrow).firstOrNull { it.at > now }
    val reminderSchedule = today.filter { it.at > now }.ifEmpty { tomorrow }
    val timeFormatter = remember(use24, locale, zone) {
        DateTimeFormatter.ofPattern(if (use24) "HH:mm" else "h:mm a", locale).withZone(zone)
    }
    val corpus = remember(context) { sunnaAsset(context, "sunna-quran.json") }
    val passages = corpus.getJSONArray("passages")
    val passage = passages.getJSONObject(Math.floorMod(date.toEpochDay(), passages.length().toLong()).toInt())
    val preferences = rememberSunnaReadingPreferences()
    val scope = rememberCoroutineScope()
    var pendingCalendar by remember { mutableStateOf<String?>(null) }
    var exportError by remember { mutableStateOf(false) }
    val saveCalendar = rememberLauncherForActivityResult(ActivityResultContracts.CreateDocument("text/calendar")) { uri ->
        val content = pendingCalendar
        pendingCalendar = null
        if (uri != null && content != null) scope.launch {
            exportError = !withContext(Dispatchers.IO) {
                runCatching {
                    requireNotNull(context.contentResolver.openOutputStream(uri)).bufferedWriter(Charsets.UTF_8)
                        .use { it.write(content) }
                }.isSuccess
            }
        }
    }
    Column(Modifier.fillMaxWidth().testTag(if (full) "sunna-ibadat" else "sunna-today-worship"),
        verticalArrangement = Arrangement.spacedBy(12.dp)) {
        SunnaCard(copy.getString("prayer")) {
            place.placeName?.takeIf(String::isNotBlank)?.let { UntranslatedText(it, style = MaterialTheme.typography.bodyMedium) }
            upcoming?.let { prayer ->
                Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                    UntranslatedText("${names.getString(prayer.name)} · ${timeFormatter.format(prayer.at)}", Modifier.weight(1f))
                    UntranslatedText(countdown(Duration.between(now, prayer.at)), style = MaterialTheme.typography.titleLarge,
                        color = MaterialTheme.colorScheme.primary)
                }
            }
            if (today.isEmpty()) {
                UntranslatedText(copy.getString(if (knownPlace) "unavailable" else "chooseCity"))
            } else {
                Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(3.dp)) {
                    today.forEach { prayer ->
                        Surface(Modifier.weight(1f), shape = AffairsLayout.controlShape,
                            color = if (upcoming == prayer) MaterialTheme.colorScheme.primaryContainer
                                else MaterialTheme.colorScheme.surfaceContainerHighest) {
                            Column(Modifier.fillMaxWidth().padding(vertical = 7.dp), horizontalAlignment = Alignment.CenterHorizontally) {
                                UntranslatedText(names.getString(prayer.name), textAlign = TextAlign.Center,
                                    style = MaterialTheme.typography.labelSmall)
                                UntranslatedText(timeFormatter.format(prayer.at), style = MaterialTheme.typography.labelMedium)
                            }
                        }
                    }
                }
                SunnaFastingTimes(copy, today, timeFormatter)
                UntranslatedText("${copy.getString("calculation")}\n${if (place.approximate) "≈ " else ""}MWL · ${schoolNames.getString(school.name.lowercase())}",
                    style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
            }
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                OutlinedButton(onChooseCity) { UntranslatedText(copy.getString("chooseCity")) }
                if (!full) OutlinedButton(openLibrary) { UntranslatedText(copy.getString("ibadat")) }
            }
        }
        SunnaCard(copy.getString("dailyVerse")) {
            SunnaPassage(passage, language)
            val ref = sunnaPassageRef(passage)
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                OutlinedButton({ openReader(ref) }) { UntranslatedText(sunnaReaderCopy().getString("readInSura")) }
                SunnaBookmarkButton(preferences, ref, copy.getString("bookmarks"))
            }
        }
        if (full) {
            SunnaCard(copy.getString("quran")) {
                Button({ openReader("") }, Modifier.heightIn(min = 48.dp).testTag("sunna-reader-open")) {
                    UntranslatedText(sunnaReaderCopy().getString("library"))
                }
            }
            SunnaCard(copy.getString("dhikr")) {
                val references = setOf("33:41", "3:8", "2:201")
                for (i in 0 until passages.length()) {
                    val item = passages.getJSONObject(i)
                    if (sunnaPassageRef(item) in references) SunnaPassage(item, language)
                }
            }
            SunnaCard(copy.getString("qibla")) {
                if (knownPlace) {
                    val direction = remember(place) { sunnaQiblaBearing(place) }
                    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(16.dp)) {
                        GenesisLucideIcon("arrow-up", Modifier.size(36.dp).rotate(direction.toFloat()))
                        UntranslatedText("${if (place.approximate) "≈ " else ""}$direction° · N",
                            style = MaterialTheme.typography.titleLarge)
                    }
                } else UntranslatedText(copy.getString("chooseCity"))
            }
            SunnaCard(copy.getString("fast")) {
                if (today.isEmpty()) UntranslatedText(copy.getString("unavailable"))
                else SunnaFastingTimes(copy, today, timeFormatter)
            }
            SunnaCard(genesisTranslate("Напоминания")) {
                OutlinedButton(onClick = {
                    pendingCalendar = sunnaCalendarFile(reminderSchedule, names)
                    saveCalendar.launch("Genesis-Sunna.ics")
                }, enabled = reminderSchedule.isNotEmpty()) { Text("Скачать календарь · ICS") }
                if (exportError) Text("Не удалось сохранить изменения", color = MaterialTheme.colorScheme.error)
            }
        }
    }
}

@Composable private fun SunnaFastingTimes(copy: JSONObject, times: List<SunnaPrayerTime>, timeFormatter: DateTimeFormatter) {
    val dawn = times.first { it.name == "fajr" }
    val sunset = times.first { it.name == "maghrib" }
    UntranslatedText("${copy.getString("suhur")} ${timeFormatter.format(dawn.at)} · ${copy.getString("iftar")} ${timeFormatter.format(sunset.at)}",
        style = MaterialTheme.typography.bodyMedium)
}

internal fun sunnaPassageRef(passage: JSONObject): String =
    "${passage.getInt("chapter")}:${passage.getJSONArray("verses").getJSONObject(0).getInt("number")}"

@Composable private fun SunnaPassage(passage: JSONObject, language: String) {
    val verses = passage.getJSONArray("verses")
    UntranslatedText(if (verses.length() == 1) sunnaPassageRef(passage) else
        "${sunnaPassageRef(passage)}–${verses.getJSONObject(verses.length() - 1).getInt("number")}",
        color = MaterialTheme.colorScheme.onSurfaceVariant)
    for (i in 0 until verses.length()) {
        val verse = verses.getJSONObject(i)
        SunnaArabicText("${verse.getString("arabic")} ﴿${verse.getInt("number")}﴾")
    }
    val summary = passage.getJSONObject("summary")
    UntranslatedText(summary.getString(if (language == "ru") "ru" else "en"))
    UntranslatedText("Tanzil Project · CC BY 3.0", style = MaterialTheme.typography.labelSmall,
        color = MaterialTheme.colorScheme.onSurfaceVariant)
}

@Composable internal fun SunnaArabicText(text: String) {
    UntranslatedText(text, Modifier.fillMaxWidth(), textAlign = TextAlign.Right,
        style = MaterialTheme.typography.headlineSmall.copy(textDirection = TextDirection.Rtl))
}

@Composable private fun SunnaCard(title: String, content: @Composable ColumnScope.() -> Unit) {
    Card(Modifier.fillMaxWidth(), shape = AffairsLayout.shape,
        colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surfaceContainerLow)) {
        Column(Modifier.padding(AffairsLayout.gutter), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            UntranslatedText(title, style = MaterialTheme.typography.titleMedium)
            content()
        }
    }
}
