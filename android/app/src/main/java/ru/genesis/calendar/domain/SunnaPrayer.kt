package ru.genesis.calendar.domain

import com.batoulapps.adhan.CalculationMethod
import com.batoulapps.adhan.Coordinates
import com.batoulapps.adhan.HighLatitudeRule
import com.batoulapps.adhan.Madhab
import com.batoulapps.adhan.PrayerTimes
import com.batoulapps.adhan.Qibla
import com.batoulapps.adhan.data.DateComponents
import java.time.Instant
import java.time.LocalDate
import kotlin.math.roundToInt

internal enum class SunnaSchool { HANAFI, MALIKI, SHAFI, HANBALI }

internal data class SunnaPrayerTime(val name: String, val at: Instant)

internal fun sunnaPrayerTimes(date: LocalDate, place: SolarLocation, school: SunnaSchool): List<SunnaPrayerTime> {
    val parameters = CalculationMethod.MUSLIM_WORLD_LEAGUE.parameters.apply {
        madhab = if (school == SunnaSchool.HANAFI) Madhab.HANAFI else Madhab.SHAFI
        highLatitudeRule = if (place.latitude > 48) HighLatitudeRule.SEVENTH_OF_THE_NIGHT
            else HighLatitudeRule.MIDDLE_OF_THE_NIGHT
    }
    val schedule = PrayerTimes(Coordinates(place.latitude, place.longitude),
        DateComponents(date.year, date.monthValue, date.dayOfMonth), parameters)
    val times = listOf("fajr" to schedule.fajr, "dhuhr" to schedule.dhuhr, "asr" to schedule.asr,
        "maghrib" to schedule.maghrib, "isha" to schedule.isha)
        .map { (name, time) -> SunnaPrayerTime(name, time?.toInstant() ?: return emptyList()) }
    return times.takeIf { values -> values.zipWithNext().all { (first, second) -> first.at < second.at } }.orEmpty()
}

internal fun sunnaQiblaBearing(place: SolarLocation): Int =
    (Qibla(Coordinates(place.latitude, place.longitude)).direction.roundToInt() + 360) % 360
