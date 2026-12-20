package ru.genesis.calendar.domain

import java.time.LocalDate
import java.time.chrono.HijrahDate
import java.time.format.DateTimeFormatter
import java.time.temporal.ChronoField
import java.time.temporal.ChronoUnit
import java.util.Locale

/** Calendar display only. Tasks keep their original ISO date keys. */
internal object SunnaCalendar {
    private fun iso(date: HijrahDate): LocalDate = LocalDate.ofEpochDay(date.toEpochDay())

    fun day(date: LocalDate): Int = HijrahDate.from(date).get(ChronoField.DAY_OF_MONTH)

    fun monthNumber(date: LocalDate): Int = HijrahDate.from(date).get(ChronoField.MONTH_OF_YEAR)

    fun month(date: LocalDate): CalendarRange {
        val start = HijrahDate.from(date).with(ChronoField.DAY_OF_MONTH, 1)
        return CalendarRange(iso(start), iso(start.plus(start.lengthOfMonth() - 1L, ChronoUnit.DAYS)))
    }

    fun yearStart(date: LocalDate): LocalDate =
        iso(HijrahDate.from(date).with(ChronoField.DAY_OF_YEAR, 1))

    fun shiftYear(date: LocalDate, offset: Int): LocalDate =
        iso(HijrahDate.from(yearStart(date)).plus(offset.toLong(), ChronoUnit.YEARS))

    fun months(date: LocalDate): List<LocalDate> {
        val start = HijrahDate.from(yearStart(date))
        return List(12) { month -> iso(start.plus(month.toLong(), ChronoUnit.MONTHS)) }
    }

    fun format(date: LocalDate, locale: Locale, pattern: String = "d MMMM y"): String =
        DateTimeFormatter.ofPattern(pattern, locale).format(HijrahDate.from(date))
}
