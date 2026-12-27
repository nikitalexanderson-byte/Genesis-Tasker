package ru.genesis.calendar.domain

import java.time.LocalDate
import java.time.format.DateTimeFormatter
import java.time.temporal.ChronoField
import java.time.temporal.TemporalAccessor
import java.time.temporal.TemporalField
import java.util.Locale

/** Julian dates are display data. Activities and tasks keep the same civil LocalDate. */
internal object OrthodoxCalendar {
    private const val civilEpoch = 2440588L
    data class JulianDate(val year: Int, val month: Int, val day: Int)

    fun julian(date: LocalDate): JulianDate {
        val shifted = date.toEpochDay() + civilEpoch + 32082
        val year = (4 * shifted + 3) / 1461
        val dayOfYear = shifted - 1461 * year / 4
        val month = (5 * dayOfYear + 2) / 153
        return JulianDate(
            (year - 4800 + month / 10).toInt(),
            (month + 3 - 12 * (month / 10)).toInt(),
            (dayOfYear - (153 * month + 2) / 5 + 1).toInt(),
        )
    }

    fun civil(year: Int, month: Int, day: Int): LocalDate {
        val adjustment = (14 - month) / 12
        val shiftedYear = year.toLong() + 4800 - adjustment
        val shiftedMonth = month + 12 * adjustment - 3
        val number = day + (153 * shiftedMonth + 2) / 5 + 365 * shiftedYear + shiftedYear / 4 - 32083
        return LocalDate.ofEpochDay(number - civilEpoch)
    }

    fun month(date: LocalDate): CalendarRange {
        val (year, month) = julian(date)
        val nextYear = year + if (month == 12) 1 else 0
        return CalendarRange(civil(year, month, 1), civil(nextYear, month % 12 + 1, 1).minusDays(1))
    }

    fun yearStart(date: LocalDate): LocalDate = civil(julian(date).year, 1, 1)

    fun shiftYear(date: LocalDate, offset: Int): LocalDate = civil(julian(date).year + offset, 1, 1)

    fun months(date: LocalDate): List<LocalDate> = List(12) { month -> civil(julian(date).year, month + 1, 1) }

    fun pascha(year: Int): LocalDate {
        val moon = (19 * (year % 19) + 15) % 30
        val sunday = (2 * (year % 4) + 4 * (year % 7) - moon + 34) % 7
        val day = moon + sunday + 114
        return civil(year, day / 31, day % 31 + 1)
    }

    fun format(date: LocalDate, locale: Locale, pattern: String = "d MMMM y"): String {
        val julian = julian(date)
        val display = object : TemporalAccessor {
            override fun isSupported(field: TemporalField): Boolean = date.isSupported(field)
            override fun getLong(field: TemporalField): Long = when (field) {
                ChronoField.YEAR, ChronoField.YEAR_OF_ERA -> julian.year.toLong()
                ChronoField.MONTH_OF_YEAR -> julian.month.toLong()
                ChronoField.DAY_OF_MONTH -> julian.day.toLong()
                else -> date.getLong(field)
            }
        }
        return DateTimeFormatter.ofPattern(pattern, locale).format(display)
    }
}
